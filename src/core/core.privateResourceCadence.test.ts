import { rmSync } from "node:fs";
import { PRIVATE_RESOURCE_ORDER, PRIVATE_RESOURCE_PRIORITIES_ORDER } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { catalogRefreshesSettled } from "./pi/modelRuntime";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

it("SCR-50 connects active resource rounds to permitted private work readings at core startup", async () => {
  const root = scratchDir("infinitary-private-cadence-");
  const envNames = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
  ] as const;
  const previous = new Map(envNames.map((name) => [name, process.env[name]]));
  process.env.PI_OFFLINE = "1";
  process.env.INFINITARY_MEMORY_PRESSURE = "normal";
  quotaFixture("infinitary-private-cadence-quota-");
  const core = await startCore(fakeHost(root).host);
  const session = {
    generation: Symbol("work-session"),
    changes: ["private-resource-reporting", "private-resource-priorities"],
  };
  const work = core.services.workDevices;
  vi.spyOn(work, "workSession").mockReturnValue(session);
  const ask = vi.spyOn(work, "ask").mockImplementation(async (_device, channel) =>
    channel === PRIVATE_RESOURCE_ORDER
      ? {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 8,
          idleFraction: 0.625,
          memoryTotalBytes: 16_000_000_000,
        }
      : [1, 0, 0, 0],
  );
  vi.spyOn(core.services.computerResources, "refresh").mockResolvedValue({
    status: "unknown",
    reason: "unavailable",
  });
  try {
    core.services.privateResourceReports.heard("work", true, "permission-1");
    core.services.computerResourceFeed.read();
    await waitFor(
      () => ask.mock.calls.some(([, channel]) => channel === PRIVATE_RESOURCE_ORDER),
      5_000,
    );
    await waitFor(
      () => ask.mock.calls.some(([, channel]) => channel === PRIVATE_RESOURCE_PRIORITIES_ORDER),
      5_000,
    );
    await waitFor(
      () => core.services.privateResourceReports.get("work").status === "sampled",
      5_000,
    );
    core.services.privateResourceReports.heard("work", false, "permission-2");
    expect(core.services.privateResourceReports.get("work")).toEqual({ status: "unavailable" });
  } finally {
    await core.dispose();
    await core.services.workspace.poolSettled();
    await core.services.workspace.deletionsSettled();
    await catalogRefreshesSettled();
    rmSync(root, { recursive: true, force: true });
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    delete process.env.NoDefaultCurrentDirectoryInExePath;
    vi.restoreAllMocks();
  }
}, 60_000);
