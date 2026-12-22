import { randomUUID } from "node:crypto";

export type TailnetSelection = Readonly<{
  namespace: string;
  revision: string;
  scope: "devices:core:read";
}>;

export type TailnetDevice = Readonly<{
  nodeId: string;
  name: string;
  connectedToControl: boolean | null;
  lastSeen: string | null;
  os: string | null;
}>;

export type TailnetInventoryResult =
  | { kind: "success"; selection: TailnetSelection; devices: readonly TailnetDevice[] }
  | { kind: "unavailable"; reason: "authorization-unavailable" }
  | { kind: "error"; reason: "invalid-inventory" | "read-failed" | "authorization-failed" };

export interface TailnetInventoryAccess {
  selection(): TailnetSelection | null;
  initial?(selection: TailnetSelection): { result: TailnetInventoryResult; at: number } | null;
  subscribe(listener: (selection: TailnetSelection | null) => void): () => void;
  read(selection: TailnetSelection): Promise<TailnetInventoryResult>;
}

export function parseTailnetDevices(value: unknown): readonly TailnetDevice[] | null {
  if (!value || typeof value !== "object" || !("devices" in value)) return null;
  const devices = value.devices;
  if (!Array.isArray(devices)) return null;
  const result: TailnetDevice[] = [];
  const ids = new Set<string>();
  for (const value of devices) {
    if (!value || typeof value !== "object") return null;
    const { nodeId, name, connectedToControl, lastSeen, os } = value;
    if (typeof nodeId !== "string" || !nodeId.trim() || ids.has(nodeId)) return null;
    if (typeof name !== "string" || !name.trim()) return null;
    if (connectedToControl != null && typeof connectedToControl !== "boolean") return null;
    if (lastSeen != null && typeof lastSeen !== "string") return null;
    if (os != null && typeof os !== "string") return null;
    ids.add(nodeId);
    result.push({
      nodeId,
      name,
      connectedToControl: connectedToControl ?? null,
      lastSeen: lastSeen ?? null,
      os: os ?? null,
    });
  }
  return result;
}

export class TailnetInventoryController implements TailnetInventoryAccess {
  private current: TailnetSelection | null = null;
  private initialDevices: { devices: readonly TailnetDevice[]; at: number } | null = null;
  private readonly listeners = new Set<(selection: TailnetSelection | null) => void>();

  constructor(private readonly transport: (namespace: string) => Promise<unknown>) {}

  selection(): TailnetSelection | null {
    return this.current ? { ...this.current } : null;
  }

  initial(selection: TailnetSelection): { result: TailnetInventoryResult; at: number } | null {
    if (!this.current || !this.matches(this.current, selection) || !this.initialDevices)
      return null;
    return {
      result: {
        kind: "success",
        selection: { ...this.current },
        devices: this.initialDevices.devices.map((device) => ({ ...device })),
      },
      at: this.initialDevices.at,
    };
  }

  subscribe(listener: (selection: TailnetSelection | null) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  replaceVerified(
    namespace: string | null,
    devices: readonly TailnetDevice[] | null = null,
    at = Date.now(),
  ): void {
    this.initialDevices =
      namespace && devices ? { devices: devices.map((device) => ({ ...device })), at } : null;
    this.current = namespace
      ? { namespace, revision: randomUUID(), scope: "devices:core:read" }
      : null;
    for (const listener of this.listeners) {
      try {
        listener(this.selection());
      } catch {
        // One consumer cannot block revocation or another consumer's notification.
      }
    }
  }

  async read(selection: TailnetSelection): Promise<TailnetInventoryResult> {
    const held = this.current;
    if (!held || !this.matches(held, selection)) return this.unavailable();
    try {
      const response = await this.transport(held.namespace);
      if (!this.current || !this.matches(held, this.current)) return this.unavailable();
      const devices = parseTailnetDevices(response);
      if (!devices) return { kind: "error", reason: "invalid-inventory" };
      return { kind: "success", selection: { ...held }, devices };
    } catch {
      if (!this.current || !this.matches(held, this.current)) return this.unavailable();
      return { kind: "error", reason: "read-failed" };
    }
  }

  private matches(left: TailnetSelection, right: TailnetSelection): boolean {
    return (
      left.namespace === right.namespace &&
      left.revision === right.revision &&
      left.scope === right.scope
    );
  }

  private unavailable(): TailnetInventoryResult {
    return { kind: "unavailable", reason: "authorization-unavailable" };
  }
}

/** Inventory remains unavailable until a provider can prove its namespace and effective scope. */
export function unavailableTailnetInventory(): TailnetInventoryAccess {
  return {
    selection: () => null,
    subscribe: () => () => {},
    read: async () => ({
      kind: "unavailable",
      reason: "authorization-unavailable",
    }),
  };
}
