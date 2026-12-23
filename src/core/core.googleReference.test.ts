import { rmSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { disposableCustody } from "../../tests/helpers/disposableCustody";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import type { IntegrationKeys } from "./integrations/secrets";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

const captured = vi.hoisted(() => ({ keys: undefined as IntegrationKeys | undefined }));
vi.mock("./utilityQos", async (original) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(original),
);
vi.mock("./integrations/providers/google/googleIntegration", async (original) => {
  const real = await original<typeof import("./integrations/providers/google/googleIntegration")>();
  return {
    ...real,
    googleIntegration: (options: Parameters<typeof real.googleIntegration>[0]) => {
      captured.keys = options.keys;
      return real.googleIntegration(options);
    },
  };
});

it("Google recovery forwards retiring names through the booted home to the Secrets allocator", async () => {
  const root = scratchDir("infinitary-google-reference-");
  const names = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
    "INFINITARY_CONNECTION_LOOPBACK_PORT",
    "NoDefaultCurrentDirectoryInExePath",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  let core: Awaited<ReturnType<typeof import("./index").startCore>> | undefined;
  try {
    process.env.PI_OFFLINE = "1";
    process.env.INFINITARY_MEMORY_PRESSURE = "normal";
    process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(await claimedPort());
    quotaFixture("infinitary-google-reference-quota-");
    const { host } = fakeHost(root);
    const custody = disposableCustody();
    const { startCore } = await import("./index");
    core = await startCore({ ...host, secrets: { custody, unlock: async () => true } });
    expect(captured.keys).toBeDefined();
    expect(await captured.keys?.reference("Google sign-in", ["google-sign-in"])).toBe(
      "google-sign-in-2",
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
  }
}, 20_000);
