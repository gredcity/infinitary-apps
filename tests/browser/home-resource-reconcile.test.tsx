import { macBookResourcesView } from "@shared/macBookResourceReading";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { DeviceResources } from "../../src/renderer/src/settings/DeviceResources";
import { fakeBridge } from "./bridge";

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
