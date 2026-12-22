import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { reportResourcePermission } from "../../src/core/computers/reportResourcePermission";
import { ResourceReporting } from "../../src/core/computers/resourceReporting";
import { readResourceReporting } from "../../src/core/computers/resourceReportingRead";
import { claimLink, dialHome } from "../../src/core/devices/dial";
import { HomeLink } from "../../src/core/devices/homeLink";
import * as m from "../../src/shared/i18n/messages.generated";
import { PRIVATE_RESOURCE_ORDER } from "../../src/shared/resources";
import { scratchDir } from "../helpers/scratchDirs";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";

test("SCR-50 shows a separately permitted work reading and clears it on withdrawal", async () => {
  const app = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: "Studio computer" },
  });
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
    const reporting = new ResourceReporting(
      join(scratchDir("reporting-journey-"), "permission.json"),
      () => ({
        homePin: "home-key",
        deviceId: grant.deviceId,
        localPin: "worker-key",
        joinedAt: 1000,
        homeNumber: 1,
      }),
    );
    let ready!: () => void;
    const connected = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const observation = {
      status: "sampled",
      epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
      sequence: 1,
      sampleMs: 250,
      cpu: { logicalCpus: 8, idleFraction: 0.625 },
      memory: { totalBytes: 16000000000, freeBytes: 2000000000, availableBytes: 10000000000 },
    };
    const receivedOrders: { channel: string; args: unknown }[] = [];
    link = new HomeLink({
      grant,
      as: "work",
      dial: (dialing, _reached, signal) => dialHome(dialing, { signal }),
      onPush: () => {},
      onState: (state) => {
        if (state.contact === "in-reach") ready();
      },
      onInvoke: async (channel, args, session) => {
        receivedOrders.push({ channel, args });
        if (channel !== PRIVATE_RESOURCE_ORDER) return null;
        return readResourceReporting(reporting, session, async () => observation);
      },
    });
    const notice = reportResourcePermission(reporting, link);
    stop = notice.stop;
    link.start();
    await connected;
    await openDevices(app.page);
    const resources = app.page.locator("[data-devices]").getByRole("region", { name: "Resources" });
    await expect(resources).toContainText(m.placeRunningAs({ user: "Builder" }));
    await expect(resources).not.toContainText("37.5% CPU");
    reporting.set(true);
    await expect(resources).toContainText("37.5% CPU");
    await expect(resources).toContainText("6 / 16 GB memory");
    expect(receivedOrders).toContainEqual({ channel: PRIVATE_RESOURCE_ORDER, args: [] });
    reporting.set(false);
    await expect(resources).not.toContainText("37.5% CPU");
  } finally {
    stop?.();
    link?.close();
    await app.close();
  }
});
