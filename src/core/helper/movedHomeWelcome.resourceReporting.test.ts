import { expect, it, onTestFinished, vi } from "vitest";
import type { WebSocket } from "ws";
import { home, standInCore } from "../../../tests/helpers/connectionHome";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { reportResourcePermission } from "../computers/reportResourcePermission";
import { ResourceReporting } from "../computers/resourceReporting";
import { dialHome } from "../devices/dial";
import { HomeLink } from "../devices/homeLink";
import { JoinedHome } from "../devices/joinedHome";
import type { CoreDispatch } from "../dispatcher";
import { reportingHomeMoves } from "./movedHomeWork";

it.each([false, true])(
  "SCR-50 withdraws reporting at a later welcome, handed over: %s",
  async (handedOver) => {
    const standIn = standInCore();
    const received: unknown[] = [];
    const dispatch = (async (channel, args, actor) => {
      if (channel === "inf:work:resource-reporting" && Array.isArray(args)) {
        received.push(args[0]);
        return { ok: true };
      }
      return standIn.dispatch(channel, args, actor);
    }) as CoreDispatch;
    const at = await home({ dispatch });
    const grant = await at.join("work");
    at.pairing.raiseHomeNumber(2);
    const joined = new JoinedHome(scratchDir("reporting-welcome-"));
    joined.join(grant, 1734379200000);
    const reporting = new ResourceReporting(() => ({
      homePin: "home",
      deviceId: grant.deviceId,
      localPin: "local",
      joinedAt: 1734379200000,
      homeNumber: joined.homeNumber(),
    }));
    let paused = false;
    let welcomed = false;
    let socket: WebSocket | undefined;
    const moves = reportingHomeMoves(
      joined,
      undefined,
      () => {},
      () => {},
      () => handedOver,
      reporting,
    );
    const link = new HomeLink({
      grant,
      ...moves,
      dial: async (dialing, _reached, signal) => {
        socket = await dialHome(dialing, { signal });
        socket.once("open", () => {
          socket?.pause();
          paused = true;
        });
        return socket;
      },
      onPush: () => {},
      onState: (state) => {
        if (state.contact === "in-reach") welcomed = true;
        notice.reached();
      },
    });
    const notice = reportResourcePermission(reporting, link);
    onTestFinished(() => {
      socket?.resume();
      notice.stop();
      link.close();
    });
    try {
      link.start();
      await vi.waitFor(() => expect(paused).toBe(true), { timeout: 2_000 });
      await vi.waitFor(() => expect(at.connection.welcomedNow().work).toContain(grant.deviceId), {
        timeout: 2_000,
      });
      const enabled = reporting.set(true);
      const revokedAt: number[] = [];
      const unsubscribe = reporting.subscribe(() => {
        if (!reporting.state().enabled) revokedAt.push(joined.homeNumber());
      });
      expect(joined.homeNumber()).toBe(1);
      socket?.resume();
      await vi.waitFor(() => expect(welcomed).toBe(true), { timeout: 2_000 });
      await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 2_000 });
      expect(received).toEqual([expect.objectContaining({ enabled: false })]);
      expect(joined.homeNumber()).toBe(handedOver ? 1 : 2);
      expect(reporting.state().enabled).toBe(false);
      expect(reporting.state().revision).not.toBe(enabled.revision);
      expect(revokedAt).toEqual([1]);
      unsubscribe();
    } finally {
      socket?.resume();
      notice.stop();
      link.close();
    }
  },
);
