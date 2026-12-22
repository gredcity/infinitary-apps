import { expect, it } from "vitest";
import { resourceKnownCapacity } from "./resourceKnownCapacity";
import type { HomeResource, PrivateResourceReportsView } from "./resources";

it("SCR-50 counts up to three reporting accounts on one physical computer once", () => {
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
  const reports: PrivateResourceReportsView = ["builder", "reviewer", "operator"].map(
    (deviceId) => ({
      deviceId,
      enabled: true,
      physicalGroup: 2,
      sameAsHome: false,
      report: {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 4,
        idleFraction: 0.5,
        memoryTotalBytes: 8 * 1024 ** 3,
      },
    }),
  );
  for (let count = 1; count <= 3; count++) {
    const current = reports.slice(0, count);
    expect(
      resourceKnownCapacity(home, ["", ...current.map((report) => report.deviceId)], current),
    ).toEqual({
      logicalCpus: 12,
      memoryTotalBytes: 24 * 1024 ** 3,
      partial: false,
    });
    const workOnly = current.map(({ sameAsHome: _unknown, ...entry }) => entry);
    expect(
      resourceKnownCapacity(undefined, ["", ...current.map((report) => report.deviceId)], workOnly),
    ).toEqual({
      logicalCpus: 4,
      memoryTotalBytes: 8 * 1024 ** 3,
      partial: true,
    });
  }
});
