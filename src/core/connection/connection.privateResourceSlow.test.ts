import { CONNECTION_PATH } from "@shared/connection";
import {
  PRIVATE_RESOURCE_IDENTITY_ORDER,
  PRIVATE_RESOURCE_ORDER,
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
} from "@shared/resources";
import { afterEach, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { deferred } from "../../../tests/helpers/deferred";
import { PrivateResourceReports } from "../computers/privateResourceReports";
import { homeSocketUrl, pinnedSocket } from "../devices/dial";
import type { CoreDispatch } from "../dispatcher";
import { Outbox } from "./outbox";

afterEach(() => vi.restoreAllMocks());

it.each([false, true])(
  "SCR-50 delivers a queued answer across ordinary samples and identity renewal unless withdrawn: %s",
  async (withdraw) => {
    const session = {
      generation: Symbol("work"),
      changes: [
        "private-resource-reporting",
        "private-resource-priorities",
        "private-resource-identity",
      ],
    };
    const counts = { running: [1, 0, 0, 0], waiting: [0, 1, 0, 0] };
    const identity = "a".repeat(64);
    let time = 0;
    const ask = vi.fn(async (_id: string, channel: string) => {
      if (channel === PRIVATE_RESOURCE_IDENTITY_ORDER) return identity;
      if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER) return counts;
      if (channel !== PRIVATE_RESOURCE_ORDER) throw new Error(channel);
      return {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: time === 58_000 ? 0.625 : 0.5,
        memoryTotalBytes: 16000000000,
      };
    });
    const reports = new PrivateResourceReports(
      { workSession: () => session, onWorkSession: () => () => {}, ask },
      () => time,
      async () => identity,
      () => true,
      () => time,
    );
    reports.heard("work", true, "grant");
    const round = async (at: number) => {
      time = at;
      reports.refreshAll();
      await Promise.all([reports.refresh("work"), reports.refreshPriorities("work")]);
    };
    await round(0);
    await round(58_000);
    const original = reports.view();
    expect(original).toMatchObject([
      { report: { idleFraction: 0.625 }, priorities: counts, sameAsHome: true },
    ]);
    const at = await home({
      pieceBytes: 128,
      aheadTrips: 0,
      dispatch: (async (channel) => {
        if (channel !== "inf:devices:private-resources") throw new Error(channel);
        return reports.view();
      }) as CoreDispatch,
      resourceAuthority: () => String(reports.authorityRevision()),
      privateResourceSnapshot: () => reports.view(),
    });
    const grant = await at.join();
    const socket = await pinnedSocket({ address: grant.at }, grant.homeKey, grant);
    const ws = new WebSocket(homeSocketUrl(grant.at, CONNECTION_PATH), {
      createConnection: () => socket,
      autoPong: false,
    });
    let blocking = false;
    const blocked = deferred<void>();
    const held: Buffer[] = [];
    ws.on("ping", (data) => {
      if (blocking) {
        held.push(data);
        blocked.resolve();
      } else ws.pong(data);
    });
    const view = await connectClient(grant, {
      open: async () => ws,
      changes: [
        "private-resource-reporting",
        "private-resource-report-ages",
        "private-resource-authority-revision",
      ],
    });
    const queued = deferred<void>();
    const send = Outbox.prototype.send;
    vi.spyOn(Outbox.prototype, "send").mockImplementation(function (this: Outbox, ...args) {
      send.apply(this, args);
      if (args[2] === "result" && this.waiting > 0) queued.resolve();
    });
    try {
      blocking = true;
      at.events.emit("inf:devices:private-resources", original);
      await blocked.promise;
      const read = view.invoke("inf:devices:private-resources", []);
      await queued.promise;
      await round(60_000);
      await round(62_000);
      expect(
        ask.mock.calls.filter(([, channel]) => channel === PRIVATE_RESOURCE_IDENTITY_ORDER),
      ).toHaveLength(2);
      expect(reports.view()).toMatchObject([{ report: { idleFraction: 0.5 }, sameAsHome: true }]);
      if (withdraw) reports.heard("work", false, "withdrawn");
      blocking = false;
      for (const ping of held) ws.pong(ping);
      if (withdraw) await expect(read).rejects.toThrow("resource permission changed");
      else expect(await read).toEqual(original);
    } finally {
      reports.dispose();
      await view.close();
    }
  },
);

it("SCR-50 keeps the queued authority and payload revision equal across cache events until a grant boundary", async () => {
  vi.useFakeTimers();
  try {
    for (const event of ["sample", "timeout", "expiry", "repeat"] as const) {
      for (const boundary of ["withdraw", "renew", "session", "home", "stop"] as const) {
        const session = { generation: Symbol("work"), changes: ["private-resource-reporting"] };
        const reports = new PrivateResourceReports({
          workSession: () => session,
          onWorkSession: () => () => {},
          ask: async () =>
            event === "timeout"
              ? new Promise(() => {})
              : {
                  status: "sampled",
                  sampleMs: 250,
                  logicalCpus: 8,
                  idleFraction: 0.625,
                  memoryTotalBytes: 16000000000,
                },
        });
        try {
          reports.heard("work", true, "permission");
          const revision = reports.authorityRevision();
          const pending = reports.refresh("work");
          if (event === "timeout") await vi.advanceTimersByTimeAsync(5000);
          await pending;
          if (event === "expiry") await vi.advanceTimersByTimeAsync(10_000);
          if (event === "repeat") reports.heard("work", true, "permission");
          expect(reports.authorityRevision(), event).toBe(revision);
          expect(reports.view()[0]?.authorityRevision).toBe(revision);
          expect(reports.get("work").status).toBe(
            event === "timeout" || event === "expiry" ? "unavailable" : "sampled",
          );
          if (boundary === "session") reports.clear("work");
          else if (boundary === "home") reports.clearHomeIdentity();
          else if (boundary === "stop") reports.dispose();
          else reports.heard("work", boundary === "renew", "replacement");
          expect(reports.authorityRevision(), boundary).not.toBe(revision);
        } finally {
          reports.dispose();
        }
      }
    }
  } finally {
    vi.useRealTimers();
  }
});
