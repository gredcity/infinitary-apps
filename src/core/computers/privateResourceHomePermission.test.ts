import { expect, it, vi } from "vitest";
import { WorkDevices } from "../placed/workDevices";
import { HomeResourcePermission } from "./homeResourcePermission";
import { PrivateResourceReports } from "./privateResourceReports";

it("SCR-50 does not read home identity without permission or retain a withdrawn result", async () => {
  const permission = new HomeResourcePermission();
  const reports = new PrivateResourceReports(
    new WorkDevices(),
    Date.now,
    undefined,
    () => permission.state().enabled,
  );
  permission.subscribe(() => reports.clearHomeIdentity());
  let finish: (identity: string | null) => void = () => {};
  const read = vi.fn(
    () =>
      new Promise<string | null>((resolve) => {
        finish = resolve;
      }),
  );
  await reports.refreshHomeIdentity(read);
  expect(read).not.toHaveBeenCalled();
  permission.set(true);
  const pending = reports.refreshHomeIdentity(read);
  expect(read).toHaveBeenCalledOnce();
  permission.set(false);
  finish("a".repeat(64));
  await pending;
  expect(reports.identityGroups([""]).groups).toEqual([{ endpoint: "", group: null }]);
  reports.dispose();
});
