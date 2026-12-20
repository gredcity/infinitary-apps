import { describe, expect, it } from "vitest";
import { TailnetAuthorization, type TailnetSyntheticTransport } from "./tailnetAuthorization";

const response = (body: unknown) => ({
  status: 200,
  redirected: false,
  body: JSON.stringify(body),
});
const token = { access_token: "synthetic-token", token_type: "Bearer", expires_in: 60 };

describe("the approved Tailscale inventory authorization", () => {
  it("bootstraps the explicit API namespace with the correlated scoped token", async () => {
    const calls: unknown[] = [];
    const transport: TailnetSyntheticTransport = {
      exchange: async (input) => {
        calls.push(input);
        return response({ ...token, scope: "devices:core:read" });
      },
      list: async (input) => {
        calls.push(input);
        return response({ devices: [] });
      },
    };
    const owner = new TailnetAuthorization(transport, () => 1000);
    const current = () => true;
    const result = await owner.optIn("T1234CNTRL", "synthetic-reference", current);
    expect(result.kind).toBe("success");
    expect(owner.inventory.selection()?.namespace).toBe("T1234CNTRL");
    expect(calls).toEqual([
      {
        url: "https://api.tailscale.com/api/v2/oauth/token",
        credential: "synthetic-reference",
        form: { grant_type: "client_credentials", scope: "devices:core:read" },
        redirect: "error",
        current,
      },
      {
        url: "https://api.tailscale.com/api/v2/tailnet/T1234CNTRL/devices",
        bearer: "synthetic-token",
        redirect: "error",
      },
    ]);
    if (result.kind === "success") expect(result.devices).toEqual([]);
  });

  it("accepts an omitted scope only on the owned exchange and rejects broader or malformed grants", async () => {
    for (const scope of [
      "devices:core",
      "devices",
      "all",
      "devices:core:read dns:read",
      "",
      null,
      ["devices:core:read"],
    ]) {
      let lists = 0;
      const owner = new TailnetAuthorization(
        {
          exchange: async () => response({ ...token, scope }),
          list: async () => {
            lists++;
            return response({ devices: [] });
          },
        },
        () => 1000,
      );
      expect((await owner.optIn("T1234CNTRL", "synthetic-reference")).kind).toBe("unavailable");
      expect(lists).toBe(0);
      expect(owner.inventory.selection()).toBeNull();
    }
    const owner = new TailnetAuthorization(
      { exchange: async () => response(token), list: async () => response({ devices: [] }) },
      () => 1000,
    );
    expect((await owner.optIn("T1234CNTRL", "synthetic-reference")).kind).toBe("success");
  });

  it("rejects ambiguous token responses and unsafe namespace shorthand", async () => {
    let lists = 0;
    const invalid = [
      {
        status: 200,
        redirected: false,
        body: '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read","scope":"all"}',
      },
      response({ ...token, scope: "devices:core:read", expires_in: 0 }),
      response({ ...token, scope: "DEVICES:CORE:READ" }),
      { status: 200, redirected: true, body: JSON.stringify(token) },
    ];
    for (const result of invalid) {
      const owner = new TailnetAuthorization(
        {
          exchange: async () => result,
          list: async () => {
            lists++;
            return response({ devices: [] });
          },
        },
        () => 1000,
      );
      expect((await owner.optIn("T1234CNTRL", "synthetic-reference")).kind).toBe("unavailable");
    }
    expect(lists).toBe(0);
  });

  it("revokes a verified selection when renewal has a broader scope", async () => {
    let now = 1000;
    let exchanges = 0;
    const owner = new TailnetAuthorization(
      {
        exchange: async () =>
          response({ ...token, scope: exchanges++ === 0 ? "devices:core:read" : "devices:core" }),
        list: async () => response({ devices: [] }),
      },
      () => now,
    );
    const first = await owner.optIn("T1234CNTRL", "synthetic-reference");
    expect(first.kind).toBe("success");
    if (first.kind !== "success") throw new Error("Missing synthetic selection");
    now += 61_000;
    expect((await owner.inventory.read(first.selection)).kind).toBe("unavailable");
    expect(owner.inventory.selection()).toBeNull();
  });

  it("keeps the selected namespace after a transient renewal error and revokes on denial", async () => {
    let now = 1000;
    let status = 200;
    const owner = new TailnetAuthorization(
      {
        exchange: async () =>
          status === 200 ? response(token) : { status, redirected: false, body: "{}" },
        list: async () => response({ devices: [] }),
      },
      () => now,
    );
    const first = await owner.optIn("T1234CNTRL", "synthetic-reference");
    if (first.kind !== "success") throw new Error("Missing synthetic selection");
    now += 61_000;
    status = 503;
    expect(await owner.inventory.read(first.selection)).toEqual({
      kind: "error",
      reason: "read-failed",
    });
    expect(owner.inventory.selection()).toEqual(first.selection);
    status = 403;
    expect((await owner.inventory.read(first.selection)).kind).toBe("unavailable");
    expect(owner.inventory.selection()).toBeNull();
  });

  it("rejects stale, redirected or malformed first reads and the default shorthand", async () => {
    let finish!: (value: ReturnType<typeof response>) => void;
    const owner = new TailnetAuthorization(
      {
        exchange: async () => response(token),
        list: async () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      },
      () => 1000,
    );
    expect((await owner.optIn("-", "synthetic-reference")).kind).toBe("unavailable");
    const pending = owner.optIn("T1234CNTRL", "synthetic-reference");
    await Promise.resolve();
    owner.revoke();
    finish(response({ devices: [] }));
    expect((await pending).kind).toBe("unavailable");
    expect(owner.inventory.selection()).toBeNull();
    for (const [result, expected] of [
      [{ status: 200, redirected: true, body: '{"devices":[]}' }, "unavailable"],
      [response({ devices: null }), "error"],
      [{ status: 403, redirected: false, body: '{"devices":[]}' }, "unavailable"],
    ] as const) {
      const other = new TailnetAuthorization(
        { exchange: async () => response(token), list: async () => result },
        () => 1000,
      );
      expect((await other.optIn("T1234CNTRL", "synthetic-reference")).kind).toBe(expected);
      expect(other.inventory.selection()).toBeNull();
    }
  });
});
