import type { ComputerResourcesView } from "./resources";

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
  };
}
