import { expect, it } from "vitest";
import { LocalApprovals } from "../secrets/approvals";
import { TailnetLocalSetup } from "./tailnetLocalSetup";
import type { TailnetProvider } from "./tailnetProvider";

it("SCR-50 refuses a superseded local inventory confirmation", async () => {
  let finish!: (confirmed: boolean) => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const calls: string[] = [];
  let revision = 0;
  const provider: TailnetProvider = {
    inventory: {
      selection: () => null,
      subscribe: () => () => {},
      read: async () => ({ kind: "unavailable", reason: "authorization-unavailable" }),
    },
    revision: () => revision,
    stop: () => {},
    status: () => ({ configured: false, enabled: false }),
    configure: async () => false,
    enable: async () => {
      calls.push("enable");
      return { kind: "error", reason: "authorization-failed" };
    },
    disable: async () => {
      calls.push("disable");
      revision++;
      return true;
    },
    remove: async () => false,
    resume: async () => ({ kind: "unavailable", reason: "authorization-unavailable" }),
    retryCleanup: async () => {},
  };
  const approvals = new LocalApprovals(
    {
      available: async () => true,
      confirm: async (reason) => {
        if (reason === "enable")
          return new Promise<boolean>((resolve) => {
            finish = resolve;
            started();
          });
        return true;
      },
    },
    () => 0,
  );
  const window = {};
  const setup = new TailnetLocalSetup(
    provider,
    approvals,
    () => window,
    { configure: "configure", enable: "enable", disable: "disable", remove: "remove" },
    () => 0,
  );
  const pending = setup.enable("example.ts.net");
  await entered;
  expect(await setup.disable()).toBe(true);
  finish(true);
  expect(await pending).toBe(false);
  expect(calls).toEqual(["disable"]);
});
