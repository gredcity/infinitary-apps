import { rmSync } from "node:fs";
import { join } from "node:path";
import { macBookResourcesView } from "@shared/macBookResourceReading";
import { PRIVATE_RESOURCE_IDENTITY_ORDER } from "@shared/resources";
import { expect, it, vi } from "vitest";
import { fakeHost, quotaFixture, waitFor } from "../../tests/helpers/bootedCore";
import { claimedPort } from "../../tests/helpers/claimedPort";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { ownUpdates } from "../../tests/helpers/shellStandIns";
import { HomeLink } from "../core/devices/homeLink";
import { JoinedHome } from "../core/devices/joinedHome";
import { startCore } from "../core/index";
import { catalogRefreshesSettled } from "../core/pi/modelRuntime";
import { ResourceSampler } from "../core/placed/resourceSampler";
import { openHomeConnection } from "./homeConnection";
import { registerIpc } from "./ipc";
import { Shell } from "./shell";

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(name, fn),
  },
  app: {},
  BrowserWindow: {},
  dialog: {},
  shell: {},
  Menu: {},
  nativeImage: {},
  clipboard: {},
}));
vi.mock("../core/utilityQos", async (original) =>
  (await import("../../tests/helpers/unclampedQos")).unclampedQos(original),
);

it("SCR-50 withdraws home readings and identity through the shown window", async () => {
  const root = scratchDir("home-resource-window-");
  const names = [
    "PI_OFFLINE",
    "INFINITARY_MEMORY_PRESSURE",
    "INFINITARY_RESOURCE_IDENTITY_FIXTURE",
    "INFINITARY_QUOTA_FIXTURE_DIR",
    "INFINITARY_CONNECTION_LOOPBACK_PORT",
    "NoDefaultCurrentDirectoryInExePath",
  ] as const;
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  let shell: Shell | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let connection: ReturnType<typeof openHomeConnection> | undefined;
  let localLink: HomeLink | undefined;
  try {
    process.env.PI_OFFLINE = "1";
    process.env.INFINITARY_MEMORY_PRESSURE = "normal";
    process.env.INFINITARY_RESOURCE_IDENTITY_FIXTURE = "a".repeat(64);
    process.env.INFINITARY_CONNECTION_LOOPBACK_PORT = String(await claimedPort());
    quotaFixture("home-window-quota-");
    const host = fakeHost(root).host;
    core = await startCore(host);
    const homeCore = core;
    shell = new Shell({
      joined: new JoinedHome(join(root, "joined"), () => {}),
      startCore: async () => homeCore,
      startConnection: (home) => {
        connection = openHomeConnection(home, () => "Home Mac", {});
        return connection;
      },
      localDoor: () => homeCore.paths.localDoorDir,
      localWindow: {
        link: (options) => {
          localLink = new HomeLink(options);
          return localLink;
        },
      },
      broadcast: () => {},
      notifications: { supported: () => false, focused: () => true, show: () => {} },
      deviceName: async () => "Home Mac",
      openPage: async () => {},
      restartWindows: () => {},
      relaunch: () => {},
      updates: ownUpdates().updates,
    });
    await shell.start();
    registerIpc({
      shell,
      host,
      dataDir: root,
      rendererSource: { bundledRendererFile: "/fixture/index.html" },
    } as never);
    const frame = { url: "file:///fixture/index.html" };
    const sender = {
      mainFrame: frame,
      once: () => {},
      on: () => {},
      isDestroyed: () => false,
      send: () => {},
    };
    const event = { sender, senderFrame: frame };
    const invoke = async (name: string, ...args: unknown[]) => {
      const handler = ipc.handlers.get(name);
      if (!handler) throw new Error(`Missing ${name}`);
      return handler(event, ...args);
    };
    const observation = macBookResourcesView.computers[0]?.reading;
    if (observation?.status !== "fresh") throw new Error("Missing resource fixture");
    const fixture = observation.observation;
    let releaseReading!: (value: typeof fixture) => void;
    const read = vi.spyOn(ResourceSampler.prototype, "read").mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseReading = resolve;
        }),
    );
    expect(await invoke("inf:home-resource:permission")).toEqual({
      available: true,
      enabled: false,
    });
    expect(await invoke("inf:devices:home-resource")).toMatchObject({
      reading: { status: "unknown" },
    });
    expect(read).not.toHaveBeenCalled();
    const setPermission = ipc.handlers.get("inf:home-resource:set-permission");
    if (!setPermission) throw new Error("Missing home permission control");
    expect(await setPermission({ sender, senderFrame: { url: frame.url } }, true)).toBe(false);
    expect(await invoke("inf:home-resource:permission")).toEqual({
      available: true,
      enabled: false,
    });
    expect(await invoke("inf:home-resource:set-permission", true)).toBe(true);
    const session = { generation: Symbol("work"), changes: ["private-resource-identity"] };
    vi.spyOn(core.services.workDevices, "workSession").mockReturnValue(session);
    vi.spyOn(core.services.workDevices, "ask").mockImplementation(async (_device, channel) =>
      channel === PRIVATE_RESOURCE_IDENTITY_ORDER ? "a".repeat(64) : null,
    );
    const reports = core.services.privateResourceReports;
    reports.heard("work", true, "work-grant");
    await reports.refreshHomeIdentity(async () => "a".repeat(64));
    await reports.refreshIdentity("work");
    expect(reports.view()[0]?.sameAsHome).toBe(true);
    let releaseIdentity!: (value: string | null) => void;
    const pendingIdentity = reports.refreshHomeIdentity(
      () =>
        new Promise((resolve) => {
          releaseIdentity = resolve;
        }),
    );
    const pendingReading = invoke("inf:devices:home-resource");
    const refusedReading = expect(pendingReading).rejects.toThrow(
      "The resource permission changed",
    );
    await waitFor(() => read.mock.calls.length > 0, 5_000);
    expect(await invoke("inf:home-resource:set-permission", false)).toBe(true);
    releaseIdentity("a".repeat(64));
    releaseReading(fixture);
    await pendingIdentity;
    await refusedReading;
    expect(reports.view()[0]?.sameAsHome).toBeUndefined();
  } finally {
    const shellOwnsCore = core !== undefined && shell?.core() === core;
    try {
      await shell?.dispose();
    } finally {
      try {
        if (!shellOwnsCore) {
          try {
            localLink?.close();
          } finally {
            try {
              await connection?.close();
            } finally {
              await core?.dispose();
            }
          }
        }
      } finally {
        try {
          await catalogRefreshesSettled();
        } finally {
          try {
            rmSync(root, { recursive: true, force: true });
          } finally {
            for (const [name, value] of previous) {
              if (value === undefined) delete process.env[name];
              else process.env[name] = value;
            }
            vi.restoreAllMocks();
            ipc.handlers.clear();
          }
        }
      }
    }
  }
}, 10_000);
