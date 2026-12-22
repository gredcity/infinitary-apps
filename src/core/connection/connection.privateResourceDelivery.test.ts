import { CONNECTION_PATH } from "@shared/connection";
import type { PrivateResourceReportsView } from "@shared/resources";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import { homeSocketUrl, pinnedSocket } from "../devices/dial";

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
  const at = await home({
    pieceBytes: 128,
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
    revision++;
    blocking = false;
    if (!held) throw new Error("The send window did not fill");
    ws.pong(held);
    await expect
      .poll(() =>
        view.lives.some((live) => JSON.stringify(live.payload) === JSON.stringify(snapshot)),
      )
      .toBe(true);
    expect(view.lives.at(-1)?.payload).toEqual(snapshot);
    expect((await view.invoke("inf:app:healthcheck", [])).ok).toBe(true);
  } finally {
    await view.close();
  }
});
