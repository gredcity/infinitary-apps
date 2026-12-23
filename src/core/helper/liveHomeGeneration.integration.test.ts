import { X509Certificate } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { PRIVATE_RESOURCE_ORDER } from "@shared/resources";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { PrivateResourceReports } from "../computers/privateResourceReports";
import * as privateSample from "../computers/privateResourceSample";
import { RESOURCE_REPORTING_FILE } from "../computers/resourceReporting";
import { computerName } from "../devices/computerName";
import { HOME_NUMBER_FILE } from "../devices/homeNumber";
import { keyPin } from "../devices/identity";
import { JoinedHome } from "../devices/joinedHome";
import { WorkDevices } from "../placed/workDevices";
import { askDoor } from "../policy/localYesDoor";
import { startHelper } from "./run";

vi.mock("../devices/computerName", async (original) => ({
  ...(await original<typeof import("../devices/computerName")>()),
  computerName: vi.fn(async () => "Synthetic work computer"),
}));

beforeEach(() => vi.mocked(computerName).mockClear());
afterEach(stopHomeLinks);

it("SCR-50 carries a work grant and private orders through the running helper", async () => {
  const identity = "a".repeat(64);
  const previous = process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE;
  process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE = identity;
  let reports: PrivateResourceReports | undefined;
  let detach: (() => void) | undefined;
  let helper: Awaited<ReturnType<typeof startHelper>> | undefined;
  const observation = macBookResourcesView.computers[0]?.reading;
  if (observation?.status !== "fresh") throw new Error("Missing recorded resource observation");
  const memory = vi.fn(async () => ({
    totalBytes: 16_000_000_000,
    freeBytes: 8_000_000_000,
    availableBytes: 8_000_000_000,
  }));
  const sampling = vi
    .spyOn(privateSample, "privateResourceSample")
    .mockImplementation(async (options) => {
      await options.memory?.();
      return observation.observation;
    });
  try {
    const at = await home({
      onWorkReporting: (device, enabled, revision) => reports?.heard(device, enabled, revision),
    });
    const grant = await at.joinWork();
    const work = new WorkDevices();
    detach = work.attach(at.connection());
    let sample = () => {};
    reports = new PrivateResourceReports(
      work,
      Date.now,
      async () => identity,
      () => true,
      undefined,
      (listener) => {
        sample = listener;
        return () => {
          sample = () => {};
        };
      },
    );
    const dir = scratchDir("resource-live-orders-");
    new JoinedHome(dir).join(grant, 1734379200000);
    writeFileSync(
      join(dir, RESOURCE_REPORTING_FILE),
      JSON.stringify({
        version: 1,
        enabled: true,
        authority: {
          homePin: grant.homeKey,
          deviceId: grant.deviceId,
          localPin: keyPin(new X509Certificate(grant.cert).publicKey),
          joinedAt: 1734379200000,
          homeNumber: 1,
        },
      }),
    );
    helper = startHelper({
      dataDir: dir,
      homeFolder: scratchDir("resource-live-home-"),
      homeAddresses: () => [],
      interfaces: () => ({}),
      privateNetwork: () => false,
      system: { system: "linux", chip: "x64" },
      resourceMemory: memory,
      homeFirewall: async () => null,
      say: () => {},
      retryMs: [20],
    });
    if (!helper.ok) throw new Error(helper.reason);
    await expect.poll(() => work.workSession(grant.deviceId)).toBeDefined();
    await expect
      .poll(async () => {
        const answer = await askDoor(dir, { verb: "resource-reporting" });
        return answer?.ok ? answer.resourceReporting?.enabled : undefined;
      })
      .toBe(false);
    await expect
      .poll(async () => (await askDoor(dir, { verb: "resource-reporting", enabled: true }))?.ok)
      .toBe(true);
    await expect
      .poll(() => reports?.view().some((row) => row.deviceId === grant.deviceId && row.enabled))
      .toBe(true);
    sample();
    await expect
      .poll(() => reports?.view())
      .toMatchObject([
        {
          deviceId: grant.deviceId,
          sameAsHome: true,
          priorities: { running: [0, 0, 0, 0], waiting: [0, 0, 0, 0] },
        },
      ]);
    await expect.poll(() => memory.mock.calls.length).toBeGreaterThan(0);
    expect(memory).toHaveBeenCalledWith(expect.objectContaining({ allowProcessTable: false }));
    expect(await askDoor(dir, { verb: "resource-reporting", enabled: false })).toMatchObject({
      ok: true,
    });
    await expect
      .poll(() => reports?.view())
      .toMatchObject([
        { deviceId: grant.deviceId, enabled: false, report: { status: "unavailable" } },
      ]);
    expect(reports.view()[0]?.priorities).toBeUndefined();
    expect(reports.view()[0]?.sameAsHome).toBeUndefined();
    const before = sampling.mock.calls.length;
    expect(await work.ask(grant.deviceId, PRIVATE_RESOURCE_ORDER, [])).toEqual({
      status: "unavailable",
    });
    expect(sampling).toHaveBeenCalledTimes(before);
  } finally {
    try {
      if (helper?.ok) await helper.run.stop();
    } finally {
      try {
        reports?.dispose();
      } finally {
        try {
          detach?.();
        } finally {
          sampling.mockRestore();
          if (previous === undefined) delete process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE;
          else process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE = previous;
        }
      }
    }
  }
});

it.each(["damaged", "obstructed"] as const)(
  "SCR-50 ignores a %s legacy reporting path in the running helper",
  async (legacy) => {
    const at = await home();
    const grant = await at.joinWork();
    const dir = scratchDir("resource-legacy-");
    new JoinedHome(dir).join(grant, 1734379200000);
    const path = join(dir, RESOURCE_REPORTING_FILE);
    if (legacy === "damaged") writeFileSync(path, '{"version":1,');
    else mkdirSync(path);
    const started = startHelper({
      dataDir: dir,
      homeFolder: scratchDir("resource-legacy-home-"),
      homeAddresses: () => [],
      interfaces: () => ({}),
      privateNetwork: () => false,
      system: { system: "linux", chip: "x64" },
      homeFirewall: async () => null,
      say: () => {},
      retryMs: [20],
    });
    if (!started.ok) throw new Error(started.reason);
    try {
      await expect.poll(() => started.run.state().contact).toBe("in-reach");
      await expect
        .poll(() => askDoor(dir, { verb: "resource-reporting" }))
        .toMatchObject({
          ok: true,
          resourceReporting: { enabled: false },
        });
      expect(await askDoor(dir, { verb: "resource-reporting", enabled: true })).toMatchObject({
        ok: true,
        resourceReporting: { enabled: true },
      });
      expect(await askDoor(dir, { verb: "resource-reporting", enabled: false })).toMatchObject({
        ok: true,
        resourceReporting: { enabled: false },
      });
    } finally {
      await started.run.stop();
    }
  },
);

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
