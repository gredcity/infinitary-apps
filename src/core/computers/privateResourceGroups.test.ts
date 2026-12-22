import { join } from "node:path";
import { PRIVATE_RESOURCE_IDENTITY_ORDER } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { PrivateResourceReports } from "./privateResourceReports";
import { readResourceIdentity } from "./resourceIdentityRead";
import { ResourceReporting } from "./resourceReporting";

afterEach(stopHomeLinks);

it("SCR-50 groups work endpoints only while their own reporting grants remain current", async () => {
  const at = await home();
  const first = await at.joinWork();
  const second = await at.joinWork();
  const permission = (deviceId: string) =>
    new ResourceReporting(join(scratchDir("resource-groups-"), "permission.json"), () => ({
      homePin: "home-key",
      deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }));
  const firstPermission = permission(first.deviceId);
  const secondPermission = permission(second.deviceId);
  firstPermission.set(true);
  secondPermission.set(true);
  const identity = "a".repeat(64);
  const receivedOrders: { deviceId: string; channel: string; args: unknown }[] = [];
  const peer = (grant: typeof first, reporting: ResourceReporting) =>
    follow(grant, {
      changes: ["private-resource-identity"],
      onInvoke: async (channel, args, session) => {
        receivedOrders.push({ deviceId: grant.deviceId, channel, args });
        if (channel !== PRIVATE_RESOURCE_IDENTITY_ORDER) return null;
        return readResourceIdentity(reporting, session, async () => identity);
      },
    });
  const a = peer(first, firstPermission);
  const b = peer(second, secondPermission);
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  let homeReads = 0;
  const sentOrders: Parameters<WorkDevices["ask"]>[] = [];
  const reports = new PrivateResourceReports(
    {
      workSession: work.workSession.bind(work),
      onWorkSession: work.onWorkSession.bind(work),
      ask: (...args) => {
        sentOrders.push(args);
        return work.ask(...args);
      },
    },
    () => 1000,
    async () => {
      homeReads++;
      return identity;
    },
    () => true,
  );
  a.link.start();
  b.link.start();
  const ids = [first.deviceId, second.deviceId];
  try {
    await a.until(() => a.link.state().contact === "in-reach");
    await b.until(() => b.link.state().contact === "in-reach");
    expect(reports.identityGroups(ids).partial).toBe(true);
    reports.heard(first.deviceId, true, "first-grant");
    reports.heard(second.deviceId, true, "second-grant");
    // Resolving both identities must not revoke an answer queued under these grants.
    const authorityRevision = reports.authorityRevision();
    const grouped = new Promise<void>((resolve) => {
      const off = reports.subscribe(() => {
        if (!reports.identityGroups(["", ...ids]).partial) {
          off();
          resolve();
        }
      });
    });
    reports.refreshAll();
    reports.refreshAll();
    await grouped;
    expect(homeReads).toBe(1);
    for (const deviceId of ids) {
      const session = work.workSession(deviceId);
      expect(session).toBeDefined();
      expect(sentOrders).toContainEqual([
        deviceId,
        PRIVATE_RESOURCE_IDENTITY_ORDER,
        [],
        { binding: session?.generation },
      ]);
      expect(receivedOrders).toContainEqual({
        deviceId,
        channel: PRIVATE_RESOURCE_IDENTITY_ORDER,
        args: [],
      });
    }
    expect(reports.view()).toEqual([
      {
        authorityRevision,
        deviceId: first.deviceId,
        report: { status: "unavailable" },
        enabled: true,
        physicalGroup: 1,
        sameAsHome: true,
      },
      {
        authorityRevision,
        deviceId: second.deviceId,
        report: { status: "unavailable" },
        enabled: true,
        physicalGroup: 1,
        sameAsHome: true,
      },
    ]);
    expect(reports.identityGroups(["", ...ids])).toEqual({
      groups: [
        { endpoint: "", group: 1 },
        { endpoint: first.deviceId, group: 1 },
        { endpoint: second.deviceId, group: 1 },
      ],
      partial: false,
    });
    expect(reports.identityGroups(ids)).toEqual({
      groups: [
        { endpoint: first.deviceId, group: 1 },
        { endpoint: second.deviceId, group: 1 },
      ],
      partial: false,
    });
    reports.heard(first.deviceId, false, "withdrawn-grant");
    expect(reports.authorityRevision()).not.toBe(authorityRevision);
    expect(reports.view()[0]).toEqual({
      authorityRevision: reports.authorityRevision(),
      deviceId: first.deviceId,
      report: { status: "unavailable" },
      enabled: false,
    });
    expect(reports.identityGroups(ids)).toEqual({
      groups: [
        { endpoint: first.deviceId, group: null },
        { endpoint: second.deviceId, group: 1 },
      ],
      partial: true,
    });
  } finally {
    reports.dispose();
    a.link.close();
    b.link.close();
    detach();
  }
});
