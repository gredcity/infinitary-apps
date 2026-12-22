import type { HomeLink, HomeLinkOptions } from "@core/devices/homeLink";
import { expect, it, vi } from "vitest";
import { LocalWindow } from "./localWindow";

it("SCR-50 forwards home permission and clears it on a local link drop and return", () => {
  let callbacks: HomeLinkOptions | undefined;
  const broadcast = vi.fn();
  const window = new LocalWindow({
    door: "/unused",
    broadcast,
    link: (options) => {
      callbacks = options;
      return { start: () => {}, close: () => {} } as unknown as HomeLink;
    },
  });
  try {
    callbacks?.onCaughtUp?.("reload");
    callbacks?.onLive?.("inf:devices:home-resource-permission", true);
    callbacks?.onDropped?.();
    callbacks?.onCaughtUp?.("replay");
    expect(
      broadcast.mock.calls.filter(
        ([channel]) => channel === "inf:devices:home-resource-permission",
      ),
    ).toEqual([
      ["inf:devices:home-resource-permission", true, false],
      ["inf:devices:home-resource-permission", false, false],
      ["inf:devices:home-resource-permission", false, false],
    ]);
  } finally {
    window.close();
  }
});
