import { expect, test } from "@playwright/test";
import { reportResourcePermission } from "../../src/core/computers/reportResourcePermission";
import { ResourceReporting } from "../../src/core/computers/resourceReporting";
import { claimLink, dialHome } from "../../src/core/devices/dial";
import { HomeLink } from "../../src/core/devices/homeLink";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import {
  PRIVATE_RESOURCE_ORDER,
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
} from "../../src/shared/resources";
import { scratchDir } from "../helpers/scratchDirs";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";

test("SCR-50 opens a task waiting on a work computer's memory pressure", async () => {
  const userDataDir = scratchDir("infinitary-pressure-navigation-");
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), {
      id: "pressure-task",
      title: "Build the fixture",
      status: "idle",
    });
  } finally {
    db.close();
  }
  const app = await launchApp({ userDataDir, withMockProvider: true });
  let link: HomeLink | undefined;
  let stop: (() => void) | undefined;
  try {
    const invitation = await app.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "work" }),
    );
    const grant = await claimLink(invitation.link, {
      kind: "work",
      name: "Office desktop",
      user: { name: "builder", uid: (process.getuid?.() ?? 0) + 1 },
    });
    const reporting = new ResourceReporting(() => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "worker-key",
      joinedAt: 1000,
      homeNumber: 1,
    }));
    let ready!: () => void;
    const connected = new Promise<void>((resolve) => {
      ready = resolve;
    });
    link = new HomeLink({
      grant,
      as: "work",
      dial: (dialing, _reached, signal) => dialHome(dialing, { signal }),
      onPush: () => {},
      onState: (state) => {
        if (state.contact === "in-reach") ready();
      },
      onInvoke: async (channel) => {
        if (channel === PRIVATE_RESOURCE_ORDER) return { status: "unavailable" };
        if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER)
          return { running: [0, 0, 0, 0], waiting: [0, 1, 0, 0] };
        if (channel === "inf:computer:load")
          return {
            runs: [
              {
                id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
                taskId: "pressure-task",
                demand: { cpu: 1, memoryBytes: 2147483648 },
                state: "waiting",
                reason: "pressure",
                priority: 1,
                ahead: 0,
              },
            ],
          };
        return null;
      },
    });
    stop = reportResourcePermission(reporting, link).stop;
    link.start();
    await connected;
    reporting.set(true);
    await openDevices(app.page);
    const resources = app.page.locator("[data-devices]").getByRole("region", { name: "Resources" });
    await expect(resources).toContainText("Memory pressure");
    const task = (await app.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
      (row) => row.id === "pressure-task",
    );
    if (!task) throw new Error("The pressure fixture task is missing");
    const key = resources.locator(`[data-task-key="${task.key}"]`);
    await expect(key).toBeVisible();
    await key.click();
    await expect(app.page.locator('[data-task-record="pressure-task"]')).toBeVisible();
  } finally {
    stop?.();
    link?.close();
    await app.close();
  }
});
