import { expect, it } from "vitest";
import { integrationKeys } from "../../tests/helpers/integrationKeys";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { TailnetClientStore } from "../core/integrations/tailnetClientStore";
import { TailnetProtectedTransport } from "../core/integrations/tailnetProtectedTransport";
import { createTailnetProvider } from "../core/integrations/tailnetProvider";
import { TailnetWindowSetup } from "./tailnetSetup";

it("SCR-50 binds inventory setup and opt-in to the confirming local document", async () => {
  const keys = integrationKeys();
  let requests = 0;
  let holdList = false;
  let listEntered!: () => void;
  let releaseList!: () => void;
  const listWaiting = new Promise<void>((resolve) => {
    listEntered = resolve;
  });
  const listHeld = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  const transport = new TailnetProtectedTransport(
    keys.keys,
    async (_url, init) => {
      requests++;
      if (init.method !== "POST" && holdList) {
        listEntered();
        await listHeld;
      }
      return init.method === "POST"
        ? new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
          )
        : new Response(
            '{"devices":[{"nodeId":"node-1","name":"Office desktop","connectedToControl":true}]}',
          );
    },
    {
      label: "Tailscale inventory",
      operation: "Exchange",
      result: "Inventory authorization",
      reason: "Read the selected network",
    },
  );
  const provider = createTailnetProvider(
    transport,
    Date.now,
    new TailnetClientStore(scratchDir("tailnet-window-")),
  );
  let active = true;
  let finish!: (confirmed: boolean) => void;
  let entered!: () => void;
  let hold = false;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const setup = new TailnetWindowSetup(
    provider,
    {
      available: async () => true,
      confirm: async () =>
        hold
          ? new Promise<boolean>((resolve) => {
              finish = resolve;
              entered();
            })
          : true,
    },
    { configure: "configure", enable: "enable", disable: "disable", remove: "remove" },
  );
  const window = { document: {}, current: () => active };
  expect(await setup.configure(window, "synthetic-client", "synthetic-secret", true)).toBe(true);
  expect(requests).toBe(0);
  hold = true;
  const pending = setup.enable(window, "T1234CNTRL");
  await waiting;
  active = false;
  finish(true);
  expect(await pending).toBe(false);
  expect(requests).toBe(0);
  active = true;
  hold = false;
  holdList = true;
  const late = setup.enable(window, "T1234CNTRL");
  await listWaiting;
  active = false;
  releaseList();
  expect(await late).toBe(false);
  expect(provider.inventory.selection()).toBeNull();
  expect(requests).toBe(2);
  active = true;
  holdList = false;
  expect(await setup.enable(window, "T1234CNTRL")).toBe(true);
  expect(requests).toBe(4);
  expect(provider.inventory.selection()).not.toBeNull();
  expect(await setup.disable(window)).toBe(true);
  expect(provider.inventory.selection()).toBeNull();
  expect(await setup.remove(window)).toBe(true);
});
