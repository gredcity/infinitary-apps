import { join } from "node:path";
import { PRIVATE_RESOURCE_PRIORITIES_ORDER } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { PrivateResourceReports } from "./privateResourceReports";
import { readResourcePriorities } from "./resourcePriorityRead";
import { ResourceReporting } from "./resourceReporting";

afterEach(stopHomeLinks);

it("SCR-50 clears private work priority counts on withdrawal and rejects an old response", async () => {
  const at = await home();
  const grant = await at.joinWork();
  const reporting = new ResourceReporting(
    join(scratchDir("private-priorities-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  const runs = [
    {
      id: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
      taskId: "build",
      demand: { cpu: 2, memoryBytes: 4294967296 },
      state: "running",
      ahead: 0,
      priority: 0,
    },
    {
      id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
      taskId: "index",
      demand: { cpu: 1, memoryBytes: 2147483648 },
      state: "waiting",
      ahead: 0,
      priority: 3,
    },
  ];
  const receivedOrders: { channel: string; args: unknown }[] = [];
  const { link, until } = follow(grant, {
    changes: ["private-resource-priorities"],
    onInvoke: async (channel, args, session) => {
      receivedOrders.push({ channel, args });
      if (channel !== PRIVATE_RESOURCE_PRIORITIES_ORDER) return null;
      return readResourcePriorities(reporting, session, () => ({ runs }));
    },
  });
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  let hold = false;
  let received!: () => void;
  let release!: () => void;
  const receipt = new Promise<void>((resolve) => {
    received = resolve;
  });
  const withheld = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sentOrders: Parameters<WorkDevices["ask"]>[] = [];
  const currentWork = {
    workSession: work.workSession.bind(work),
    onWorkSession: work.onWorkSession.bind(work),
    ask: async (...args: Parameters<WorkDevices["ask"]>) => {
      sentOrders.push(args);
      const result = await work.ask(...args);
      if (hold) {
        received();
        await withheld;
      }
      return result;
    },
  };
  const reports = new PrivateResourceReports(currentWork);
  link.start();
  try {
    await until(() => link.state().contact === "in-reach");
    reporting.set(true);
    reports.heard(grant.deviceId, true, "first-grant");
    await reports.refreshPriorities(grant.deviceId);
    const session = work.workSession(grant.deviceId);
    expect(session).toBeDefined();
    expect(sentOrders).toEqual([
      [grant.deviceId, PRIVATE_RESOURCE_PRIORITIES_ORDER, [], { binding: session?.generation }],
    ]);
    expect(receivedOrders).toEqual([{ channel: PRIVATE_RESOURCE_PRIORITIES_ORDER, args: [] }]);
    expect(reports.view()[0]?.priorities).toEqual({
      running: [1, 0, 0, 0],
      waiting: [0, 0, 0, 1],
    });
    hold = true;
    const pending = reports.refreshPriorities(grant.deviceId);
    await receipt;
    reporting.set(false);
    reports.heard(grant.deviceId, false, "withdrawn-grant");
    expect(reports.view()[0]?.priorities).toBeUndefined();
    release();
    await pending;
    expect(reports.view()[0]?.priorities).toBeUndefined();
  } finally {
    release();
    reports.dispose();
    link.close();
    detach();
  }
});
