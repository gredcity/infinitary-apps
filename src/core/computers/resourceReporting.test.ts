import { expect, it } from "vitest";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 keeps resource reporting off until this computer opts in and binds it to its home", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  let current = authority;
  const reporting = new ResourceReporting(() => current);
  expect(reporting.state().enabled).toBe(false);
  const enabled = reporting.set(true);
  expect(enabled.enabled).toBe(true);
  expect(new ResourceReporting(() => authority).state().enabled).toBe(false);
  for (const changed of [
    { ...authority, homeNumber: 2 },
    { ...authority, homePin: "other-home-public-key" },
    { ...authority, localPin: "other-worker-public-key" },
    { ...authority, joinedAt: authority.joinedAt + 1 },
    { ...authority, deviceId: "other-work-computer" },
  ]) {
    let active = authority;
    const instance = new ResourceReporting(() => active);
    const grant = instance.set(true);
    active = changed;
    const revoked = instance.state();
    expect(revoked.enabled).toBe(false);
    expect(revoked.revision).not.toBe(grant.revision);
    active = authority;
    expect(instance.state().enabled).toBe(false);
  }
  current = { ...authority, homeNumber: 2 };
  expect(reporting.state()).toMatchObject({ enabled: false });
  expect(reporting.state().revision).not.toBe(enabled.revision);
  current = authority;
  expect(reporting.state().enabled).toBe(false);
  const disabled = reporting.set(false);
  expect(disabled.enabled).toBe(false);
  expect(new ResourceReporting(() => authority).state().enabled).toBe(false);
});

it("SCR-50 gives each in-memory authorization a new revision", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(() => authority);
  const first = reporting.set(true);
  const withdrawn = reporting.set(false);
  const second = reporting.set(true);
  expect(first.enabled).toBe(true);
  expect(withdrawn.enabled).toBe(false);
  expect(second.enabled).toBe(true);
  expect(withdrawn.revision).not.toBe(first.revision);
  expect(second.revision).not.toBe(withdrawn.revision);
  expect(second.revision).not.toBe(first.revision);
  expect(new ResourceReporting(() => authority).state().enabled).toBe(false);
});

it("SCR-50 notifies observers when reporting permission changes", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(() => authority);
  const states: boolean[] = [];
  const stop = reporting.subscribe(() => states.push(reporting.state().enabled));
  reporting.set(true);
  reporting.set(false);
  stop();
  reporting.set(true);
  expect(states).toEqual([true, false]);
});

it("SCR-50 notifies withdrawal if reauthorization lacks a current home", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  let connected = true;
  const reporting = new ResourceReporting(() => (connected ? authority : null));
  reporting.set(true);
  const states: boolean[] = [];
  reporting.subscribe(() => states.push(reporting.state().enabled));
  connected = false;
  expect(() => reporting.set(true)).toThrow();
  expect(states).toEqual([false]);
  expect(reporting.state().enabled).toBe(false);
});

it("SCR-50 refuses reporting without a valid authority", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  const reporting = new ResourceReporting(() => ({ ...authority, homePin: "" }));
  expect(() => reporting.set(true)).toThrow();
  expect(reporting.state().enabled).toBe(false);
});
