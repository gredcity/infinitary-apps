import { type PrivateResourceReportsView, RESOURCE_MAX_AGE_MS } from "@shared/resources";

export function resourceElapsed(wallMs: number, clockMs: number): number {
  return wallMs < 0 || clockMs < 0 ? Number.POSITIVE_INFINITY : Math.max(wallMs, clockMs);
}

export function privateResourceFreshness(reports: PrivateResourceReportsView, elapsedMs: number) {
  let next: number | undefined;
  const current = Number.isFinite(elapsedMs) && elapsedMs >= 0;
  const remaining = (age: number | undefined) => {
    if (!current || age === undefined || !Number.isFinite(age) || age < 0) return 0;
    return Math.max(0, RESOURCE_MAX_AGE_MS - age - elapsedMs);
  };
  const visible = reports.map((entry) => {
    const reportRemaining = entry.report.status === "sampled" ? remaining(entry.reportAgeMs) : 0;
    const priorityRemaining = entry.priorities ? remaining(entry.prioritiesAgeMs) : 0;
    for (const duration of [reportRemaining, priorityRemaining]) {
      if (duration > 0) next = next === undefined ? duration : Math.min(next, duration);
    }
    const { priorities, ...rest } = entry;
    return {
      ...rest,
      report: reportRemaining > 0 ? entry.report : { status: "unavailable" as const },
      ...(priorityRemaining > 0 && priorities ? { priorities } : {}),
    };
  });
  return { reports: visible, next };
}
