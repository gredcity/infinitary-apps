import { join } from "node:path";
import { PRIVATE_RESOURCE_ORDER } from "@shared/resources";
import { afterEach, expect, it } from "vitest";
import { follow, home, stopHomeLinks } from "../../../tests/helpers/homeLinkHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { WorkDevices } from "../placed/workDevices";
import { ResourceReporting } from "./resourceReporting";
import { readResourceReporting } from "./resourceReportingRead";
import { readPrivateResources } from "./privateResourceReader";

afterEach(stopHomeLinks);

it("SCR-50 accepts only a permitted aggregate report on the current work connection", async () => {
  const at = await home();
  const grant = await at.joinWork();
  const reporting = new ResourceReporting(
    join(scratchDir("private-resource-wire-"), "permission.json"),
    () => ({
      homePin: "home-key",
      deviceId: grant.deviceId,
      localPin: "work-key",
      joinedAt: 1000,
      homeNumber: 1,
    }),
  );
  let started!: () => void;
  let release!: () => void;
  let delay = false;
  let revokeBeforeSend = false;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observation = {
    status: "sampled",
    epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
    sequence: 1,
    sampleMs: 250,
    cpu: { logicalCpus: 8, idleFraction: 0.625 },
    memory: {
      totalBytes: 16 * 1024 ** 3,
      freeBytes: 2 * 1024 ** 3,
      availableBytes: 10 * 1024 ** 3,
    },
  };
  const { link, until } = follow(grant, {
    onInvoke: async (channel, args, session) => {
      expect(channel).toBe(PRIVATE_RESOURCE_ORDER);
      expect(args).toEqual([]);
      const result = await readResourceReporting(reporting, session, async () => {
        if (delay) {
          started();
          await held;
        }
        return observation;
      });
      if (revokeBeforeSend) reporting.set(false);
      return result;
    },
  });
  const work = new WorkDevices();
  const detach = work.attach(at.connection());
  link.start();
  try {
    await until(() => link.state().contact === "in-reach");
    expect(await readPrivateResources(work, grant.deviceId)).toEqual({ status: "unavailable" });
    reporting.set(true);
    expect(await readPrivateResources(work, grant.deviceId)).toEqual({
      status: "sampled",
      sampleMs: 250,
      logicalCpus: 8,
      idleFraction: 0.625,
      memoryTotalBytes: 16 * 1024 ** 3,
      memoryUsedBytes: 6 * 1024 ** 3,
    });
    revokeBeforeSend = true;
    expect(await readPrivateResources(work, grant.deviceId)).toEqual({ status: "unavailable" });
    revokeBeforeSend = false;
    reporting.set(true);
    delay = true;
    const pending = readPrivateResources(work, grant.deviceId);
    await entered;
    reporting.set(false);
    release();
    expect(await pending).toEqual({ status: "unavailable" });
  } finally {
    release();
    link.close();
    detach();
  }
});
