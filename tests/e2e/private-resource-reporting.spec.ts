import { expect, test } from "@playwright/test";
import { reportResourcePermission } from "../../src/core/computers/reportResourcePermission";
import { ResourceReporting } from "../../src/core/computers/resourceReporting";
import { readResourceReporting } from "../../src/core/computers/resourceReportingRead";
import { claimLink, dialHome } from "../../src/core/devices/dial";
import { HomeLink } from "../../src/core/devices/homeLink";
import * as m from "../../src/shared/i18n/messages.generated";
import { PRIVATE_RESOURCE_ORDER } from "../../src/shared/resources";
import { deferred } from "../helpers/deferred";
import { openDevices, resourcesRegion } from "./deviceFixtures";
import { launchApp } from "./launch";

test("SCR-50 shows a separately permitted work reading and clears it on withdrawal", async () => {
  const app = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "Studio computer" },
  });
  let link: HomeLink | undefined;
  let stop: (() => void) | undefined;
  const release = deferred<void>();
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
    const observation = {
      status: "sampled",
      epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
      sequence: 1,
      sampleMs: 250,
      cpu: { logicalCpus: 8, idleFraction: 0.625 },
      memory: { totalBytes: 16000000000, freeBytes: 2000000000, availableBytes: 10000000000 },
    };
    const receivedOrders: { channel: string; args: unknown }[] = [];
    let started = false;
    let delayedResult: unknown;
    let delayFirst = true;
    link = new HomeLink({
      grant,
      as: "work",
      dial: (dialing, _reached, signal) => dialHome(dialing, { signal }),
      onPush: () => {},
      onState: () => {},
      onInvoke: async (channel, args, session) => {
        receivedOrders.push({ channel, args });
        if (channel !== PRIVATE_RESOURCE_ORDER) return null;
        const delayed = delayFirst;
        const result = await readResourceReporting(reporting, session, async () => {
          if (delayed) {
            delayFirst = false;
            started = true;
            await release.promise;
          }
          return observation;
        });
        if (delayed) delayedResult = result;
        return result;
      },
    });
    const workLink = link;
    const acknowledgments: unknown[] = [];
    const notice = reportResourcePermission(reporting, {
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
    });
    stop = notice.stop;
    link.start();
    await expect.poll(() => workLink.state().contact).toBe("in-reach");
    await openDevices(app.page);
    const resources = resourcesRegion(app.page);
    const worker = resources
      .locator("li")
      .filter({ hasText: m.placeRunningAs({ user: "Builder" }) });
    await expect(worker).toBeVisible();
    await expect(resources).not.toContainText(
      m.resourceDashboardMeasured({ cpu: "37.5", memory: "6", total: "16" }),
    );
    expect(await app.page.evaluate(() => window.infinitary.devices.homeResourcePermission())).toBe(
      false,
    );
    reporting.set(true);
    await expect.poll(() => started).toBe(true);
    const withdrawn = reporting.set(false);
    release.resolve();
    await expect.poll(() => delayedResult).toEqual({ status: "unavailable" });
    await expect.poll(() => acknowledgments).toContainEqual(withdrawn);
    await expect(worker).toContainText(m.resourceReportingPermissionOff());
    await expect(resources).not.toContainText(
      m.resourceDashboardMeasured({ cpu: "37.5", memory: "6", total: "16" }),
    );
    expect(await app.page.evaluate(() => window.infinitary.devices.homeResourcePermission())).toBe(
      false,
    );
    reporting.set(true);
    await expect(resources).toContainText(
      m.resourceDashboardMeasured({ cpu: "37.5", memory: "6", total: "16" }),
    );
    expect(receivedOrders).toContainEqual({ channel: PRIVATE_RESOURCE_ORDER, args: [] });
    reporting.set(false);
    await expect(resources).not.toContainText(
      m.resourceDashboardMeasured({ cpu: "37.5", memory: "6", total: "16" }),
    );
  } finally {
    release.resolve();
    stop?.();
    link?.close();
    await app.close();
  }
});
