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
