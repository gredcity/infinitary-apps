import { expect, it } from "vitest";
import type { TailnetClientRecord, TailnetClientRecords } from "./tailnetClientStore";
import type { TailnetProtectedTransport } from "./tailnetProtectedTransport";
import { createTailnetProvider } from "./tailnetProvider";

it("SCR-50 revokes an active inventory and its pending read when withdrawal cannot be saved", async () => {
  let record: TailnetClientRecord = {
    version: 1,
    stage: "ready",
    clientId: "synthetic-client",
    keyRef: "synthetic-reference",
    apiTailnetId: null,
    enabled: false,
  };
  let failWrite = false;
  let calls = 0;
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const response = {
    status: 200,
    redirected: false,
    body: JSON.stringify({
      devices: [
        {
          nodeId: "node-1",
          name: "Office laptop",
          connectedToControl: true,
          lastSeen: null,
          os: "linux",
        },
      ],
    }),
  };
  const store: TailnetClientRecords = {
    read: () => record,
    present: () => true,
    write: (next) => {
      if (failWrite) throw new Error("Synthetic disk failure");
      record = next;
    },
    remove: () => {
      throw new Error("Unexpected removal");
    },
  };
  const transport = {
    clearNamespace: () => {},
    selectNamespace: () => {},
    reference: () => "synthetic-reference",
    exchange: async () => ({
      status: 200,
      redirected: false,
      body: JSON.stringify({
        access_token: "synthetic-token",
        token_type: "Bearer",
        expires_in: 60,
        scope: "devices:core:read",
      }),
    }),
    list: async () => {
      if (++calls === 2) {
        started();
        await held;
      }
      return response;
    },
  } as unknown as TailnetProtectedTransport;
  const provider = createTailnetProvider(transport, () => 1000, store);
  expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
  expect(provider.status().enabled).toBe(true);
  const selection = provider.inventory.selection();
  expect(selection).not.toBeNull();
  if (!selection) throw new Error("Inventory selection was not activated");
  const pending = provider.inventory.read(selection);
  await entered;
  failWrite = true;
  expect(await provider.disable()).toBe(false);
  expect(provider.status()).toEqual({ configured: true, enabled: false });
  expect(provider.inventory.selection()).toBeNull();
  expect(provider.inventory.initial?.(selection)).toBeNull();
  expect(record.enabled).toBe(true);
  expect(transport.reference()).toBe("synthetic-reference");
  release();
  expect((await pending).kind).toBe("unavailable");
  expect((await provider.inventory.read(selection)).kind).toBe("unavailable");
  provider.stop();
});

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
