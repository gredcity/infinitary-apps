import type { PrivateResourceReportsView } from "@shared/resources";
import { expect, it } from "vitest";
import { privateResourceFreshness } from "./privateResourceFreshness";
import { resourceCoverage } from "./resourceCoverage";

const sample = {
  status: "sampled",
  sampleMs: 250,
  logicalCpus: 8,
  idleFraction: 0.5,
  memoryTotalBytes: 16_000_000_000,
} as const;
const load = {
  ageMs: 0,
  runs: [
    {
      id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      taskId: "index",
      demand: { cpu: 1, memoryBytes: 2147483648 },
      state: "waiting" as const,
      ahead: 0,
    },
  ],
};
const entry = {
  deviceId: "work",
  enabled: true,
  report: sample,
  reportAgeMs: 0,
  details: { idle: false, missed: false, failed: false, load },
};

it("SCR-50 counts each listed pairing once, independent of unlisted reports and matching names", () => {
  const states = [
    "live",
    "pending",
    "older",
    "off",
    "stale",
    "disconnected",
    "restricted",
    "unsupported",
    "failed",
    "missed",
  ] as const;
  for (const left of states)
    for (const right of states) {
      const pair = [left, right];
      const devices = pair.map((state, index) => ({
        id: `work-${index}`,
        name: "Studio",
        selectable: true,
        older: state === "older",
        unsupported: state === "unsupported",
        restricted: state === "restricted",
        disconnected: state === "disconnected",
      }));
      const reports: PrivateResourceReportsView = [entry];
      for (const [index, state] of pair.entries()) {
        if (state === "pending" || state === "older") continue;
        reports.push({
          ...entry,
          deviceId: `work-${index}`,
          enabled: state !== "off",
          reportAgeMs: state === "stale" ? 10_000 : 0,
          ...(state === "failed" || state === "missed"
            ? {
                report: { status: "unavailable" as const },
                details: { ...entry.details, failed: true, missed: state === "missed" },
              }
            : {}),
        });
      }
      const result = resourceCoverage(
        devices,
        undefined,
        undefined,
        privateResourceFreshness(reports, 0).reports,
        false,
      );
      const reporting = Number(left === "live") + Number(right === "live");
      expect([result.listed, result.reporting, result.gaps], pair.join()).toEqual([
        2,
        reporting,
        2 - reporting,
      ]);
      expect(result.rows.map((row) => row.gap ?? "live")).toEqual(pair);
    }
});

it("SCR-50 expires declared work independently of measurements and never shows it after withdrawal", () => {
  const times = [0, 1, 9999, 10000, 10001];
  for (const enabled of [false, true])
    for (const reportAgeMs of times)
      for (const ageMs of times)
        for (const elapsed of times) {
          const result = privateResourceFreshness(
            [
              {
                ...entry,
                enabled,
                reportAgeMs,
                details: { ...entry.details, load: { ...load, ageMs } },
              },
            ],
            elapsed,
          );
          expect(result.reports[0]?.details?.load?.runs).toEqual(
            enabled && ageMs + elapsed < 10000 ? load.runs : undefined,
          );
          expect(result.reports[0]?.report.status).toBe(
            enabled && reportAgeMs + elapsed < 10000 ? "sampled" : "unavailable",
          );
        }
});
