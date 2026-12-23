import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { disposableCustody } from "../../tests/helpers/disposableCustody";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import type { IntegrationKeys } from "./integrations/secrets";
import { TailnetClientStore } from "./integrations/tailnetClientStore";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

const googleKeys = vi.hoisted(() => ({ current: undefined as IntegrationKeys | undefined }));
vi.mock("./integrations/providers/google/googleIntegration", async (original) => {
  const real = await original<typeof import("./integrations/providers/google/googleIntegration")>();
  return {
    ...real,
    googleIntegration: (options: Parameters<typeof real.googleIntegration>[0]) => {
      googleKeys.current = options.keys;
      return real.googleIntegration(options);
    },
  };
});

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

async function closeCore(core: Awaited<ReturnType<typeof startCore>>) {
  const failures: unknown[] = [];
  for (const close of [
    () => core.dispose(),
    () => core.services.workspace.poolSettled(),
    () => core.services.workspace.deletionsSettled(),
  ]) {
    try {
      await close();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Core cleanup failed");
}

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
  let testFailure: unknown;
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
    expect(googleKeys.current).toBeDefined();
    expect(await googleKeys.current?.reference("Google sign-in", ["google-sign-in"])).toBe(
      "google-sign-in-2",
    );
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
    const closing = core;
    core = undefined;
    await closeCore(closing);
    custody.state = "locked";
    core = await startCore(capabilities);
    const provider = core.services.tailnet;
    await waitFor(() => vi.mocked(provider.retryCleanup).mock.calls.length > 0, 1_000);
    expect(provider.resume).toHaveBeenCalledOnce();
    await Promise.all(vi.mocked(provider.retryCleanup).mock.results.map((result) => result.value));
    expect(store.read()?.stage).toBe("pending");
    const startupCalls = vi.mocked(provider.retryCleanup).mock.calls.length;
    await core.dispatch("inf:secrets:action", [{ kind: "unlock" }]);
    await vi.waitFor(
      () =>
        expect(vi.mocked(provider.retryCleanup).mock.calls.length).toBeGreaterThan(startupCalls),
      { timeout: 1_000 },
    );
    await Promise.all(
      vi
        .mocked(provider.retryCleanup)
        .mock.results.slice(startupCalls)
        .map((result) => result.value),
    );
    expect(store.present()).toBe(false);
    expect(custody.state).toBe("open");
    expect(await core.services.secrets.signInStatus([ref], "tailscale-inventory-client")).toBe(
      "needs-setup",
    );
  } catch (error) {
    testFailure = error;
  }
  {
    const failures: unknown[] = testFailure === undefined ? [] : [testFailure];
    const closing = core;
    core = undefined;
    for (const cleanup of [
      () => closing && closeCore(closing),
      () => catalogRefreshesSettled(),
      () => rmSync(root, { recursive: true, force: true }),
    ]) {
      try {
        await cleanup();
      } catch (error) {
        failures.push(error);
      }
    }
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    vi.restoreAllMocks();
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Test and fixture cleanup failed");
  }
}, 10_000);
