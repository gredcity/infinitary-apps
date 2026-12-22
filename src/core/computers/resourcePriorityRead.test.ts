import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { readResourcePriorities } from "./resourcePriorityRead";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 counts running and waiting run priorities apart, only for the current reporting grant and session", () => {
  const reporting = new ResourceReporting(
    join(scratchDir("priority-read-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: "work-device",
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  let current = true;
  let guard: (() => boolean) | undefined;
  const session = {
    current: () => current,
    guard: (check: () => boolean) => {
      guard = check;
    },
  };
  const runs = [
    {
      id: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
      taskId: "build",
      demand: { cpu: 2, memoryBytes: 4294967296 },
      state: "running",
      ahead: 0,
      priority: 0,
    },
    {
      id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      taskId: "index",
      demand: { cpu: 1, memoryBytes: 2147483648 },
      state: "waiting",
      ahead: 0,
      priority: 3,
    },
  ];
  expect(readResourcePriorities(reporting, session, () => ({ runs }))).toBeNull();
  reporting.set(true);
  expect(readResourcePriorities(reporting, session, () => ({ runs }))).toEqual({
    running: [1, 0, 0, 0],
    waiting: [0, 0, 0, 1],
  });
  current = false;
  expect(guard?.()).toBe(false);
  expect(readResourcePriorities(reporting, session, () => ({ runs }))).toBeNull();
  current = true;
  expect(
    readResourcePriorities(reporting, session, () => {
      reporting.set(false);
      return { runs };
    }),
  ).toBeNull();
});
