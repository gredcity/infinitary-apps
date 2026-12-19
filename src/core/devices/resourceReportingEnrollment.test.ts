import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RESOURCE_REPORTING_FILE } from "../computers/resourceReporting";
import { JoinedHome } from "./joinedHome";

it("SCR-50 allows joining and leaving when an obsolete reporting path is obstructed", () => {
  const dir = scratchDir("reporting-enrollment-");
  mkdirSync(join(dir, RESOURCE_REPORTING_FILE));
  const joined = new JoinedHome(dir);
  const grant = {
    at: "127.0.0.1:1",
    homeKey: "A".repeat(43),
    deviceId: "studio",
    kind: "mac" as const,
    key: "key",
    cert: "cert",
  };
  joined.join(grant, 1734379200000);
  expect(joined.read()?.grant.deviceId).toBe("studio");
  joined.dropGrant();
  expect(joined.read()).toBeNull();
});
