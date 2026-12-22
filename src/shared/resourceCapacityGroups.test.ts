import { expect, it } from "vitest";
import { resourceCapacityGroups } from "./resourceCapacityGroups";
import type { ComputerResourcesView } from "./resources";

it("SCR-50 counts one verified physical computer once and leaves ambiguous capacity partial", () => {
  const computer = (computerId: string | null): ComputerResourcesView["computers"][number] => ({
    computerId,
    label: computerId ?? "Home",
    reading: {
      status: "fresh",
      ageMs: 1200,
      observation: {
        status: "sampled",
        epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: 8, idleFraction: 0.5 },
        memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 6 * 1024 ** 3 },
      },
    },
  });
  const result = resourceCapacityGroups([
    { computer: computer(null), physicalComputerId: "verified-system" },
    { computer: computer("other-user"), physicalComputerId: "verified-system" },
    { computer: computer("unknown-system"), physicalComputerId: null },
  ]);
  expect(result.capacities).toEqual([{ cpu: 8, memoryBytes: 16 * 1024 ** 3 }]);
  expect(result.partial).toBe(true);
});

it("SCR-50 marks an empty report as incomplete, not zero capacity", () => {
  expect(resourceCapacityGroups([])).toEqual({ capacities: [], partial: true });
});

it("SCR-50 withholds a group with conflicting capacity reports", () => {
  const reading = (cpu: number): ComputerResourcesView["computers"][number] => ({
    computerId: String(cpu),
    label: "Workshop",
    reading: {
      status: "fresh",
      ageMs: 10,
      observation: {
        status: "sampled",
        epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
        sequence: 1,
        sampleMs: 250,
        cpu: { logicalCpus: cpu, idleFraction: 0.5 },
        memory: { totalBytes: 16 * 1024 ** 3, freeBytes: 6 * 1024 ** 3 },
      },
    },
  });
  expect(
    resourceCapacityGroups([
      { computer: reading(8), physicalComputerId: "verified-system" },
      { computer: reading(4), physicalComputerId: "verified-system" },
    ]),
  ).toEqual({ capacities: [], partial: true });
});
