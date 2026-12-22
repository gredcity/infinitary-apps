import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../../../tests/helpers/deferred";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { DeviceOutOfReachError } from "../connection/connection";
import { reportResourcePermission } from "./reportResourcePermission";
import { ResourceReporting } from "./resourceReporting";

afterEach(stopHomeLinks);

it.each([false, true])(
  "SCR-50 delayed off beside an outstanding order, prior grant: %s",
  async (granted) => {
    const held = deferred<void>();
    const roster = deferred<void>();
    const entered = deferred<void>();
    const off = deferred<void>();
    const at = await home({
      onWorkReporting: (_id, enabled) => {
        if (!enabled) {
          off.resolve();
          return held.promise;
        }
      },
    });
    const grant = await at.joinWork();
    const reporting = new ResourceReporting("unused", () => ({
      homePin: "home",
      deviceId: grant.deviceId,
      localPin: "worker",
      joinedAt: 1000,
      homeNumber: 1,
    }));
    const answer = { tasksDir: "/work/tasks", tasks: [] };
    const { link, until } = follow(grant, {
      onInvoke: async (channel) => {
        if (channel !== "inf:session:roster") throw new Error(channel);
        entered.resolve();
        await roster.promise;
        return answer;
      },
    });
    link.start();
    await until(() => link.state().contact === "in-reach");
    const welcome = link.connection()?.welcome;
    const notices = reportResourcePermission(reporting, link);
    try {
      if (granted) {
        reporting.set(true);
        // A later answer on the same socket fences the accepted enable.
        await until(() =>
          at.asked.some(({ channel }) => channel === "inf:work:resource-reporting"),
        );
        at.answerWork();
        await link.invoke("inf:work:progress", [
          { task: "t1", callId: "call-1", text: "Working." },
        ]);
      }
      const read = at
        .connection()
        .ask(grant.deviceId, "inf:session:roster", [])
        .catch((error: unknown) => error);
      await entered.promise;
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      if (granted) reporting.set(false);
      else notices.reached();
      await off.promise;
      await vi.advanceTimersByTimeAsync(2_000);
      vi.useRealTimers();
      roster.resolve();
      if (granted) expect(await read).toBeInstanceOf(DeviceOutOfReachError);
      else {
        expect(await read).toEqual(answer);
        expect(link.connection()?.welcome).toBe(welcome);
      }
    } finally {
      vi.useRealTimers();
      notices.stop();
      held.resolve();
      roster.resolve();
      link.close();
    }
  },
);
