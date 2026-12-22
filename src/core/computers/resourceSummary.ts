import type { ComputerResourcesView } from "@shared/resources";

type Computer = ComputerResourcesView["computers"][number];
type Candidate = {
  computer: Computer;
  group: number | null;
  authorized: boolean;
  currentBinding: boolean;
};

/** Project only bounded resource facts; raw readings and identifiers never enter the answer. */
export function resourceSummary(candidates: readonly Candidate[]) {
  let partial = candidates.length === 0;
  const byGroup = new Map<number, Extract<Computer["reading"], { status: "fresh" }>[]>();
  for (const { computer, group, authorized, currentBinding } of candidates) {
    const reading = computer.reading;
    if (
      !authorized ||
      !currentBinding ||
      group === null ||
      !Number.isSafeInteger(group) ||
      group < 1 ||
      reading.status !== "fresh"
    ) {
      partial = true;
      continue;
    }
    const readings = byGroup.get(group) ?? [];
    readings.push(reading);
    byGroup.set(group, readings);
  }
  const groups: {
    group: number;
    cpuPercent: number;
    memoryUsedBytes?: number;
    memoryTotalBytes: number;
    ageMs: number;
  }[] = [];
  for (const [group, readings] of byGroup) {
    const reading = readings[0];
    if (!reading) continue;
    if (
      readings.some(
        (other) =>
          other.observation.cpu.logicalCpus !== reading.observation.cpu.logicalCpus ||
          other.observation.memory.totalBytes !== reading.observation.memory.totalBytes,
      )
    ) {
      partial = true;
      continue;
    }
    groups.push({
      group,
      cpuPercent: (1 - reading.observation.cpu.idleFraction) * 100,
      ...(reading.memoryUsedBytes === undefined
        ? {}
        : { memoryUsedBytes: reading.memoryUsedBytes }),
      memoryTotalBytes: reading.observation.memory.totalBytes,
      ageMs: reading.ageMs,
    });
  }
  return { partial, groups };
}
