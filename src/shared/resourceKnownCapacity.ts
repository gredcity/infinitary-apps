import type { HomeResource, PrivateResourceReportsView } from "./resources";

type Capacity = { logicalCpus: number; memoryTotalBytes: number };

/** Sum only consistent readings whose physical grouping is known. */
export function resourceKnownCapacity(
  home: HomeResource | undefined,
  computerIds: readonly string[],
  reports: PrivateResourceReportsView,
): { logicalCpus: number; memoryTotalBytes: number; partial: boolean } | undefined {
  const groups = new Map<string, (Capacity | null)[]>();
  const add = (key: string, capacity: Capacity | null) => {
    const group = groups.get(key) ?? [];
    group.push(capacity);
    groups.set(key, group);
  };
  const observation = home?.reading.status === "fresh" ? home.reading.observation : undefined;
  add(
    "home",
    observation
      ? {
          logicalCpus: observation.cpu.logicalCpus,
          memoryTotalBytes: observation.memory.totalBytes,
        }
      : null,
  );
  let partial = !observation;
  const matches = new Map<number, boolean>();
  const conflicting = new Set<number>();
  for (const entry of reports) {
    if (!entry.enabled || !entry.physicalGroup || entry.sameAsHome === undefined) continue;
    const previous = matches.get(entry.physicalGroup);
    if (previous !== undefined && previous !== entry.sameAsHome)
      conflicting.add(entry.physicalGroup);
    else matches.set(entry.physicalGroup, entry.sameAsHome);
  }
  for (const id of computerIds) {
    if (!id) continue;
    const entry = reports.find((report) => report.deviceId === id);
    if (
      !entry?.enabled ||
      !entry.physicalGroup ||
      (observation !== undefined && entry.sameAsHome === undefined) ||
      conflicting.has(entry.physicalGroup)
    ) {
      partial = true;
      continue;
    }
    const key = observation && entry.sameAsHome ? "home" : `work:${entry.physicalGroup}`;
    add(
      key,
      entry.report.status === "sampled"
        ? {
            logicalCpus: entry.report.logicalCpus,
            memoryTotalBytes: entry.report.memoryTotalBytes,
          }
        : null,
    );
  }
  let logicalCpus = 0;
  let memoryTotalBytes = 0;
  for (const readings of groups.values()) {
    const first = readings[0];
    if (
      !first ||
      readings.some(
        (reading) =>
          !reading ||
          reading.logicalCpus !== first.logicalCpus ||
          reading.memoryTotalBytes !== first.memoryTotalBytes,
      )
    ) {
      partial = true;
      continue;
    }
    logicalCpus += first.logicalCpus;
    memoryTotalBytes += first.memoryTotalBytes;
  }
  return logicalCpus ? { logicalCpus, memoryTotalBytes, partial } : undefined;
}
