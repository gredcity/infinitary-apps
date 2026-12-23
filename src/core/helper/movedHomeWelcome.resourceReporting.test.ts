import { expect, it } from "vitest";
import type { WebSocket } from "ws";
import { home } from "../../../tests/helpers/connectionHome";
import { deferred } from "../../../tests/helpers/deferred";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ResourceReporting } from "../computers/resourceReporting";
import { dialHome } from "../devices/dial";
import { HomeLink } from "../devices/homeLink";
import { JoinedHome } from "../devices/joinedHome";
import { reportingHomeMoves } from "./movedHomeWork";

it("SCR-50 withdraws reporting when a suspended welcome names a later home", async () => {
  const at = await home();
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
  const paused = deferred<void>();
  const welcomed = deferred<void>();
  let socket: WebSocket | undefined;
  const moves = reportingHomeMoves(
    joined,
    undefined,
    () => {},
    () => {},
    () => false,
    reporting,
  );
  const link = new HomeLink({
    grant,
    ...moves,
    dial: async (dialing, _reached, signal) => {
      socket = await dialHome(dialing, { signal });
      socket.once("open", () => {
        socket?.pause();
        paused.resolve();
      });
      return socket;
    },
    onPush: () => {},
    onState: (state) => {
      if (state.contact === "in-reach") welcomed.resolve();
    },
  });
  try {
    link.start();
    await paused.promise;
    const enabled = reporting.set(true);
    const revokedAt: number[] = [];
    const unsubscribe = reporting.subscribe(() => {
      if (!reporting.state().enabled) revokedAt.push(joined.homeNumber());
    });
    expect(joined.homeNumber()).toBe(1);
    socket?.resume();
    await welcomed.promise;
    expect(joined.homeNumber()).toBe(2);
    expect(reporting.state().enabled).toBe(false);
    expect(reporting.state().revision).not.toBe(enabled.revision);
    expect(revokedAt).toEqual([1]);
    unsubscribe();
  } finally {
    socket?.resume();
    link.close();
  }
});
