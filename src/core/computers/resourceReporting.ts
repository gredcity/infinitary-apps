import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { writePrivate } from "../devices/identity";

const authoritySchema = z.strictObject({
  homePin: z.string().min(1),
  deviceId: z.string().min(1),
  localPin: z.string().min(1),
  joinedAt: z.number().int().nonnegative(),
  homeNumber: z.number().int().nonnegative(),
});
type Authority = z.infer<typeof authoritySchema>;
export const RESOURCE_REPORTING_FILE = "resource-reporting.json";

export function forgetResourceReporting(path: string): void {
  rmSync(path, { force: true });
}
const recordSchema = z.strictObject({
  version: z.literal(1),
  authority: authoritySchema,
  enabled: z.boolean(),
});

/** The local computer alone owns this consent, and an authority change never inherits it. */
export class ResourceReporting {
  private revision = randomUUID();
  private enabled = false;
  private bound: string | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // One observer cannot prevent the others from clearing an old grant.
      }
    }
  }

  constructor(
    private readonly path: string,
    private readonly authority: () => Authority | null,
  ) {
    try {
      const current = authoritySchema.parse(authority());
      const record = recordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
      this.bound = JSON.stringify(current);
      this.enabled = record.enabled && JSON.stringify(record.authority) === this.bound;
    } catch {
      this.enabled = false;
    }
  }

  state(): { enabled: boolean; revision: string } {
    let current: string | null = null;
    try {
      current = JSON.stringify(authoritySchema.parse(this.authority()));
    } catch {
      current = null;
    }
    if (this.bound !== null && current !== this.bound) {
      this.enabled = false;
      this.bound = null;
      this.revision = randomUUID();
      this.changed();
    }
    return { enabled: this.enabled, revision: this.revision };
  }

  set(enabled: boolean): { enabled: boolean; revision: string } {
    this.revision = randomUUID();
    this.enabled = false;
    this.bound = null;
    this.changed();
    const authority = authoritySchema.parse(this.authority());
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    writePrivate(this.path, JSON.stringify({ version: 1, authority, enabled }));
    this.bound = JSON.stringify(authority);
    this.enabled = enabled;
    const state = this.state();
    this.changed();
    return state;
  }
}
