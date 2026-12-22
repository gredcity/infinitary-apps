import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { IntegrationsService } from "../integrations/service";
import { IntegrationSettingsStore } from "../integrations/store";
import {
  TailnetInventoryController,
  type TailnetInventoryResult,
  type TailnetSelection,
} from "../integrations/tailnetInventory";
import { inventoryForIntegrations, keepInventoryFresh, TailnetInventory } from "./tailnetInventory";

const alpha = {
  namespace: "example-tailnet",
  revision: "grant-1",
  scope: "devices:core:read",
} as const;
const beta = {
  namespace: "other-tailnet",
  revision: "grant-2",
  scope: "devices:core:read",
} as const;
const devices = [
  {
    nodeId: "node-123",
    name: "Workstation",
    connectedToControl: true,
    lastSeen: null,
    os: "macOS",
  },
  { nodeId: "node-456", name: "Laptop", connectedToControl: false, lastSeen: null, os: "Windows" },
  { nodeId: "node-789", name: "Server", connectedToControl: null, lastSeen: null, os: "Linux" },
] as const;

type Selection = TailnetSelection;
type Result = TailnetInventoryResult;
function fixture() {
  let current: Selection | null = null;
  let listener: (selection: Selection | null) => void = () => {};
  const read = vi.fn<(selection: Selection) => Promise<Result>>();
  return {
    access: {
      selection: () => current,
      subscribe: (next: typeof listener) => {
        listener = next;
        return () => {
          listener = () => {};
        };
      },
      read,
    },
    read,
    notify: (selection: Selection | null) => {
      current = selection;
      listener(selection);
    },
  };
}

it("SCR-50 refreshes the selected network every five minutes only while consent remains", async () => {
  const start = 1_734_379_200_000;
  let now = start;
  let requests = 0;
  let tick: (() => void) | undefined;
  let period = 0;
  const access = new TailnetInventoryController(async () => {
    requests++;
    now += 7_000;
    return { devices };
  });
  const inventory = new TailnetInventory(
    access,
    () => now,
    () => now,
  );
  const stop = keepInventoryFresh(inventory, access, (every, run) => {
    period = every;
    tick = run;
    return () => {
      tick = undefined;
    };
  });
  expect(tick).toBeUndefined();
  expect(requests).toBe(0);
  access.replaceVerified("example-tailnet");
  await vi.waitFor(() => expect(inventory.state()).toMatchObject({ status: "current", total: 3 }));
  expect(period).toBe(30_000);
  expect(requests).toBe(1);
  now = start + 300_000;
  tick?.();
  await Promise.resolve();
  expect(requests).toBe(1);
  now = start + 330_000;
  tick?.();
  await vi.waitFor(() => expect(inventory.state()).toMatchObject({ lastSuccess: start + 337_000 }));
  expect(requests).toBe(2);
  access.replaceVerified(null);
  expect(tick).toBeUndefined();
  expect(inventory.state()).toEqual({ status: "unavailable" });
  stop();
  inventory.dispose();
});

it("SCR-50 consumes the integration service's synthetic selection and clears it on revocation", async () => {
  const source = fixture();
  const integrations = new IntegrationsService({
    bindings: [],
    store: new IntegrationSettingsStore(
      join(scratchDir("resource-inventory-"), "integrations.json"),
    ),
    tailnetInventory: source.access,
  });
  const inventory = inventoryForIntegrations(integrations);
  source.read.mockResolvedValueOnce({ kind: "success", selection: alpha, devices });
  source.notify(alpha);
  await inventory.refresh();
  expect(inventory.state()).toMatchObject({ status: "current", total: 3, online: 1, unknown: 1 });
  source.notify(null);
  expect(inventory.state()).toEqual({ status: "unavailable" });
  inventory.dispose();
});

it("SCR-50 keeps inventory scoped, distinguishes unknown connectivity, backs off and purges on revocation", async () => {
  let now = 1_734_379_200_000;
  const source = fixture();
  source.read.mockResolvedValue({ kind: "success", selection: alpha, devices });
  const inventory = new TailnetInventory(
    source.access,
    () => now,
    () => now,
  );
  await inventory.refresh();
  expect(source.read).not.toHaveBeenCalled();
  source.notify(alpha);
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledWith(alpha);
  expect(inventory.state()).toEqual({
    status: "current",
    namespace: "example-tailnet",
    total: 3,
    online: 1,
    unknown: 1,
    lastSuccess: now,
  });
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(1);
  now += 300_000;
  source.read.mockResolvedValueOnce({ kind: "error", reason: "read-failed" });
  await inventory.refresh();
  expect(inventory.state()).toEqual({
    status: "stale",
    namespace: "example-tailnet",
    total: 3,
    online: 1,
    unknown: 1,
    lastSuccess: now - 300_000,
  });
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  source.notify(null);
  expect(inventory.state()).toEqual({ status: "unavailable" });
  inventory.dispose();
});

it("SCR-50 treats a future-dated inventory as stale without shortening its retry delay", async () => {
  let now = 1_734_379_200_000;
  let elapsed = 0;
  const source = fixture();
  source.read.mockResolvedValue({ kind: "success", selection: alpha, devices });
  const inventory = new TailnetInventory(
    source.access,
    () => now,
    () => elapsed,
  );
  source.notify(alpha);
  await inventory.refresh();
  expect(inventory.state()).toMatchObject({ status: "current", total: 3 });
  now -= 600_000;
  expect(inventory.state()).toMatchObject({ status: "stale", total: 3 });
  source.read.mockResolvedValueOnce({ kind: "error", reason: "read-failed" });
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(1);
  elapsed += 300_000;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  elapsed += 300_000;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(3);
  expect(inventory.state()).toMatchObject({ status: "current", lastSuccess: now });
  inventory.dispose();
});

it("SCR-50 keeps the inventory cadence and failure delay across repeated clock corrections", async () => {
  let wall = 1_734_379_200_000;
  let elapsed = 0;
  const source = fixture();
  source.read.mockResolvedValue({ kind: "success", selection: alpha, devices });
  const inventory = new TailnetInventory(
    source.access,
    () => wall,
    () => elapsed,
  );
  source.notify(alpha);
  await inventory.refresh();
  wall -= 1;
  elapsed += 1_000;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(1);
  elapsed = 300_000;
  source.read.mockResolvedValueOnce({ kind: "error", reason: "read-failed" });
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  wall -= 1;
  elapsed += 1;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  wall -= 1;
  elapsed += 299_998;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(2);
  elapsed += 1;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(3);
  inventory.dispose();
});

it("SCR-50 does not restart a failed inventory read after another backward clock step", async () => {
  let wall = 1_734_379_200_000;
  let elapsed = 0;
  const source = fixture();
  source.read.mockResolvedValue({ kind: "error", reason: "read-failed" });
  const inventory = new TailnetInventory(
    source.access,
    () => wall,
    () => elapsed,
  );
  source.notify(alpha);
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(1);
  wall -= 1;
  elapsed += 1;
  await inventory.refresh();
  expect(source.read).toHaveBeenCalledTimes(1);
  inventory.dispose();
});

it("SCR-50 marks inventory current only within the five-minute nonnegative age window", async () => {
  const start = 1_734_379_200_000;
  let now = start;
  const source = fixture();
  source.read.mockResolvedValue({ kind: "success", selection: alpha, devices });
  const inventory = new TailnetInventory(
    source.access,
    () => now,
    () => now,
  );
  source.notify(alpha);
  await inventory.refresh();
  const mismatches: number[] = [];
  for (let elapsed = -1_000; elapsed <= 301_000; elapsed++) {
    now = start + elapsed;
    const expected = elapsed >= 0 && elapsed < 300_000 ? "current" : "stale";
    if (inventory.state().status !== expected) mismatches.push(elapsed);
  }
  expect(mismatches).toEqual([]);
  inventory.dispose();
});

it("SCR-50 retains separately listed network devices only while the same inventory grant is current", async () => {
  const source = fixture();
  const inventory = new TailnetInventory(source.access, () => 1_734_379_200_000);
  source.notify(alpha);
  source.read.mockResolvedValueOnce({ kind: "success", selection: alpha, devices });
  await inventory.refresh();
  expect(inventory.devices()).toEqual(devices);
  const returned = inventory.devices();
  returned[0]!.name = "Changed by a consumer";
  expect(inventory.devices()[0]?.name).toBe("Workstation");
  source.notify(null);
  expect(inventory.devices()).toEqual([]);
  inventory.dispose();
});

it("SCR-50 tells a dashboard to clear inventory rows immediately when authorization is withdrawn", async () => {
  const source = fixture();
  const inventory = new TailnetInventory(source.access, () => 1_734_379_200_000);
  const visible: string[][] = [];
  const stop = inventory.subscribe(() =>
    visible.push(inventory.devices().map((device) => device.name)),
  );
  source.notify(alpha);
  source.read.mockResolvedValueOnce({ kind: "success", selection: alpha, devices });
  await inventory.refresh();
  source.notify(null);
  expect(visible).toEqual([[], ["Workstation", "Laptop", "Server"], []]);
  stop();
  inventory.dispose();
});

it("SCR-50 purges on every notification and ignores late success and failure across A to B to A", async () => {
  const source = fixture();
  const answers: Array<(result: Result) => void> = [];
  source.read.mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push(resolve);
      }),
  );
  const inventory = new TailnetInventory(source.access, () => 1_734_379_200_000);
  source.notify(alpha);
  const first = inventory.refresh();
  await Promise.resolve();
  source.notify(beta);
  const second = inventory.refresh();
  await Promise.resolve();
  source.notify(alpha);
  const third = inventory.refresh();
  await Promise.resolve();
  const [firstAnswer, secondAnswer, thirdAnswer] = answers;
  if (!firstAnswer || !secondAnswer || !thirdAnswer)
    throw new Error("Expected three inventory requests");
  firstAnswer({ kind: "success", selection: alpha, devices });
  secondAnswer({ kind: "error", reason: "authorization-failed" });
  await Promise.all([first, second]);
  expect(inventory.state()).toEqual({ status: "unavailable" });
  expect(inventory.refresh()).toBe(third);
  thirdAnswer({ kind: "success", selection: alpha, devices });
  await third;
  expect(inventory.state()).toMatchObject({ status: "current", total: 3 });
  source.notify(alpha);
  expect(inventory.state()).toEqual({ status: "unavailable" });
  inventory.dispose();
});

it("SCR-50 does not start a queued inventory read after the grant is revoked", async () => {
  const source = fixture();
  const inventory = new TailnetInventory(source.access, () => 1_734_379_200_000);
  source.notify(alpha);
  const pending = inventory.refresh();
  source.notify(null);
  await pending;
  expect(source.read).not.toHaveBeenCalled();
  expect(inventory.state()).toEqual({ status: "unavailable" });
  inventory.dispose();
});

it("SCR-50 rejects a mismatched selection and duplicate node identities", async () => {
  const source = fixture();
  const inventory = new TailnetInventory(source.access, () => 1_734_379_200_000);
  source.notify(alpha);
  source.read.mockResolvedValueOnce({ kind: "success", selection: beta, devices });
  await inventory.refresh();
  expect(inventory.state()).toEqual({ status: "error" });
  source.notify(alpha);
  source.read.mockResolvedValueOnce({
    kind: "success",
    selection: alpha,
    devices: [devices[0], devices[0], devices[2]],
  });
  await inventory.refresh();
  expect(inventory.state()).toEqual({ status: "error" });
  inventory.dispose();
});

it("SCR-50 never exposes any provider failure code in inventory display state", async () => {
  const failures: readonly Result[] = [
    { kind: "unavailable", reason: "authorization-unavailable" },
    { kind: "error", reason: "invalid-inventory" },
    { kind: "error", reason: "read-failed" },
    { kind: "error", reason: "authorization-failed" },
  ];
  for (const failure of failures) {
    const source = fixture();
    const inventory = inventoryForIntegrations({ tailnetInventory: source.access });
    source.notify(alpha);
    source.read.mockResolvedValueOnce(failure);
    await inventory.refresh();
    expect(inventory.state()).toEqual({
      status: failure.kind === "error" ? "error" : "unavailable",
    });
    inventory.dispose();
  }
});

it("SCR-50 removes retained counts when the service makes inventory unavailable", async () => {
  let now = 1_734_379_200_000;
  const source = fixture();
  const inventory = new TailnetInventory(
    source.access,
    () => now,
    () => now,
  );
  source.notify(alpha);
  source.read.mockResolvedValueOnce({ kind: "success", selection: alpha, devices });
  await inventory.refresh();
  now += 300_000;
  source.read.mockResolvedValueOnce({ kind: "unavailable", reason: "authorization-unavailable" });
  await inventory.refresh();
  expect(inventory.state()).toEqual({ status: "unavailable" });
  inventory.dispose();
});
