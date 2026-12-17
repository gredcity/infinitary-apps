import { describe, expect, it } from "vitest";
import {
  parseTailnetDevices,
  TailnetInventoryController,
  unavailableTailnetInventory,
} from "./tailnetInventory";

describe("the approved Tailscale inventory authorization boundary", () => {
  it("uses provider nodeId rather than the legacy device id and rejects duplicates", () => {
    const device = {
      id: "123456789",
      nodeId: "nBcdef1CNTRL",
      name: "example.tailnet.ts.net",
      connectedToControl: true,
      lastSeen: null,
      os: "linux",
    };
    expect(parseTailnetDevices({ devices: [device] })).toEqual([
      {
        nodeId: "nBcdef1CNTRL",
        name: "example.tailnet.ts.net",
        connectedToControl: true,
        lastSeen: null,
        os: "linux",
      },
    ]);
    expect(parseTailnetDevices({ devices: [device, device] })).toBeNull();
    expect(parseTailnetDevices({ devices: [{ id: "123456789", name: "example" }] })).toBeNull();
  });

  it("notifies the other subscribers even when one throws during revocation", () => {
    const inventory = new TailnetInventoryController(async () => ({ devices: [] }));
    const received: (string | null)[] = [];
    inventory.subscribe(() => {
      throw new Error("Synthetic subscriber failure");
    });
    inventory.subscribe((selection) => received.push(selection?.namespace ?? null));
    inventory.replaceVerified("T1234CNTRL");
    inventory.replaceVerified(null);
    expect(received).toEqual(["T1234CNTRL", null]);
    expect(inventory.selection()).toBeNull();
  });

  it("invalidates late results across revocation and selection changes", async () => {
    let finish!: (value: unknown) => void;
    const calls: string[] = [];
    const inventory = new TailnetInventoryController((namespace) => {
      calls.push(namespace);
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const notices: (string | null)[] = [];
    const unsubscribe = inventory.subscribe((selection) =>
      notices.push(selection?.revision ?? null),
    );
    inventory.replaceVerified("example.com");
    const first = inventory.selection();
    if (!first) throw new Error("Missing synthetic selection");
    const pending = inventory.read(first);
    inventory.replaceVerified("other.example");
    inventory.replaceVerified("example.com");
    const current = inventory.selection();
    if (!current) throw new Error("Missing synthetic selection");
    expect(current.revision).not.toBe(first.revision);
    finish({ devices: [{ nodeId: "nBcdef1CNTRL", name: "example" }] });
    expect((await pending).kind).toBe("unavailable");
    expect((await inventory.read(first)).kind).toBe("unavailable");
    expect(calls).toEqual(["example.com"]);
    inventory.replaceVerified(null);
    expect(inventory.selection()).toBeNull();
    expect(notices).toEqual([first.revision, expect.any(String), current.revision, null]);
    unsubscribe();
  });

  it("returns validated inventory and discards a failure after revocation", async () => {
    let reject!: (reason: Error) => void;
    let next = false;
    const inventory = new TailnetInventoryController(async () => {
      if (next)
        return new Promise((_, fail) => {
          reject = fail;
        });
      return { devices: [{ nodeId: "nBcdef1CNTRL", name: "example", connectedToControl: false }] };
    });
    inventory.replaceVerified("example.com");
    const selection = inventory.selection();
    if (!selection) throw new Error("Missing synthetic selection");
    expect(await inventory.read(selection)).toEqual({
      kind: "success",
      selection,
      devices: [
        {
          nodeId: "nBcdef1CNTRL",
          name: "example",
          connectedToControl: false,
          lastSeen: null,
          os: null,
        },
      ],
    });
    next = true;
    const pending = inventory.read(selection);
    inventory.replaceVerified(null);
    reject(new Error("disconnected"));
    expect((await pending).kind).toBe("unavailable");
  });

  it("does not accept caller-supplied selection as authority", async () => {
    const inventory = unavailableTailnetInventory();
    expect(inventory.selection()).toBeNull();
    expect(
      await inventory.read({
        namespace: "example.com",
        revision: "untrusted",
        scope: "devices:core:read",
      }),
    ).toEqual({
      kind: "unavailable",
      reason: "authorization-unavailable",
    });
  });
});
