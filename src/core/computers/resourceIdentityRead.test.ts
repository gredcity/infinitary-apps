import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "./resourceReporting";
import { readResourceIdentity } from "./resourceIdentityRead";

const authority = {
  homePin: "home-key",
  deviceId: "work-device",
  localPin: "work-key",
  joinedAt: 1000,
  homeNumber: 1,
};
const identity = "a".repeat(64);

it("SCR-50 reads a grouping identity only for an authorized work session", async () => {
  const reporting = new ResourceReporting(
    join(scratchDir("resource-identity-"), "permission.json"),
    () => authority,
  );
  let calls = 0;
  let current = true;
  let guard: (() => boolean) | undefined;
  const session = {
    current: () => current,
    guard: (check: () => boolean) => {
      guard = check;
    },
  };
  const read = async () => {
    calls++;
    return identity;
  };
  expect(await readResourceIdentity(reporting, session, read)).toBeNull();
  expect(calls).toBe(0);
  reporting.set(true);
  expect(await readResourceIdentity(reporting, session, read)).toBe(identity);
  expect(guard?.()).toBe(true);
  current = false;
  expect(guard?.()).toBe(false);
  expect(await readResourceIdentity(reporting, session, read)).toBeNull();
  expect(calls).toBe(1);
});

it.each(["permission", "repeated-enable", "session"] as const)(
  "SCR-50 rejects a grouping identity if %s changes before it is returned",
  async (change) => {
    const reporting = new ResourceReporting(
      join(scratchDir("resource-identity-race-"), "permission.json"),
      () => authority,
    );
    reporting.set(true);
    let current = true;
    let release!: (value: string) => void;
    const held = new Promise<string>((resolve) => {
      release = resolve;
    });
    const pending = readResourceIdentity(reporting, { current: () => current }, () => held);
    if (change === "permission") {
      reporting.set(false);
      reporting.set(true);
    } else if (change === "repeated-enable") reporting.set(true);
    else current = false;
    release(identity);
    expect(await pending).toBeNull();
  },
);
