import { dialHome } from "@core/devices/dial";
import { JoinedHome } from "@core/devices/joinedHome";
import type { UpdateChecker } from "@core/update/updateChecker";
import { expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { home } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ViewBackend } from "./viewBackend";

it("SCR-50 asks the shown view to reconcile home permission when its link returns", async () => {
  const at = await home();
  const grant = await at.join("view", "Test computer");
  const sockets: WebSocket[] = [];
  const broadcast = vi.fn();
  const connected = vi.fn();
  const view = new ViewBackend({
    joined: new JoinedHome(scratchDir("view-permission-return-")),
    record: { version: 1, grant, name: null, joinedAt: 1 },
    broadcast,
    onConnected: connected,
    notifications: { supported: () => false, focused: () => true, show: () => {} },
    onThisMac: () => {},
    onRemoved: () => {},
    updates: {} as UpdateChecker,
    dial: async (dialing, reached) => {
      const socket = await dialHome(dialing, { reached });
      sockets.push(socket);
      return socket;
    },
  });
  try {
    await expect.poll(() => connected.mock.calls.length, { timeout: 4000 }).toBe(1);
    sockets.at(-1)?.terminate();
    await expect.poll(() => connected.mock.calls.length, { timeout: 4000 }).toBe(2);
    expect(
      broadcast.mock.calls.filter(
        ([channel]) => channel === "inf:devices:home-resource-permission",
      ),
    ).toEqual([
      ["inf:devices:home-resource-permission", false],
      ["inf:devices:home-resource-permission", false],
    ]);
  } finally {
    view.dispose();
  }
});

it("SCR-50 reconciles permission after a grace dial fails and contact is lost", async () => {
  const at = await home();
  const grant = await at.join("view", "Test computer");
  const sockets: WebSocket[] = [];
  const broadcast = vi.fn();
  const connected = vi.fn();
  let blockRedial = false;
  let refused = 0;
  const view = new ViewBackend({
    joined: new JoinedHome(scratchDir("view-permission-prolonged-")),
    record: { version: 1, grant, name: null, joinedAt: 1 },
    broadcast,
    onConnected: connected,
    notifications: { supported: () => false, focused: () => true, show: () => {} },
    onThisMac: () => {},
    onRemoved: () => {},
    updates: {} as UpdateChecker,
    dial: async (dialing, reached) => {
      if (blockRedial) {
        refused++;
        throw new Error("Synthetic unavailable home");
      }
      const socket = await dialHome(dialing, { reached });
      sockets.push(socket);
      return socket;
    },
  });
  const permissionClears = () =>
    broadcast.mock.calls.filter(
      ([channel, payload]) =>
        channel === "inf:devices:home-resource-permission" && payload === false,
    ).length;
  try {
    await expect.poll(() => connected.mock.calls.length, { timeout: 4000 }).toBe(1);
    blockRedial = true;
    sockets.at(-1)?.terminate();
    await expect.poll(() => refused, { timeout: 4000 }).toBeGreaterThan(0);
    await expect
      .poll(
        () => {
          const thisMac = view.thisMac();
          return thisMac.role === "view" ? thisMac.contact : undefined;
        },
        { timeout: 4000 },
      )
      .toBe("lost");
    expect(permissionClears()).toBe(1);
    blockRedial = false;
    await expect.poll(() => connected.mock.calls.length, { timeout: 10000 }).toBe(2);
    expect(permissionClears()).toBe(2);
  } finally {
    view.dispose();
  }
});
