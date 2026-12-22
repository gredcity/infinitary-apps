import { join } from "node:path";
import { PRIVATE_RESOURCE_IDENTITY_ORDER } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { readPrivateResourceIdentity } from "./privateResourceIdentity";
import { readResourceIdentity } from "./resourceIdentityRead";
import { ResourceReporting } from "./resourceReporting";

afterEach(stopHomeLinks);

it("SCR-50 reads only a permitted identity from the current work session", async () => {
  const at = await home();
  const grant = await at.joinWork();
  const reporting = new ResourceReporting(
    join(scratchDir("private-resource-identity-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  const identity = "a".repeat(64);
  let delay = false;
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const receivedOrders: { channel: string; args: unknown }[] = [];
  const { link, until } = follow(grant, {
    changes: ["private-resource-identity"],
    onInvoke: async (channel, args, session) => {
      receivedOrders.push({ channel, args });
      if (channel !== PRIVATE_RESOURCE_IDENTITY_ORDER) return null;
      return readResourceIdentity(reporting, session, async () => {
        if (delay) {
          entered();
          await held;
        }
        return identity;
      });
    },
  });
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  let holdReceipt = false;
  let received!: () => void;
  let deliver!: () => void;
  const receipt = new Promise<void>((resolve) => {
    received = resolve;
  });
  const withheld = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  const sentOrders: Parameters<WorkDevices["ask"]>[] = [];
  const currentWork = {
    workSession: work.workSession.bind(work),
    ask: async (...args: Parameters<WorkDevices["ask"]>) => {
      sentOrders.push(args);
      const result = await work.ask(...args);
      if (holdReceipt) {
        received();
        await withheld;
      }
      return result;
    },
  };
  link.start();
  try {
    await until(() => link.state().contact === "in-reach");
    expect(await readPrivateResourceIdentity(currentWork, grant.deviceId)).toBeNull();
    reporting.set(true);
    expect(await readPrivateResourceIdentity(currentWork, grant.deviceId)).toBe(identity);
    const session = work.workSession(grant.deviceId);
    expect(session).toBeDefined();
    expect(sentOrders).toEqual([
      [grant.deviceId, PRIVATE_RESOURCE_IDENTITY_ORDER, [], { binding: session?.generation }],
      [grant.deviceId, PRIVATE_RESOURCE_IDENTITY_ORDER, [], { binding: session?.generation }],
    ]);
    expect(receivedOrders).toEqual([
      { channel: PRIVATE_RESOURCE_IDENTITY_ORDER, args: [] },
      { channel: PRIVATE_RESOURCE_IDENTITY_ORDER, args: [] },
    ]);
    delay = true;
    const pending = readPrivateResourceIdentity(currentWork, grant.deviceId);
    await started;
    reporting.set(false);
    reporting.set(true);
    release();
    expect(await pending).toBeNull();
    delay = false;
    holdReceipt = true;
    const late = readPrivateResourceIdentity(currentWork, grant.deviceId);
    await receipt;
    detach();
    deliver();
    expect(await late).toBeNull();
  } finally {
    release();
    deliver();
    link.close();
    detach();
  }
});
