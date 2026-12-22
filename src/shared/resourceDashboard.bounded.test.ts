import { expect, it } from "vitest";
import { resourceDashboardReading } from "./resourceDashboard";
import type { ComputerResourcesView } from "./resources";

it("SCR-50 counts every fresh home run in its own state and priority, with only running holds", () => {
  const empty = resourceDashboardReading({
    computerId: null,
    label: "Home",
    reading: { status: "unknown", reason: "unavailable" },
    load: { status: "fresh", runs: [] },
  });
  expect(empty.priorities).toEqual({ running: [0, 0, 0, 0], waiting: [0, 0, 0, 0] });
  expect(empty.holds).toEqual([]);
  const cases = [
    { state: "running", priority: 0, running: [1, 0, 0, 0], waiting: [0, 0, 0, 0], hold: true },
    { state: "running", priority: 1, running: [0, 1, 0, 0], waiting: [0, 0, 0, 0], hold: true },
    { state: "running", priority: 2, running: [0, 0, 1, 0], waiting: [0, 0, 0, 0], hold: true },
    { state: "running", priority: 3, running: [0, 0, 0, 1], waiting: [0, 0, 0, 0], hold: true },
    {
      state: "running",
      priority: undefined,
      running: [0, 0, 1, 0],
      waiting: [0, 0, 0, 0],
      hold: true,
    },
    { state: "waiting", priority: 0, running: [0, 0, 0, 0], waiting: [1, 0, 0, 0], hold: false },
    { state: "waiting", priority: 1, running: [0, 0, 0, 0], waiting: [0, 1, 0, 0], hold: false },
    { state: "waiting", priority: 2, running: [0, 0, 0, 0], waiting: [0, 0, 1, 0], hold: false },
    { state: "waiting", priority: 3, running: [0, 0, 0, 0], waiting: [0, 0, 0, 1], hold: false },
    {
      state: "waiting",
      priority: undefined,
      running: [0, 0, 0, 0],
      waiting: [0, 0, 1, 0],
      hold: false,
    },
  ] as const;
  const ids = ["3e62f8b0-271d-4b04-85d3-cb049fc2e519", "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64"];
  for (const first of cases)
    for (const second of cases) {
      const selected = [first, second];
      const runs = selected.map((entry, index) => ({
        id: ids[index] ?? "",
        taskId: index ? "index" : "build",
        demand: { cpu: 1, memoryBytes: 2147483648 },
        state: entry.state,
        ahead: 0,
        ...(entry.priority === undefined ? {} : { priority: entry.priority }),
      }));
      const computer: ComputerResourcesView["computers"][number] = {
        computerId: null,
        label: "Home",
        reading: { status: "unknown", reason: "unavailable" },
        load: { status: "fresh", runs },
      };
      const result = resourceDashboardReading(computer);
      expect(result.priorities).toEqual({
        running: first.running.map((value, index) => value + (second.running[index] ?? 0)),
        waiting: first.waiting.map((value, index) => value + (second.waiting[index] ?? 0)),
      });
      expect(result.holds.map((hold) => hold.id)).toEqual(
        selected.flatMap((entry, index) => (entry.hold ? [ids[index]] : [])),
      );
      expect(result.holdsCurrent).toBe(true);
      const stale = resourceDashboardReading({ ...computer, load: { status: "unknown", runs } });
      expect(stale.priorities).toBeUndefined();
      expect(stale.holdsCurrent).toBe(false);
    }
});
