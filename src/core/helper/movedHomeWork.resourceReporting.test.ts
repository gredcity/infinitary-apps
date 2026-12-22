import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "../computers/resourceReporting";
import { HomeLink } from "../devices/homeLink";
import { HOME_NUMBER_FILE } from "../devices/homeNumber";
import { JoinedHome } from "../devices/joinedHome";
import { reportingHomeMoves } from "./movedHomeWork";

it("SCR-50 revokes the live reporting grant before a home generation change even if saving fails", () => {
  const dir = scratchDir("reporting-home-generation-");
  const joined = new JoinedHome(dir);
  const joinedRecord = joined.join(
    {
      at: "127.0.0.1:1",
      homeKey: "A".repeat(43),
      deviceId: "studio",
      kind: "mac",
      key: "key",
      cert: "cert",
    },
    1734379200000,
  );
  const reporting = new ResourceReporting(join(dir, "old-permission.json"), () => ({
    homePin: "home",
    deviceId: "studio",
    localPin: "local",
    joinedAt: 1734379200000,
    homeNumber: joined.homeNumber(),
  }));
  const logs: string[] = [];
  const enabledAtFailure: boolean[] = [];
  let handedOver = false;
  const moves = reportingHomeMoves(
    joined,
    undefined,
    (message) => {
      logs.push(message);
      enabledAtFailure.push(reporting.state().enabled);
    },
    () => {},
    () => handedOver,
    reporting,
  );
  mkdirSync(join(dir, HOME_NUMBER_FILE));
  const enabled = reporting.set(true);
  moves.onHomeNumber?.(2);
  expect(joined.homeNumber()).toBe(1);
  expect(logs).toHaveLength(1);
  expect(enabledAtFailure).toEqual([false]);
  expect(reporting.state().enabled).toBe(false);
  expect(reporting.state().revision).not.toBe(enabled.revision);
  const next = reporting.set(true);
  const link = new HomeLink({ grant: joinedRecord.grant, onPush: () => {}, ...moves });
  link.tookOver("127.0.0.1:2", 3);
  link.close();
  expect(joined.homeNumber()).toBe(1);
  expect(logs).toHaveLength(2);
  expect(enabledAtFailure).toEqual([false, false]);
  expect(reporting.state().enabled).toBe(false);
  expect(reporting.state().revision).not.toBe(next.revision);
  const beforeHandover = reporting.set(true);
  handedOver = true;
  moves.onHomeNumber?.(4);
  handedOver = false;
  expect(joined.homeNumber()).toBe(1);
  expect(logs).toHaveLength(2);
  expect(reporting.state().enabled).toBe(false);
  expect(reporting.state().revision).not.toBe(beforeHandover.revision);
});
