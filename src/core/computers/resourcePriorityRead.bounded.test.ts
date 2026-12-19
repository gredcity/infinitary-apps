import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readResourcePriorities } from "./resourcePriorityRead";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 counts every two-run priority pair once", () => {
  const reporting = new ResourceReporting(
    join(scratchDir("priority-pairs-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: "work-device",
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  reporting.set(true);
  const expected = [
    [
      [2, 0, 0, 0],
      [1, 1, 0, 0],
      [1, 0, 1, 0],
      [1, 0, 0, 1],
    ],
    [
      [1, 1, 0, 0],
      [0, 2, 0, 0],
      [0, 1, 1, 0],
      [0, 1, 0, 1],
    ],
    [
      [1, 0, 1, 0],
      [0, 1, 1, 0],
      [0, 0, 2, 0],
      [0, 0, 1, 1],
    ],
    [
      [1, 0, 0, 1],
      [0, 1, 0, 1],
      [0, 0, 1, 1],
      [0, 0, 0, 2],
    ],
  ];
  for (let first = 0; first < 4; first++)
    for (let second = 0; second < 4; second++) {
      const runs = [first, second].map((priority, i) => ({
        id:
          i === 0 ? "3e62f8b0-271d-4b04-85d3-cb049fc2e519" : "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
        taskId: i === 0 ? "build" : "index",
        demand: { cpu: 1, memoryBytes: 2147483648 },
        state: "running",
        ahead: 0,
        priority,
      }));
      expect(readResourcePriorities(reporting, { current: () => true }, () => ({ runs }))).toEqual(
        expected[first]?.[second],
      );
    }
});
