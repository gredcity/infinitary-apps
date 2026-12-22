import { CONNECTION_PATH } from "@shared/connection";
import { HOME_CAPABILITIES, PROTOCOL_VERSION } from "@shared/ipc";
import type { PrivateResourceReportsView } from "@shared/resources";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { homeSocketUrl, pinnedSocket } from "../devices/dial";
import type { CoreDispatch } from "../dispatcher";

it("SCR-50 replaces a blocked withdrawal after another computer's reading changes authority", async () => {
  let revision = 1;
  let snapshot: PrivateResourceReportsView = [
    {
      deviceId: "work-a",
      enabled: true,
      report: {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: 0.5,
        memoryTotalBytes: 17179869184,
      },
    },
    {
      deviceId: "work-b",
      enabled: true,
      report: {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 4,
        idleFraction: 0.5,
        memoryTotalBytes: 8589934592,
      },
    },
  ];
  const initial = structuredClone(snapshot);
  let ordinaryRequested: () => void = () => {};
  const ordinaryEntered = new Promise<void>((resolve) => {
    ordinaryRequested = resolve;
  });
  const dispatch = (async () => {
    ordinaryRequested();
    return {
      ok: true,
      version: "9.9.9",
      platform: "test-os",
      protocolVersion: PROTOCOL_VERSION,
      capabilities: [...HOME_CAPABILITIES],
    };
  }) as CoreDispatch;
  const at = await home({
    pieceBytes: 128,
    aheadTrips: 0,
    dispatch,
    resourceAuthority: () => String(revision),
    privateResourceSnapshot: () => snapshot,
  });
  const grant = await at.join();
  const socket = await pinnedSocket({ address: grant.at }, grant.homeKey, grant);
  const ws = new WebSocket(homeSocketUrl(grant.at, CONNECTION_PATH), {
    createConnection: () => socket,
    autoPong: false,
  });
  let blocking = false;
  let held: Buffer | undefined;
  let blocked: () => void = () => {};
  const waiting = new Promise<void>((resolve) => {
    blocked = resolve;
  });
  ws.on("ping", (data) => {
    if (!blocking) ws.pong(data);
    else {
      held = data;
      blocked();
    }
  });
  const view = await connectClient(grant, {
    open: async () => ws,
    changes: ["private-resource-reporting"],
  });
  try {
    blocking = true;
    at.events.emit("inf:devices:private-resources", snapshot);
    await waiting;
    snapshot = [
      { deviceId: "work-a", enabled: false, report: { status: "unavailable" } },
      {
        deviceId: "work-b",
        enabled: true,
        report: {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 4,
          idleFraction: 0.5,
          memoryTotalBytes: 8589934592,
        },
      },
    ];
    revision++;
    at.events.emit("inf:devices:private-resources", snapshot);
    const ordinary = view.invoke("inf:app:healthcheck", []);
    await ordinaryEntered;
    snapshot = [
      snapshot[0]!,
      {
        ...snapshot[1]!,
        report: {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 4,
          idleFraction: 0.25,
          memoryTotalBytes: 8589934592,
        },
      },
    ];
    revision++;
    at.events.emit("inf:devices:private-resources", snapshot);
    at.events.emit("inf:devices:private-resources", snapshot);
    blocking = false;
    if (!held) throw new Error("The send window did not fill");
    ws.pong(held);
    await expect
      .poll(() =>
        view.lives.some((live) => JSON.stringify(live.payload) === JSON.stringify(snapshot)),
      )
      .toBe(true);
    expect(view.lives.map((live) => live.payload)).toEqual([initial, snapshot]);
    expect((await ordinary).ok).toBe(true);
  } finally {
    await view.close();
  }
});
