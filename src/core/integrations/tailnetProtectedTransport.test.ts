import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
  it("seals both initial and replacement clients to the inventory broker owner", async () => {
    const keys = syntheticKeys();
    const owners: (string | undefined)[] = [];
    const removals: string[] = [];
    const keep = keys.keepHidden;
    const forget = keys.forgetHidden;
    keys.keepHidden = async (input) => {
      owners.push(input.consumer);
      return keep(input);
    };
    keys.forgetHidden = async (ref, owner) => {
      removals.push(owner);
      return forget(ref, owner);
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    expect(
      await transport.setDedicatedClient({
        id: "synthetic-client",
        secret: Buffer.from("synthetic-secret"),
        readOnlyClient: true,
      }),
    ).toBe(true);
    expect(
      await transport.setDedicatedClient({
        id: "replacement-client",
        secret: Buffer.from("replacement-secret"),
        readOnlyClient: true,
      }),
    ).toBe(true);
    expect(owners).toEqual(["tailscale-inventory-client", "tailscale-inventory-client"]);
    await transport.removeClient();
    expect(removals).toEqual(["tailscale-inventory-client", "tailscale-inventory-client"]);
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
    const secret = Buffer.from("synthetic-secret");
    expect(
      await transport.setDedicatedClient({ id: "synthetic-client", secret, readOnlyClient: true }),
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
      store: new IntegrationSettingsStore(join(tmpdir(), "synthetic-tailnet-integration")),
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
    expect(requests).toHaveLength(2);
    await provider.remove();
    expect(service.tailnetInventory.selection()).toBeNull();
    expect(notices).toContain("T1234CNTRL");
    expect(notices.at(-1)).toBeNull();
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
    expect(
      await transport.setDedicatedClient({
        id: "synthetic-client",
        secret: Buffer.from("synthetic-secret"),
        readOnlyClient: true,
      }),
    ).toBe(true);
    const exchange = transport.exchange({
      url: "https://api.tailscale.com/api/v2/oauth/token",
      credential: "synthetic-ref",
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
    expect(
      await transport.setDedicatedClient({
        id: "synthetic-client",
        secret: Buffer.from("synthetic-secret"),
        readOnlyClient: true,
      }),
    ).toBe(true);
    transport.selectNamespace("T1234CNTRL");
    const input = {
      url: "https://api.tailscale.com/api/v2/oauth/token",
      credential: "synthetic-ref",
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

  it("requires a local confirmation separately for client setup and inventory opt-in", async () => {
    let requests = 0;
    let local = false;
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
      () => local,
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
      () => local,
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

  it("restores a verified selection and deletes the owned synthetic client after restart", async () => {
    const folder = mkdtempSync(join(tmpdir(), "synthetic-tailnet-provider-"));
    try {
      const deleted: string[] = [];
      const keys = syntheticKeys(undefined, (ref) => deleted.push(ref));
      const send = async (_url: string, init: RequestInit) =>
        init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}');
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
      expect((await next.resume()).kind).toBe("success");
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
    const folder = mkdtempSync(join(tmpdir(), "synthetic-tailnet-pending-"));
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

  it("forgets the previous client when its replacement is invalid", async () => {
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    expect(
      await transport.setDedicatedClient({
        id: "synthetic-client",
        secret: Buffer.from("synthetic-secret"),
        readOnlyClient: true,
      }),
    ).toBe(true);
    const replacement = Buffer.from("replacement-secret");
    expect(
      await transport.setDedicatedClient({ id: "", secret: replacement, readOnlyClient: true }),
    ).toBe(false);
    expect(transport.reference()).toBeNull();
    expect(replacement.every((byte) => byte === 0)).toBe(true);
  });

  it("does not retain a client when inventory is disabled during client setup", async () => {
    const keys = syntheticKeys();
    let finish!: (ref: string | undefined) => void;
    let signal!: () => void;
    const entered = new Promise<void>((resolve) => {
      signal = resolve;
    });
    keys.keepHidden = async ({ value }) => {
      value.fill(0);
      return new Promise((resolve) => {
        finish = resolve;
        signal();
      });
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
    finish("synthetic-ref");
    expect(await pending).toBe(false);
    expect(transport.reference()).toBeNull();
  });

  it("refuses a different destination and stops queued setup after removal", async () => {
    const keys = syntheticKeys();
    let finish!: (ref: string | undefined) => void;
    keys.keepHidden = async ({ value }) => {
      value.fill(0);
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const transport = new TailnetProtectedTransport(
      keys,
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const pending = transport.setDedicatedClient({
      id: "synthetic-client",
      secret: Buffer.from("synthetic-secret"),
      readOnlyClient: true,
    });
    await transport.removeClient();
    finish("synthetic-ref");
    expect(await pending).toBe(false);
    expect(transport.reference()).toBeNull();
    await expect(
      transport.list({
        url: "https://example.com/api/v2/tailnet/T1234CNTRL/devices",
        bearer: "synthetic-token",
        redirect: "error",
      }),
    ).rejects.toThrow();
  });
});
