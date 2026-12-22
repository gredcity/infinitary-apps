import type { PrivateResourceReportsView } from "@shared/resources";
import { expect, it } from "vitest";
import { privateResourceFreshness } from "./privateResourceFreshness";

it("SCR-50 withholds each private fact at the ten-second boundary, including time in transit", () => {
  const reading: PrivateResourceReportsView = [
    {
      deviceId: "workstation",
      report: {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: 0.625,
        memoryTotalBytes: 16_000_000_000,
      },
      reportAgeMs: 0,
      priorities: [1, 0, 0, 1],
      prioritiesAgeMs: 0,
    },
  ];
  for (let age = 0; age <= 10_100; age += 100) {
    for (let elapsed = 0; elapsed <= 10_100; elapsed += 100) {
      const entry = reading[0];
      if (!entry) throw new Error("Missing work reading");
      const priorityAge = 10_100 - age;
      const result = privateResourceFreshness(
        [{ ...entry, reportAgeMs: age, prioritiesAgeMs: priorityAge }],
        elapsed,
      );
      expect(result.reports[0]?.report.status, `report age ${age}, elapsed ${elapsed}`).toBe(
        age + elapsed < 10_000 ? "sampled" : "unavailable",
      );
      expect(
        Boolean(result.reports[0]?.priorities),
        `priority age ${priorityAge}, elapsed ${elapsed}`,
      ).toBe(priorityAge + elapsed < 10_000);
    }
  }
});
