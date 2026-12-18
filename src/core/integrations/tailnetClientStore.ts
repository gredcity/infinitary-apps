import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { validApiTailnetId } from "./tailnetAuthorization";

const recordSchema = z
  .strictObject({
    version: z.literal(1),
    stage: z.enum(["pending", "ready"]),
    clientId: z.string().min(1).max(256),
    keyRef: z.string().min(1).max(64),
    apiTailnetId: z.string().max(1024).nullable(),
    enabled: z.boolean(),
    cleanupRef: z.string().min(1).max(64).optional(),
  })
  .refine(
    (record) =>
      (!record.enabled || (record.stage === "ready" && record.apiTailnetId !== null)) &&
      (!record.cleanupRef || record.cleanupRef !== record.keyRef) &&
      (record.apiTailnetId === null || validApiTailnetId(record.apiTailnetId)),
  );

export type TailnetClientRecord = z.infer<typeof recordSchema>;

export interface TailnetClientRecords {
  read(): TailnetClientRecord | undefined;
  present(): boolean;
  write(input: TailnetClientRecord): void;
  remove(): void;
}

/** One provider owns this file. It contains a Secrets reference, never the client secret or bearer. */
export class TailnetClientStore implements TailnetClientRecords {
  constructor(private readonly root: string) {}

  read(): TailnetClientRecord | undefined {
    try {
      return recordSchema.parse(
        JSON.parse(readFileSync(join(this.root, "tailnet-inventory.json"), "utf8")),
      );
    } catch {
      return undefined;
    }
  }

  present(): boolean {
    try {
      return (
        statSync(join(this.root, "tailnet-inventory.json"), { throwIfNoEntry: false }) !== undefined
      );
    } catch {
      return true;
    }
  }

  write(input: TailnetClientRecord): void {
    const record = recordSchema.parse(input);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, "tailnet-inventory.json");
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  remove(): void {
    rmSync(join(this.root, "tailnet-inventory.json"), { force: true });
  }
}
