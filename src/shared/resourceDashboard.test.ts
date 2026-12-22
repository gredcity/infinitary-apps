import { describe, expect, it } from "vitest";
import { resourceDashboardReading } from "./resourceDashboard";
import type { ComputerResourcesView } from "./resources";

describe("SCR-50 resource coverage", () => {
  it("keeps measured machine use separate from the task's declared hold", () => {
    const computer: ComputerResourcesView["computers"][number] = {
      computerId: "work-computer",
      label: "Workshop",
      reading: {
        status: "fresh",
        ageMs: 3000,
        memoryUsedBytes: 19 * 1024 ** 3,
        observation: {
          status: "sampled",
          epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
          sequence: 3,
          sampleMs: 250,
          cpu: { logicalCpus: 8, idleFraction: 0.625 },
          memory: { totalBytes: 32 * 1024 ** 3, freeBytes: 13 * 1024 ** 3 },
        },
      },
      load: {
        status: "fresh",
        runs: [
          {
            id: "d582ea16-62f5-4ac8-9188-46cb8a891a20",
            taskId: "build",
            state: "running",
            ahead: 0,
            demand: { cpu: 2, memoryBytes: 4 * 1024 ** 3 },
          },
        ],
      },
    };
    const result = resourceDashboardReading(computer);
    expect(result.measured).toEqual({
      cpuPercent: 37.5,
      memoryUsedBytes: 19 * 1024 ** 3,
      memoryTotalBytes: 32 * 1024 ** 3,
      ageMs: 3000,
    });
    expect(result.holds[0]?.demand).toEqual({ cpu: 2, memoryBytes: 4 * 1024 ** 3 });
    expect(result.holdsCurrent).toBe(true);
  });

  it("does not turn a stale reading or stale reservations into a current zero", () => {
    const result = resourceDashboardReading({
      computerId: "work-computer",
      label: "Workshop",
      reading: { status: "unknown", reason: "stale" },
      load: { status: "unknown", runs: [] },
    });
    expect(result.measured).toBeUndefined();
    expect(result.unavailable).toBe("stale");
    expect(result.holdsCurrent).toBe(false);
  });
});
