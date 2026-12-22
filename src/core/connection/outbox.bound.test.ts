import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { Outbox } from "./outbox";

it("SCR-50 drops a private view frame if permission changes before its first write", async () => {
  class Socket extends EventEmitter {
    readyState = WebSocket.OPEN;
    readonly sent: string[] = [];
    readonly pings: string[] = [];
    send(data: Buffer) {
      this.sent.push(data.toString("utf8"));
    }
    ping(data: string) {
      this.pings.push(data);
    }
  }
  const socket = new Socket();
  const out = new Outbox(socket as unknown as WebSocket, {
    pieceBytes: 16,
    aheadTrips: 2,
    aheadBytes: 64,
  });
  out.send("0123456789abcdef");
  let current = true;
  let rejected: Error | undefined;
  out.send(
    "private-view",
    (error) => {
      rejected = error;
    },
    "result",
    () => current,
  );
  current = false;
  const ping = socket.pings[0];
  if (!ping) throw new Error("Expected a ping for the full window");
  socket.emit("pong", Buffer.from(ping));
  await Promise.resolve();
  expect(socket.sent).toEqual(["0123456789abcdef"]);
  expect(rejected).toBeInstanceOf(Error);
});

it("SCR-50 refuses a bound order if its authority changes while the send window is full", async () => {
  class Socket extends EventEmitter {
    readyState = WebSocket.OPEN;
    readonly sent: string[] = [];
    readonly pings: string[] = [];
    send(data: Buffer) {
      this.sent.push(data.toString("utf8"));
    }
    ping(data: string) {
      this.pings.push(data);
    }
  }
  const socket = new Socket();
  const out = new Outbox(socket as unknown as WebSocket, {
    pieceBytes: 16,
    aheadTrips: 2,
    aheadBytes: 64,
  });
  out.send("0123456789abcdef");
  let authorized = true;
  let rejected: Error | undefined;
  out.sendOrder(
    "private-order",
    (error) => {
      rejected = error;
    },
    () => authorized,
  );
  expect(socket.sent).toEqual(["0123456789abcdef"]);
  authorized = false;
  const ping = socket.pings[0];
  if (!ping) throw new Error("Expected a ping for the full window");
  socket.emit("pong", Buffer.from(ping));
  await Promise.resolve();
  expect(socket.sent).toEqual(["0123456789abcdef"]);
  expect(rejected?.message).toBe("The order is no longer authorized.");
  expect(out.waitingOrder).toBe(0);
});
