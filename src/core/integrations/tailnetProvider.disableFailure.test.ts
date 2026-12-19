import { expect, it } from "vitest";
import type { TailnetClientRecord, TailnetClientRecords } from "./tailnetClientStore";
import type { TailnetProtectedTransport } from "./tailnetProtectedTransport";
import { createTailnetProvider } from "./tailnetProvider";

it("SCR-50 keeps the saved inventory client when withdrawing or replacing it cannot be saved", async () => {
  const record: TailnetClientRecord = {
    version: 1,
    stage: "ready",
    clientId: "synthetic-client",
    keyRef: "synthetic-reference",
    apiTailnetId: "T1234CNTRL",
    enabled: true,
  };
  const kept = new Set([record.keyRef]);
  const store: TailnetClientRecords = {
    read: () => record,
    present: () => true,
    write: () => {
      throw new Error("Synthetic disk failure");
    },
    remove: () => {
      throw new Error("Unexpected removal");
    },
  };
  const transport = {
    clearNamespace: () => {},
    reference: () => (kept.has(record.keyRef) ? record.keyRef : null),
    forgetReference: async (ref: string) => {
      kept.delete(ref);
      return true;
    },
  } as unknown as TailnetProtectedTransport;
  const provider = createTailnetProvider(transport, () => 1000, store);
  expect(await provider.disable()).toBe(false);
  expect(provider.status()).toEqual({ configured: true, enabled: false });
  expect(transport.reference()).toBe("synthetic-reference");
  const secret = Buffer.from("synthetic-replacement");
  expect(
    await provider.configure({
      clientId: "replacement-client",
      clientSecret: secret,
      dedicatedReadOnlyClient: true,
    }),
  ).toBe(false);
  expect(secret.every((byte) => byte === 0)).toBe(true);
  expect(transport.reference()).toBe("synthetic-reference");
});
