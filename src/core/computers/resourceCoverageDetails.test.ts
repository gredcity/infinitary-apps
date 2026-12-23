import { PRIVATE_RESOURCE_ORDER, PRIVATE_RESOURCE_PRIORITIES_ORDER } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { ComputerLoads } from "../placed/computerLoads";
import { PrivateResourceReports } from "./privateResourceReports";

it("SCR-50 counts repeated idle checks while one work reading remains silent, then recovers", async () => {
  vi.useFakeTimers();
  const session = { generation: Symbol(), changes: ["private-resource-reporting"] };
  let release: (value: unknown) => void = () => {};
  const silent = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const sample = {
    status: "sampled",
    sampleMs: 250,
    logicalCpus: 8,
    idleFraction: 0.5,
    memoryTotalBytes: 16_000_000_000,
  };
  const ask = vi.fn(async (_id: string, channel: string) =>
    channel === PRIVATE_RESOURCE_ORDER ? silent : null,
  );
  const reports = new PrivateResourceReports({
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  });
  const loads = { currentRuns: () => undefined };
  try {
    reports.heard("work", true, "enabled");
    await vi.advanceTimersByTimeAsync(65_000);
    expect(reports.view(loads)[0]?.details).toMatchObject({ failed: true, missed: false });
    await vi.advanceTimersByTimeAsync(55_000);
    expect(reports.view(loads)[0]?.details).toMatchObject({ failed: true, missed: true });
    expect(ask.mock.calls.filter(([, channel]) => channel === PRIVATE_RESOURCE_ORDER)).toHaveLength(
      1,
    );
    release(sample);
    await vi.advanceTimersByTimeAsync(0);
    expect(reports.get("work")).toEqual({ status: "unavailable" });
    ask.mockImplementation(async (_id, channel) =>
      channel === PRIVATE_RESOURCE_ORDER ? sample : null,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reports.get("work")).toMatchObject({ status: "sampled" });
    expect(reports.view(loads)[0]?.details).toMatchObject({ failed: false, missed: false });
  } finally {
    release(null);
    reports.dispose();
    vi.useRealTimers();
  }
});

it("SCR-50 does not count idle misses during continuous active resource rounds", async () => {
  vi.useFakeTimers();
  const session = { generation: Symbol(), changes: ["private-resource-reporting"] };
  let sampled: () => void = () => {};
  let release: (value: unknown) => void = () => {};
  const silent = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const ask = vi.fn(async (_id: string, channel: string) =>
    channel === PRIVATE_RESOURCE_ORDER ? silent : null,
  );
  const reports = new PrivateResourceReports(
    { workSession: () => session, onWorkSession: () => () => {}, ask },
    Date.now,
    undefined,
    undefined,
    undefined,
    (listener) => {
      sampled = listener;
      return () => {};
    },
  );
  const loads = { currentRuns: () => undefined };
  try {
    reports.heard("work", true, "enabled");
    sampled();
    const feed = setInterval(() => sampled(), 2_000);
    try {
      await vi.advanceTimersByTimeAsync(120_000);
      expect(reports.view(loads)[0]?.details).toMatchObject({ missed: false });
      expect(
        ask.mock.calls.filter(([, channel]) => channel === PRIVATE_RESOURCE_ORDER),
      ).toHaveLength(1);
    } finally {
      clearInterval(feed);
    }
  } finally {
    release(null);
    reports.dispose();
    vi.useRealTimers();
  }
});

it("SCR-50 treats private-only polling as active and idle checks survive wall-clock rollback", async () => {
  vi.useFakeTimers();
  const session = { generation: Symbol(), changes: ["private-resource-reporting"] };
  let silent = true;
  let release: (value: unknown) => void = () => {};
  const pending = new Promise<unknown>((resolve) => {
    release = resolve;
  });
  const ask = vi.fn(async (_id: string, channel: string) =>
    channel === PRIVATE_RESOURCE_ORDER && silent ? pending : { status: "unavailable" },
  );
  const reports = new PrivateResourceReports({
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  });
  const loads = { currentRuns: () => undefined };
  try {
    reports.heard("work", true, "enabled");
    reports.refreshAll();
    const poll = setInterval(() => reports.refreshAll(), 2_000);
    try {
      await vi.advanceTimersByTimeAsync(120_000);
      expect(reports.view(loads)[0]?.details).toMatchObject({ missed: false });
      expect(
        ask.mock.calls.filter(([, channel]) => channel === PRIVATE_RESOURCE_ORDER),
      ).toHaveLength(1);
    } finally {
      clearInterval(poll);
    }
    release(null);
    await vi.advanceTimersByTimeAsync(0);
    silent = false;
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reports.view(loads)[0]?.details).toMatchObject({ failed: true, missed: true });
  } finally {
    release(null);
    reports.dispose();
    vi.useRealTimers();
  }
});

it("SCR-50 runs both idle checks when wall time rolls back by a full minute", async () => {
  vi.useFakeTimers();
  const session = { generation: Symbol(), changes: ["private-resource-reporting"] };
  const ask = vi.fn(async (_id: string, _channel: string) => ({ status: "unavailable" }));
  const reports = new PrivateResourceReports({
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  });
  try {
    reports.heard("work", true, "enabled");
    reports.refreshAll();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() - 60_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(ask.mock.calls.filter(([, channel]) => channel === PRIVATE_RESOURCE_ORDER)).toHaveLength(
      3,
    );
    expect(reports.view({ currentRuns: () => undefined })[0]?.details).toMatchObject({
      missed: true,
    });
  } finally {
    reports.dispose();
    vi.useRealTimers();
  }
});

it.each(["sampled", "unavailable"] as const)(
  "SCR-50 treats an idle %s response overtaken by activity as active",
  async (status) => {
    vi.useFakeTimers();
    const session = { generation: Symbol(), changes: ["private-resource-reporting"] };
    let release: (value: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    let first = true;
    const ask = vi.fn(async (_id: string, channel: string) => {
      if (channel !== PRIVATE_RESOURCE_ORDER) return null;
      if (first) {
        first = false;
        return pending;
      }
      return { status: "unavailable" };
    });
    const reports = new PrivateResourceReports({
      workSession: () => session,
      onWorkSession: () => () => {},
      ask,
    });
    const loads = { currentRuns: () => undefined };
    try {
      reports.heard("work", true, "enabled");
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(1_000);
      reports.refreshAll();
      release(
        status === "sampled"
          ? {
              status,
              sampleMs: 250,
              logicalCpus: 8,
              idleFraction: 0.5,
              memoryTotalBytes: 16_000_000_000,
            }
          : { status },
      );
      await vi.advanceTimersByTimeAsync(0);
      if (status === "sampled") {
        expect(reports.view(loads)[0]?.details).toMatchObject({ idle: false, failed: false });
      } else {
        await vi.advanceTimersByTimeAsync(59_000);
        expect(reports.view(loads)[0]?.details).toMatchObject({ failed: true, missed: false });
      }
    } finally {
      release(null);
      reports.dispose();
      vi.useRealTimers();
    }
  },
);

it("SCR-50 keeps idle report age, missed checks and current declarations only within the selected grant", async () => {
  vi.useFakeTimers();
  const session = {
    generation: Symbol(),
    changes: ["private-resource-reporting", "private-resource-priorities"],
  };
  let success = true;
  const run = {
    id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    taskId: "index",
    demand: { cpu: 1, memoryBytes: 2147483648 },
    state: "waiting",
    reason: "pressure",
    ahead: 0,
  };
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    onWorkDevice: () => () => {},
    inReach: () => true,
    takesCurrentWork: () => true,
    ask: async (_id: string, channel: string) => {
      if (channel === PRIVATE_RESOURCE_ORDER)
        return success
          ? {
              status: "sampled",
              sampleMs: 250,
              logicalCpus: 8,
              idleFraction: 0.5,
              memoryTotalBytes: 16_000_000_000,
            }
          : { status: "unavailable" };
      if (channel === PRIVATE_RESOURCE_PRIORITIES_ORDER)
        return { running: [0, 0, 0, 0], waiting: [0, 0, 1, 0] };
      if (channel === "inf:computer:load") return { runs: [run] };
      throw new Error(channel);
    },
  };
  const reports = new PrivateResourceReports(work);
  const loads = new ComputerLoads({
    work,
    overrides: () => [],
    moving: () => [],
    local: { snapshot: () => ({ runs: [] }), reconsider: () => {}, taskIds: () => [] },
  });
  try {
    reports.heard("work", true, "enabled");
    await vi.advanceTimersByTimeAsync(60000);
    await loads.refresh("work");
    expect(reports.view()[0]).not.toHaveProperty("details");
    expect(reports.view(loads)[0]?.details).toMatchObject({
      lastReportAgeMs: 0,
      idle: true,
      load: { runs: [run] },
    });
    // A sleeping clock cannot keep declarations fresh across a wall-clock jump.
    const beforeSleep = Date.now();
    vi.setSystemTime(beforeSleep + 10000);
    expect(reports.view(loads)[0]?.details?.load).toBeUndefined();
    vi.setSystemTime(beforeSleep);
    success = false;
    await vi.advanceTimersByTimeAsync(60000);
    expect(reports.view(loads)[0]?.details).toEqual({
      lastReportAgeMs: 60000,
      idle: true,
      failed: true,
      missed: false,
    });
    await vi.advanceTimersByTimeAsync(60000);
    expect(reports.view(loads)[0]?.details).toMatchObject({
      lastReportAgeMs: 120000,
      missed: true,
    });
    await loads.refresh("work");
    reports.heard("work", false, "withdrawn");
    expect(reports.view(loads)[0]).not.toHaveProperty("details");
    reports.heard("work", true, "new");
    expect(reports.view(loads)[0]?.details).toEqual({ idle: false, failed: false, missed: false });
  } finally {
    loads.dispose();
    reports.dispose();
    vi.useRealTimers();
  }
});
