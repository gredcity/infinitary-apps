import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 keeps resource reporting off until this computer opts in and binds it to its home", () => {
  const path = join(scratchDir("resource-reporting-"), "reporting.json");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  let current = authority;
  const reporting = new ResourceReporting(path, () => current);
  expect(reporting.state().enabled).toBe(false);
  const enabled = reporting.set(true);
  expect(enabled.enabled).toBe(true);
  expect(new ResourceReporting(path, () => authority).state().enabled).toBe(false);
  for (const changed of [
    { ...authority, homeNumber: 2 },
    { ...authority, homePin: "other-home-public-key" },
    { ...authority, localPin: "other-worker-public-key" },
    { ...authority, joinedAt: authority.joinedAt + 1 },
    { ...authority, deviceId: "other-work-computer" },
  ])
    expect(new ResourceReporting(path, () => changed).state().enabled).toBe(false);
  current = { ...authority, homeNumber: 2 };
  expect(reporting.state()).toMatchObject({ enabled: false });
  expect(reporting.state().revision).not.toBe(enabled.revision);
  current = authority;
  expect(reporting.state().enabled).toBe(false);
  const disabled = reporting.set(false);
  expect(disabled.enabled).toBe(false);
  expect(new ResourceReporting(path, () => authority).state().enabled).toBe(false);
});

it("SCR-50 does not restore an old enabled grant after withdrawal or a failed withdrawal write", () => {
  const path = join(scratchDir("resource-reporting-replay-"), "reporting.json");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(path, () => authority);
  reporting.set(true);
  const old = readFileSync(path);
  reporting.set(false);
  writeFileSync(path, old);
  expect(new ResourceReporting(path, () => authority).state().enabled).toBe(false);
  reporting.set(true);
  rmSync(path);
  mkdirSync(path);
  expect(() => reporting.set(false)).toThrow();
  expect(reporting.state().enabled).toBe(false);
  rmSync(path, { recursive: true });
  writeFileSync(path, old);
  expect(new ResourceReporting(path, () => authority).state().enabled).toBe(false);
});

it("SCR-50 notifies observers when reporting permission changes", () => {
  const path = join(scratchDir("resource-reporting-"), "reporting.json");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(path, () => authority);
  const states: boolean[] = [];
  const stop = reporting.subscribe(() => states.push(reporting.state().enabled));
  reporting.set(true);
  reporting.set(false);
  stop();
  reporting.set(true);
  expect(states).toEqual([false, true, false, false]);
});

it("SCR-50 treats a damaged or unrecognized local grant as off", () => {
  const path = join(scratchDir("resource-reporting-"), "reporting.json");
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  writeFileSync(path, '{"version":2,"enabled":true}');
  expect(new ResourceReporting(path, () => authority).state().enabled).toBe(false);
});
