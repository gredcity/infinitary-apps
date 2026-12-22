import { join } from "node:path";
import { currentLanguage, setCurrentLanguage } from "@shared/i18n/current";
import { PRIVATE_RESOURCE_ORDER, PRIVATE_RESOURCE_SELECTION_LIVE } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { PrivateResourceReports } from "./privateResourceReports";
import { reportResourcePermission } from "./reportResourcePermission";
import { ResourceReporting } from "./resourceReporting";
import { readResourceReporting } from "./resourceReportingRead";

afterEach(stopHomeLinks);

it("SCR-50 rejects a permission notice from a replaced work session", async () => {
  const notices: boolean[] = [];
  const at = await home({ onWorkReporting: (_deviceId, enabled) => notices.push(enabled) });
  const grant = await at.joinWork();
  const first = follow(grant);
  const second = follow(grant);
  first.link.start();
  try {
    await first.until(() => first.link.state().contact === "in-reach");
    second.link.start();
    await second.until(() => second.link.state().contact === "in-reach");
    await expect(
      first.link.invoke("inf:work:resource-reporting", [
        { enabled: true, revision: "3e62f8b0-271d-4b04-85d3-cb049fc2e519" },
      ]),
    ).rejects.toThrow("The work session is no longer current.");
    const previousLanguage = currentLanguage();
    setCurrentLanguage("de");
    try {
      await expect(
        first.link.invoke("inf:work:resource-reporting", [
          { enabled: true, revision: "3e62f8b0-271d-4b04-85d3-cb049fc2e519" },
        ]),
      ).rejects.toThrow("Die Arbeitsverbindung ist nicht mehr aktuell.");
    } finally {
      setCurrentLanguage(previousLanguage);
    }
    await second.link.invoke("inf:work:resource-reporting", [
      { enabled: false, revision: "a2649034-35e5-4a26-9ebe-8b5f906e6871" },
    ]);
    expect(notices).toEqual([false]);
  } finally {
    first.link.close();
    second.link.close();
  }
});

it("SCR-50 tells the surviving work session to reconcile permission when it is selected again", async () => {
  const at = await home();
  const grant = await at.joinWork();
  const first = follow(grant, { changes: ["private-resource-selection"] });
  const second = follow(grant, { changes: ["private-resource-selection"] });
  const selected = (link: typeof first) =>
    link.lives.filter((entry) => entry.channel === PRIVATE_RESOURCE_SELECTION_LIVE).length;
  first.link.start();
  try {
    await first.until(() => selected(first) === 1);
    second.link.start();
    await second.until(() => selected(second) === 1);
    second.link.close();
    await first.until(() => selected(first) === 2);
    expect(
      first.lives.filter((entry) => entry.channel === PRIVATE_RESOURCE_SELECTION_LIVE),
    ).toEqual([
      { channel: PRIVATE_RESOURCE_SELECTION_LIVE, payload: null },
      { channel: PRIVATE_RESOURCE_SELECTION_LIVE, payload: null },
    ]);
  } finally {
    first.link.close();
    second.link.close();
  }
});

it("SCR-50 drops a private report when consent changes or its work session ends", async () => {
  let reports: PrivateResourceReports | undefined;
  let expected: boolean | undefined;
  let noticed: (() => void) | undefined;
  const waitFor = (value: boolean) =>
    new Promise<void>((resolve) => {
      expected = value;
      noticed = resolve;
    });
  const at = await home({
    onWorkReporting: (deviceId, enabled, revision) => {
      reports?.heard(deviceId, enabled, revision);
      if (expected === enabled) {
        expected = undefined;
        noticed?.();
        noticed = undefined;
      }
    },
  });
  const grant = await at.joinWork();
  const reporting = new ResourceReporting(
    join(scratchDir("report-cache-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  const observation = {
    status: "sampled",
    epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
    sequence: 1,
    sampleMs: 250,
    cpu: { logicalCpus: 8, idleFraction: 0.625 },
    memory: {
      totalBytes: 16 * 1024 ** 3,
      freeBytes: 2 * 1024 ** 3,
      availableBytes: 10 * 1024 ** 3,
    },
  };
  let hold = false;
  let entered!: () => void;
  let release!: () => void;
  const sampling = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let notice: ReturnType<typeof reportResourcePermission> | undefined;
  const receivedOrders: { channel: string; args: unknown }[] = [];
  const { link, until } = follow(grant, {
    changes: ["private-resource-reporting", "private-resource-selection"],
    onCaughtUp: () => notice?.reached(),
    onLive: (channel) => {
      if (channel === PRIVATE_RESOURCE_SELECTION_LIVE) notice?.reached();
    },
    onInvoke: async (channel, args, session) => {
      receivedOrders.push({ channel, args });
      if (channel !== PRIVATE_RESOURCE_ORDER) return null;
      return readResourceReporting(reporting, session, async () => {
        if (hold) {
          entered();
          await held;
        }
        return observation;
      });
    },
  });
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  let now = 1000;
  let holdReceipt = false;
  let received!: () => void;
  let deliver!: () => void;
  const receipt = new Promise<void>((resolve) => {
    received = resolve;
  });
  const withheld = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  let requests = 0;
  const sentOrders: Parameters<WorkDevices["ask"]>[] = [];
  const currentWork = {
    workSession: work.workSession.bind(work),
    onWorkSession: work.onWorkSession.bind(work),
    ask: async (...args: Parameters<WorkDevices["ask"]>) => {
      requests++;
      sentOrders.push(args);
      const result = await work.ask(...args);
      if (holdReceipt) {
        received();
        await withheld;
      }
      return result;
    },
  };
  reports = new PrivateResourceReports(currentWork, () => now);
  notice = reportResourcePermission(reporting, link);
  link.start();
  try {
    await until(() => link.state().contact === "in-reach");
    await reports.refresh(grant.deviceId);
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    const firstEnable = waitFor(true);
    reporting.set(true);
    await firstEnable;
    await reports.refresh(grant.deviceId);
    expect(reports.get(grant.deviceId)).toMatchObject({ status: "sampled", logicalCpus: 8 });
    const session = work.workSession(grant.deviceId);
    expect(session).toBeDefined();
    expect(sentOrders).toEqual([
      [grant.deviceId, PRIVATE_RESOURCE_ORDER, [], { binding: session?.generation }],
    ]);
    expect(receivedOrders).toEqual([{ channel: PRIVATE_RESOURCE_ORDER, args: [] }]);
    now -= 1;
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    now += 10001;
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    await reports.refresh(grant.deviceId);
    hold = true;
    const pending = reports.refresh(grant.deviceId);
    await sampling;
    const firstDisable = waitFor(false);
    reporting.set(false);
    await firstDisable;
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    expect(reports.view()).toEqual([
      {
        deviceId: grant.deviceId,
        enabled: false,
        authorityRevision: expect.any(Number),
        report: { status: "unavailable" },
      },
    ]);
    release();
    await pending;
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    hold = false;
    const secondEnable = waitFor(true);
    reporting.set(true);
    await secondEnable;
    await reports.refresh(grant.deviceId);
    expect(reports.get(grant.deviceId)).toMatchObject({ status: "sampled" });
    holdReceipt = true;
    const late = reports.refresh(grant.deviceId);
    await receipt;
    const secondDisable = waitFor(false);
    reporting.set(false);
    await secondDisable;
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    holdReceipt = false;
    const thirdEnable = waitFor(true);
    reporting.set(true);
    await thirdEnable;
    const beforeRenewedRead = requests;
    const renewed = reports.refresh(grant.deviceId);
    await until(() => requests > beforeRenewedRead);
    await renewed;
    expect(reports.get(grant.deviceId)).toMatchObject({ status: "sampled" });
    deliver();
    await late;
    expect(reports.get(grant.deviceId)).toMatchObject({ status: "sampled" });
    detach();
    expect(reports.get(grant.deviceId)).toEqual({ status: "unavailable" });
    expect(reports.view()).toEqual([]);
  } finally {
    release();
    deliver();
    notice?.stop();
    reports.dispose();
    link.close();
    detach();
  }
});
