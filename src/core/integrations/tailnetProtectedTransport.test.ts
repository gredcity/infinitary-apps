import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SecretBroker } from "../secrets/brokers";
import type { IntegrationKeys } from "./secrets";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";
import { TailnetProtectedTransport } from "./tailnetProtectedTransport";
import { createTailnetProvider } from "./tailnetProvider";

const copy = {
  label: "Synthetic client",
  operation: "Synthetic exchange",
  result: "Synthetic result",
  reason: "Synthetic reason",
};

function syntheticKeys(): IntegrationKeys {
  let broker: SecretBroker | undefined;
  const values = new Map<string, Buffer>();
  return {
    shown: () => true,
    reference: async () => undefined,
    keepHidden: async ({ value }) => {
      values.set("synthetic-ref", Buffer.from(value));
      value.fill(0);
      return "synthetic-ref";
    },
    programKeys: async () => [],
    forgetHidden: async (ref) => values.delete(ref),
    registerBroker: (value) => {
      broker = value;
    },
    use: async ({ input }) => {
      const prepared = await broker?.prepare(input);
      if (!prepared) return { state: "unavailable" };
      const ref = prepared.facts.secrets.client;
      if (!ref) return { state: "unavailable" };
      const value = values.get(ref);
      if (!value) return { state: "unavailable" };
      return { state: "completed", result: await prepared.run({ client: value }) };
    },
  };
}

describe("the approved dedicated Tailscale inventory client", () => {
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
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async (_url, init) =>
        init.method === "POST"
          ? new Response(
              '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
            )
          : new Response('{"devices":[]}'),
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000);
    const service = new IntegrationsService({
      bindings: [],
      store: new IntegrationSettingsStore(join(tmpdir(), "synthetic-tailnet-integration")),
      tailnetProvider: provider,
    });
    const notices: (string | null)[] = [];
    service.tailnetInventory.subscribe((selection) => notices.push(selection?.namespace ?? null));
    expect(
      (
        await service.tailnetSetup.setup({
          apiTailnetId: "T1234CNTRL",
          clientId: "synthetic-client",
          clientSecret: Buffer.from("synthetic-secret"),
          dedicatedReadOnlyClient: true,
        })
      ).kind,
    ).toBe("success");
    expect(service.tailnetInventory.selection()?.namespace).toBe("T1234CNTRL");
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
    await service.tailnetSetup.remove();
    expect(service.tailnetInventory.selection()).toBeNull();
    expect(notices).toEqual([null, null, "T1234CNTRL", null]);
  });

  it("rejects an invalid API namespace before retaining its synthetic secret", async () => {
    const transport = new TailnetProtectedTransport(
      syntheticKeys(),
      async () => {
        throw new Error("Unexpected request");
      },
      copy,
    );
    const provider = createTailnetProvider(transport, () => 1000);
    const secret = Buffer.from("synthetic-secret");
    const result = await provider.setup({
      apiTailnetId: "\ud800",
      clientId: "synthetic-client",
      clientSecret: secret,
      dedicatedReadOnlyClient: true,
    });
    expect(result.kind).toBe("unavailable");
    expect(secret.every((byte) => byte === 0)).toBe(true);
    expect(transport.reference()).toBeNull();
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
