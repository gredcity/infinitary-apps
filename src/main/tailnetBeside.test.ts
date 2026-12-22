import { EventEmitter } from "node:events";
import { join } from "node:path";
import { commandReaches } from "@core/axi/commandDoor";
import { TailnetInventory } from "@core/computers/tailnetInventory";
import { dialLocalDoor } from "@core/connection/localDoor";
import type { CoreServices } from "@core/coreServices";
import { type CoreDispatch, createCoreDispatcher } from "@core/dispatcher";
import type { HostCapabilities } from "@core/host";
import { TailnetClientStore } from "@core/integrations/tailnetClientStore";
import { TailnetProtectedTransport } from "@core/integrations/tailnetProtectedTransport";
import { createTailnetProvider } from "@core/integrations/tailnetProvider";
import { OwnWindow } from "@core/ownWindow";
import { TAILNET_OWNER_CHANNELS } from "@shared/channels/ownWindow";
import type { DeviceGrant } from "@shared/devices";
import { PROGRAM_ONLY_CHANNELS } from "@shared/ipc";
import { expect, it, vi } from "vitest";
import { besideShell, commandRun, JOINED } from "../../tests/helpers/besideShell";
import { connectClient } from "../../tests/helpers/connectionClient";
import { home } from "../../tests/helpers/connectionHome";
import { deferred } from "../../tests/helpers/deferred";
import { integrationKeys } from "../../tests/helpers/integrationKeys";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { stopEachTest, stops } from "../../tests/helpers/shellStandIns";
import { besideInventory } from "./tailnetBeside";

stopEachTest();

// SCR-50: installed apps open beside a background home, not a second core.
const configure = {
  kind: "configure",
  clientId: "synthetic-client",
  secret: "synthetic-secret",
  dedicated: true,
} as const;
const enable = { kind: "enable", network: "T1234CNTRL" } as const;
const device = { nodeId: "node-1", name: "Office desktop", connectedToControl: true };

async function background(options: { unverified?: boolean; older?: boolean } = {}) {
  const root = scratchDir("beside-tailnet-");
  const door = join(root, "door");
  const keys = integrationKeys();
  const confirm = vi.fn(async (_reason: string) => true);
  const listing = vi.fn(async () => new Response(JSON.stringify({ devices: [device] })));
  const transport = new TailnetProtectedTransport(
    keys.keys,
    async (_url, init) =>
      init.method === "POST"
        ? new Response(
            '{"access_token":"synthetic-token","token_type":"Bearer","expires_in":60,"scope":"devices:core:read"}',
          )
        : listing(),
    {
      label: "Inventory",
      operation: "Exchange",
      result: "Authorization",
      reason: "Read the selected network",
    },
  );
  const tailnet = createTailnetProvider(transport, Date.now, new TailnetClientStore(root));
  const tailnetInventory = new TailnetInventory(tailnet.inventory);
  stops.push(() => {
    tailnetInventory.dispose();
    tailnet.stop();
  });
  const ownWindow = new OwnWindow(() => {});
  const dispatch = createCoreDispatcher({
    services: { tailnet, tailnetInventory, paths: { userData: root } } as unknown as CoreServices,
    host: {
      app: { version: "1.0.0", platform: "darwin" },
      secrets: { authentication: { available: async () => true, confirm } },
    } as unknown as HostCapabilities,
    ownWindow,
    emit: () => {},
  });
  const other = commandRun();
  const crewAtDoor = vi.fn(async (): Promise<string | undefined> => undefined);
  const route = (async (channel, args, actor, viewer) => {
    if (channel === "inf:own-window:here" || channel.startsWith("inf:own-window:tailnet-")) {
      return dispatch(channel, args, actor, viewer);
    }
    return other.run.core.dispatch(channel, args, actor, viewer);
  }) as CoreDispatch;
  const at = await home({
    localDoor: door,
    localDoorRun: JOINED,
    dispatch: route,
    ...(options.unverified ? {} : { crewAtDoor }),
    ...(options.older ? { changes: [] } : {}),
    resourceAuthority: () => String(tailnet.revision()),
  });
  await at.connection.settled();
  const local = () =>
    connectClient({} as DeviceGrant, { as: "view", open: () => dialLocalDoor(door) });
  const app = besideShell(door);
  await app.start();
  const frame = { url: "app://infinitary/index.html" };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false });
  const api = (senderFrame = frame) => besideInventory(app.shell, { sender, senderFrame } as never);
  return { app, at, api, sender, local, crewAtDoor, confirm, listing, tailnet, tailnetInventory };
}

it("serves the installed owner's setup and inventory over the local door with a fresh confirmation per change", async () => {
  const { app, api, confirm, listing } = await background();
  expect(app.shell.core()).toBeNull();
  expect(await api().status()).toEqual({ available: true, configured: false, enabled: false });
  expect(await api().setup(configure)).toBe(true);
  expect(listing).not.toHaveBeenCalled();
  expect(await api().setup(enable)).toBe(true);
  expect(await api().inventory()).toMatchObject({ status: "current", devices: [device] });
  expect(listing).toHaveBeenCalledTimes(1);
  const before = app.pushes.length;
  expect(await api().setup({ kind: "disable" })).toBe(true);
  expect(app.pushes.slice(before)).toContainEqual({
    channel: "inf:tailnet:changed",
    payload: null,
  });
  expect(await api().inventory()).toEqual({ status: "unavailable", devices: [] });
  expect(await api().setup({ kind: "remove" })).toBe(true);
  expect(await api().status()).toEqual({ available: true, configured: false, enabled: false });
  expect(confirm).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(app.pushes)).not.toContain(configure.secret);
});

it("does not commit a declined confirmation, a subframe request or a confirmation from a replaced document", async () => {
  const { api, sender, confirm, tailnet } = await background();
  expect(await api({ url: sender.mainFrame.url }).setup(configure)).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(false);
  expect(await api().setup(configure)).toBe(false);
  for (const event of ["did-start-navigation", "destroyed", "render-process-gone"]) {
    const entered = deferred<void>();
    const approved = deferred<boolean>();
    confirm.mockImplementationOnce(() => {
      entered.resolve();
      return approved.promise;
    });
    const result = api().setup(configure);
    await entered.promise;
    sender.emit(event);
    approved.resolve(true);
    expect(await result).toBe(false);
    expect((await api().status()).configured).toBe(false);
    expect(sender.listenerCount(event)).toBe(0);
  }
  expect(tailnet.status().configured).toBe(false);
});

it("invalidates the document during an in-flight inventory exchange", async () => {
  const { api, sender, listing, crewAtDoor, tailnet } = await background();
  expect(await api().setup(configure)).toBe(true);
  const started = deferred<void>();
  const delayed = deferred<Response>();
  listing.mockImplementationOnce(() => {
    started.resolve();
    return delayed.promise;
  });
  const result = api().setup(enable);
  await started.promise;
  // A cancellation must already take effect before its slow caller lookup returns.
  const checking = deferred<void>();
  const checked = deferred<undefined>();
  crewAtDoor.mockImplementationOnce(() => {
    checking.resolve();
    return checked.promise;
  });
  sender.emit("did-start-navigation");
  await checking.promise;
  delayed.resolve(new Response(JSON.stringify({ devices: [device] })));
  try {
    expect(await result).toBe(false);
    expect(tailnet.inventory.selection()).toBeNull();
  } finally {
    checked.resolve(undefined);
  }
});

it("refuses every owner channel to paired, unregistered, crew, unreadable and command callers", async () => {
  const { local, at, crewAtDoor, confirm } = await background();
  const unregistered = await local();
  const registered = await local();
  const paired = await connectClient(await at.join());
  try {
    await registered.invoke("inf:own-window:here", []);
    for (const channel of TAILNET_OWNER_CHANNELS) {
      const args =
        channel === "inf:own-window:tailnet-confirm"
          ? [configure]
          : channel === "inf:own-window:tailnet-finish"
            ? ["78d3c242-69e0-4daa-98b3-a4790861342b", "apply"]
            : [];
      expect(commandReaches(channel)).toBe(false);
      expect(PROGRAM_ONLY_CHANNELS.has(channel)).toBe(true);
      await expect(paired.invoke(channel, args)).rejects.toThrow("answered only on");
      await expect(unregistered.invoke(channel, args)).rejects.toThrow("own window");
      crewAtDoor.mockResolvedValueOnce("A crew program cannot make this request.");
      await expect(registered.invoke(channel, args)).rejects.toThrow("crew program");
      crewAtDoor.mockRejectedValueOnce(new Error("unreadable"));
      await expect(registered.invoke(channel, args)).rejects.toThrow("could not be verified");
    }
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    await registered.close();
    await unregistered.close();
    await paired.close();
  }
});

it("allows only the registered socket to finish an exact setup once, without replay on a replacement socket", async () => {
  const { local, tailnet } = await background();
  const first = await local();
  const second = await local();
  try {
    await first.invoke("inf:own-window:here", []);
    const ticket = await first.invoke("inf:own-window:tailnet-confirm", [configure]);
    expect(ticket).toBeTruthy();
    const finish = "inf:own-window:tailnet-finish";
    await expect(second.invoke(finish, [ticket, "apply"])).rejects.toThrow("own window");
    const attempts = await Promise.all([
      first.invoke(finish, [ticket, "apply"]),
      first.invoke(finish, [ticket, "apply"]),
    ]);
    expect(attempts.sort()).toEqual([false, true]);
    expect(await first.invoke(finish, [ticket, "apply"])).toBe(false);
    const next = await first.invoke("inf:own-window:tailnet-confirm", [{ kind: "remove" }]);
    await second.invoke("inf:own-window:here", []);
    expect(await second.invoke(finish, [next, "apply"])).toBe(false);
    await first.invoke("inf:own-window:here", []);
    expect(await first.invoke(finish, [next, "apply"])).toBe(false);
    expect(tailnet.status().configured).toBe(true);
    expect(first.pushes).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

it("drops a late inventory read after the same frame starts navigating", async () => {
  const { api, sender, tailnetInventory } = await background();
  expect(await api().setup(configure)).toBe(true);
  expect(await api().setup(enable)).toBe(true);
  const entered = deferred<void>();
  const read = deferred<void>();
  vi.spyOn(tailnetInventory, "refresh").mockImplementationOnce(() => {
    entered.resolve();
    return read.promise;
  });
  const late = api().inventory();
  await entered.promise;
  sender.emit("did-start-navigation");
  read.resolve();
  expect(await late).toEqual({ status: "unavailable", devices: [] });
  expect((await api().inventory()).devices).toMatchObject([device]);
});

it.each(["unverified", "older"] as const)(
  "leaves inventory unavailable with an %s background home",
  async (reason) => {
    const { api, confirm, crewAtDoor } = await background({ [reason]: true });
    expect(await api().status()).toEqual({ available: false, configured: false, enabled: false });
    expect(await api().inventory()).toEqual({ status: "unavailable", devices: [] });
    expect(await api().setup(configure)).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    expect(crewAtDoor).not.toHaveBeenCalled();
  },
);

it("drops an unused ticket when its local connection closes", async () => {
  const { local, tailnet } = await background();
  const first = await local();
  await first.invoke("inf:own-window:here", []);
  const ticket = await first.invoke("inf:own-window:tailnet-confirm", [configure]);
  expect(ticket).toBeTruthy();
  await first.close();
  const next = await local();
  try {
    await next.invoke("inf:own-window:here", []);
    expect(await next.invoke("inf:own-window:tailnet-finish", [ticket, "apply"])).toBe(false);
    expect(tailnet.status().configured).toBe(false);
  } finally {
    await next.close();
  }
});

it("drops an exchange after replacement, even if the same socket registers again", async () => {
  const { api, local, listing, tailnet } = await background();
  expect(await api().setup(configure)).toBe(true);
  const started = deferred<void>();
  const delayed = deferred<Response>();
  listing.mockImplementationOnce(() => {
    started.resolve();
    return delayed.promise;
  });
  const owner = await local();
  const replacement = await local();
  try {
    await owner.invoke("inf:own-window:here", []);
    const ticket = await owner.invoke("inf:own-window:tailnet-confirm", [enable]);
    const finish = () => owner.invoke("inf:own-window:tailnet-finish", [ticket, "apply"]);
    const original = finish();
    await started.promise;
    const repeated = finish();
    await owner.invoke("inf:own-window:tailnet-status", []);
    await replacement.invoke("inf:own-window:here", []);
    await owner.invoke("inf:own-window:here", []);
    delayed.resolve(new Response(JSON.stringify({ devices: [device] })));
    expect(await original).toBe(false);
    expect(await repeated).toBe(false);
    expect(tailnet.inventory.selection()).toBeNull();
    expect(listing).toHaveBeenCalledTimes(1);
  } finally {
    await owner.close();
    await replacement.close();
  }
});

it("refuses an inventory answer if registration changes during the caller check", async () => {
  const { local, crewAtDoor } = await background();
  const first = await local();
  const second = await local();
  const entered = deferred<void>();
  const checked = deferred<undefined>();
  try {
    await first.invoke("inf:own-window:here", []);
    crewAtDoor.mockImplementationOnce(() => {
      entered.resolve();
      return checked.promise;
    });
    const pending = first.invoke("inf:own-window:tailnet-status", []);
    await entered.promise;
    await second.invoke("inf:own-window:here", []);
    await first.invoke("inf:own-window:here", []);
    checked.resolve(undefined);
    await expect(pending).rejects.toThrow("could not be verified");
  } finally {
    checked.resolve(undefined);
    await first.close();
    await second.close();
  }
});
