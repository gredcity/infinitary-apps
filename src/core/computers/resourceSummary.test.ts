import type { ComputerResourcesView } from "@shared/resources";
import { expect, it } from "vitest";
import { resourceSummary } from "./resourceSummary";

it("SCR-50 projects one sanitized sample per physical group and excludes a revoked endpoint", () => {
  const computer: ComputerResourcesView["computers"][number] = {
    computerId: "private-endpoint",
    label: "private-account",
    reading: {
      status: "fresh",
      ageMs: 1000,
      memoryUsedBytes: 6 * 1024 ** 3,
      observation: {
        status: "sampled",
        epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 8, idleFraction: 0.625 },
        memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 10 * 1024 ** 3 },
        processes: {
          status: "sampled",
          processCount: 1,
          tasks: [{ taskId: "private-task", processCount: 1, residentBytes: 20 }],
          other: { processCount: 0, residentBytes: 0 },
        },
      },
    },
  };
  const summary = resourceSummary([
    { computer, group: 1, authorized: true, currentBinding: true },
    { computer, group: 1, authorized: true, currentBinding: true },
    { computer, group: 2, authorized: false, currentBinding: false },
  ]);
  expect(summary).toEqual({
    partial: true,
    groups: [
      {
        group: 1,
        cpuPercent: 37.5,
        memoryUsedBytes: 6 * 1024 ** 3,
        memoryTotalBytes: 16 * 1024 ** 3,
        ageMs: 1000,
      },
    ],
  });
  expect(JSON.stringify(summary)).not.toContain("private-");
  if (computer.reading.status !== "fresh") throw new Error("The fixture must have a fresh reading");
  const conflicting = {
    ...computer,
    reading: {
      ...computer.reading,
      observation: {
        ...computer.reading.observation,
        memory: { ...computer.reading.observation.memory, totalBytes: 8 * 1024 ** 3 },
      },
    },
  };
  expect(
    resourceSummary([
      { computer, group: 1, authorized: true, currentBinding: true },
      { computer: conflicting, group: 1, authorized: true, currentBinding: true },
    ]),
  ).toEqual({ partial: true, groups: [] });
  expect(
    resourceSummary([
      {
        computer: { ...computer, reading: { status: "unknown", reason: "stale" } },
        group: 1,
        authorized: true,
        currentBinding: true,
      },
    ]),
  ).toEqual({ partial: true, groups: [] });
});
