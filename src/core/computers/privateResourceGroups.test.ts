import { join } from "node:path";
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
  const peer = (grant: typeof first, reporting: ResourceReporting) =>
    follow(grant, {
      changes: ["private-resource-identity"],
      onInvoke: (_channel, _args, session) =>
        readResourceIdentity(reporting, session, async () => identity),
    });
  const a = peer(first, firstPermission);
  const b = peer(second, secondPermission);
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  const reports = new PrivateResourceReports(work);
  a.link.start();
  b.link.start();
  const ids = [first.deviceId, second.deviceId];
  try {
    await a.until(() => a.link.state().contact === "in-reach");
    await b.until(() => b.link.state().contact === "in-reach");
    expect(reports.identityGroups(ids).partial).toBe(true);
    reports.heard(first.deviceId, true, "first-grant");
    reports.heard(second.deviceId, true, "second-grant");
    await Promise.all(ids.map((id) => reports.refreshIdentity(id)));
    await reports.refreshHomeIdentity(async () => identity);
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
