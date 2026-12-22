import type { HomeLinkOptions } from "@core/devices/homeLink";
import { JoinedHome } from "@core/devices/joinedHome";
import type { UpdateChecker } from "@core/update/updateChecker";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { VIEW_PUSHES, ViewBackend } from "./viewBackend";

it("SCR-50 forwards permission changes and drops only from the shown home", () => {
  expect(VIEW_PUSHES.has("inf:devices:home-resource-permission")).toBe(true);
  for (const background of [false, true]) {
    let callbacks: HomeLinkOptions | undefined;
    const broadcast = vi.fn();
    const view = new ViewBackend({
      joined: new JoinedHome(scratchDir("view-permission-")),
      record: {
        version: 1,
        grant: {
          at: "127.0.0.1:1",
          homeKey: "unused",
          deviceId: "view",
          kind: "view",
          key: "unused",
          cert: "unused",
        },
        name: null,
        joinedAt: 1,
      },
      background,
      broadcast,
      notifications: { supported: () => false, focused: () => true, show: () => {} },
      onThisMac: () => {},
      onRemoved: () => {},
      updates: {} as UpdateChecker,
      link: (options) => {
        callbacks = options;
        return { start: () => {}, close: () => {} } as never;
      },
    });
    try {
      callbacks?.onLive?.("inf:devices:home-resource-permission", true);
      callbacks?.onDropped?.();
      const permission = broadcast.mock.calls.filter(
        ([channel]) => channel === "inf:devices:home-resource-permission",
      );
      expect(permission).toEqual(
        background
          ? []
          : [
              ["inf:devices:home-resource-permission", true],
              ["inf:devices:home-resource-permission", false],
            ],
      );
    } finally {
      view.dispose();
    }
  }
});
