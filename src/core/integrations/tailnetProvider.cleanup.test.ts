import { expect, it } from "vitest";
import type { TailnetClientRecord, TailnetClientRecords } from "./tailnetClientStore";
import type { TailnetProtectedTransport } from "./tailnetProtectedTransport";
import { createTailnetProvider } from "./tailnetProvider";

it("SCR-50 retries interrupted client cleanup after Secrets unlock without restoring inventory consent", async () => {
  let record: TailnetClientRecord | undefined = {
    version: 1,
    stage: "ready",
    clientId: "synthetic-client",
    keyRef: "kept-reference",
    cleanupRef: "retired-reference",
    apiTailnetId: "T1234CNTRL",
    enabled: false,
  };
  let locked = true;
  let client: string | null = null;
  const deleted: string[] = [];
  const store: TailnetClientRecords = {
    read: () => record,
    present: () => record !== undefined,
    write: (value) => {
      record = value;
    },
    remove: () => {
      record = undefined;
    },
  };
  const transport = {
    clearNamespace: () => {},
    reference: () => client,
    restoreClient: (_id: string, ref: string) => {
      client = ref;
      return true;
    },
    forgetReference: async (ref: string) => {
      if (locked) return false;
      deleted.push(ref);
      return true;
    },
  } as unknown as TailnetProtectedTransport;
  const provider = createTailnetProvider(transport, () => 1000, store);
  expect((await provider.resume()).kind).toBe("unavailable");
  expect(record?.cleanupRef).toBe("retired-reference");
  locked = false;
  await provider.retryCleanup();
  expect(deleted).toEqual(["retired-reference"]);
  expect(record).toMatchObject({ stage: "ready", keyRef: "kept-reference", enabled: false });
  expect(record).not.toHaveProperty("cleanupRef");
  expect(client).toBe("kept-reference");
  expect(provider.status()).toEqual({ configured: true, enabled: false });
});

it("SCR-50 removes a pending client only after its protected reference can be forgotten", async () => {
  let record: TailnetClientRecord | undefined = {
    version: 1,
    stage: "pending",
    clientId: "synthetic-client",
    keyRef: "pending-reference",
    apiTailnetId: null,
    enabled: false,
  };
  let locked = true;
  const deleted: string[] = [];
  const store: TailnetClientRecords = {
    read: () => record,
    present: () => record !== undefined,
    write: (value) => {
      record = value;
    },
    remove: () => {
      record = undefined;
    },
  };
  const transport = {
    clearNamespace: () => {},
    reference: () => null,
    forgetReference: async (ref: string) => {
      if (locked) return false;
      deleted.push(ref);
      return true;
    },
  } as unknown as TailnetProtectedTransport;
  const provider = createTailnetProvider(transport, () => 1000, store);
  await provider.resume();
  expect(record?.stage).toBe("pending");
  locked = false;
  await provider.retryCleanup();
  expect(deleted).toEqual(["pending-reference"]);
  expect(record).toBeUndefined();
  expect(provider.status()).toEqual({ configured: false, enabled: false });
});
