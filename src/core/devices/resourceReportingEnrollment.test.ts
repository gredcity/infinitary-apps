import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { RESOURCE_REPORTING_FILE } from "../computers/resourceReporting";
import { JoinedHome } from "./joinedHome";

it("SCR-50 clears the local reporting grant when this computer joins or leaves a home", () => {
  const dir = scratchDir("reporting-enrollment-");
  const file = join(dir, RESOURCE_REPORTING_FILE);
  const joined = new JoinedHome(dir);
  const grant = { at: "127.0.0.1:1", homeKey: "home-key", deviceId: "studio", kind: "mac" as const, key: "key", cert: "cert" };
  writeFileSync(file, '{"version":1,"enabled":true}');
  joined.join(grant, 1734379200000);
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, '{"version":1,"enabled":true}');
  joined.dropGrant();
  expect(existsSync(file)).toBe(false);
});
