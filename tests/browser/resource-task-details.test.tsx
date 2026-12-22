import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { MINI, openDevices } from "./devicesTab";
import { seededHome, subscribed } from "./freshHome";
import { openSize, openWindow } from "./window";

test("SCR-50 opens the task blocked by pressure even without a measurement", async () => {
  const bridge = fakeBridge(subscribed(await seededHome()));
  bridge.answer("inf:devices:list", [MINI]);
  bridge.answer("inf:devices:home-resource-permission", true);
  bridge.answer("inf:devices:home-resource", {
    reading: { status: "unknown", reason: "missing" },
    load: {
      status: "fresh",
      runs: [
        {
          id: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
          taskId: "build",
          demand: { cpu: 2, memoryBytes: 4294967296 },
          state: "running",
          ahead: 0,
        },
      ],
    },
  });
  bridge.answer("inf:devices:private-resources", [
    {
      deviceId: MINI.id,
      enabled: true,
      report: { status: "unavailable" },
      details: {
        lastReportAgeMs: 125000,
        missed: true,
        idle: true,
        failed: true,
        load: {
          ageMs: 1000,
          runs: [
            {
              id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
              taskId: "index",
              state: "waiting",
              priority: 1,
              reason: "pressure",
              ahead: 0,
              ageMs: 138000,
              demand: { cpu: 1, memoryBytes: 2147483648 },
            },
          ],
        },
      },
    },
  ]);
  await openSize();
  await openWindow(bridge);
  await openDevices();
  const panel = document.querySelector("[data-device-resources]");
  const key = () =>
    panel?.querySelector<HTMLElement>('[data-task-key="SCR-1"] [data-task-key-part="number"]');
  await expect.poll(key).toBeTruthy();
  expect(panel?.textContent).toContain("Waiting · High · Memory pressure · waited 2 minutes");
  expect(panel?.textContent).toContain("Declared: 1 CPU · 2 GiB");
  expect(panel?.textContent).toContain("Declared: 2 CPU · 4 GiB");
  expect(panel?.textContent).toContain("Two idle checks missed · Idle · Last report:");
  expect(panel?.textContent).toContain(
    "This computer · Reading unavailable · Two idle checks missed",
  );
  expect(panel?.textContent).not.toContain("Measured:");
  expect(bridge.requests("inf:computers:resources")).toEqual([]);
  key()?.focus();
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => document.querySelector("[data-task-record]")?.getAttribute("data-task-record"))
    .toBe("index");
});
