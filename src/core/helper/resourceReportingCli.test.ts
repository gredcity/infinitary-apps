import { join } from "node:path";
import { PassThrough } from "node:stream";
import { OWN_IDENTITY } from "@shared/codeNames";
import { currentLanguage, setCurrentLanguage } from "@shared/i18n/current";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "../computers/resourceReporting";
import { createLocalYes } from "../policy/localYes";
import { LocalYesDoorServer } from "../policy/localYesDoor";
import { runCli } from "./cli";

it("SCR-50 lets the person at a work computer control its own reporting permission", async () => {
  const dataDir = scratchDir("resource-cli-");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const resourceReporting = new ResourceReporting(
    join(dataDir, "resource-reporting.json"),
    () => authority,
  );
  const yes = createLocalYes({
    folder: dataDir,
    required: () => true,
    computer: () => "Work computer",
  });
  const door = new LocalYesDoorServer({
    folder: dataDir,
    yes,
    resourceReporting,
    caller: async () => ({ status: "checked", crew: false }),
  });
  await door.open();
  async function run(args: string[]) {
    const stdout = new PassThrough();
    let text = "";
    stdout.on("data", (chunk) => {
      text += String(chunk);
    });
    const code = await runCli(args, {
      version: "0.8.18",
      place: {
        packaged: false,
        flavor: "dev",
        spelling: OWN_IDENTITY,
        dataDir,
        folderSpelling: OWN_IDENTITY,
        move: null,
        retired: false,
      },
      launcher: { executable: "/usr/bin/infinitary", args: [] },
      serviceManager: null,
      homeDir: scratchDir("resource-cli-home-"),
      backgroundEnv: {},
      env: {},
      stdin: new PassThrough(),
      stdout,
      stopSignal: () => new Promise(() => {}),
    });
    return { code, text };
  }
  try {
    expect(await run(["resources", "status"])).toEqual({
      code: 0,
      text: "Resource reporting permission is off for this computer.\n",
    });
    expect((await run(["resources", "on"])).code).toBe(0);
    expect(resourceReporting.state().enabled).toBe(true);
    expect((await run(["resources", "on", "--from-home"])).code).toBe(2);
    expect((await run(["resources", "off"])).code).toBe(0);
    expect(resourceReporting.state().enabled).toBe(false);
    const language = currentLanguage();
    try {
      setCurrentLanguage("es");
      expect((await run(["--help"])).text).toContain(
        "cambiar o consultar el permiso de informes de recursos",
      );
      vi.spyOn(resourceReporting, "set").mockImplementation(() => {
        throw new Error("Synthetic failure");
      });
      expect(await run(["resources", "on"])).toEqual({
        code: 1,
        text: "No se pudo cambiar el permiso de informes de recursos.\n",
      });
    } finally {
      setCurrentLanguage(language);
      vi.restoreAllMocks();
    }
  } finally {
    door.close();
  }
});
