import type { DeviceView } from "@shared/devices";
import { formatDateTime } from "@shared/i18n/format";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { DeviceResources } from "../../src/renderer/src/settings/DeviceResources";
import { fakeBridge } from "./bridge";
import { AIR, MINI, openDevices, STUDIO } from "./devicesTab";
import { freshHome } from "./freshHome";
import { openSize, openWindow } from "./window";

test("SCR-50 leaves the resource summary unavailable without a private reporting grant", async () => {
  const bridge = fakeBridge({ "inf:computers:resources": { computers: [] } });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  root.render(<DeviceResources />);
  try {
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).toContain("Network coverage and combined capacity are incomplete.");
    expect(bridge.requests("inf:computers:resources")).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 requires local permission and clears the home summary on withdrawal", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  let enabled = false;
  const bridge = fakeBridge({
    "inf:home-resource:permission": () => ({ available: true, enabled }),
    "inf:devices:home-resource-permission": () => enabled,
    "inf:home-resource:set-permission": (next) => {
      enabled = next;
      bridge.push("inf:devices:home-resource-permission", next);
      return true;
    },
    "inf:devices:home-resource": () =>
      enabled
        ? { reading: home.reading }
        : { reading: { status: "unknown", reason: "unavailable" } },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("Resource reporting permission is off");
    expect(mount.textContent).toContain("Reading unavailable");
    await userEvent.click(page.getByRole("button", { name: "Turn on", exact: true }));
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    await userEvent.click(page.getByRole("button", { name: "Turn off", exact: true }));
    await expect.poll(() => mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("60% CPU");
    expect(bridge.requests("inf:home-resource:set-permission")).toEqual([[true], [false]]);
    expect(bridge.requests("inf:computers:resources")).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 keeps home reporting separate from the public multi-computer feed", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  const bridge = fakeBridge({
    "inf:computers:resources": {
      computers: [home, { ...home, computerId: "workstation", label: "Workstation" }],
    },
    "inf:devices:home-resource-permission": true,
    "inf:devices:home-resource": {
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
          {
            id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
            taskId: "index",
            demand: { cpu: 1, memoryBytes: 2147483648 },
            state: "waiting",
            ahead: 0,
            priority: 3,
          },
        ],
      },
    },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources
        computers={[
          { id: "", name: "This computer", selectable: false },
          { id: "workstation", name: "Workstation", selectable: true },
        ]}
      />,
    );
    await expect.poll(() => mount.textContent).toContain("60% CPU");
    expect(mount.textContent).toContain("16.4 / 25.8 GB memory");
    expect(mount.textContent).toContain(
      "Known reporting capacity: 10 logical CPUs · 25.8 GB memory",
    );
    expect(mount.textContent).toContain(
      "This computer · Running · Priority: Urgent: 1 · High: 0 · Normal: 0 · Low: 0",
    );
    expect(mount.textContent).toContain(
      "This computer · Waiting · Priority: Urgent: 0 · High: 0 · Normal: 0 · Low: 1",
    );
    expect(mount.textContent).toContain("Workstation · Reading unavailable");
    expect(bridge.requests("inf:computers:resources")).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 shows fresh running and waiting priorities when home measurement is unavailable", async () => {
  const bridge = fakeBridge({
    "inf:devices:home-resource-permission": true,
    "inf:devices:home-resource": {
      reading: { status: "unknown", reason: "unavailable" },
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
          {
            id: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
            taskId: "index",
            demand: { cpu: 1, memoryBytes: 2147483648 },
            state: "waiting",
            ahead: 0,
            priority: 3,
          },
        ],
      },
    },
    "inf:devices:private-resources": [],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources computers={[{ id: "", name: "This computer", selectable: false }]} />,
    );
    await expect.poll(() => mount.textContent).toContain("Declared holds: 1");
    expect(mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).toContain(
      "Running · Priority: Urgent: 1 · High: 0 · Normal: 0 · Low: 0",
    );
    expect(mount.textContent).toContain(
      "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 0 · Low: 1",
    );
    expect(bridge.requests("inf:computers:resources")).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 shows known capacity once for each verified physical computer", async () => {
  const home = macBookResourcesView.computers[0];
  if (!home) throw new Error("Missing recorded home reading");
  const report = {
    status: "sampled" as const,
    sampleMs: 250,
    logicalCpus: 8,
    idleFraction: 0.5,
    memoryTotalBytes: 16000000000,
  };
  const bridge = fakeBridge({
    "inf:devices:home-resource-permission": true,
    "inf:devices:home-resource": { reading: home.reading },
    "inf:devices:private-resources": [
      {
        deviceId: "work",
        enabled: true,
        physicalGroup: 2,
        sameAsHome: false,
        report,
        reportAgeMs: 0,
      },
      {
        deviceId: "work-user",
        enabled: true,
        physicalGroup: 2,
        sameAsHome: false,
        report,
        reportAgeMs: 0,
      },
    ],
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources
        computers={[
          { id: "", name: "This computer", selectable: false },
          { id: "work", name: "Workstation", selectable: true },
          { id: "work-user", name: "Workstation user", selectable: true },
        ]}
      />,
    );
    await expect
      .poll(() => mount.textContent)
      .toContain("Known reporting capacity: 18 logical CPUs · 41.8 GB memory");
    expect(mount.textContent).toContain("Network coverage and combined capacity are incomplete.");
    expect(bridge.requests("inf:computers:resources")).toEqual([]);
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 filters paired work computers and opens the selected device", async () => {
  const selected = vi.fn();
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(
      <DeviceResources
        computers={[
          { id: "workstation", name: "Workstation", selectable: true },
          { id: "server", name: "Server", selectable: true },
        ]}
        onSelect={selected}
      />,
    );
    const filter = page.getByRole("textbox", { name: "Search computers" });
    await userEvent.fill(filter, "serv");
    await expect.element(page.getByRole("button", { name: "Server", exact: true })).toBeVisible();
    expect(mount.textContent).not.toContain("Workstation");
    await userEvent.click(page.getByRole("button", { name: "Server", exact: true }));
    expect(selected).toHaveBeenCalledWith("server");
    await userEvent.fill(filter, "missing");
    await expect.element(page.getByRole("status")).toHaveTextContent("No matching computers.");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 removes a work computer's reading as soon as reporting is withdrawn", async () => {
  const sampled = [
    {
      deviceId: "workstation",
      enabled: true,
      reportAgeMs: 0,
      prioritiesAgeMs: 0,
      priorities: {
        running: [1, 0, 0, 0] as [number, number, number, number],
        waiting: [0, 0, 0, 1] as [number, number, number, number],
      },
      report: {
        status: "sampled" as const,
        sampleMs: 250,
        logicalCpus: 8,
        idleFraction: 0.625,
        memoryTotalBytes: 16000000000,
        memoryUsedBytes: 6000000000,
      },
    },
  ];
  const bridge = fakeBridge({ "inf:devices:private-resources": sampled });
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
    expect(mount.textContent).toContain(
      "Running · Priority: Urgent: 1 · High: 0 · Normal: 0 · Low: 0",
    );
    expect(mount.textContent).toContain(
      "Waiting · Priority: Urgent: 0 · High: 0 · Normal: 0 · Low: 1",
    );
    const withdrawn = [
      { deviceId: "workstation", enabled: false, report: { status: "unavailable" as const } },
    ];
    bridge.answer("inf:devices:private-resources", withdrawn);
    bridge.push("inf:devices:private-resources", withdrawn);
    await expect.poll(() => mount.textContent).not.toContain("37.5% CPU");
    expect(mount.textContent).toContain("Resource reporting permission is off for this computer.");
    expect(mount.textContent).not.toContain("Priority: Urgent: 1");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 expires work priorities and capacity while the next read stalls", async () => {
  let requests = 0;
  const bridge = fakeBridge({
    "inf:devices:private-resources": () => {
      requests++;
      if (requests > 1) return new Promise<never>(() => {});
      return [
        {
          deviceId: "workstation",
          enabled: true,
          physicalGroup: 1,
          reportAgeMs: 6_000,
          prioritiesAgeMs: 8_500,
          priorities: {
            running: [1, 0, 0, 0] as [number, number, number, number],
            waiting: [0, 0, 0, 1] as [number, number, number, number],
          },
          report: {
            status: "sampled" as const,
            sampleMs: 250,
            logicalCpus: 8,
            idleFraction: 0.625,
            memoryTotalBytes: 16000000000,
            memoryUsedBytes: 6000000000,
          },
        },
      ];
    },
  });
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
    expect(mount.textContent).toContain("Priority: Urgent: 1");
    expect(mount.textContent).toContain("Known reporting capacity: 8 logical CPUs · 16 GB memory");
    await expect
      .poll(() => mount.textContent, { timeout: 3_000 })
      .not.toContain("Priority: Urgent: 1");
    expect(mount.textContent).toContain("37.5% CPU");
    await expect.poll(() => requests, { timeout: 3_000 }).toBeGreaterThan(1);
    await expect.poll(() => mount.textContent, { timeout: 5_000 }).not.toContain("37.5% CPU");
    expect(mount.textContent).not.toContain("8 logical CPUs");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 withholds a work report delivered at its freshness boundary", async () => {
  const realNow = Date.now.bind(Date);
  let offset = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + offset);
  let deliver!: (
    value: {
      deviceId: string;
      reportAgeMs: number;
      report: {
        status: "sampled";
        sampleMs: number;
        logicalCpus: number;
        idleFraction: number;
        memoryTotalBytes: number;
      };
    }[],
  ) => void;
  const held = new Promise<Parameters<typeof deliver>[0]>((resolve) => {
    deliver = resolve;
  });
  const bridge = fakeBridge({ "inf:devices:private-resources": () => held });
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
    await expect.poll(() => bridge.requests("inf:devices:private-resources").length).toBe(1);
    offset = 1_000;
    deliver([
      {
        deviceId: "workstation",
        reportAgeMs: 9_000,
        report: {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 8,
          idleFraction: 0.625,
          memoryTotalBytes: 16000000000,
        },
      },
    ]);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(mount.textContent).not.toContain("37.5% CPU");
    expect(mount.textContent).toContain("Workstation · Reading unavailable");
  } finally {
    clock.mockRestore();
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 withholds measurements from a work report without observation ages", async () => {
  const bridge = fakeBridge({
    "inf:devices:private-resources": [
      {
        deviceId: "workstation",
        report: {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 8,
          idleFraction: 0.625,
          memoryTotalBytes: 16000000000,
        },
      },
    ],
  });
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
    await expect.poll(() => bridge.requests("inf:devices:private-resources").length).toBe(1);
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(mount.textContent).toContain("Workstation · Reading unavailable");
    expect(mount.textContent).not.toContain("37.5% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 clears a work reading when its private report cannot be refreshed", async () => {
  const bridge = fakeBridge({
    "inf:devices:private-resources": [
      {
        deviceId: "workstation",
        reportAgeMs: 0,
        report: {
          status: "sampled",
          sampleMs: 250,
          logicalCpus: 8,
          idleFraction: 0.625,
          memoryTotalBytes: 16000000000,
          memoryUsedBytes: 6000000000,
        },
      },
    ],
  });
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
    bridge.answer("inf:devices:private-resources", () => {
      throw new Error("Disconnected");
    });
    await expect
      .poll(() => mount.textContent, { timeout: 5000 })
      .toContain("Workstation · Reading unavailable");
    expect(mount.textContent).not.toContain("37.5% CPU");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 requires a separate inventory opt-in and clears the network list on revocation", async () => {
  let enabled = false;
  let available = true;
  const bridge = fakeBridge({
    "inf:tailnet:setup-status": () => ({
      available,
      configured: available,
      enabled: available && enabled,
    }),
    "inf:tailnet:inventory": () =>
      enabled && available
        ? {
            status: "current",
            total: 1,
            online: 1,
            unknown: 0,
            lastSuccess: 1734379200000,
            devices: [
              {
                nodeId: "node-1",
                name: "Office desktop",
                connectedToControl: true,
                lastSeen: null,
                os: "macOS",
              },
            ],
          }
        : { status: "unavailable", devices: [] },
    "inf:tailnet:setup": (input) => {
      if (input.kind === "enable") enabled = true;
      if (input.kind === "disable") enabled = false;
      bridge.push("inf:tailnet:changed", null);
      return true;
    },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await userEvent.click(page.getByText("Tailscale inventory", { exact: true }));
    await expect.element(page.getByRole("textbox", { name: "API Tailnet ID" })).toBeVisible();
    expect(mount.textContent).not.toContain("Office desktop");
    await userEvent.fill(page.getByRole("textbox", { name: "API Tailnet ID" }), "T1234CNTRL");
    await userEvent.click(page.getByRole("button", { name: "Enable inventory" }));
    await expect.poll(() => mount.textContent).toContain("Office desktop");
    expect(mount.textContent).toContain("Not matched to a paired computer");
    enabled = false;
    bridge.push("inf:tailnet:changed", null);
    await expect.poll(() => mount.textContent).not.toContain("Office desktop");
    enabled = true;
    bridge.push("inf:tailnet:changed", null);
    await expect.poll(() => mount.textContent).toContain("Office desktop");
    available = false;
    bridge.push("inf:devices:first-mates", {
      shown: "own",
      rows: [],
      joinsByAddress: true,
      keeps: false,
    });
    await expect.poll(() => mount.textContent).not.toContain("Office desktop");
    available = true;
    bridge.push("inf:devices:first-mates", {
      shown: "own",
      rows: [],
      joinsByAddress: true,
      keeps: false,
    });
    await expect.poll(() => mount.textContent).toContain("Office desktop");
    await userEvent.click(page.getByText("Tailscale inventory", { exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Turn off inventory" }));
    await expect.poll(() => mount.textContent).not.toContain("Office desktop");
    await expect.element(page.getByRole("button", { name: "Enable inventory" })).toBeVisible();
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 identifies Tailscale control connection and each device's last observation", async () => {
  const seenAt = "2026-12-18T19:28:00Z";
  let status: "current" | "stale" = "current";
  let unknown = 1;
  const bridge = fakeBridge({
    "inf:tailnet:setup-status": () => ({ available: true, configured: true, enabled: true }),
    "inf:tailnet:inventory": () => ({
      status,
      namespace: "T1234CNTRL",
      total: 3,
      online: 1,
      unknown,
      lastSuccess: 1797622200000,
      devices: [
        {
          nodeId: "node-1",
          name: "Studio laptop",
          connectedToControl: true,
          lastSeen: seenAt,
          os: "macOS",
        },
        {
          nodeId: "node-2",
          name: "Office desktop",
          connectedToControl: false,
          lastSeen: null,
          os: "linux",
        },
        {
          nodeId: "node-3",
          name: "Travel tablet",
          connectedToControl: unknown ? null : false,
          lastSeen: "invalid",
          os: null,
        },
      ],
    }),
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources />);
    await expect.poll(() => mount.textContent).toContain("Studio laptop");
    expect(mount.textContent).toContain("Selected network: T1234CNTRL");
    expect(mount.textContent).not.toContain("1 of 3 connected to Tailscale control");
    expect(mount.textContent).toContain(
      "Travel tablet · Connection unknown · Not matched to a paired computer · Last seen unavailable",
    );
    unknown = 0;
    bridge.push("inf:tailnet:changed", null);
    await expect.poll(() => mount.textContent).toContain("1 of 3 connected to Tailscale control");
    status = "stale";
    bridge.push("inf:tailnet:changed", null);
    await expect
      .poll(() => mount.textContent)
      .not.toContain("1 of 3 connected to Tailscale control");
    expect(mount.textContent).toContain(
      `Studio laptop · Connected to Tailscale control · Not matched to a paired computer · Last seen: ${formatDateTime(Date.parse(seenAt))}`,
    );
    expect(mount.textContent).toContain(
      "Office desktop · Not connected to Tailscale control · Not matched to a paired computer · Last seen unavailable",
    );
    await userEvent.fill(page.getByRole("textbox", { name: "Search network devices" }), "office");
    expect(mount.textContent).toContain("Office desktop");
    expect(mount.textContent).not.toContain("Studio laptop");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 shows synthetic inventory only when all connection states are known and current", async () => {
  let status: "current" | "stale" | "error" = "current";
  let unknown = 0;
  const bridge = fakeBridge({
    "inf:devices:private-resources": [],
    "inf:tailnet:setup-status": { available: true, configured: true, enabled: true },
    "inf:tailnet:inventory": () => ({
      status,
      total: 2,
      online: 1,
      unknown,
      devices: [
        { name: "Office", nodeId: "node-1", os: "linux", connectedToControl: true, lastSeen: null },
        {
          name: "Studio",
          nodeId: "node-2",
          os: "macOS",
          connectedToControl: unknown ? null : false,
          lastSeen: null,
        },
      ],
    }),
    "inf:devices:home-resource-permission": true,
    "inf:devices:home-resource": {
      reading: {
        status: "fresh",
        ageMs: 3000,
        memoryUsedBytes: 8_000_000_000,
        observation: {
          status: "sampled",
          epoch: "3e62f8b0-271d-4b04-85d3-cb049fc2e519",
          sequence: 1,
          sampleMs: 250,
          cpu: { logicalCpus: 8, idleFraction: 0.68 },
          memory: { totalBytes: 16_000_000_000, freeBytes: 8_000_000_000 },
        },
      },
      load: {
        status: "fresh",
        runs: ["3e62f8b0-271d-4b04-85d3-cb049fc2e519", "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64"].map(
          (id, index) => ({
            id,
            taskId: `build-${index}`,
            state: "running" as const,
            ahead: 0,
            demand: { cpu: 2, memoryBytes: 4294967296 },
          }),
        ),
      },
    },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    root.render(<DeviceResources computers={[{ id: "", name: "Office", selectable: false }]} />);
    await expect.poll(() => mount.textContent).toContain("Tailscale: 1 of 2 connected");
    expect(mount.textContent).toContain("Measured: 32% CPU · 8 / 16 GB memory");
    expect(mount.textContent).toContain("Declared holds: 2");
    expect(mount.textContent).toContain("Last report: 3 s ago");
    expect(mount.textContent).toContain("Listed: 2");
    expect(mount.textContent).toContain("Home and paired devices: 1 · Reporting: 1 · Gaps: 0");
    expect(mount.textContent).toContain("Office · Connected to Tailscale control · Not matched");
    unknown = 1;
    bridge.answer("inf:devices:home-resource-permission", false);
    bridge.push("inf:devices:home-resource-permission", false);
    bridge.push("inf:tailnet:changed", null);
    await expect
      .poll(() => mount.textContent)
      .toContain("Some Tailscale connection states are unknown.");
    expect(mount.textContent).not.toContain("1 of 2 connected");
    expect(mount.textContent).toContain("Reading unavailable");
    expect(mount.textContent).not.toContain("Declared holds");
    status = "stale";
    unknown = 0;
    bridge.push("inf:tailnet:changed", null);
    await expect.poll(() => mount.textContent).toContain("Tailscale inventory is out of date.");
    expect(mount.textContent).not.toContain("1 of 2 connected");
    status = "error";
    bridge.push("inf:tailnet:changed", null);
    await expect.poll(() => mount.textContent).toContain("Tailscale inventory could not be read.");
  } finally {
    root.unmount();
    mount.remove();
  }
});

test("SCR-50 includes the home and paired work computers in incomplete coverage", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:devices:list", [
    {
      ...MINI,
      inReach: false,
      controlling: false,
      otherVersion: { than: "older", takesWork: false, updateBy: "remote-login" },
    },
    {
      ...MINI,
      id: "older-window",
      name: "Older window",
      inReach: false,
      controlling: true,
      otherVersion: { than: "older", takesWork: false, updateBy: "remote-login" },
    },
    { ...AIR, abilities: { control: { on: true }, work: { on: false, fixed: "joined-before" } } },
    STUDIO,
    {
      ...AIR,
      id: "phone",
      name: "Phone",
      system: "ios",
      abilities: { control: { on: true }, work: { on: false, fixed: "phone" } },
    },
  ]);
  await openSize();
  await openWindow(bridge);
  await openDevices();
  await expect
    .poll(() => document.querySelector("[data-device-resources]")?.textContent)
    .toContain("This computer");
  const resources = document.querySelector("[data-device-resources]");
  expect(resources?.textContent).toContain("Mac mini");
  await expect
    .poll(() => resources?.textContent)
    .toContain("MacBook Air · Reading unavailable · Resource reporting is not available");
  expect(resources?.textContent).toContain("Mac Studio · Reading unavailable · Out of reach");
  expect(resources?.textContent).toContain("Mac mini · Reading unavailable · Older version");
  expect(resources?.textContent).toContain("Older window · Reading unavailable · Older version");
  expect(resources?.textContent).toContain(
    "Phone · Reading unavailable · Resource reporting is not available",
  );
  expect(resources?.textContent).toContain("Home and paired devices: 6 · Reporting: 0 · Gaps: 6");
  expect(resources?.textContent).toContain(
    "Network coverage and combined capacity are incomplete.",
  );
  expect(resources?.textContent).toContain("Reading unavailable");
  const transitional: DeviceView[] = [
    {
      ...STUDIO,
      id: "connecting",
      name: "Connecting Mac",
      inReach: false,
      ssh: { state: "connecting" },
    },
    {
      ...STUDIO,
      id: "reconnecting",
      name: "Reconnecting Mac",
      inReach: false,
      ssh: { state: "reconnecting" },
    },
    { ...STUDIO, id: "updating", name: "Updating Mac", inReach: false, updating: true },
    {
      ...STUDIO,
      id: "restarting",
      name: "Restarting Mac",
      inReach: false,
      updating: true,
      restarting: true,
    },
    {
      ...STUDIO,
      id: "newer",
      name: "Newer Mac",
      inReach: false,
      otherVersion: { than: "newer", takesWork: false, updateBy: "command" },
    },
    { ...STUDIO, id: "stopped", name: "Stopped Mac", inReach: false, ssh: { state: "stopped" } },
    {
      ...STUDIO,
      id: "first-connect",
      name: "First connect",
      inReach: false,
      seenAt: undefined,
      ssh: { state: "connecting" },
    },
    {
      ...STUDIO,
      id: "first-retry",
      name: "First retry",
      inReach: false,
      seenAt: undefined,
      ssh: { state: "reconnecting" },
    },
    {
      ...STUDIO,
      id: "starting",
      name: "Starting work",
      inReach: false,
      controlling: true,
      workSetup: { state: "starting" },
    },
    {
      ...STUDIO,
      id: "blocked",
      name: "Blocked work",
      inReach: false,
      controlling: true,
      workSetup: { state: "blocked", reason: "background-off" },
    },
  ];
  bridge.push("inf:devices", transitional);
  await expect
    .poll(() => document.querySelector("[data-device-resources]")?.textContent)
    .toContain("Connecting Mac");
  expect(resources?.textContent).toContain(
    "Connecting Mac · Reading unavailable · Connecting via SSH",
  );
  expect(resources?.textContent).toContain(
    "Reconnecting Mac · Reading unavailable · Reconnecting via SSH",
  );
  expect(resources?.textContent).toContain("Updating Mac · Reading unavailable · Updating");
  expect(resources?.textContent).toContain("Restarting Mac · Reading unavailable · Restarting");
  expect(resources?.textContent).toContain("Newer Mac · Reading unavailable · Newer version");
  expect(resources?.textContent).toContain("Stopped Mac · Reading unavailable · Out of reach");
  expect(resources?.textContent).toContain(
    "First connect · Reading unavailable · Connecting via SSH",
  );
  expect(resources?.textContent).toContain(
    "First retry · Reading unavailable · Connecting via SSH",
  );
  expect(resources?.textContent).toContain("Starting work · Reading unavailable · setting up");
  expect(resources?.textContent).toContain(
    "Blocked work · Reading unavailable · Window connected · work not ready",
  );
});
