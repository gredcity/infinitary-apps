import { expect, it } from "vitest";
import { resourceKnownCapacity } from "./resourceKnownCapacity";
import type { HomeResource, PrivateResourceReportsView } from "./resources";

const home: HomeResource = {
  reading: {
    status: "fresh",
    ageMs: 1000,
    observation: {
      status: "sampled",
      epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
      sequence: 1,
      sampleMs: 250,
      cpu: { logicalCpus: 8, idleFraction: 0.5 },
      memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 6 * 1024 ** 3 },
    },
  },
};
const report = (
  deviceId: string,
  physicalGroup: number,
  sameAsHome: boolean,
  logicalCpus: number,
  memoryTotalBytes: number,
): PrivateResourceReportsView[number] => ({
  deviceId,
  enabled: true,
  physicalGroup,
  sameAsHome,
  report: { status: "sampled", sampleMs: 250, logicalCpus, idleFraction: 0.5, memoryTotalBytes },
});

it("SCR-50 counts verified physical systems once and excludes unknown capacity", () => {
  const reports = [
    report("other-user", 1, true, 8, 16 * 1024 ** 3),
    report("work", 2, false, 4, 8 * 1024 ** 3),
    report("work-other-user", 2, false, 4, 8 * 1024 ** 3),
  ];
  expect(
    resourceKnownCapacity(
      home,
      ["", "other-user", "work", "work-other-user", "unmatched"],
      reports,
    ),
  ).toEqual({
    logicalCpus: 12,
    memoryTotalBytes: 24 * 1024 ** 3,
    partial: true,
  });
});

it("SCR-50 counts a verified work-only group once without a home identity", () => {
  const withoutHomeIdentity = (deviceId: string) => {
    const { sameAsHome: _unknown, ...entry } = report(deviceId, 2, false, 4, 8 * 1024 ** 3);
    return entry;
  };
  const reports = [withoutHomeIdentity("work"), withoutHomeIdentity("other-user")];
  expect(resourceKnownCapacity(undefined, ["", "work", "other-user"], reports)).toEqual({
    logicalCpus: 4,
    memoryTotalBytes: 8 * 1024 ** 3,
    partial: true,
  });
  expect(resourceKnownCapacity(home, ["", "work", "other-user"], reports)).toEqual({
    logicalCpus: 8,
    memoryTotalBytes: 16 * 1024 ** 3,
    partial: true,
  });
});

it("SCR-50 withholds conflicting physical-group readings rather than double counting", () => {
  const reports = [
    report("work", 2, false, 4, 8 * 1024 ** 3),
    report("other", 2, false, 8, 16 * 1024 ** 3),
  ];
  expect(resourceKnownCapacity(home, ["", "work", "other"], reports)).toEqual({
    logicalCpus: 8,
    memoryTotalBytes: 16 * 1024 ** 3,
    partial: true,
  });
  reports[1] = report("other", 2, true, 8, 16 * 1024 ** 3);
  expect(resourceKnownCapacity(home, ["", "work", "other"], reports)).toEqual({
    logicalCpus: 8,
    memoryTotalBytes: 16 * 1024 ** 3,
    partial: true,
  });
});
