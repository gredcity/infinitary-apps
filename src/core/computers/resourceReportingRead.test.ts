import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "./resourceReporting";
import { readResourceReporting } from "./resourceReportingRead";

const authority = {
  homePin: "home-key",
  deviceId: "work-device",
  localPin: "work-key",
  joinedAt: 1000,
  homeNumber: 1,
};
const observation = {
  status: "sampled",
  epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
  sequence: 1,
  sampleMs: 250,
  cpu: { logicalCpus: 8, idleFraction: 0.625 },
  memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 2 * 1024 ** 3, availableBytes: 10 * 1024 ** 3 },
  processes: {
    status: "sampled",
    processCount: 1,
    tasks: [{ taskId: "private-task", processCount: 1, residentBytes: 20 }],
    other: { processCount: 0, residentBytes: 0 },
  },
};

it("SCR-50 returns aggregate use only while reporting and the selected session remain authorized", async () => {
  const reporting = new ResourceReporting(
    join(scratchDir("resource-reporting-read-"), "permission.json"),
    () => authority,
  );
  let current = true;
  const session = { current: () => current };
  let samples = 0;
  const sample = async () => {
    samples++;
    return observation;
  };
  expect(await readResourceReporting(reporting, session, sample)).toEqual({
    status: "unavailable",
  });
  expect(samples).toBe(0);
  reporting.set(true);
  expect(await readResourceReporting(reporting, session, sample)).toEqual({
    status: "sampled",
    sampleMs: 250,
    logicalCpus: 8,
    idleFraction: 0.625,
    memoryTotalBytes: 16 * 1024 ** 3,
    memoryUsedBytes: 6 * 1024 ** 3,
  });
  current = false;
  expect(await readResourceReporting(reporting, session, sample)).toEqual({
    status: "unavailable",
  });
  expect(samples).toBe(1);
});

it.each(["permission", "repeated-enable", "session"] as const)(
  "SCR-50 discards a sample if %s changes while it is in flight",
  async (change) => {
    const reporting = new ResourceReporting(
      join(scratchDir("resource-reporting-race-"), "permission.json"),
      () => authority,
    );
    reporting.set(true);
    let current = true;
    let release!: (value: unknown) => void;
    const held = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const pending = readResourceReporting(reporting, { current: () => current }, () => held);
    if (change === "permission") {
      reporting.set(false);
      reporting.set(true);
    } else if (change === "repeated-enable") reporting.set(true);
    else current = false;
    release(observation);
    expect(await pending).toEqual({ status: "unavailable" });
  },
);
