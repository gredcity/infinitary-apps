import { macBookResourcesView } from "@shared/macBookResourceReading";
import { homeResourceSchema } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { ComputerResources } from "../placed/computerResources";
import type { WorkDevices } from "../placed/workDevices";
import { HomeResourceSamples, readHomeResource } from "./homeResource";
import { HomeResourcePermission } from "./homeResourcePermission";

it("SCR-50 reads the home alone without starting a remote work-computer reading", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  if (home.reading.status !== "fresh") throw new Error("Missing sampled home reading");
  const reading = home.reading;
  const refresh = vi.fn(async (id: string | null) => {
    if (id !== null) throw new Error("Remote reading was requested");
    return {
      ...reading,
      observation: {
        ...reading.observation,
        memory: {
          ...reading.observation.memory,
          wslMachine: { residentBytes: 1234, totalBytes: 8192, availableBytes: 4096 },
        },
        fseventsd: {
          pid: 123,
          started: 1734379200000,
          footprintBytes: 100,
          compressedBytes: 20,
          cpuPercent: 1,
        },
        disk: {
          incomplete: false,
          volumes: [
            {
              id: 1,
              freeBytes: 10,
              totalBytes: 100,
              state: "normal" as const,
              diagnosing: false,
              growth: [
                {
                  kind: "task-file" as const,
                  taskId: "task-1",
                  root: "temp" as const,
                  program: "Personal program",
                  path: "private/log",
                  sizeBytes: 5,
                  growthBytesPerMinute: 1,
                  readsItToo: false,
                },
              ],
            },
          ],
        },
        processes: {
          status: "sampled" as const,
          processCount: 1,
          tasks: [],
          other: { processCount: 1, residentBytes: 100 },
        },
      },
    };
  });
  const read = vi.fn(() => undefined);
  const permission = new HomeResourcePermission();
  permission.set(true);
  const response = await readHomeResource({ refresh }, { read }, permission);
  expect(JSON.parse(JSON.stringify(response))).toEqual({ reading: home.reading });
  expect(homeResourceSchema.parse(response)).toEqual({ reading: home.reading });
  expect(refresh).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledWith(null);
  expect(read).toHaveBeenCalledWith(null);
});

it("SCR-50 starts a separate home sample after permission is withdrawn and renewed", async () => {
  const permission = new HomeResourcePermission();
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing sampled home reading");
  const original = home.reading;
  const completions: Array<(reading: typeof original) => void> = [];
  const dispose = vi.fn();
  const makeSample = vi.fn(() => ({
    refresh: () => new Promise<typeof original>((resolve) => completions.push(resolve)),
    dispose,
  }));
  const samples = new HomeResourceSamples(permission, makeSample);
  const loads = { read: () => undefined };
  permission.set(true);
  const old = readHomeResource(samples, loads, permission);
  const same = readHomeResource(samples, loads, permission);
  expect(makeSample).toHaveBeenCalledTimes(1);
  permission.set(false);
  permission.set(true);
  const renewed = readHomeResource(samples, loads, permission);
  expect(makeSample).toHaveBeenCalledTimes(2);
  completions[1]?.({ ...original, ageMs: 7 });
  expect(await renewed).toEqual({ reading: { ...original, ageMs: 7 } });
  completions[0]?.({ ...original, ageMs: 22 });
  expect(await old).toEqual({ reading: { status: "unknown", reason: "unavailable" } });
  expect(await same).toEqual({ reading: { status: "unknown", reason: "unavailable" } });
  expect(dispose).toHaveBeenCalledTimes(1);
  samples.dispose();
  expect(dispose).toHaveBeenCalledTimes(2);
});

it("SCR-50 does not reuse an older in-flight ComputerResources sample after reauthorization", async () => {
  const permission = new HomeResourcePermission();
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing sampled home reading");
  const observation = home.reading.observation;
  const complete: Array<(value: typeof observation) => void> = [];
  const work = { onWorkDevice: () => () => {} } as unknown as WorkDevices;
  const makeSample = () =>
    new ComputerResources({
      work,
      local: { read: () => new Promise<typeof observation>((resolve) => complete.push(resolve)) },
    });
  const samples = new HomeResourceSamples(permission, makeSample);
  permission.set(true);
  const old = readHomeResource(samples, { read: () => undefined }, permission);
  await Promise.resolve();
  permission.set(false);
  permission.set(true);
  const renewed = readHomeResource(samples, { read: () => undefined }, permission);
  await Promise.resolve();
  expect(complete).toHaveLength(2);
  complete[1]?.({ ...observation, sequence: 2 });
  expect(await renewed).toMatchObject({
    reading: { status: "fresh", observation: { sequence: 2 } },
  });
  complete[0]?.({ ...observation, sequence: 1 });
  samples.dispose();
  expect(await old).toEqual({ reading: { status: "unknown", reason: "unavailable" } });
});

it("SCR-50 refuses home readings until permission and discards a reading after withdrawal", async () => {
  const permission = new HomeResourcePermission();
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  const refresh = vi.fn(async () => home.reading);
  const read = vi.fn(() => undefined);
  expect(await readHomeResource({ refresh }, { read }, permission)).toEqual({
    reading: { status: "unknown", reason: "unavailable" },
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  permission.set(true);
  const pending = readHomeResource({ refresh }, { read }, permission);
  permission.set(false);
  permission.set(true);
  expect(await pending).toEqual({ reading: { status: "unknown", reason: "unavailable" } });
  expect(read).not.toHaveBeenCalled();
});
