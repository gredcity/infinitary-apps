import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { ResourceIdentities } from "../placed/resourceIdentities";
import type { WorkDevices } from "../placed/workDevices";
import { readPrivateResourceIdentity } from "./privateResourceIdentity";
import { readPrivateResources } from "./privateResourceReader";

type Work = Pick<WorkDevices, "workSession" | "onWorkSession" | "ask">;
type Report = Awaited<ReturnType<typeof readPrivateResources>>;

/** Keeps private readings only while the same work session and permission remain current. */
export class PrivateResourceReports {
  private readonly grants = new Map<
    string,
    { session: symbol; revision: string; enabled: boolean }
  >();
  private readonly readings = new Map<string, { report: Report; at: number }>();
  private readonly pending = new Map<
    string,
    { grant: { session: symbol; revision: string; enabled: boolean }; result: Promise<void> }
  >();
  private readonly identities = new ResourceIdentities();
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(
    private readonly work: Work,
    private readonly now: () => number = Date.now,
  ) {
    this.stop = work.onWorkSession((deviceId) => this.clear(deviceId));
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A failed view must not prevent other views from clearing a withdrawn report.
      }
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  clear(deviceId: string): void {
    this.identities.invalidate(deviceId);
    this.grants.delete(deviceId);
    this.readings.delete(deviceId);
    this.notify();
  }

  heard(deviceId: string, enabled: boolean, revision: string): void {
    const session = this.work.workSession(deviceId);
    if (!session) return;
    this.identities.invalidate(deviceId);
    this.readings.delete(deviceId);
    this.grants.set(deviceId, { session: session.generation, enabled, revision });
    this.notify();
  }

  get(deviceId: string): Report {
    const reading = this.readings.get(deviceId);
    const age = reading ? this.now() - reading.at : -1;
    return reading && age >= 0 && age < RESOURCE_MAX_AGE_MS
      ? reading.report
      : { status: "unavailable" };
  }

  view(): { deviceId: string; report: Report; enabled: boolean }[] {
    return [...this.grants].map(([deviceId, grant]) => ({
      deviceId,
      report: this.get(deviceId),
      enabled: grant.enabled,
    }));
  }

  async refreshHomeIdentity(read: () => Promise<string | null>): Promise<void> {
    await this.identities.refresh("", true, true, read);
    this.notify();
  }

  async refreshIdentity(deviceId: string): Promise<void> {
    const grant = this.grants.get(deviceId);
    const current = () =>
      !!grant?.enabled &&
      this.grants.get(deviceId) === grant &&
      this.work.workSession(deviceId)?.generation === grant.session;
    await this.identities.refresh(deviceId, current(), true, async () => {
      const identity = await readPrivateResourceIdentity(this.work, deviceId);
      return current() ? identity : null;
    });
    this.notify();
  }

  identityGroups(deviceIds: readonly string[]) {
    return this.identities.groups(deviceIds);
  }

  refreshAll(): void {
    for (const deviceId of this.grants.keys()) void this.refresh(deviceId);
  }

  async refresh(deviceId: string): Promise<void> {
    const grant = this.grants.get(deviceId);
    if (!grant?.enabled || this.work.workSession(deviceId)?.generation !== grant.session) return;
    const existing = this.pending.get(deviceId);
    if (existing?.grant === grant) return existing.result;
    const read = (async () => {
      const report = await readPrivateResources(this.work, deviceId);
      if (
        this.grants.get(deviceId) !== grant ||
        this.work.workSession(deviceId)?.generation !== grant.session
      )
        return;
      this.readings.set(deviceId, { report, at: this.now() });
      this.notify();
    })();
    const pending = { grant, result: read };
    this.pending.set(deviceId, pending);
    try {
      await read;
    } finally {
      if (this.pending.get(deviceId) === pending) this.pending.delete(deviceId);
    }
  }

  dispose(): void {
    this.stop();
    this.identities.invalidate("");
    for (const deviceId of this.grants.keys()) this.identities.invalidate(deviceId);
    this.grants.clear();
    this.readings.clear();
    this.pending.clear();
    this.listeners.clear();
  }
}
