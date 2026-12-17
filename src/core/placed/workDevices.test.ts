import { PROTOCOL_VERSION } from "@shared/ipc";
import { describe, expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { WorkDeviceContact, WorkDeviceVersion } from "../connection/connection";
import { type WorkDeviceLink, WorkDevices } from "./workDevices";

function link(held: (string | null)[]): WorkDeviceLink {
  return {
    ask: async () => {
      throw new Error("not asked here");
    },
    onWorkDevice: () => () => {},
    onViewDevice: () => () => {},
    hold: (why) => {
      held.push(why);
    },
  };
}

describe("selected work-session binding for the resource dashboard", () => {
  it("refuses a bound request when the attached link cannot enforce it", async () => {
    const devices = new WorkDevices();
    devices.attach(link([]));
    await expect(
      devices.ask("work", "inf:session:roster", [], { binding: Symbol() }),
    ).rejects.toThrow("out of reach");
  });

  it("invalidates A→B→A and rejects a late answer from the original selection", async () => {
    const at = await home();
    const grant = await at.join("work", "Mac mini");
    let answer!: (value: unknown) => void;
    const a = await connectClient(grant, {
      changes: [],
      answer: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const devices = new WorkDevices();
    const seen: (symbol | undefined)[] = [];
    devices.onWorkSession((_id, session) => seen.push(session?.generation));
    const detach = devices.attach(at.connection);
    const first = devices.workSession(grant.deviceId)!;
    const pending = devices.ask(grant.deviceId, "inf:session:roster", [], {
      binding: first.generation,
    });
    await expect.poll(() => a.asked.length).toBe(1);
    const b = await connectClient(grant, { changes: ["resource-identity"], answer: () => [] });
    const second = devices.workSession(grant.deviceId)!;
    expect(second.changes).toEqual(["resource-identity"]);
    expect(second.generation).not.toBe(first.generation);
    await expect(devices.ask(grant.deviceId, "inf:session:roster", [])).resolves.toEqual([]);
    await expect(
      devices.ask(grant.deviceId, "inf:session:roster", [], { binding: first.generation }),
    ).rejects.toThrow();
    await b.close();
    await expect
      .poll(() => devices.workSession(grant.deviceId)?.generation)
      .not.toBe(second.generation);
    const third = devices.workSession(grant.deviceId)!;
    expect(third.generation).not.toBe(first.generation);
    expect(seen).toEqual([first.generation, second.generation, third.generation]);
    answer([]);
    await expect(pending).rejects.toThrow();
    devices.hold("Moving");
    expect(devices.workSession(grant.deviceId)).toBeUndefined();
    devices.hold(null);
    const beforeDetach = devices.workSession(grant.deviceId)!;
    expect(beforeDetach.generation).not.toBe(third.generation);
    detach();
    expect(devices.workSession(grant.deviceId)).toBeUndefined();
    expect(seen.at(-1)).toBeUndefined();
    const detachAgain = devices.attach(at.connection);
    expect(devices.workSession(grant.deviceId)?.generation).not.toBe(beforeDetach.generation);
    await expect(
      devices.ask(grant.deviceId, "inf:session:roster", [], { binding: beforeDetach.generation }),
    ).rejects.toThrow();
    detachAgain();
    await a.close();
  });
});

describe("the hold a moving first mate puts on its connection", () => {
  // A home that stopped mid-move and launched again holds before its
  // connection starts (docs/devices.md, "The stop").
  it("holds a connection attached after the hold from its start, and lets it go on null", () => {
    const devices = new WorkDevices();
    devices.hold("Your first mate is moving to Mac mini. Try again once it has.");
    const held: (string | null)[] = [];
    devices.attach(link(held));
    expect(held).toEqual(["Your first mate is moving to Mac mini. Try again once it has."]);
    devices.hold(null);
    const later: (string | null)[] = [];
    devices.attach(link(later));
    expect(held.at(-1)).toBeNull();
    expect(later).toEqual([]);
  });
});

describe("a computer welcomed before the connection is attached", () => {
  // The home attaches its connection only once its window opened (src/main/shell.ts);
  // a computer that reconnected meanwhile read in reach on its own side while the
  // home's Devices row said out of reach and every part refused it orders.
  it("is in reach with its version, takes orders, and still goes, once attached", async () => {
    const at = await home();
    const workGrant = await at.join("work", "Mac mini");
    const viewGrant = await at.join("view", "MacBook Pro");
    const work = await connectClient(workGrant, { appVersion: "0.1.30", answer: () => [] });
    const view = await connectClient(viewGrant);
    const devices = new WorkDevices();
    const heard: { contact: WorkDeviceContact; version: WorkDeviceVersion | undefined }[] = [];
    devices.onWorkDevice((contact) =>
      heard.push({ contact, version: devices.version(contact.deviceId) }),
    );
    // What listens for versions hears it too: the one way a hold for that
    // computer's app update learns it is installed (INF-5578).
    const versions: [string, WorkDeviceVersion | null][] = [];
    devices.onVersion((deviceId, reported) => versions.push([deviceId, reported]));
    devices.attach(at.connection);
    const version = { contract: PROTOCOL_VERSION, app: "0.1.30", takesWork: true };
    expect(versions).toEqual([[workGrant.deviceId, version]]);
    // Heard as its welcome tells it: its version first, then in reach.
    expect(heard).toEqual([
      { contact: { deviceId: workGrant.deviceId, contact: "in-reach" }, version },
    ]);
    expect(devices.inReach(workGrant.deviceId)).toBe(true);
    expect(devices.controlling(viewGrant.deviceId)).toBe(true);
    await expect(devices.ask(workGrant.deviceId, "inf:session:roster", [])).resolves.toEqual([]);
    await work.close();
    await view.close();
    await expect.poll(() => devices.inReach(workGrant.deviceId)).toBe(false);
    await expect.poll(() => devices.controlling(viewGrant.deviceId)).toBe(false);
    expect(devices.version(workGrant.deviceId)).toBeUndefined();
  });
});
