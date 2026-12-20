import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { contractChange } from "../connection/contractChanges";
import type { HomeLinkState } from "../devices/homeLink";
import { reportResourcePermission } from "./reportResourcePermission";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 sends one withdrawal when authority changes during a notice", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  let reads = 0;
  const reporting = new ResourceReporting(
    join(scratchDir("report-notice-"), "reporting.json"),
    () => (++reads === 1 ? authority : null),
  );
  const notices: unknown[] = [];
  const state: HomeLinkState = {
    contact: "in-reach",
    access: null,
    homeVersion: null,
    homeChanges: [contractChange("private-resource-reporting")],
    name: null,
    takesWork: null,
    onHomeMac: null,
    heardAt: null,
    removed: false,
  };
  const notice = reportResourcePermission(reporting, {
    state: () => state,
    invoke: async (channel, args) => {
      notices.push({ channel, args });
    },
  });
  reporting.set(true);
  expect(notices).toEqual([
    {
      channel: "inf:work:resource-reporting",
      args: [{ enabled: false, revision: reporting.state().revision }],
    },
  ]);
  notice.stop();
});
