import type { ComputerResourcesView } from "./resources";

type Computer = ComputerResourcesView["computers"][number];
export type CapacityMember = { computer: Computer; physicalComputerId: string | null };

/** A missing or conflicting system identity cannot contribute to a combined capacity. */
export function resourceCapacityGroups(members: readonly CapacityMember[]) {
  const groups = new Map<string, CapacityMember[]>();
  let partial = members.length === 0;
  for (const member of members) {
    if (!member.physicalComputerId) {
      partial = true;
      continue;
    }
    const group = groups.get(member.physicalComputerId) ?? [];
    group.push(member);
    groups.set(member.physicalComputerId, group);
  }
  const capacities: { cpu: number; memoryBytes: number }[] = [];
  for (const group of groups.values()) {
    const readings = group.map(({ computer }) => computer.reading);
    if (readings.some((reading) => reading.status !== "fresh")) {
      partial = true;
      continue;
    }
    const fresh = readings.filter((reading) => reading.status === "fresh");
    const first = fresh[0];
    if (!first) continue;
    const cpu = first.observation.cpu.logicalCpus;
    const memoryBytes = first.observation.memory.totalBytes;
    if (
      fresh.some(
        (reading) =>
          reading.observation.cpu.logicalCpus !== cpu ||
          reading.observation.memory.totalBytes !== memoryBytes,
      )
    ) {
      partial = true;
      continue;
    }
    capacities.push({ cpu, memoryBytes });
  }
  return { capacities, partial };
}
