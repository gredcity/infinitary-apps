import type { IntegrationsService } from "../integrations/service";
import type {
  TailnetDevice,
  TailnetInventoryAccess,
  TailnetSelection,
} from "../integrations/tailnetInventory";
import type { Repeat } from "../restClock";

export const TAILNET_INVENTORY_REFRESH_MS = 5 * 60_000;
const TAILNET_INVENTORY_CHECK_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;

type Selection = TailnetSelection;

export function inventoryForIntegrations(
  integrations: Pick<IntegrationsService, "tailnetInventory">,
): TailnetInventory {
  return new TailnetInventory(integrations.tailnetInventory);
}

export function keepInventoryFresh(
  inventory: Pick<TailnetInventory, "refresh">,
  access: Pick<TailnetInventoryAccess, "selection" | "subscribe">,
  repeat: Repeat,
): () => void {
  let stopRefresh: (() => void) | undefined;
  const select = (selection: TailnetSelection | null) => {
    stopRefresh?.();
    stopRefresh = selection
      ? repeat(TAILNET_INVENTORY_CHECK_MS, () => void inventory.refresh())
      : undefined;
    if (selection) void inventory.refresh();
  };
  const stopSelection = access.subscribe(select);
  select(access.selection());
  return () => {
    stopSelection();
    stopRefresh?.();
  };
}

export type InventoryState =
  | { status: "unavailable" }
  | {
      status: "current" | "stale";
      namespace: string;
      total: number;
      online: number;
      unknown: number;
      lastSuccess: number;
    }
  | { status: "error" };

function sameSelection(a: Selection | null, b: Selection | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.namespace === b.namespace &&
    a.revision === b.revision &&
    a.scope === b.scope
  );
}

/** Inventory never grants access to a computer and never starts a device resource read. */
export class TailnetInventory {
  private selection: Selection | null = null;
  private generation = 0;
  private last: {
    total: number;
    online: number;
    unknown: number;
    at: number;
    devices: readonly TailnetDevice[];
  } | null = null;
  private failed = false;
  private failures = 0;
  private next = 0;
  private checkedAt: number | undefined;
  private pending: Promise<void> | null = null;
  private readonly unsubscribe: () => void;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly access: TailnetInventoryAccess,
    private readonly now: () => number = Date.now,
  ) {
    this.unsubscribe = access.subscribe((selection) => this.select(selection));
    this.select(access.selection());
  }

  private select(selection: Selection | null): void {
    this.selection = selection ? { ...selection } : null;
    this.generation++;
    this.last = null;
    this.failed = false;
    this.failures = 0;
    this.next = 0;
    this.checkedAt = this.now();
    this.pending = null;
    const initial = selection && this.access.initial?.(selection);
    if (
      selection &&
      initial?.result.kind === "success" &&
      this.now() >= initial.at &&
      this.now() - initial.at < TAILNET_INVENTORY_REFRESH_MS
    ) {
      try {
        this.accept(selection, initial.result, initial.at);
      } catch {
        this.failed = true;
      }
    }
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // One consumer must not prevent another from clearing revoked data.
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.unsubscribe();
    this.select(null);
    this.listeners.clear();
  }

  state(): InventoryState {
    if (!this.selection) return { status: "unavailable" };
    if (!this.last) return { status: this.failed ? "error" : "unavailable" };
    const now = this.now();
    return {
      status:
        this.failed || now < this.last.at || now - this.last.at >= TAILNET_INVENTORY_REFRESH_MS
          ? "stale"
          : "current",
      namespace: this.selection.namespace,
      total: this.last.total,
      online: this.last.online,
      unknown: this.last.unknown,
      lastSuccess: this.last.at,
    };
  }

  devices() {
    return this.last?.devices.map((device) => ({ ...device })) ?? [];
  }

  private accept(
    selection: Selection,
    result: Extract<Awaited<ReturnType<TailnetInventoryAccess["read"]>>, { kind: "success" }>,
    at = this.now(),
  ): void {
    if (!sameSelection(selection, result.selection))
      throw new Error("Inventory selection mismatch");
    const ids = new Set(result.devices.map((device) => device.nodeId));
    if (ids.size !== result.devices.length || ids.has(""))
      throw new Error("Duplicate or empty inventory identity");
    this.last = {
      total: result.devices.length,
      online: result.devices.filter((device) => device.connectedToControl === true).length,
      unknown: result.devices.filter((device) => device.connectedToControl === null).length,
      at,
      devices: result.devices.map((device) => ({ ...device })),
    };
    this.failed = false;
    this.failures = 0;
    this.checkedAt = at;
    this.next = at + TAILNET_INVENTORY_REFRESH_MS;
  }

  refresh(): Promise<void> {
    if (this.pending) return this.pending;
    const now = this.now();
    if (this.checkedAt !== undefined && now < this.checkedAt) this.next = 0;
    this.checkedAt = now;
    if (!this.selection || now < this.next) return Promise.resolve();
    const generation = this.generation;
    const selection = { ...this.selection };
    const attempt = Promise.resolve()
      .then(() => {
        if (generation !== this.generation) return null;
        return this.access.read(selection);
      })
      .then((result) => {
        if (generation !== this.generation || result === null) return;
        if (result.kind === "unavailable") {
          this.last = null;
          this.failed = false;
          this.checkedAt = this.now();
          this.next = this.checkedAt + TAILNET_INVENTORY_REFRESH_MS;
          return;
        }
        if (result.kind === "error") throw new Error("Inventory unavailable");
        this.accept(selection, result);
      })
      .catch(() => {
        if (generation !== this.generation) return;
        this.failed = true;
        this.failures++;
        this.checkedAt = this.now();
        this.next =
          this.checkedAt +
          Math.min(TAILNET_INVENTORY_REFRESH_MS * 2 ** (this.failures - 1), MAX_BACKOFF_MS);
      })
      .finally(() => {
        if (this.pending === attempt) this.pending = null;
        if (generation === this.generation) this.notify();
      });
    this.pending = attempt;
    return attempt;
  }
}
