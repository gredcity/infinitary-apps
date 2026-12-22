import { PRIVATE_RESOURCE_ORDER, PRIVATE_RESOURCE_PRIORITIES_ORDER } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { ComputerLoads } from "../placed/computerLoads";
import { PrivateResourceReports } from "./privateResourceReports";

it("SCR-50 keeps idle report age, missed checks and current declarations only within the selected grant", async () => {
  vi.useFakeTimers();
  const session = {
    generation: Symbol(),
    changes: ["private-resource-reporting", "private-resource-priorities"],
  };
  let success = true;
  const run = {
    id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    taskId: "index",
    demand: { cpu: 1, memoryBytes: 2147483648 },
    state: "waiting",
    reason: "pressure",
    ahead: 0,
  };
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    onWorkDevice: () => () => {},
    inReach: () => true,
    takesCurrentWork: () => true,
    ask: async (_id: string, channel: string) => {
      if (channel === PRIVATE_RESOURCE_ORDER)
        return success
          ? {
              status: "sampled",
              sampleMs: 250,
              logicalCpus: 8,
              idleFraction: 0.5,
              memoryTotalBytes: 16_000_000_000,
            }
          : { status: "unavailable" };
      if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER)
        return { running: [0, 0, 0, 0], waiting: [0, 0, 1, 0] };
      if (channel === "inf:computer:load") return { runs: [run] };
      throw new Error(channel);
    },
  };
  const reports = new PrivateResourceReports(work);
  const loads = new ComputerLoads({
    work,
    overrides: () => [],
    moving: () => [],
    local: { snapshot: () => ({ runs: [] }), reconsider: () => {}, taskIds: () => [] },
  });
  try {
    reports.heard("work", true, "enabled");
    await vi.advanceTimersByTimeAsync(60000);
    await loads.refresh("work");
    expect(reports.view()[0]).not.toHaveProperty("details");
    expect(reports.view(loads)[0]?.details).toMatchObject({
      lastReportAgeMs: 0,
      idle: true,
      load: { runs: [run] },
    });
    // A sleeping clock cannot keep declarations fresh across a wall-clock jump.
    const beforeSleep = Date.now();
    vi.setSystemTime(beforeSleep + 10000);
    expect(reports.view(loads)[0]?.details?.load).toBeUndefined();
    vi.setSystemTime(beforeSleep);
    success = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(reports.view(loads)[0]?.details).toEqual({
      lastReportAgeMs: 60000,
      idle: true,
      failed: true,
      missed: false,
    });
    await vi.advanceTimersByTimeAsync(60000);
    expect(reports.view(loads)[0]?.details).toMatchObject({
      lastReportAgeMs: 120000,
      missed: true,
    });
    await loads.refresh("work");
    reports.heard("work", false, "withdrawn");
    expect(reports.view(loads)[0]).not.toHaveProperty("details");
    reports.heard("work", true, "new");
    expect(reports.view(loads)[0]?.details).toEqual({ idle: false, failed: false, missed: false });
  } finally {
    loads.dispose();
    reports.dispose();
    vi.useRealTimers();
  }
});
