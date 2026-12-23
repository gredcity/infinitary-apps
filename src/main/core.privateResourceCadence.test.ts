import { rmSync } from "node:fs";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import {
  PRIVATE_RESOURCE_IDENTITY_ORDER,
  PRIVATE_RESOURCE_ORDER,
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
} from "@shared/resources";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { connectClient } from "../../tests/helpers/connectionClient";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { dialLocalDoor } from "../core/connection/localDoor";
import { claimLink } from "../core/devices/dial";
import { startCore } from "../core/index";
import { catalogRefreshesSettled } from "../core/pi/modelRuntime";
import { ResourceSampler } from "../core/placed/resourceSampler";
import { openHomeConnection } from "./homeConnection";

vi.mock("../core/utilityQos", async (importOriginal) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

it("SCR-50 connects active resource rounds to permitted private home and work readings at core startup", async () => {
  const reading = macBookResourcesView.computers[0]?.reading;
  if (reading?.status !== "fresh") throw new Error("Missing home fixture");
  const identity = "a".repeat(64);
  const root = scratchDir("infinitary-private-cadence-");
  const envNames = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_RESOURCE_IDENTITY_FIXTURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
    "INFINITARY_CONNECTION_LOOPBACK_PORT",
    "NoDefaultCurrentDirectoryInExePath",
  ] as const;
  const previous = new Map(envNames.map((name) => [name, process.env[name]]));
  let heldCore: Awaited<ReturnType<typeof startCore>> | undefined;
  let heldConnection: ReturnType<typeof openHomeConnection> | undefined;
  const clients: Awaited<ReturnType<typeof connectClient>>[] = [];
  const failures: unknown[] = [];
  const track = (client: Awaited<ReturnType<typeof connectClient>>) => {
    clients.push(client);
    return client;
  };
  try {
    process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(await claimedPort());
    process.env.PI_OFFLINE = "1";
    process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE = identity;
    process.env.INFINITARY_MEMORY_PRESSURE = "normal";
    quotaFixture("infinitary-private-cadence-quota-");
    const memory = vi.fn(async () => ({
      totalBytes: 16_000_000_000,
      freeBytes: 8_000_000_000,
      availableBytes: 8_000_000_000,
    }));
    const core = await startCore({ ...fakeHost(root).host, resourceMemory: memory });
    heldCore = core;
    const session = {
      generation: Symbol("work-session"),
      changes: [
        "private-resource-reporting",
        "private-resource-priorities",
        "private-resource-identity",
      ],
    };
    const work = core.services.workDevices;
    vi.spyOn(work, "workSession").mockReturnValue(session);
    const priorities = { running: [1, 0, 0, 0], waiting: [0, 0, 1, 0] };
    const ask = vi.spyOn(work, "ask").mockImplementation(async (_device, channel) => {
      if (channel === PRIVATE_RESOURCE_IDENTITY_ORDER) return identity;
      if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER) return priorities;
      if (channel !== PRIVATE_RESOURCE_ORDER) throw new Error(channel);
      return {
        status: "sampled",
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: 0.625,
        memoryTotalBytes: 16_000_000_000,
      };
    });
    const sample = vi.spyOn(ResourceSampler.prototype, "read").mockImplementation(async function (
      this: ResourceSampler,
    ) {
      const options = Reflect.get(this, "options") as { memory?: () => Promise<unknown> };
      await options.memory?.();
      return reading.observation;
    });
    vi.spyOn(core.services.computerResources, "refresh").mockResolvedValue({
      status: "unknown",
      reason: "unavailable",
    });
    core.services.privateResourceReports.heard("work", true, "permission-1");
    await core.dispatch("inf:devices:home-resource-permission:set", [true]);
    core.services.computerResourceFeed.read();
    // A feed tick must have started the private round before either view asks.
    await waitFor(() => sample.mock.calls.length > 0, 5_000);
    for (let view = 0; view < 2; view++) {
      expect(await core.dispatch("inf:devices:home-resource", [])).toMatchObject({
        reading: { status: "fresh", observation: { sequence: reading.observation.sequence } },
      });
    }
    expect(sample).toHaveBeenCalledOnce();
    expect(memory).toHaveBeenCalledWith(expect.objectContaining({ allowProcessTable: false }));
    await waitFor(
      () => ask.mock.calls.some(([, channel]) => channel === PRIVATE_RESOURCE_ORDER),
      5_000,
    );
    await waitFor(
      () => ask.mock.calls.some(([, channel]) => channel === PRIVATE_RESOURCE_PRIORITIES_ORDER),
      5_000,
    );
    await waitFor(
      () => core.services.privateResourceReports.get("work").status === "sampled",
      5_000,
    );
    expect(core.services.privateResourceReports.view()).toMatchObject([
      { priorities, sameAsHome: true },
    ]);
    const direct = await core.dispatch("inf:devices:private-resources", []);
    expect(direct[0]?.details).toBeDefined();
    const door = core.paths.localDoorDir;
    const connection = openHomeConnection(core, () => "Home Mac", {});
    heldConnection = connection;
    await connection.settled();
    const joinView = async () => {
      const invite = core.services.devices.invite({ kind: "view" });
      await connection.settled();
      return claimLink(invite.link, { kind: "view", name: "Test Mac" });
    };
    const baseChanges = ["private-resource-report-ages", "private-resource-authority-revision"];
    const local = track(
      await connectClient({} as never, {
        as: "view",
        open: () => dialLocalDoor(door),
        changes: baseChanges,
      }),
    );
    const localDetails = track(
      await connectClient({} as never, {
        as: "view",
        open: () => dialLocalDoor(door),
        changes: [...baseChanges, "resource-coverage-details"],
      }),
    );
    const paired = track(await connectClient(await joinView(), { changes: baseChanges }));
    const pairedDetails = track(
      await connectClient(await joinView(), {
        changes: [...baseChanges, "resource-coverage-details"],
      }),
    );
    const localSummary = await local.invoke("inf:devices:private-resources", []);
    expect(localSummary).toMatchObject([{ deviceId: "work" }]);
    expect(localSummary[0]?.details).toBeUndefined();
    expect(
      (await localDetails.invoke("inf:devices:private-resources", []))[0]?.details,
    ).toBeDefined();
    const pairedSummary = await paired.invoke("inf:devices:private-resources", []);
    expect(pairedSummary).toMatchObject([{ deviceId: "work" }]);
    expect(pairedSummary[0]?.details).toBeUndefined();
    expect(
      (await pairedDetails.invoke("inf:devices:private-resources", []))[0]?.details,
    ).toBeDefined();
    const emitted: unknown[] = [];
    const stopEvents = core.events.subscribe((channel, payload) => {
      if (channel === "inf:devices:private-resources") emitted.push(payload);
    });
    try {
      core.services.privateResourceReports.heard("work", true, "permission-2");
    } finally {
      stopEvents();
    }
    expect(emitted).toMatchObject([[{ deviceId: "work" }]]);
    expect((emitted[0] as { details?: unknown }[])[0]?.details).toBeUndefined();
    for (const client of [local, localDetails, paired, pairedDetails]) {
      await waitFor(
        () => client.lives.some((live) => live.channel === "inf:devices:private-resources"),
        5_000,
      );
      const live = client.lives.find((entry) => entry.channel === "inf:devices:private-resources");
      expect(live).toBeDefined();
      if (!live) throw new Error("Missing private resource update");
      expect(live.payload).toMatchObject([{ deviceId: "work" }]);
      expect((live.payload as { details?: unknown }[])[0]?.details).toBeUndefined();
    }
    await core.services.privateResourceReports.refresh("work");
    await core.services.privateResourceReports.refreshIdentity("work");
    expect(core.services.privateResourceReports.get("work").status).toBe("sampled");
    expect(core.services.privateResourceReports.view()[0]?.sameAsHome).toBe(true);
    await core.dispatch("inf:devices:home-resource-permission:set", [false]);
    expect(core.services.privateResourceReports.view()[0]?.sameAsHome).toBeUndefined();
    expect((await core.dispatch("inf:devices:home-resource", [])).reading.status).toBe("unknown");
    expect(core.services.privateResourceReports.get("work").status).toBe("sampled");
    core.services.privateResourceReports.heard("work", false, "permission-2");
    expect(core.services.privateResourceReports.get("work")).toEqual({ status: "unavailable" });
  } catch (error) {
    failures.push(error);
  } finally {
    const stop = async (close: () => unknown) => {
      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    };
    try {
      await Promise.all(clients.map((client) => stop(() => client.close())));
      if (heldConnection) await stop(() => heldConnection?.close());
      if (heldCore) {
        await stop(() => heldCore?.dispose());
        await stop(() => heldCore?.services.workspace.poolSettled());
        await stop(() => heldCore?.services.workspace.deletionsSettled());
      }
      await stop(() => catalogRefreshesSettled());
      await stop(() => rmSync(root, { recursive: true, force: true }));
    } finally {
      for (const [name, value] of previous) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      vi.restoreAllMocks();
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Resource summary test or cleanup failed");
}, 10_000);
