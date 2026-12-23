import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { keepInventoryFresh, TailnetInventory } from "../computers/tailnetInventory";
import { LocalApprovals } from "../secrets/approvals";
import type { SecretBroker } from "../secrets/brokers";
import type { IntegrationKeys } from "./secrets";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";
import {
  type TailnetClientRecord,
  type TailnetClientRecords,
  TailnetClientStore,
} from "./tailnetClientStore";
import { TailnetLocalSetup } from "./tailnetLocalSetup";
import { TailnetProtectedTransport } from "./tailnetProtectedTransport";
import { createTailnetProvider } from "./tailnetProvider";

afterEach(() => vi.useRealTimers());

const copy = {
  label: "Synthetic client",
  operation: "Synthetic exchange",
  result: "Synthetic result",
  reason: "Synthetic reason",
};

function syntheticStore(): TailnetClientRecords {
  let record: TailnetClientRecord | undefined;
  return {
    read: () => record,
    present: () => record !== undefined,
    write: (value) => {
      record = structuredClone(value);
    },
    remove: () => {
      record = undefined;
    },
  };
}

function syntheticKeys(
  beforeRun?: () => Promise<void>,
  onDelete?: (ref: string) => void,
): IntegrationKeys {
  let broker: SecretBroker | undefined;
  const values = new Map<string, { value: Buffer; owner: string | undefined }>();
  let referenceCount = 0;
  return {
    shown: () => true,
    reference: async () => `synthetic-reserved-${++referenceCount}`,
    keepHidden: async ({ value, ref, consumer }) => {
      const target = ref ?? "synthetic-ref";
      values.set(target, { value: Buffer.from(value), owner: consumer });
      value.fill(0);
      return target;
    },
    programKeys: async () => [],
    forgetHidden: async (ref, owner) => {
      const entry = values.get(ref);
      if (!entry) return true;
      if (entry.owner !== owner) return false;
      values.delete(ref);
      onDelete?.(ref);
      return true;
    },
    forgetProgramKey: async () => false,
    registerBroker: (value) => {
      broker = value;
    },
    use: async ({ input }) => {
      const prepared = await broker?.prepare(input);
      if (!prepared) return { state: "unavailable" };
      const ref = prepared.facts.secrets.client;
      if (!ref) return { state: "unavailable" };
      const entry = values.get(ref);
      if (!entry || entry.owner !== prepared.facts.broker) return { state: "unavailable" };
      await beforeRun?.();
      return { state: "completed", result: await prepared.run({ client: entry.value }) };
    },
  };
}

describe("the approved dedicated Tailscale inventory client", () => {
  it.each(["disable", "configure", "enable"] as const)(
    "SCR-50 revokes active inventory when the first withdrawal write fails during %s",
    async (operation) => {
      const deleted: string[] = [];
      const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
      const base = syntheticStore();
      let failNext = false;
      const store: TailnetClientRecords = {
        ...base,
        write: (record) => {
          if (failNext) {
            failNext = false;
            throw new Error("Synthetic withdrawal write failure");
          }
          base.write(record);
        },
      };
      let sends = 0;
      const transport = new TailnetProtectedTransport(
        keys,
        async (_url, init) => {
          sends++;
          return init.method === "POST"
            ? new Response(
                '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
              )
            : new Response(
                '{"devices":[{"nodeId":"nBcdef1CNTRL","name":"office-laptop","connectedToControl":true,"lastSeen":null,"os":"linux"}]}',
              );
        },
        copy,
      );
      const provider = createTailnetProvider(transport, () => 1000, store);
      expect(
        await provider.configure({
          clientId: "synthetic-client",
          clientSecret: Buffer.from("synthetic-secret"),
          dedicatedReadOnlyClient: true,
        }),
      ).toBe(true);
      const enabled = await provider.enable("T1234CNTRL");
      expect(enabled.kind).toBe("success");
      if (enabled.kind !== "success") throw new Error("Synthetic inventory was not enabled");
      const before = sends;
      const original = store.read();
      failNext = true;
      if (operation === "disable") expect(await provider.disable()).toBe(false);
      else if (operation === "configure") {
        const secret = Buffer.from("synthetic-replacement");
        expect(
          await provider.configure({
            clientId: "replacement",
            clientSecret: secret,
            dedicatedReadOnlyClient: true,
          }),
        ).toBe(false);
        expect(secret.every((byte) => byte === 0)).toBe(true);
      } else expect((await provider.enable("T1234CNTRL")).kind).toBe("unavailable");
      expect(provider.status()).toEqual({ configured: true, enabled: false });
      expect(provider.inventory.selection()).toBeNull();
      expect((await provider.inventory.read(enabled.selection)).kind).toBe("unavailable");
      expect(sends).toBe(before);
      expect(store.read()).toEqual(original);
      expect(deleted).toEqual([]);
      expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
      expect(sends).toBeGreaterThan(before);
      expect(deleted).toEqual([]);
      provider.stop();
    },
  );
  it("SCR-50 checks the confirming document at exchange dispatch but not later authorized refreshes", async () => {
    let local = true;
    let invalidate = true;
    let now = 1000;
    const keys = syntheticKeys(async () => {
      if (invalidate) local = false;
    });
    let sends = 0;
    const transport = new TailnetProtectedTransport(
      keys,
      async (_url, init) => {
        sends++;
        return init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":1,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => now, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect((await provider.enable("T1234CNTRL", () => local)).kind).not.toBe("success");
    expect(sends).toBe(0);
    local = true;
    invalidate = false;
    const enabled = await provider.enable("T1234CNTRL", () => local);
    expect(enabled.kind).toBe("success");
    if (enabled.kind !== "success") throw new Error("Synthetic opt-in failed");
    expect(sends).toBe(2);
    local = false;
    now += 2000;
    expect((await provider.inventory.read(enabled.selection)).kind).toBe("success");
    expect(sends).toBe(4);
  });

  it("SCR-50 keeps the prior client when a valid replacement cannot be saved", async () => {
    const keys = syntheticKeys();
    const keep = keys.keepHidden;
    let failReplacement = false;
    keys.keepHidden = async (input) => (failReplacement ? undefined : keep(input));
    const store = syntheticStore();
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, store);
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const previous = store.read();
    failReplacement = true;
    expect(
      await provider.configure({
        clientId: "replacement-client",
        clientSecret: Buffer.from("replacement-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(false);
    expect(store.read()).toEqual(previous);
    expect(transport.reference()).toBe(previous?.keyRef);
  });

  it("SCR-50 preserves the old client and revoked consent when promotion cannot be saved", async () => {
    const deleted: string[] = [];
    const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
    const store = syntheticStore();
    const write = store.write;
    let failPromotion = false;
    store.write = (record) => {
      if (failPromotion && record.clientId === "replacement-client" && record.stage === "ready")
        throw new Error("Synthetic disk failure");
      write(record);
    };
    let sends = 0;
    const transport = new TailnetProtectedTransport(
      keys,
      async (_url, init) => {
        sends++;
        return init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, store);
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
    const oldRef = store.read()?.keyRef;
    failPromotion = true;
    expect(
      await provider.configure({
        clientId: "replacement-client",
        clientSecret: Buffer.from("replacement-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(false);
    expect(store.read()).toMatchObject({
      clientId: "synthetic-client",
      keyRef: oldRef,
      enabled: false,
    });
    expect(store.read()?.cleanupRef).toBeUndefined();
    expect(deleted).toEqual(["synthetic-reserved-2"]);
    expect(transport.reference()).toBe(oldRef);
    const previousSends = sends;
    expect((await provider.resume()).kind).toBe("unavailable");
    expect(sends).toBe(previousSends);
  });

  it("SCR-50 retains an interrupted replacement cleanup reference until recovery", async () => {
    const deleted: string[] = [];
    const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
    await keys.keepHidden({
      ref: "old-ref",
      label: "synthetic",
      value: Buffer.from("old-secret"),
      consumer: "tailscale-inventory-client",
    });
    await keys.keepHidden({
      ref: "new-ref",
      label: "synthetic",
      value: Buffer.from("new-secret"),
      consumer: "tailscale-inventory-client",
    });
    const folder = scratchDir("tailnet-replacement-restart-");
    const store = new TailnetClientStore(folder);
    store.write({
      version: 1,
      stage: "ready",
      clientId: "synthetic-client",
      keyRef: "old-ref",
      cleanupRef: "new-ref",
      apiTailnetId: null,
      enabled: false,
    });
    const forget = keys.forgetHidden;
    let locked = true;
    keys.forgetHidden = async (ref, owner) => (locked ? false : forget(ref, owner));
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, new TailnetClientStore(folder));
    expect((await provider.resume()).kind).toBe("unavailable");
    expect(store.read()?.cleanupRef).toBe("new-ref");
    expect(deleted).toEqual([]);
    locked = false;
    expect((await provider.resume()).kind).toBe("unavailable");
    expect(store.read()).toMatchObject({ keyRef: "old-ref", enabled: false });
    expect(store.read()?.cleanupRef).toBeUndefined();
    expect(deleted).toEqual(["new-ref"]);
  });

  it("SCR-50 does not restore consent if disabled during interrupted cleanup", async () => {
    const keys = syntheticKeys();
    await keys.keepHidden({
      ref: "old-ref",
      label: "synthetic",
      value: Buffer.from("old-secret"),
      consumer: "tailscale-inventory-client",
    });
    await keys.keepHidden({
      ref: "new-ref",
      label: "synthetic",
      value: Buffer.from("new-secret"),
      consumer: "tailscale-inventory-client",
    });
    const store = syntheticStore();
    store.write({
      version: 1,
      stage: "ready",
      clientId: "synthetic-client",
      keyRef: "old-ref",
      cleanupRef: "new-ref",
      apiTailnetId: "T1234CNTRL",
      enabled: true,
    });
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const forget = keys.forgetHidden;
    keys.forgetHidden = async (ref, owner) => {
      enter();
      await held;
      return forget(ref, owner);
    };
    let sends = 0;
    const provider = createTailnetProvider(
      new TailnetProtectedTransport(
        keys,
        async () => {
          sends++;
          throw new Error("Unexpected request");
        },
        copy,
      ),
      () => 1000,
      store,
    );
    const resuming = provider.resume();
    await entered;
    expect(await provider.disable()).toBe(true);
    release();
    const result = await resuming;
    expect(store.read()).toMatchObject({
      keyRef: "old-ref",
      enabled: false,
      cleanupRef: "new-ref",
    });
    expect(sends).toBe(0);
    expect(result.kind).toBe("unavailable");
  });

  it("SCR-50 keeps a working client when a replacement is malformed", async () => {
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const store = syntheticStore();
    const provider = createTailnetProvider(transport, () => 1000, store);
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const previous = store.read();
    expect(previous?.stage).toBe("ready");
    for (const input of [
      {
        clientId: "",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true as const,
      },
      {
        clientId: " synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true as const,
      },
      {
        clientId: "x".repeat(257),
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true as const,
      },
      {
        clientId: "synthetic-client",
        clientSecret: Buffer.alloc(0),
        dedicatedReadOnlyClient: true as const,
      },
    ]) {
      expect(await provider.configure(input)).toBe(false);
      expect(store.read()).toEqual(previous);
      expect(transport.reference()).toBe(previous?.keyRef);
    }
  });

  it("seals both initial and replacement clients to the inventory broker owner", async () => {
    const keys = syntheticKeys();
    const owners: (string | undefined)[] = [];
    const removals: { ref: string; owner: string }[] = [];
    const requests: RequestInit[] = [];
    const keep = keys.keepHidden;
    const forget = keys.forgetHidden;
    keys.keepHidden = async (input) => {
      owners.push(input.consumer);
      return keep(input);
    };
    keys.forgetHidden = async (ref, owner) => {
      removals.push({ ref, owner });
      return forget(ref, owner);
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async (_url, init) => {
        requests.push(init);
        return new Response('{"access_token":"synthetic-token"}');
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const previous = transport.reference();
    expect(previous).toBe("synthetic-reserved-1");
    expect(
      await provider.configure({
        clientId: "replacement-client",
        clientSecret: Buffer.from("replacement-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const replacement = transport.reference();
    expect(replacement).toBe("synthetic-reserved-2");
    expect(owners).toEqual(["tailscale-inventory-client", "tailscale-inventory-client"]);
    expect(removals).toEqual([{ ref: previous, owner: "tailscale-inventory-client" }]);
    expect(
      (
        await transport.exchange({
          url: "https://api.tailscale.com/api/v2/oauth/token",
          credential: replacement ?? "",
          form: { grant_type: "client_credentials", scope: "devices:core:read" },
          redirect: "error",
        })
      ).status,
    ).toBe(200);
    expect(new URLSearchParams(String(requests[0]?.body)).get("client_secret")).toBe(
      "replacement-secret",
    );
    await provider.remove();
    expect(removals).toEqual([
      { ref: previous, owner: "tailscale-inventory-client" },
      { ref: replacement, owner: "tailscale-inventory-client" },
    ]);
  });

  it("keeps its synthetic secret behind the broker and sends only the narrow exchange", async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (url, init) => {
        requests.push({ url, init });
        return new Response('{"access_token":"synthetic-token"}', { status: 200 });
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const secret = Buffer.from("synthetic-secret");
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: secret,
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect(secret.every((byte) => byte === 0)).toBe(true);
    const ref = transport.reference();
    if (!ref) throw new Error("Missing synthetic reference");
    await transport.exchange({
      url: "https://api.tailscale.com/api/v2/oauth/token",
      credential: ref,
      form: { grant_type: "client_credentials", scope: "devices:core:read" },
      redirect: "error",
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    if (!request) throw new Error("Missing synthetic request");
    expect(request.url).toBe("https://api.tailscale.com/api/v2/oauth/token");
    expect(request.init.redirect).toBe("error");
    expect(request.init.credentials).toBe("omit");
    expect(new URLSearchParams(String(request.init.body)).get("scope")).toBe("devices:core:read");
    expect(new URLSearchParams(String(request.init.body)).get("client_secret")).toBe(
      "synthetic-secret",
    );
    await transport.removeClient();
    expect(transport.reference()).toBeNull();
  });

  it("bootstraps and removes synthetic inventory through the service", async () => {
    const requests: string[] = [];
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (url, init) => {
        requests.push(url);
        return init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const service = new IntegrationsService({
      bindings: [],
      store: new IntegrationSettingsStore(scratchDir("synthetic-tailnet-integration-")),
      tailnetProvider: provider,
    });
    const notices: (string | null)[] = [];
    service.tailnetInventory.subscribe((selection) => notices.push(selection?.namespace ?? null));
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect(requests).toEqual([]);
    expect(service.tailnetInventory.selection()).toBeNull();
    expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
    expect(service.tailnetInventory.selection()?.namespace).toBe("T1234CNTRL");
    expect(requests).toHaveLength(2);
    await expect(
      transport.list({
        url: "https://api.tailscale.com/api/v2/tailnet/other/devices",
        bearer: "synthetic-token",
        redirect: "error",
      }),
    ).rejects.toThrow();
    await expect(
      transport.list({
        url: "https://api.tailscale.com/api/v2/tailnet/T1234CNTRL/devices",
        bearer: "other-token",
        redirect: "error",
      }),
    ).rejects.toThrow();
    await expect(
      transport.list({
        url: "https://example.com/api/v2/tailnet/T1234CNTRL/devices",
        bearer: "synthetic-token",
        redirect: "error",
      }),
    ).rejects.toThrow();
    expect(requests).toHaveLength(2);
    await provider.remove();
    expect(service.tailnetInventory.selection()).toBeNull();
    expect(notices).toContain("T1234CNTRL");
    expect(notices.at(-1)).toBeNull();
  });

  it("SCR-50 revokes an already prepared renewal when another renewal is denied", async () => {
    let release!: () => void;
    let prepared!: () => void;
    const entered = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let uses = 0;
    const keys = syntheticKeys(async () => {
      if (++uses === 2) {
        prepared();
        await held;
      }
    });
    let exchanges = 0;
    let sends = 0;
    const transport = new TailnetProtectedTransport(
      keys,
      async (_url, init) => {
        sends++;
        if (init.method === "GET") return new Response('{"devices":[]}');
        if (++exchanges === 1)
          return new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":1,"scope":"devices:core:read"}',
          );
        return new Response("{}", { status: 401 });
      },
      copy,
    );
    let now = 0;
    const provider = createTailnetProvider(transport, () => now, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
    const selection = provider.inventory.selection();
    if (!selection) throw new Error("Expected a verified selection");
    now = 1001;
    const first = provider.inventory.read(selection);
    await entered;
    await provider.inventory.read(selection);
    expect(provider.inventory.selection()).toBeNull();
    const beforeRelease = sends;
    release();
    await first;
    expect(sends).toBe(beforeRelease);
    expect(sends).toBe(3);
  });

  it("SCR-50 invalidates a queued renewal when a list request is denied", async () => {
    let releaseList!: () => void;
    let releaseRenewal!: () => void;
    let listStarted!: () => void;
    let renewalPrepared!: () => void;
    const listEntered = new Promise<void>((resolve) => {
      listStarted = resolve;
    });
    const renewalEntered = new Promise<void>((resolve) => {
      renewalPrepared = resolve;
    });
    const listHeld = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const renewalHeld = new Promise<void>((resolve) => {
      releaseRenewal = resolve;
    });
    let uses = 0;
    const keys = syntheticKeys(async () => {
      if (++uses === 2) {
        renewalPrepared();
        await renewalHeld;
      }
    });
    let gets = 0;
    let sends = 0;
    const transport = new TailnetProtectedTransport(
      keys,
      async (_url, init) => {
        sends++;
        if (init.method === "POST")
          return new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":1,"scope":"devices:core:read"}',
          );
        if (++gets === 1) return new Response('{"devices":[]}');
        listStarted();
        await listHeld;
        return new Response("{}", { status: 403 });
      },
      copy,
    );
    let now = 0;
    const provider = createTailnetProvider(transport, () => now, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
    const selection = provider.inventory.selection();
    if (!selection) throw new Error("Expected a synthetic selection");
    const list = provider.inventory.read(selection);
    await listEntered;
    now = 1001;
    const renewal = provider.inventory.read(selection);
    await renewalEntered;
    releaseList();
    await list;
    const afterDenial = provider.inventory.selection();
    const beforeRelease = sends;
    releaseRenewal();
    await renewal;
    expect(afterDenial).toBeNull();
    expect(sends).toBe(beforeRelease);
    expect(sends).toBe(3);
  });

  it.each(["exchange-send", "exchange-body", "list-send", "list-body"] as const)(
    "SCR-50 bounds a stalled %s and permits a later retry and removal",
    async (stall) => {
      vi.useFakeTimers();
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reached = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
      let signal: AbortSignal | null | undefined;
      let stallEnabled = true;
      const token =
        '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}';
      const devices = '{"devices":[]}';
      const transport = new TailnetProtectedTransport(
        syntheticKeys(),
        async (_url, init) => {
          const exchange = init.method === "POST";
          const body = exchange ? token : devices;
          const matching = stallEnabled && stall.startsWith(exchange ? "exchange-" : "list-");
          if (!matching) return new Response(body);
          signal = init.signal;
          if (stall.endsWith("send")) {
            entered();
            await held;
            return new Response(body);
          }
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
                entered();
              },
            }),
          );
        },
        copy,
      );
      const provider = createTailnetProvider(transport, () => 0, syntheticStore());
      try {
        expect(
          await provider.configure({
            clientId: "synthetic-client",
            clientSecret: Buffer.from("synthetic-secret"),
            dedicatedReadOnlyClient: true,
          }),
        ).toBe(true);
        let settled = false;
        const pending = provider.enable("T1234CNTRL").then((value) => {
          settled = true;
          return value;
        });
        await reached;
        await vi.advanceTimersByTimeAsync(10_000);
        const completedByDeadline = settled;
        const abortedByDeadline = signal?.aborted;
        stallEnabled = false;
        release();
        if (stream) {
          stream.enqueue(new TextEncoder().encode(stall.startsWith("exchange") ? token : devices));
          stream.close();
        }
        const result = await pending;
        expect(completedByDeadline).toBe(true);
        expect(abortedByDeadline).toBe(true);
        expect(result.kind).not.toBe("success");
        expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
        expect(await provider.remove()).toBe(true);
      } finally {
        release();
        vi.useRealTimers();
      }
    },
  );

  it("SCR-50 removal cancels a stalled list without waiting for its sender", async () => {
    vi.useFakeTimers();
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let signal: AbortSignal | null | undefined;
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (_url, init) => {
        if (init.method === "POST")
          return new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
          );
        signal = init.signal;
        entered();
        await held;
        return new Response('{"devices":[]}');
      },
      copy,
    );
    const store = syntheticStore();
    const provider = createTailnetProvider(transport, () => 0, store);
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const pending = provider.enable("T1234CNTRL");
    await reached;
    let removed = false;
    const removing = provider.remove().then((result) => {
      removed = result;
      return result;
    });
    const cancelled = signal?.aborted;
    await vi.advanceTimersByTimeAsync(0);
    const beforeRelease = removed;
    release();
    const result = await removing;
    const enableResult = await pending;
    vi.useRealTimers();
    expect(cancelled).toBe(true);
    expect(enableResult.kind).not.toBe("success");
    expect(beforeRelease).toBe(true);
    expect(result).toBe(true);
    expect(store.read()).toBeUndefined();
  });

  it("refuses a prepared exchange while removal is still forgetting the client", async () => {
    let releaseRun!: () => void;
    let prepared!: () => void;
    let releaseForget!: () => void;
    const atDispatch = new Promise<void>((resolve) => {
      prepared = resolve;
    });
    const waitRun = new Promise<void>((resolve) => {
      releaseRun = resolve;
    });
    const waitForget = new Promise<void>((resolve) => {
      releaseForget = resolve;
    });
    const keys = syntheticKeys(async () => {
      prepared();
      await waitRun;
    });
    const forget = keys.forgetHidden;
    keys.forgetHidden = async (ref, owner) => {
      await waitForget;
      return forget(ref, owner);
    };
    let sends = 0;
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        sends++;
        return new Response("{}");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const exchange = transport.exchange({
      url: "https://api.tailscale.com/api/v2/oauth/token",
      credential: transport.reference() ?? "",
      form: { grant_type: "client_credentials", scope: "devices:core:read" },
      redirect: "error",
    });
    const failure = expect(exchange).rejects.toThrow();
    await atDispatch;
    const removing = transport.removeClient();
    releaseRun();
    await failure;
    expect(sends).toBe(0);
    releaseForget();
    expect(await removing).toBe(true);
  });

  it("rejects a dispatched stale token after the same namespace is selected again", async () => {
    let release!: () => void;
    let signal!: () => void;
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    let exchanges = 0;
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (_url, init) => {
        if (init.method === "GET") return new Response('{"devices":[]}');
        if (++exchanges === 1) {
          signal();
          await wait;
        }
        return new Response(
          '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
        );
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    transport.selectNamespace("T1234CNTRL");
    const input = {
      url: "https://api.tailscale.com/api/v2/oauth/token",
      credential: transport.reference() ?? "",
      form: { grant_type: "client_credentials" as const, scope: "devices:core:read" as const },
      redirect: "error" as const,
    };
    const old = transport.exchange(input);
    const failure = expect(old).rejects.toThrow();
    await entered;
    transport.clearNamespace();
    transport.selectNamespace("T1234CNTRL");
    expect((await transport.exchange(input)).status).toBe(200);
    release();
    await failure;
    expect(
      (
        await transport.list({
          url: "https://api.tailscale.com/api/v2/tailnet/T1234CNTRL/devices",
          bearer: "synthetic-token",
          redirect: "error",
        })
      ).status,
    ).toBe(200);
    await transport.removeClient();
  });

  it("SCR-50 publishes the verified first inventory only after saving consent, without listing twice", async () => {
    let now = 1000;
    let lists = 0;
    let rejectEnabledWrite = false;
    const store = syntheticStore();
    const write = store.write;
    store.write = (record) => {
      if (rejectEnabledWrite && record.enabled) throw new Error("Synthetic save failure");
      write(record);
    };
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (_url, init) => {
        if (init.method === "POST")
          return new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
          );
        lists++;
        return new Response(
          '{"devices":[{"nodeId":"synthetic-node","name":"Synthetic device","connectedToControl":true}]}',
        );
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => now, store);
    const inventory = new TailnetInventory(
      provider.inventory,
      () => now,
      () => now,
    );
    const selectedWhileSaved: boolean[] = [];
    const stopSelection = provider.inventory.subscribe((selection) => {
      if (selection) selectedWhileSaved.push(store.read()?.enabled === true);
    });
    const stopFresh = keepInventoryFresh(inventory, provider.inventory, () => () => {});
    try {
      expect(
        await provider.configure({
          clientId: "synthetic-client",
          clientSecret: Buffer.from("synthetic-secret"),
          dedicatedReadOnlyClient: true,
        }),
      ).toBe(true);
      rejectEnabledWrite = true;
      expect((await provider.enable("T1234CNTRL")).kind).toBe("unavailable");
      expect(inventory.state()).toEqual({ status: "unavailable" });
      expect(selectedWhileSaved).toEqual([]);
      expect(lists).toBe(1);
      rejectEnabledWrite = false;
      expect((await provider.enable("T1234CNTRL")).kind).toBe("success");
      await Promise.resolve();
      expect(selectedWhileSaved).toEqual([true]);
      expect(lists).toBe(2);
      expect(inventory.state()).toEqual({
        status: "current",
        namespace: "T1234CNTRL",
        total: 1,
        online: 1,
        unknown: 0,
        lastSuccess: 1000,
      });
      expect(inventory.devices()).toMatchObject([
        { nodeId: "synthetic-node", name: "Synthetic device" },
      ]);
      await inventory.refresh();
      expect(lists).toBe(2);
      now += 300_000;
      await inventory.refresh();
      expect(lists).toBe(3);
    } finally {
      stopFresh();
      stopSelection();
      inventory.dispose();
      await provider.remove();
    }
  });

  it("requires a local confirmation separately for client setup and inventory opt-in", async () => {
    let requests = 0;
    let local = false;
    const window = {};
    let confirmed = true;
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (_url, init) => {
        requests++;
        return init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const approvals = new LocalApprovals(
      { available: async () => true, confirm: async () => confirmed },
      () => 1000,
    );
    const setup = new TailnetLocalSetup(
      provider,
      approvals,
      () => (local ? window : null),
      { configure: "setup", enable: "enable", disable: "disable", remove: "remove" },
      () => 1000,
    );
    const denied = Buffer.from("synthetic-secret");
    expect(
      await setup.configure({
        clientId: "synthetic-client",
        clientSecret: denied,
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(false);
    expect(denied.every((byte) => byte === 0)).toBe(true);
    local = true;
    expect(
      await setup.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    expect(requests).toBe(0);
    confirmed = false;
    expect(await setup.enable("T1234CNTRL")).toBe(false);
    expect(requests).toBe(0);
    confirmed = true;
    expect(await setup.enable("T1234CNTRL")).toBe(true);
    expect(requests).toBe(2);
    expect(await setup.disable()).toBe(true);
    expect(provider.inventory.selection()).toBeNull();
    await setup.remove();
  });

  it("rejects local confirmation when the window context changes while it is pending", async () => {
    let local = true;
    const window = {};
    let finish!: (value: boolean) => void;
    let signal!: () => void;
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const approvals = new LocalApprovals(
      {
        available: async () => true,
        confirm: async () =>
          new Promise((resolve) => {
            finish = resolve;
            signal();
          }),
      },
      () => 1000,
    );
    const setup = new TailnetLocalSetup(
      provider,
      approvals,
      () => (local ? window : null),
      { configure: "setup", enable: "enable", disable: "disable", remove: "remove" },
      () => 1000,
    );
    const secret = Buffer.from("synthetic-secret");
    const pending = setup.configure({
      clientId: "synthetic-client",
      clientSecret: secret,
      dedicatedReadOnlyClient: true,
    });
    await entered;
    local = false;
    finish(true);
    expect(await pending).toBe(false);
    expect(secret.every((byte) => byte === 0)).toBe(true);
    expect(transport.reference()).toBeNull();
  });

  it("SCR-50 requires fresh inventory opt-in after restart until a protected grant exists", async () => {
    const folder = scratchDir("synthetic-tailnet-provider-");
    try {
      const deleted: string[] = [];
      const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
      let sends = 0;
      const send = async (_url: string, init: RequestInit) => {
        sends++;
        return init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
      };
      const store = new TailnetClientStore(folder);
      const first = createTailnetProvider(
        new TailnetProtectedTransport(keys, send, copy),
        () => 1000,
        store,
      );
      expect(
        await first.configure({
          clientId: "synthetic-client",
          clientSecret: Buffer.from("synthetic-secret"),
          dedicatedReadOnlyClient: true,
        }),
      ).toBe(true);
      expect((await first.enable("T1234CNTRL")).kind).toBe("success");
      const record = store.read();
      if (!record) throw new Error("Missing synthetic record");
      expect(readFileSync(join(folder, "tailnet-inventory.json"), "utf8")).not.toContain(
        "synthetic-secret",
      );
      const next = createTailnetProvider(
        new TailnetProtectedTransport(keys, send, copy),
        () => 1000,
        new TailnetClientStore(folder),
      );
      const beforeResume = sends;
      expect((await next.resume()).kind).toBe("unavailable");
      expect(sends).toBe(beforeResume);
      expect(next.inventory.selection()).toBeNull();
      expect((await next.enable("T1234CNTRL")).kind).toBe("success");
      expect(next.inventory.selection()?.namespace).toBe("T1234CNTRL");
      expect(await next.remove()).toBe(true);
      expect(deleted).toEqual([record.keyRef]);
      expect(store.read()).toBeUndefined();
      expect(next.inventory.selection()).toBeNull();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("cleans an interrupted owned setup but preserves a foreign synthetic entry", async () => {
    const folder = scratchDir("synthetic-tailnet-pending-");
    try {
      const deleted: string[] = [];
      const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
      const store = new TailnetClientStore(folder);
      const transport = new TailnetProtectedTransport(
        keys,
        async () => {
          throw new Error("Unexpected request");
        },
        copy,
      );
      const provider = createTailnetProvider(transport, () => 1000, store);
      await keys.keepHidden({
        ref: "owned-ref",
        label: "synthetic",
        value: Buffer.from("synthetic-secret"),
        consumer: "tailscale-inventory-client",
      });
      store.write({
        version: 1,
        stage: "pending",
        clientId: "synthetic-client",
        keyRef: "owned-ref",
        apiTailnetId: null,
        enabled: false,
      });
      expect((await provider.resume()).kind).toBe("unavailable");
      expect(deleted).toEqual(["owned-ref"]);
      expect(store.read()).toBeUndefined();
      await keys.keepHidden({
        ref: "foreign-ref",
        label: "synthetic",
        value: Buffer.from("synthetic-secret"),
        consumer: "google-sign-in",
      });
      store.write({
        version: 1,
        stage: "pending",
        clientId: "synthetic-client",
        keyRef: "foreign-ref",
        apiTailnetId: null,
        enabled: false,
      });
      expect((await provider.resume()).kind).toBe("unavailable");
      expect(deleted).toEqual(["owned-ref"]);
      expect(store.read()?.keyRef).toBe("foreign-ref");
      store.write({
        version: 1,
        stage: "ready",
        clientId: "synthetic-client",
        keyRef: "foreign-ref",
        apiTailnetId: "T1234CNTRL",
        enabled: true,
      });
      expect((await provider.resume()).kind).not.toBe("success");
      expect(provider.inventory.selection()).toBeNull();
      expect(deleted).toEqual(["owned-ref"]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("rejects an invalid API namespace without making a request", async () => {
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const secret = Buffer.from("synthetic-secret");
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: secret,
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const result = await provider.enable("\ud800");
    expect(result.kind).toBe("unavailable");
    expect(secret.every((byte) => byte === 0)).toBe(true);
    expect(provider.inventory.selection()).toBeNull();
  });

  it("retains the previous client when its replacement is invalid", async () => {
    const keys = syntheticKeys();
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    expect(
      await provider.configure({
        clientId: "synthetic-client",
        clientSecret: Buffer.from("synthetic-secret"),
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(true);
    const previous = transport.reference();
    const replacement = Buffer.from("replacement-secret");
    expect(
      await provider.configure({
        clientId: "",
        clientSecret: replacement,
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(false);
    expect(transport.reference()).toBe(previous);
    expect(replacement.every((byte) => byte === 0)).toBe(true);
    if (!previous) throw new Error("The synthetic client was not saved");
    keys.reference = async () => previous;
    const reused = Buffer.from("replacement-secret");
    expect(
      await provider.configure({
        clientId: "replacement-client",
        clientSecret: reused,
        dedicatedReadOnlyClient: true,
      }),
    ).toBe(false);
    expect(transport.reference()).toBe(previous);
    expect(reused.every((byte) => byte === 0)).toBe(true);
  });

  it("does not retain a client when inventory is disabled during client setup", async () => {
    const deleted: string[] = [];
    const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
    const keep = keys.keepHidden;
    let finish!: () => void;
    let signal!: () => void;
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    keys.keepHidden = async (input) => {
      const reference = await keep(input);
      signal();
      await held;
      return reference;
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const pending = provider.configure({
      clientId: "synthetic-client",
      clientSecret: Buffer.from("synthetic-secret"),
      dedicatedReadOnlyClient: true,
    });
    await entered;
    await provider.disable();
    finish();
    expect(await pending).toBe(false);
    expect(transport.reference()).toBeNull();
    expect(deleted).toEqual(["synthetic-reserved-1"]);
  });

  it("cleans up a stored candidate when removal interrupts setup", async () => {
    const deleted: string[] = [];
    const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
    const keep = keys.keepHidden;
    let finish!: () => void;
    let reached!: () => void;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    keys.keepHidden = async (input) => {
      const ref = await keep(input);
      reached();
      await held;
      return ref;
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000, syntheticStore());
    const pending = provider.configure({
      clientId: "synthetic-client",
      clientSecret: Buffer.from("synthetic-secret"),
      dedicatedReadOnlyClient: true,
    });
    await entered;
    const removing = provider.remove();
    finish();
    expect(await pending).toBe(false);
    expect(await removing).toBe(true);
    expect(transport.reference()).toBeNull();
    expect(deleted).toEqual(["synthetic-reserved-1"]);
  });
});
