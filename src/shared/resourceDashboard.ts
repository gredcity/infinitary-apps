import { loadPriority } from "./load";
import type { ComputerResourcesView, PrivateResourcePriorities } from "./resources";

type ComputerResource = ComputerResourcesView["computers"][number];

/** A machine observation and a reservation describe different kinds of use. */
export function resourceDashboardReading(computer: ComputerResource) {
  const reading = computer.reading;
  return {
    measured:
      reading.status === "fresh"
        ? {
            cpuPercent: (1 - reading.observation.cpu.idleFraction) * 100,
            memoryUsedBytes: reading.memoryUsedBytes,
            memoryTotalBytes: reading.observation.memory.totalBytes,
            ageMs: reading.ageMs,
          }
        : undefined,
    unavailable: reading.status === "unknown" ? reading.reason : undefined,
    holds: computer.load?.runs.filter((run) => run.state === "running") ?? [],
    holdsCurrent: computer.load?.status === "fresh",
    priorities: resourceDashboardPriorities(computer.load),
  };
}

export function resourceDashboardPriorities(load: ComputerResource["load"]) {
  if (load?.status !== "fresh") return undefined;
  return runPriorityCounts(load.runs);
}

/** Declared runs counted by state and priority; the home and a work computer count the same way. */
export function runPriorityCounts(
  runs: readonly { state: "running" | "waiting"; priority?: number }[],
): PrivateResourcePriorities {
  const counts: PrivateResourcePriorities = { running: [0, 0, 0, 0], waiting: [0, 0, 0, 0] };
  for (const run of runs) {
    const values = counts[run.state];
    const priority = loadPriority(run.priority);
    values[priority] = (values[priority] ?? 0) + 1;
  }
  return counts;
}
