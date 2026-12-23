import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { disposableCustody } from "../../tests/helpers/disposableCustody";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { TailnetClientStore } from "./integrations/tailnetClientStore";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
vi.mock("./integrations/tailnetProvider", async (importOriginal) => {
  const real = await importOriginal<typeof import("./integrations/tailnetProvider")>();
  return {
    ...real,
    createTailnetProvider: (...args: Parameters<typeof real.createTailnetProvider>) => {
      const provider = real.createTailnetProvider(...args);
      vi.spyOn(provider, "resume");
      vi.spyOn(provider, "retryCleanup");
      return provider;
    },
  };
});

it("SCR-50 retries pending inventory cleanup at core startup and after Secrets unlock", async () => {
  const root = scratchDir("infinitary-tailnet-cleanup-startup-");
  const names = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
    "INFINITARY_CONNECTION_LOOPBACK_PORT",
    "NoDefaultCurrentDirectoryInExePath",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  const custody = disposableCustody();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    process.env.PI_OFFLINE = "1";
    process.env.INFINITARY_MEMORY_PRESSURE = "normal";
    process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(await claimedPort());
    quotaFixture("infinitary-tailnet-cleanup-quota-");
    const { host } = fakeHost(root);
    const capabilities = {
      ...host,
      secrets: {
        custody,
        unlock: async () => {
          custody.state = "open";
          return true;
        },
      },
    };
    core = await startCore(capabilities);
    const first = core;
    await waitFor(
      () => vi.mocked(first.services.tailnet.retryCleanup).mock.calls.length > 0,
      5_000,
    );
    const ref = await core.services.secrets.keepHidden({
      label: "Synthetic inventory",
      consumer: "tailscale-inventory-client",
      value: Buffer.from("synthetic-client-key"),
    });
    if (!ref) throw new Error("The synthetic client was not stored");
    const store = new TailnetClientStore(core.paths.integrationsDir);
    store.write({
      version: 1,
      stage: "pending",
      clientId: "synthetic-client",
      keyRef: ref,
      apiTailnetId: null,
      enabled: false,
    });
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    core = undefined;
    custody.state = "locked";
    core = await startCore(capabilities);
    const provider = core.services.tailnet;
    await waitFor(() => vi.mocked(provider.retryCleanup).mock.calls.length > 0, 5_000);
    expect(provider.resume).toHaveBeenCalledOnce();
    expect(store.read()?.stage).toBe("pending");
    const startupCalls = vi.mocked(provider.retryCleanup).mock.calls.length;
    await core.dispatch("inf:secrets:action", [{ kind: "unlock" }]);
    await waitFor(() => vi.mocked(provider.retryCleanup).mock.calls.length > startupCalls, 5_000);
    await waitFor(() => !store.present(), 5_000);
    expect(custody.state).toBe("open");
    expect(await core.services.secrets.signInStatus([ref], "tailscale-inventory-client")).toBe(
      "needs-setup",
    );
  } finally {
    if (core) {
      await core.dispose();
      await core.services.workspace.poolSettled();
      await core.services.workspace.deletionsSettled();
    }
    await catalogRefreshesSettled();
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  }
});
