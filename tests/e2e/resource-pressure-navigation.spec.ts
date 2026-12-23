import { expect, test } from "@playwright/test";
import { reportResourcePermission } from "../../src/core/computers/reportResourcePermission";
import { ResourceReporting } from "../../src/core/computers/resourceReporting";
import { readResourceReporting } from "../../src/core/computers/resourceReportingRead";
import { dialHome } from "../../src/core/devices/dial";
import { HomeLink } from "../../src/core/devices/homeLink";
import type { DeviceGrant } from "../../src/shared/devices";
import * as m from "../../src/shared/i18n/messages.generated";
import {
  PRIVATE_RESOURCE_ORDER,
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
} from "../../src/shared/resources";
import { clusterFixture } from "./clusterFixture";
import { openDevices, resourcesRegion } from "./deviceFixtures";
import { launchApp } from "./launch";
import { expectRecordBody, recordCard } from "./rails";

test("SCR-50 opens a task waiting on a work computer's memory pressure", async () => {
  const peers: DeviceGrant[] = [];
  const userDataDir = clusterFixture(
    [0, 1],
    peers,
    (tasks) => {
      tasks.turns.setActivity("sample-1-0", "running");
      tasks.updateFields("sample-1-0", { priority: 1 }, "host");
    },
    () => ({ title: "Build the fixture" }),
  );
  const peer = peers[0];
  if (!peer) throw new Error("The work computer fixture is missing");
  const app = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "Sample home" },
  });
  let link: HomeLink | undefined;
  let stop: (() => void) | undefined;
  try {
    const grant = { ...peer, at: `127.0.0.1:${app.connectionPort}` };
    const reporting = new ResourceReporting(() => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "worker-key",
      joinedAt: 1000,
      homeNumber: 1,
    }));
    let homePriorities: unknown;
    link = new HomeLink({
      grant,
      as: "work",
      dial: (dialing, _reached, signal) => dialHome(dialing, { signal }),
      onPush: () => {},
      onState: () => {},
      onInvoke: async (channel, args, session) => {
        if (channel === PRIVATE_RESOURCE_ORDER)
          return readResourceReporting(reporting, session, async () => ({
            status: "sampled",
            epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
            sequence: 1,
            sampleMs: 250,
            cpu: { logicalCpus: 8, idleFraction: 0.1 },
            memory: { totalBytes: 16000000000, freeBytes: 1000000000, availableBytes: 1000000000 },
          }));
        if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER)
          return { running: [0, 0, 0, 0], waiting: [0, 1, 0, 0] };
        if (channel === "inf:computer:load") {
          if (Array.isArray(args)) homePriorities = args[0]?.priorities;
          return {
            runs: [
              {
                id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
                taskId: "sample-1-0",
                demand: { cpu: 1, memoryBytes: 2147483648 },
                state: "waiting",
                reason: "pressure",
                priority: 1,
                ahead: 0,
              },
            ],
          };
        }
        return null;
      },
    });
    const workLink = link;
    const acknowledgments: unknown[] = [];
    stop = reportResourcePermission(reporting, {
      state: () => workLink.state(),
      connection: () => workLink.connection(),
      reconnect: (welcome) => workLink.reconnect(welcome),
      invoke: async (channel, args) => {
        const answer = await workLink.invoke(channel, args);
        if (
          channel === "inf:work:resource-reporting" &&
          Array.isArray(args) &&
          answer &&
          typeof answer === "object" &&
          "ok" in answer &&
          answer.ok === true
        )
          acknowledgments.push(args[0]);
        return answer;
      },
    }).stop;
    link.start();
    await expect.poll(() => workLink.state().contact).toBe("in-reach");
    const enabled = reporting.set(true);
    await expect.poll(() => acknowledgments).toContainEqual(enabled);
    await openDevices(app.page);
    const resources = resourcesRegion(app.page);
    const worker = resources.locator("li").filter({ hasText: "Studio Mac 1" });
    await expect(worker).toContainText(m.resourceDashboardPressure());
    await expect(worker).toContainText(
      m.resourceDashboardMeasured({ cpu: "90", memory: "15", total: "16" }),
    );
    await expect.poll(() => homePriorities).toEqual({ "sample-1-0": 1 });
    const task = (await app.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
      (row) => row.id === "sample-1-0",
    );
    if (!task || task.executionDeviceId !== grant.deviceId)
      throw new Error("The placed pressure fixture task is missing");
    const key = worker.locator(`[data-task-key="${task.key}"]`);
    await expect(key).toBeVisible();
    await key.click();
    await expect(recordCard(app.page)).toHaveAttribute("data-task-record", "sample-1-0");
    await expectRecordBody(app.page);
    await expect(
      recordCard(app.page).locator('xpath=ancestor::*[@data-stage-entry="shown"][1]'),
    ).toHaveCSS("opacity", "1");
  } finally {
    stop?.();
    link?.close();
    await app.close();
  }
});
