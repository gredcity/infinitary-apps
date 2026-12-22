import { PRIVATE_RESOURCE_ORDER, PRIVATE_RESOURCE_PRIORITIES_ORDER } from "@shared/resources";
import { afterEach, expect, it, vi } from "vitest";
import { ComputerResourceFeed } from "../placed/computerResourceFeed";
import { PrivateResourceReports } from "./privateResourceReports";

const sampled = {
  status: "sampled",
  sampleMs: 250,
  logicalCpus: 8,
  idleFraction: 0.625,
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsedBytes: 6 * 1024 ** 3,
} as const;
const counts = { running: [2, 0, 0, 0], waiting: [0, 1, 0, 0] };
const session = {
  generation: Symbol("work-session"),
  changes: ["private-resource-reporting", "private-resource-priorities"],
};

afterEach(() => vi.useRealTimers());

it("SCR-50 ages private measurements from request start and expires priorities independently", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  let deliver: (value: unknown) => void = () => {};
  const held = new Promise<unknown>((resolve) => {
    deliver = resolve;
  });
  const ask = vi.fn((_id: string, channel: string) =>
    channel === PRIVATE_RESOURCE_ORDER ? held : Promise.resolve(counts),
  );
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(work);
  const changed = vi.fn();
  reports.subscribe(changed);
  reports.heard("work", true, "permission-1");
  try {
    const measurement = reports.refresh("work");
    await vi.advanceTimersByTimeAsync(4_000);
    deliver(sampled);
    await measurement;
    await reports.refreshPriorities("work");
    expect(reports.view()[0]).toMatchObject({
      report: sampled,
      reportAgeMs: 4_000,
      priorities: counts,
      prioritiesAgeMs: 0,
    });
    changed.mockClear();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reports.view()[0]).toMatchObject({
      report: { status: "unavailable" },
      priorities: counts,
      prioritiesAgeMs: 6_000,
    });
    expect(changed).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(reports.view()[0]).not.toHaveProperty("priorities");
    expect(ask).toHaveBeenCalledWith(
      "work",
      PRIVATE_RESOURCE_PRIORITIES_ORDER,
      [],
      expect.anything(),
    );
  } finally {
    reports.dispose();
  }
});

it("SCR-50 withholds work readings when elapsed time reaches the limit despite wall-clock lag", async () => {
  vi.useFakeTimers();
  let wall = 100_000;
  let clock = 0;
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask: (_id: string, channel: string) =>
      Promise.resolve(channel === PRIVATE_RESOURCE_ORDER ? sampled : counts),
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(
    work,
    () => wall,
    undefined,
    undefined,
    () => clock,
  );
  reports.heard("work", true, "permission-1");
  try {
    await reports.refresh("work");
    await reports.refreshPriorities("work");
    expect(reports.view()[0]).toMatchObject({ report: sampled, priorities: counts });
    wall += 1_000;
    clock += 10_000;
    expect(reports.get("work")).toEqual({ status: "unavailable" });
    expect(reports.view()[0]).not.toHaveProperty("priorities");
  } finally {
    reports.dispose();
  }
});

it("SCR-50 applies the ten-second limit to work measurements and priorities for both clocks", async () => {
  vi.useFakeTimers();
  const durations = [-1, 0, 1, 9_999, 10_000, 10_001];
  for (const wallAge of durations) {
    for (const clockAge of durations) {
      let wall = 100_000;
      let clock = 100_000;
      const work = {
        workSession: () => session,
        onWorkSession: () => () => {},
        ask: (_id: string, channel: string) =>
          Promise.resolve(channel === PRIVATE_RESOURCE_ORDER ? sampled : counts),
      } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
      const reports = new PrivateResourceReports(
        work,
        () => wall,
        undefined,
        undefined,
        () => clock,
      );
      reports.heard("work", true, "permission-1");
      try {
        await reports.refresh("work");
        await reports.refreshPriorities("work");
        wall += wallAge;
        clock += clockAge;
        const expired = wallAge < 0 || clockAge < 0 || wallAge >= 10_000 || clockAge >= 10_000;
        const view = reports.view()[0];
        expect(view?.report.status, `wall ${wallAge}, clock ${clockAge}`).toBe(
          expired ? "unavailable" : "sampled",
        );
        expect(Boolean(view?.priorities), `priority wall ${wallAge}, clock ${clockAge}`).toBe(
          !expired,
        );
      } finally {
        reports.dispose();
      }
    }
  }
});

it("SCR-50 rejects a late work answer even if wall time has not advanced", async () => {
  vi.useFakeTimers();
  let clock = 0;
  let deliver: (value: unknown) => void = () => {};
  const held = new Promise<unknown>((resolve) => {
    deliver = resolve;
  });
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask: () => held,
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(
    work,
    () => 100_000,
    undefined,
    undefined,
    () => clock,
  );
  reports.heard("work", true, "permission-1");
  try {
    const pending = reports.refresh("work");
    clock = 5_000;
    deliver(sampled);
    await pending;
    expect(reports.get("work")).toEqual({ status: "unavailable" });
  } finally {
    reports.dispose();
  }
});

it("SCR-50 shares two-second refreshes and reports withdrawal immediately", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  const ask = vi.fn((_id: string, channel: string) =>
    Promise.resolve(channel === PRIVATE_RESOURCE_ORDER ? sampled : counts),
  );
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(work);
  const changed = vi.fn();
  reports.subscribe(changed);
  reports.heard("work", true, "permission-1");
  changed.mockClear();
  try {
    reports.refreshAll();
    await vi.advanceTimersByTimeAsync(0);
    expect(ask).toHaveBeenCalledTimes(2);
    const authority = reports.view()[0]?.authorityRevision;
    expect(authority).toBeTypeOf("number");
    expect(changed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    reports.refreshAll();
    expect(ask).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(changed).toHaveBeenCalledTimes(1);
    reports.refreshAll();
    expect(ask).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(0);
    expect(reports.view()[0]?.authorityRevision).toBe(authority);
    changed.mockClear();
    reports.heard("work", false, "permission-2");
    expect(reports.view()[0]?.authorityRevision).not.toBe(authority);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(reports.view()[0]).toMatchObject({ enabled: false, report: { status: "unavailable" } });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(changed).toHaveBeenCalledTimes(1);
  } finally {
    reports.dispose();
  }
});

it("SCR-50 shares active feed rounds and checks permitted work while no view is open", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  let working = false;
  let worked = () => {};
  const feed = new ComputerResourceFeed({
    resources: {
      read: () => ({ status: "unknown", reason: "missing" }),
      refresh: async () => ({ status: "unknown", reason: "missing" }),
      sampledAt: () => undefined,
    },
    computers: () => [{ computerId: null, label: "Home" }],
    onComputers: () => () => {},
    onContact: () => () => {},
    onWork: (listener) => {
      worked = listener;
      return () => {};
    },
    working: () => working,
    emit: () => {},
  });
  const ask = vi.fn((_id: string, channel: string) =>
    Promise.resolve(channel === PRIVATE_RESOURCE_ORDER ? sampled : counts),
  );
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(
    work,
    Date.now,
    undefined,
    undefined,
    undefined,
    (listener) => feed.onSample(listener),
  );
  try {
    reports.heard("work", false, "permission-1");
    working = true;
    worked();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ask).not.toHaveBeenCalled();
    reports.heard("work", true, "permission-2");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(ask).toHaveBeenCalledTimes(2);
    working = false;
    worked();
    await vi.advanceTimersByTimeAsync(2_000);
    const afterActive = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(53_999);
    expect(ask).toHaveBeenCalledTimes(afterActive);
    await vi.advanceTimersByTimeAsync(1);
    expect(ask).toHaveBeenCalledTimes(afterActive + 2);
    reports.heard("work", false, "permission-3");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(afterActive + 2);
  } finally {
    reports.dispose();
    feed.dispose();
  }
});

it("SCR-50 times out an unanswered work read without starting another or accepting its late answer", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  let deliver: (value: unknown) => void = () => {};
  const held = new Promise<unknown>((resolve) => {
    deliver = resolve;
  });
  const ask = vi.fn(() => held);
  const work = {
    workSession: () => session,
    onWorkSession: () => () => {},
    ask,
  } as unknown as ConstructorParameters<typeof PrivateResourceReports>[0];
  const reports = new PrivateResourceReports(work);
  reports.heard("work", true, "permission-1");
  try {
    const first = reports.refresh("work");
    await vi.advanceTimersByTimeAsync(5_000);
    await first;
    await reports.refresh("work");
    expect(ask).toHaveBeenCalledTimes(1);
    deliver(sampled);
    await vi.advanceTimersByTimeAsync(0);
    expect(reports.get("work")).toEqual({ status: "unavailable" });
  } finally {
    reports.dispose();
  }
});
