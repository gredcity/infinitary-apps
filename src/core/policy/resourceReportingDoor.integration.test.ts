import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { LOCAL_YES_DOOR_FILE } from "@shared/localYes";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "../computers/resourceReporting";
import { createLocalYes } from "./localYes";
import {
  askDoor,
  LOCAL_YES_CREW_REFUSED,
  LOCAL_YES_KEY_HEADER,
  LocalYesDoorServer,
} from "./localYesDoor";

it("SCR-50 only accepts the reporting switch from the person at this computer", async () => {
  const folder = scratchDir("resource-reporting-door-");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(join(folder, "resource-reporting.json"), () => authority);
  const yes = createLocalYes({ folder, required: () => true, computer: () => "Work computer" });
  const door = new LocalYesDoorServer({ folder, yes, resourceReporting: reporting });
  await door.open();
  try {
    const { port, key } = JSON.parse(readFileSync(join(folder, LOCAL_YES_DOOR_FILE), "utf8"));
    const request = JSON.stringify({ verb: "resource-reporting", enabled: true });
    const script = `fetch("http://127.0.0.1:${port}/", { method: "POST", headers: { "${LOCAL_YES_KEY_HEADER}": "${key}" }, body: ${JSON.stringify(request)} }).then(r => r.text()).then(t => process.stdout.write(t))`;
    const { stdout } = await promisify(execFile)(process.execPath, ["-e", script]);
    expect(JSON.parse(stdout)).toEqual({ ok: false, refused: LOCAL_YES_CREW_REFUSED });
    expect(reporting.state().enabled).toBe(false);
    expect(await askDoor(folder, { verb: "resource-reporting", enabled: true })).toMatchObject({
      ok: true,
      resourceReporting: { enabled: true },
    });
    expect(reporting.state().enabled).toBe(true);
    expect(
      new ResourceReporting(join(folder, "resource-reporting.json"), () => authority).state()
        .enabled,
    ).toBe(false);
    expect(await askDoor(folder, { verb: "resource-reporting", enabled: false })).toMatchObject({
      ok: true,
      resourceReporting: { enabled: false },
    });
  } finally {
    door.close();
  }
});
