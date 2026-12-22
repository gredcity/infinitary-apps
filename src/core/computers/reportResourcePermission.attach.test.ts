import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { PrivateResourceReports } from "./privateResourceReports";
import { reportResourcePermission } from "./reportResourcePermission";
import { ResourceReporting } from "./resourceReporting";

afterEach(stopHomeLinks);

it("SCR-50 does not acknowledge an unattached work notice and reconciles after attachment", async () => {
  const work = new WorkDevices();
  const reports = new PrivateResourceReports(work);
  let rejected = 0;
  let releaseRejection: () => void = () => {};
  const heldRejection = new Promise<void>((resolve) => {
    releaseRejection = resolve;
  });
  const at = await home({
    onWorkReporting: async (id, enabled, revision) => {
      if (!reports.heard(id, enabled, revision)) {
        rejected++;
        await heldRejection;
        throw new Error("The work session is not attached yet.");
      }
    },
  });
  const grant = await at.joinWork();
  const reporting = new ResourceReporting(
    join(scratchDir("report-before-attach-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  reporting.set(true);
  let notice: ReturnType<typeof reportResourcePermission> | undefined;
  const followed = follow(grant, {
    changes: ["private-resource-reporting", "private-resource-selection"],
    onCaughtUp: () => notice?.reached(),
    onLive: (channel) => {
      if (channel === "inf:work:resource-reporting-selected") notice?.reached();
    },
  });
  notice = reportResourcePermission(reporting, followed.link);
  followed.link.start();
  let detach: (() => void) | undefined;
  try {
    await followed.until(() => rejected > 0);
    detach = work.attach(at.connection());
    expect(rejected).toBe(1);
    releaseRejection();
    await followed.until(() =>
      reports.view().some((entry) => entry.deviceId === grant.deviceId && entry.enabled),
    );
    expect(reports.view()).toMatchObject([{ deviceId: grant.deviceId, enabled: true }]);
  } finally {
    releaseRejection();
    notice.stop();
    detach?.();
    reports.dispose();
    followed.link.close();
  }
});
