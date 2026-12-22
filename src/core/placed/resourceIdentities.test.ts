import { expect, it } from "vitest";
import { ResourceIdentities } from "./resourceIdentities";

it("SCR-50 groups admitted users of one measured computer without exposing its identity", async () => {
  const identities = new ResourceIdentities();
  const hash = "a".repeat(64);
  await identities.refresh("home", true, true, async () => hash);
  await identities.refresh("other-user", true, true, async () => hash);
  expect(identities.groups(["home", "other-user"])).toEqual({
    groups: [
      { endpoint: "home", group: 1 },
      { endpoint: "other-user", group: 1 },
    ],
    partial: false,
  });
});

it("SCR-50 leaves denied, unsupported and reconnected endpoints unmatched", async () => {
  const identities = new ResourceIdentities();
  let finish: ((identity: string) => void) | undefined;
  const pending = identities.refresh(
    "work",
    true,
    true,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  identities.invalidate("work");
  finish?.("a".repeat(64));
  await pending;
  let called = false;
  await identities.refresh("denied", false, true, async () => {
    called = true;
    return "a".repeat(64);
  });
  await identities.refresh("old", true, false, async () => {
    called = true;
    return "a".repeat(64);
  });
  expect(called).toBe(false);
  expect(identities.groups(["work", "denied", "old"])).toEqual({
    groups: [
      { endpoint: "work", group: null },
      { endpoint: "denied", group: null },
      { endpoint: "old", group: null },
    ],
    partial: true,
  });
});
