import { macBookResourcesView } from "@shared/macBookResourceReading";
import { RESOURCE_REFRESH_MS } from "@shared/resources";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { DeviceResources } from "../../src/renderer/src/settings/DeviceResources";
import { fakeBridge } from "./bridge";

// Home and work renew independently on the same cadence. Drive both, not the
// first timer registered (which depends on the order of the view's effects).
function resourceClock() {
  const interval = vi.spyOn(window, "setInterval");
  return {
    tick: () => {
      for (const [run, delay] of interval.mock.calls) {
        if (delay === RESOURCE_REFRESH_MS && typeof run === "function") run();
      }
    },
    restore: () => interval.mockRestore(),
  };
}

test("SCR-50 expires a home reading when refresh stops", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  const reading = home.reading;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: true }),
    "inf:devices:home-resource-permission": () => true,
    "inf:devices:home-resource": () => ({ reading: { ...reading, ageMs: 9_000 } }),
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test.each([true, false])(
  "SCR-50 retries a failed home permission read and honors %s",
  async (allowed) => {
    const home = macBookResourcesView.computers[0];
    if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
    let finish!: (allowed: boolean) => void;
    const heldPermission = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    let permissions = 0;
    let readings = 0;
    const bridge = fakeBridge({
      "inf:home-resource:permission": () => ({ available: true, enabled: true }),
      "inf:devices:home-resource-permission": () =>
        ++permissions === 1 ? Promise.reject(new Error("permission unavailable")) : heldPermission,
      "inf:devices:home-resource": () => {
        readings++;
        return { reading: home.reading };
      },
      "inf:devices:private-resources": [],
    });
    const { tick, restore } = resourceClock();
    Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
    const mount = document.createElement("div");
    document.body.append(mount);
    const root = createRoot(mount);
    try {
      root.render(<DeviceResources computers={[{ id: "", name: "Home", selectable: false }]} />);
      await expect.poll(() => mount.textContent).toContain("Report failed");
      expect(readings).toBe(0);
      tick();
      await expect.poll(() => permissions).toBe(2);
      tick();
      expect(permissions).toBe(2);
      expect(readings).toBe(0);
      finish(allowed);
      if (allowed) {
        await expect.poll(() => mount.textContent).toContain("60% CPU");
        expect(readings).toBe(1);
      } else {
        await expect
          .poll(() => mount.textContent)
          .toContain("Resource reporting permission is off");
        tick();
        expect(readings).toBe(0);
      }
    } finally {
      restore();
      root.unmount();
      mount.remove();
    }
  },
);

test("SCR-50 refreshes private work reports while the resource view stays open", async () => {
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: false }),
    "inf:devices:home-resource-permission": () => false,
    "inf:devices:private-resources": () => {
      requests++;
      return [];
    },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => requests).toBeGreaterThan(0);
    await expect.poll(() => requests, { timeout: 4_000 }).toBeGreaterThan(1);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 accepts a slow work reading across ordinary updates without overlapping polls", async () => {
  const sample = {
    deviceId: "workstation",
    authorityRevision: 3,
    reportAgeMs: 0,
    report: {
      status: "sampled" as const,
      sampleMs: 250,
      logicalCpus: 8,
      idleFraction: 0.625,
      memoryTotalBytes: 16000000000,
    },
  };
  let finish!: (value: (typeof sample)[]) => void;
  const delayed = new Promise<(typeof sample)[]>((resolve) => {
    finish = resolve;
  });
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: false }),
    "inf:devices:home-resource-permission": () => false,
    "inf:devices:private-resources": () => (++requests === 1 ? [sample] : delayed),
  });
  const { tick, restore } = resourceClock();
  const now = Date.now.bind(Date);
  let elapsed = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources
        computers={[{ id: "workstation", name: "Workstation", selectable: true }]}
      />,
    );
    await expect.poll(() => mount.textContent).toContain("37.5% CPU");
    tick();
    await expect.poll(() => requests).toBe(2);
    tick();
    tick();
    bridge.push("inf:devices:private-resources", [sample]);
    expect(requests).toBe(2);
    elapsed = 2_100;
    finish([{ ...sample, report: { ...sample.report, idleFraction: 0.5 } }]);
    await expect.poll(() => mount.textContent).toContain("50% CPU");
  } finally {
    clock.mockRestore();
    restore();
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 discards a slow work answer when permission changes", async () => {
  const sample = {
    deviceId: "workstation",
    authorityRevision: 3,
    reportAgeMs: 0,
    enabled: true,
    report: {
      status: "sampled" as const,
      sampleMs: 250,
      logicalCpus: 8,
      idleFraction: 0.625,
      memoryTotalBytes: 16000000000,
    },
  };
  let finish!: (value: (typeof sample)[]) => void;
  const delayed = new Promise<(typeof sample)[]>((resolve) => {
    finish = resolve;
  });
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: false }),
    "inf:devices:home-resource-permission": () => false,
    "inf:devices:private-resources": () => (++requests === 1 ? [sample] : delayed),
  });
  const { tick, restore } = resourceClock();
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources
        computers={[{ id: "workstation", name: "Workstation", selectable: true }]}
      />,
    );
    await expect.poll(() => mount.textContent).toContain("37.5% CPU");
    tick();
    await expect.poll(() => requests).toBe(2);
    const withdrawn = [
      {
        deviceId: "workstation",
        authorityRevision: 4,
        enabled: false,
        report: { status: "unavailable" as const },
      },
    ];
    let releaseWithdrawal!: (value: typeof withdrawn) => void;
    const heldWithdrawal = new Promise<typeof withdrawn>((resolve) => {
      releaseWithdrawal = resolve;
    });
    bridge.answer("inf:devices:private-resources", () => heldWithdrawal);
    bridge.push("inf:devices:private-resources", withdrawn);
    finish([sample]);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(mount.textContent).not.toContain("37.5% CPU");
    releaseWithdrawal(withdrawn);
    await expect
      .poll(() => mount.textContent)
      .toContain("Workstation · Resource reporting permission is off for this computer.");
  } finally {
    restore();
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 accepts a slow home reading without starting overlapping polls", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh" || home.reading.observation.status !== "sampled")
    throw new Error("Missing fresh home reading");
  const reading = home.reading;
  let finish!: (value: { reading: typeof reading }) => void;
  const delayed = new Promise<{ reading: typeof reading }>((resolve) => {
    finish = resolve;
  });
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: true }),
    "inf:devices:home-resource-permission": () => true,
    "inf:devices:home-resource": () => (++requests === 1 ? { reading } : delayed),
    "inf:devices:private-resources": [],
  });
  const { tick, restore } = resourceClock();
  const now = Date.now.bind(Date);
  let elapsed = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    tick();
    await expect.poll(() => requests).toBe(2);
    tick();
    tick();
    expect(requests).toBe(2);
    elapsed = 5_100;
    finish({
      reading: {
        ...reading,
        observation: {
          ...reading.observation,
          cpu: { ...reading.observation.cpu, idleFraction: 0.5 },
        },
      },
    });
    await expect.poll(() => mount.textContent).toContain("50% CPU");
  } finally {
    clock.mockRestore();
    restore();
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 rejects a home reading delayed past its limit when wall time lags elapsed time", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  const reading = home.reading;
  let finish!: (value: { reading: typeof reading }) => void;
  const delayed = new Promise<{ reading: typeof reading }>((resolve) => {
    finish = resolve;
  });
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: true }),
    "inf:devices:home-resource-permission": () => true,
    "inf:devices:home-resource": () => {
      requests++;
      return delayed;
    },
    "inf:devices:private-resources": [],
  });
  const now = performance.now.bind(performance);
  let elapsed = 0;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + elapsed);
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => requests).toBe(1);
    elapsed = 10_001;
    finish({ reading });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    clock.mockRestore();
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 does not show a home reading already at the freshness boundary", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  const reading = home.reading;
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: true }),
    "inf:devices:home-resource-permission": () => true,
    "inf:devices:home-resource": () => {
      requests++;
      return { reading: { ...reading, ageMs: 10_000 } };
    },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("Resource reporting permission is on");
    await expect.poll(() => requests).toBeGreaterThan(0);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 clears the home reading when permission reconciliation stalls after withdrawal", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  let enabled = true;
  let stalled = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled }),
    "inf:devices:home-resource-permission": () => {
      if (enabled) return true;
      stalled++;
      return new Promise<boolean>(() => {});
    },
    "inf:home-resource:set-permission": () => {
      enabled = false;
      return true;
    },
    "inf:devices:home-resource": () => ({ reading: home.reading }),
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    await userEvent.click(page.getByRole("button", { name: "Turn off", exact: true }));
    await expect.poll(() => stalled).toBeGreaterThan(0);
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 rejects a delayed home reading after permission withdrawal starts", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  const reading = home.reading;
  let enabled = true;
  let finish!: (value: { reading: typeof reading }) => void;
  const delayed = new Promise<{ reading: typeof reading }>((resolve) => {
    finish = resolve;
  });
  let finishSetter!: (value: boolean) => void;
  const setter = new Promise<boolean>((resolve) => {
    finishSetter = resolve;
  });
  let requests = 0;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled }),
    "inf:devices:home-resource-permission": () => enabled,
    "inf:home-resource:set-permission": () => {
      enabled = false;
      return setter;
    },
    "inf:devices:home-resource": () => {
      requests++;
      return requests === 1 ? { reading: home.reading } : delayed;
    },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    bridge.push("inf:devices:home-resource-permission", true);
    await expect.poll(() => requests).toBe(2);
    await userEvent.click(page.getByRole("button", { name: "Turn off", exact: true }));
    finish({ reading: home.reading });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    finishSetter(true);
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 does not replay cached home details while withdrawal is pending", async () => {
  const home = macBookResourcesView.computers[0];
  if (home?.reading.status !== "fresh") throw new Error("Missing fresh home reading");
  let finishSetter!: (value: boolean) => void;
  const setter = new Promise<boolean>((resolve) => {
    finishSetter = resolve;
  });
  let requests = 0;
  const clock = resourceClock();
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled: true }),
    "inf:devices:home-resource-permission": () => true,
    "inf:home-resource:set-permission": () => setter,
    "inf:devices:home-resource": () => {
      requests++;
      return {
        reading: home.reading,
        load: {
          status: "fresh",
          runs: [
            {
              id: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
              taskId: "build",
              demand: { cpu: 2, memoryBytes: 4294967296 },
              state: "running",
              ahead: 0,
              priority: 0,
            },
          ],
        },
      };
    },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    await expect.poll(() => mount.textContent).toContain("Declared holds: 1");
    await userEvent.click(page.getByRole("button", { name: "Turn off", exact: true }));
    const afterWithdrawal = requests;
    bridge.push("inf:devices:home-resource-permission", false);
    window.dispatchEvent(new Event("focus"));
    clock.tick();
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(mount.textContent).not.toContain("60% CPU");
    expect(mount.textContent).not.toContain("Declared holds: 1");
    expect(requests).toBe(afterWithdrawal);
  } finally {
    finishSetter(true);
    root.unmount();
    mount.remove();
    clock.restore();
  }
});

test("SCR-50 rereads local permission after a setter answer even without a push", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  let enabled = false;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled }),
    "inf:devices:home-resource-permission": () => enabled,
    "inf:home-resource:set-permission": (next) => {
      enabled = next;
      return true;
    },
    "inf:devices:home-resource": () => ({ reading: home.reading }),
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("Resource reporting permission is off");
    await userEvent.click(page.getByRole("button", { name: "Turn on", exact: true }));
    await expect.poll(() => mount.textContent).toContain("Resource reporting permission is on");
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    await userEvent.click(page.getByRole("button", { name: "Turn off", exact: true }));
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});
