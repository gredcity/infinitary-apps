import { rmSync } from "node:fs";
import { join } from "node:path";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import {
  PRIVATE_RESOURCE_IDENTITY_ORDER,
  PRIVATE_RESOURCE_ORDER,
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
} from "@shared/resources";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { connectClient } from "../../tests/helpers/connectionClient";
import { home } from "../../tests/helpers/connectionHome";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { startCore } from "./index";
import { dialLocalDoor } from "./connection/localDoor";
import { catalogRefreshesSettled } from "./pi/modelRuntime";
import { ResourceSampler } from "./placed/resourceSampler";

vi.mock("./utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

it("SCR-50 connects active resource rounds to permitted private home and work readings at core startup", async () => {
  const reading = macBookResourcesView.computers[0]?.reading;
  if (reading?.status !== "fresh") throw new Error("Missing home fixture");
  const identity = "a".repeat(64);
  const root = scratchDir("infinitary-private-cadence-");
  const envNames = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_RESOURCE_IDENTITY_FIXTURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
  ] as const;
  const previous = new Map(envNames.map((name) => [name, process.env[name]]));
  process.env.PI_OFFLINE = "1";
  process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE = identity;
  process.env.INFINITARY_MEMORY_PRESSURE = "normal";
  quotaFixture("infinitary-private-cadence-quota-");
  const core = await startCore(fakeHost(root).host);
  const session = {
    generation: Symbol("work-session"),
    changes: [
      "private-resource-reporting",
      "private-resource-priorities",
      "private-resource-identity",
    ],
  };
  const work = core.services.workDevices;
  vi.spyOn(work, "workSession").mockReturnValue(session);
  const priorities = { running: [1, 0, 0, 0], waiting: [0, 0, 1, 0] };
  const ask = vi.spyOn(work, "ask").mockImplementation(async (_device, channel) => {
    if (channel === PRIVATE_RESOURCE_IDENTITY_ORDER) return identity;
    if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER) return priorities;
    if (channel !== PRIVATE_RESOURCE_ORDER) throw new Error(channel);
    return {
      status: "sampled",
      sampleMs: 250,
      logicalCpus: 8,
      idleFraction: 0.625,
      memoryTotalBytes: 16_000_000_000,
    };
  });
  const sample = vi.spyOn(ResourceSampler.prototype, "read").mockResolvedValue(reading.observation);
  vi.spyOn(core.services.computerResources, "refresh").mockResolvedValue({
    status: "unknown",
    reason: "unavailable",
  });
  try {
    core.services.privateResourceReports.heard("work", true, "permission-1");
    await core.dispatch("inf:devices:home-resource-permission:set", [true]);
    core.services.computerResourceFeed.read();
    // A feed tick must have started the private round before either view asks.
    await waitFor(() => sample.mock.calls.length > 0, 5_000);
    for (let view = 0; view < 2; view++) {
      expect(await core.dispatch("inf:devices:home-resource", [])).toMatchObject({
        reading: { status: "fresh", observation: { sequence: reading.observation.sequence } },
      });
    }
    expect(sample).toHaveBeenCalledOnce();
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
    expect(core.services.privateResourceReports.view()).toMatchObject([
      { priorities, sameAsHome: true },
    ]);
    const direct = await core.dispatch("inf:devices:private-resources", []);
    expect(direct[0]?.details).toBeDefined();
    const door = join(root, "resource-door");
    const at = await home({
      localDoor: door,
      dispatch: core.dispatch,
      events: core.events,
      privateResourceSnapshot: () => core.services.privateResourceReports.view(),
    });
    await at.connection.settled();
    const baseChanges = ["private-resource-report-ages", "private-resource-authority-revision"];
    const local = await connectClient({} as never, {
      as: "view",
      open: () => dialLocalDoor(door),
      changes: baseChanges,
    });
    const localDetails = await connectClient({} as never, {
      as: "view",
      open: () => dialLocalDoor(door),
      changes: [...baseChanges, "resource-coverage-details"],
    });
    const paired = await connectClient(await at.join(), { changes: baseChanges });
    const pairedDetails = await connectClient(await at.join(), {
      changes: [...baseChanges, "resource-coverage-details"],
    });
    try {
      expect((await local.invoke("inf:devices:private-resources", []))[0]?.details).toBeUndefined();
      expect(
        (await localDetails.invoke("inf:devices:private-resources", []))[0]?.details,
      ).toBeDefined();
      expect(
        (await paired.invoke("inf:devices:private-resources", []))[0]?.details,
      ).toBeUndefined();
      expect(
        (await pairedDetails.invoke("inf:devices:private-resources", []))[0]?.details,
      ).toBeDefined();
      core.events.emit(
        "inf:devices:private-resources",
        core.services.privateResourceReports.view(),
      );
      for (const client of [local, localDetails, paired, pairedDetails]) {
        await waitFor(
          () => client.lives.some((live) => live.channel === "inf:devices:private-resources"),
          5_000,
        );
        const live = client.lives.find(
          (entry) => entry.channel === "inf:devices:private-resources",
        );
        expect(live?.payload).toMatchObject([{ deviceId: "work" }]);
        expect((live?.payload as { details?: unknown }[])[0]?.details).toBeUndefined();
      }
    } finally {
      await Promise.all([
        local.close(),
        localDetails.close(),
        paired.close(),
        pairedDetails.close(),
      ]);
      await at.connection.close();
    }
    await core.dispatch("inf:devices:home-resource-permission:set", [false]);
    expect(core.services.privateResourceReports.view()[0]?.sameAsHome).toBeUndefined();
    expect((await core.dispatch("inf:devices:home-resource", [])).reading.status).toBe("unknown");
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
