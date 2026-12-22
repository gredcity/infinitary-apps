import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { contractChange } from "../connection/contractChanges";
import type { HomeLinkState } from "../devices/homeLink";
import { reportResourcePermission } from "./reportResourcePermission";
import { ResourceReporting } from "./resourceReporting";

it("SCR-50 sends one withdrawal when authority changes during a notice", () => {
  const authority = {
    homePin: "home-public-key",
    deviceId: "work-computer",
    localPin: "worker-public-key",
    joinedAt: 1734379200000,
    homeNumber: 1,
  };
  let reads = 0;
  const reporting = new ResourceReporting(
    join(scratchDir("report-notice-"), "reporting.json"),
    () => (++reads === 1 ? authority : null),
  );
  const notices: unknown[] = [];
  const state: HomeLinkState = {
    contact: "in-reach",
    access: null,
    homeVersion: null,
    homeChanges: [contractChange("private-resource-reporting")],
    name: null,
    takesWork: true,
    onHomeMac: null,
    heardAt: null,
    removed: false,
  };
  const notice = reportResourcePermission(reporting, {
    state: () => state,
    connection: () => ({ welcome: 1, run: null }),
    reconnect: () => {},
    invoke: async (channel, args) => {
      notices.push({ channel, args });
      return { ok: true };
    },
  });
  reporting.set(true);
  expect(notices).toEqual([
    {
      channel: "inf:work:resource-reporting",
      args: [{ enabled: false, revision: reporting.state().revision }],
    },
  ]);
  notice.stop();
});

it("SCR-50 leaves an ineligible helper link connected without sending a permission notice", () => {
  const reporting = new ResourceReporting(
    join(scratchDir("report-ineligible-"), "permission.json"),
    () => null,
  );
  const state: HomeLinkState = {
    contact: "in-reach",
    access: null,
    homeVersion: null,
    homeChanges: [contractChange("private-resource-reporting")],
    name: null,
    takesWork: false,
    onHomeMac: null,
    heardAt: null,
    removed: false,
  };
  const invoke = vi.fn(async () => ({ ok: true }));
  const reconnect = vi.fn();
  const notice = reportResourcePermission(reporting, {
    state: () => state,
    connection: () => ({ welcome: 1, run: null }),
    invoke,
    reconnect,
  });
  notice.reached();
  expect(invoke).not.toHaveBeenCalled();
  expect(reconnect).not.toHaveBeenCalled();
  notice.stop();
});

it("SCR-50 limits repeated rejected enables across welcomes", async () => {
  vi.useFakeTimers();
  try {
    const reporting = new ResourceReporting(
      join(scratchDir("report-reject-"), "permission.json"),
      () => ({
        homePin: "home",
        deviceId: "work",
        localPin: "worker",
        joinedAt: 1000,
        homeNumber: 1,
      }),
    );
    reporting.set(true);
    const state: HomeLinkState = {
      contact: "in-reach",
      access: null,
      homeVersion: null,
      homeChanges: [contractChange("private-resource-reporting")],
      name: null,
      takesWork: true,
      onHomeMac: null,
      heardAt: null,
      removed: false,
    };
    let welcome = 1;
    const invoke = vi.fn(async () => {
      throw new Error("Synthetic refusal");
    });
    const reconnect = vi.fn();
    const notice = reportResourcePermission(reporting, {
      state: () => state,
      connection: () => ({ welcome, run: null }),
      invoke,
      reconnect,
    });
    notice.reached();
    await vi.advanceTimersByTimeAsync(0);
    welcome++;
    notice.reached();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(reconnect).toHaveBeenCalledTimes(2);
    welcome++;
    notice.reached();
    expect(invoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(reconnect).toHaveBeenCalledTimes(3);
    notice.stop();
  } finally {
    vi.useRealTimers();
  }
});

it("SCR-50 disconnects on a superseded enable but not the initial off on a new welcome", async () => {
  vi.useFakeTimers();
  try {
    const authority = {
      homePin: "home-public-key",
      deviceId: "work-computer",
      localPin: "worker-public-key",
      joinedAt: 1734379200000,
      homeNumber: 1,
    };
    const reporting = new ResourceReporting(
      join(scratchDir("report-notice-"), "reporting.json"),
      () => authority,
    );
    let welcome = 1;
    const sent: boolean[] = [];
    const reconnects: number[] = [];
    const state: HomeLinkState = {
      contact: "in-reach",
      access: null,
      homeVersion: null,
      homeChanges: [contractChange("private-resource-reporting")],
      name: null,
      takesWork: true,
      onHomeMac: null,
      heardAt: null,
      removed: false,
    };
    const notice = reportResourcePermission(reporting, {
      state: () => state,
      connection: () => ({ welcome, run: null }),
      reconnect: (current) => {
        reconnects.push(current);
      },
      invoke: async (_channel, args) => {
        const [permission] = args as [{ enabled: boolean }];
        sent.push(permission.enabled);
        return new Promise(() => {});
      },
    });
    reporting.set(true);
    reporting.set(false);
    expect(sent).toEqual([true]);
    expect(reconnects).toEqual([1]);
    welcome = 2;
    notice.reached();
    expect(sent).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(reconnects).toEqual([1]);
    notice.stop();
  } finally {
    vi.useRealTimers();
  }
});
