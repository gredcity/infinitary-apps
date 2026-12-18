import { expect, it } from "vitest";
import { readPrivateResources } from "./privateResourceReader";

const report = {
  status: "sampled",
  sampleMs: 250,
  logicalCpus: 8,
  idleFraction: 0.625,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsedBytes: 6 * 1024 ** 3,
};

it("SCR-50 discards a result after the selected work session changes", async () => {
  let selected = { generation: Symbol("first"), changes: ["private-resource-reporting"] };
  let release!: (value: unknown) => void;
  const held = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const work = { workSession: () => selected, ask: async () => held };
  const pending = readPrivateResources(work, "work-device");
  selected = { generation: Symbol("second"), changes: ["private-resource-reporting"] };
  release(report);
  expect(await pending).toEqual({ status: "unavailable" });
});

it("SCR-50 does not ask older work computers and refuses impossible memory figures", async () => {
  let calls = 0;
  let changes: string[] = [];
  const work = {
    workSession: () => ({ generation: token, changes }),
    ask: async () => {
      calls++;
      return { ...report, memoryUsedBytes: 17 * 1024 ** 3 };
    },
  };
  const token = Symbol("selected");
  expect(await readPrivateResources(work, "work-device")).toEqual({ status: "unavailable" });
  expect(calls).toBe(0);
  changes = ["private-resource-reporting"];
  expect(await readPrivateResources(work, "work-device")).toEqual({ status: "unavailable" });
  expect(calls).toBe(1);
});
