import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { HOME_NUMBER_FILE } from "../devices/homeNumber";
import { computerName } from "../devices/computerName";
import { JoinedHome } from "../devices/joinedHome";
import { askDoor } from "../policy/localYesDoor";
import { startHelper } from "./run";

vi.mock("../devices/computerName", async (original) => ({
  ...(await original<typeof import("../devices/computerName")>()),
  computerName: vi.fn(async () => "Synthetic work computer"),
}));

afterEach(stopHomeLinks);

it("SCR-50 reports off after a higher-number welcome even when its home generation cannot be saved", async () => {
  const notices: boolean[] = [];
  const at = await home({ onWorkReporting: (_device, enabled) => notices.push(enabled) });
  const grant = await at.joinWork();
  const dir = scratchDir("reporting-live-generation-");
  new JoinedHome(dir).join(grant, 1734379200000);
  const started = startHelper({
    dataDir: dir,
    homeFolder: scratchDir("reporting-live-home-"),
    homeAddresses: () => [],
    interfaces: () => ({}),
    privateNetwork: () => false,
    system: { system: "linux", chip: "x64" },
    resourceMemory: async () => null,
    homeFirewall: async () => null,
    say: () => {},
    retryMs: [20],
  });
  if (!started.ok) throw new Error(started.reason);
  try {
    await expect.poll(() => started.run.state().contact).toBe("in-reach");
    expect(computerName).toHaveBeenCalled();
    await expect
      .poll(async () => (await askDoor(dir, { verb: "resource-reporting", enabled: true }))?.ok)
      .toBe(true);
    await expect.poll(() => notices.at(-1)).toBe(true);
    await at.quit();
    const priorNotices = notices.length;
    mkdirSync(join(dir, HOME_NUMBER_FILE));
    at.pairing.raiseHomeNumber(2);
    await at.listen();
    await expect.poll(() => notices.length).toBeGreaterThan(priorNotices);
    expect(new JoinedHome(dir).homeNumber()).toBe(1);
    expect(await askDoor(dir, { verb: "resource-reporting" })).toMatchObject({
      ok: true,
      resourceReporting: { enabled: false },
    });
    expect(notices.slice(priorNotices).every((enabled) => !enabled)).toBe(true);
  } finally {
    await started.run.stop();
  }
});
