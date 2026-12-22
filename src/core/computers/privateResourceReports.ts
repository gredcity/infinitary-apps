import { RESOURCE_MAX_AGE_MS } from "@shared/resources";
import { ResourceIdentities } from "../placed/resourceIdentities";
import type { WorkDevices } from "../placed/workDevices";
import { readPrivateResourceIdentity } from "./privateResourceIdentity";
import { readPrivateResourcePriorities } from "./privateResourcePriorities";
import { readPrivateResources } from "./privateResourceReader";

type Work = Pick<WorkDevices, "workSession" | "onWorkSession" | "ask">;
type Report = Awaited<ReturnType<typeof readPrivateResources>>;
type Grant = { session: symbol; revision: string; enabled: boolean };
type IdentityRun = { grant: Grant; at: number; pending: boolean };
type Priorities = NonNullable<Awaited<ReturnType<typeof readPrivateResourcePriorities>>>;
const IDENTITY_REFRESH_MS = 60_000;

/** Keeps private readings only while the same work session and permission remain current. */
export class PrivateResourceReports {
  private readonly grants = new Map<string, Grant>();
  private authorityVersion = 0;
  private readonly readings = new Map<string, { report: Report; at: number }>();
  private readonly pending = new Map<
    string,
    { grant: { session: symbol; revision: string; enabled: boolean }; result: Promise<void> }
  >();
  private readonly priorities = new Map<string, { counts: Priorities; at: number }>();
  private readonly pendingPriorities = new Map<string, { grant: Grant; result: Promise<void> }>();
  private readonly identities = new ResourceIdentities();
  private readonly identityRuns = new Map<string, IdentityRun>();
  private homeIdentityRun: { at: number; pending: boolean } | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(
    private readonly work: Work,
    private readonly now: () => number = Date.now,
    private readonly readHomeIdentity?: () => Promise<string | null>,
    private readonly homeAllowed: () => boolean = () => false,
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

  authorityRevision(): number {
    return this.authorityVersion;
  }

  clear(deviceId: string): void {
    this.authorityVersion++;
    this.identities.invalidate(deviceId);
    this.identityRuns.delete(deviceId);
    this.grants.delete(deviceId);
    this.readings.delete(deviceId);
    this.priorities.delete(deviceId);
    this.notify();
  }

  heard(deviceId: string, enabled: boolean, revision: string): boolean {
    const session = this.work.workSession(deviceId);
    if (!session) return false;
    this.authorityVersion++;
    this.identities.invalidate(deviceId);
    this.identityRuns.delete(deviceId);
    this.readings.delete(deviceId);
    this.priorities.delete(deviceId);
    this.grants.set(deviceId, { session: session.generation, enabled, revision });
    this.notify();
    return true;
  }

  get(deviceId: string): Report {
    const reading = this.readings.get(deviceId);
    const age = reading ? this.now() - reading.at : -1;
    return reading && age >= 0 && age < RESOURCE_MAX_AGE_MS
      ? reading.report
      : { status: "unavailable" };
  }

  view(): {
    deviceId: string;
    report: Report;
    enabled: boolean;
    physicalGroup?: number;
    sameAsHome?: boolean;
    priorities?: Priorities;
  }[] {
    const entries = [...this.grants];
    const groups = this.identities.groups(["", ...entries.map(([id]) => id)]).groups;
    const home = groups[0]?.group;
    return entries.map(([deviceId, grant], index) => {
      const group = groups[index + 1]?.group;
      const reading = this.priorities.get(deviceId);
      const age = reading ? this.now() - reading.at : -1;
      return {
        deviceId,
        report: this.get(deviceId),
        enabled: grant.enabled,
        ...(group ? { physicalGroup: group } : {}),
        ...(group && home ? { sameAsHome: group === home } : {}),
        ...(reading && age >= 0 && age < RESOURCE_MAX_AGE_MS ? { priorities: reading.counts } : {}),
      };
    });
  }

  clearHomeIdentity(): void {
    this.identities.invalidate("");
    this.homeIdentityRun = undefined;
    this.notify();
  }

  async refreshHomeIdentity(read: () => Promise<string | null>): Promise<void> {
    await this.identities.refresh("", this.homeAllowed(), true, read);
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
    const now = this.now();
    const due = (run: { at: number; pending: boolean } | undefined) =>
      !run || (!run.pending && (now < run.at || now - run.at >= IDENTITY_REFRESH_MS));
    if (this.readHomeIdentity && this.homeAllowed() && due(this.homeIdentityRun)) {
      const run = { at: now, pending: true };
      this.homeIdentityRun = run;
      void this.refreshHomeIdentity(this.readHomeIdentity).finally(() => {
        run.pending = false;
      });
    }
    for (const [deviceId, grant] of this.grants) {
      void this.refresh(deviceId);
      if (!grant.enabled) continue;
      void this.refreshPriorities(deviceId);
      const previous = this.identityRuns.get(deviceId);
      if (previous?.grant === grant && !due(previous)) continue;
      const run = { grant, at: now, pending: true };
      this.identityRuns.set(deviceId, run);
      void this.refreshIdentity(deviceId).finally(() => {
        run.pending = false;
      });
    }
  }

  async refreshPriorities(deviceId: string): Promise<void> {
    const grant = this.grants.get(deviceId);
    if (!grant?.enabled || this.work.workSession(deviceId)?.generation !== grant.session) return;
    const existing = this.pendingPriorities.get(deviceId);
    if (existing?.grant === grant) return existing.result;
    const result = (async () => {
      const counts = await readPrivateResourcePriorities(this.work, deviceId);
      if (
        this.grants.get(deviceId) !== grant ||
        this.work.workSession(deviceId)?.generation !== grant.session
      )
        return;
      if (counts) this.priorities.set(deviceId, { counts, at: this.now() });
      else this.priorities.delete(deviceId);
      this.notify();
    })();
    const pending = { grant, result };
    this.pendingPriorities.set(deviceId, pending);
    try {
      await result;
    } finally {
      if (this.pendingPriorities.get(deviceId) === pending) this.pendingPriorities.delete(deviceId);
    }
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
    this.authorityVersion++;
    this.stop();
    this.identities.invalidate("");
    for (const deviceId of this.grants.keys()) this.identities.invalidate(deviceId);
    this.grants.clear();
    this.identityRuns.clear();
    this.homeIdentityRun = undefined;
    this.readings.clear();
    this.priorities.clear();
    this.pendingPriorities.clear();
    this.pending.clear();
    this.listeners.clear();
  }
}
