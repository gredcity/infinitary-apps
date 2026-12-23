import {
  type PrivateResourceReportsView,
  RESOURCE_MAX_AGE_MS,
  RESOURCE_READ_TIMEOUT_MS,
  RESOURCE_REFRESH_MS,
} from "@shared/resources";
import type { ComputerLoads } from "../placed/computerLoads";
import { ResourceIdentities } from "../placed/resourceIdentities";
import type { WorkDevices } from "../placed/workDevices";
import { readPrivateResourceIdentity } from "./privateResourceIdentity";
import { readPrivateResourcePriorities } from "./privateResourcePriorities";
import { readPrivateResources } from "./privateResourceReader";

type Work = Pick<WorkDevices, "workSession" | "onWorkSession" | "ask">;
type Report = Awaited<ReturnType<typeof readPrivateResources>>;
type Grant = {
  session: symbol;
  revision: string;
  enabled: boolean;
  since: number;
  last?: { at: number; clockAt: number; idle: boolean };
  missed: number;
  failed: boolean;
};
type IdentityRun = { grant: Grant; at: number; pending: boolean };
type PendingRead = {
  grant: Grant;
  result: Promise<void>;
  expired: boolean;
  idleDue: boolean;
  cancel: () => void;
};
type Priorities = NonNullable<Awaited<ReturnType<typeof readPrivateResourcePriorities>>>;
const IDENTITY_REFRESH_MS = 60_000;
const IDLE_REFRESH_MS = 60_000;

/** Keeps private readings only while the same work session and permission remain current. */
export class PrivateResourceReports {
  private readonly grants = new Map<string, Grant>();
  private grantVersion = 0;
  private readonly readings = new Map<
    string,
    { report: Report; at: number; clockAt: number; expiry: ReturnType<typeof setTimeout> }
  >();
  private readonly pending = new Map<string, PendingRead>();
  private readonly priorities = new Map<
    string,
    { counts: Priorities; at: number; clockAt: number; expiry: ReturnType<typeof setTimeout> }
  >();
  private readonly pendingPriorities = new Map<string, PendingRead>();
  private readonly identities = new ResourceIdentities();
  private readonly identityRuns = new Map<string, IdentityRun>();
  private homeIdentityRun: { at: number; pending: boolean } | undefined;
  private readonly listeners = new Set<() => void>();
  private disposed = false;
  private lastRefresh: number | undefined;
  private lastActiveRound: number | undefined;
  private activeRoundSequence = 0;
  private lastNotice: number | undefined;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly stop: () => void;
  private readonly stopFeed: () => void;
  private readonly idleTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly work: Work,
    private readonly now: () => number = Date.now,
    private readonly readHomeIdentity?: () => Promise<string | null>,
    private readonly homeAllowed: () => boolean = () => false,
    private readonly elapsedNow: () => number = () => performance.now(),
    onSample: (listener: () => void) => () => void = () => () => {},
  ) {
    this.stop = work.onWorkSession((deviceId) => this.clear(deviceId));
    this.stopFeed = onSample(() => this.refreshAll());
    this.idleTimer = setInterval(() => this.refreshAll(true), IDLE_REFRESH_MS);
    this.idleTimer.unref();
  }

  private notify(): void {
    if (this.disposed) return;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    this.lastNotice = this.now();
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A failed view must not prevent other views from clearing a withdrawn report.
      }
    }
  }

  private notifyUpdate(): void {
    if (this.disposed) return;
    const elapsed =
      this.lastNotice === undefined ? RESOURCE_REFRESH_MS : this.now() - this.lastNotice;
    if (elapsed < 0 || elapsed >= RESOURCE_REFRESH_MS) {
      this.notify();
      return;
    }
    if (this.noticeTimer) return;
    this.noticeTimer = setTimeout(() => {
      this.noticeTimer = undefined;
      this.notify();
    }, RESOURCE_REFRESH_MS - elapsed);
    this.noticeTimer.unref();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  authorityRevision(): number {
    // The wire guard and the payload must describe the same authority, not cache churn.
    return this.grantVersion;
  }

  clear(deviceId: string): void {
    this.grantVersion++;
    this.identities.invalidate(deviceId);
    this.identityRuns.delete(deviceId);
    this.grants.delete(deviceId);
    this.cancelPending(deviceId);
    this.removeReading(deviceId);
    this.removePriorities(deviceId);
    this.notify();
  }

  heard(deviceId: string, enabled: boolean, revision: string): boolean {
    const session = this.work.workSession(deviceId);
    if (!session || this.disposed) return false;
    const previous = this.grants.get(deviceId);
    if (
      previous?.session === session.generation &&
      previous.enabled === enabled &&
      previous.revision === revision
    )
      return true;
    this.grantVersion++;
    this.identities.invalidate(deviceId);
    this.identityRuns.delete(deviceId);
    this.cancelPending(deviceId);
    this.removeReading(deviceId);
    this.removePriorities(deviceId);
    this.grants.set(deviceId, {
      session: session.generation,
      enabled,
      revision,
      since: this.elapsedNow(),
      missed: 0,
      failed: false,
    });
    this.notify();
    return true;
  }

  private age(at: number, clockAt: number): number {
    const wall = this.now() - at;
    const clock = this.elapsedNow() - clockAt;
    return wall < 0 || clock < 0 ? Number.POSITIVE_INFINITY : Math.max(wall, clock);
  }

  get(deviceId: string): Report {
    const reading = this.readings.get(deviceId);
    const age = reading ? this.age(reading.at, reading.clockAt) : -1;
    return reading && age >= 0 && age < RESOURCE_MAX_AGE_MS
      ? reading.report
      : { status: "unavailable" };
  }

  view(loads?: Pick<ComputerLoads, "currentRuns">): PrivateResourceReportsView {
    const entries = [...this.grants];
    const groups = this.identities.groups(["", ...entries.map(([id]) => id)]).groups;
    const home = groups[0]?.group;
    return entries.map(([deviceId, grant], index) => {
      const group = groups[index + 1]?.group;
      const reading = this.readings.get(deviceId);
      const reportAge = reading ? this.age(reading.at, reading.clockAt) : -1;
      const priorities = this.priorities.get(deviceId);
      const priorityAge = priorities ? this.age(priorities.at, priorities.clockAt) : -1;
      const report = this.get(deviceId);
      // Keep the time of the last success, not its measurements. The grant owns
      // this history, so replacement and disconnect forget it with the grant.
      const lastAge = grant.last ? this.age(grant.last.at, grant.last.clockAt) : undefined;
      const detailsAllowed =
        loads && grant.enabled && this.work.workSession(deviceId)?.generation === grant.session;
      const load = detailsAllowed ? loads.currentRuns(deviceId, grant.since) : undefined;
      return {
        deviceId,
        report,
        authorityRevision: this.grantVersion,
        ...(report.status === "sampled" && reportAge >= 0 ? { reportAgeMs: reportAge } : {}),
        enabled: grant.enabled,
        ...(detailsAllowed
          ? {
              details: {
                ...(lastAge !== undefined && Number.isFinite(lastAge)
                  ? { lastReportAgeMs: lastAge }
                  : {}),
                idle: grant.last?.idle ?? false,
                missed: grant.missed >= 2,
                failed: grant.failed,
                ...(load ? { load } : {}),
              },
            }
          : {}),
        ...(group ? { physicalGroup: group } : {}),
        ...(group && home ? { sameAsHome: group === home } : {}),
        ...(priorities && priorityAge >= 0 && priorityAge < RESOURCE_MAX_AGE_MS
          ? { priorities: priorities.counts, prioritiesAgeMs: priorityAge }
          : {}),
      };
    });
  }

  clearHomeIdentity(): void {
    this.grantVersion++;
    this.identities.invalidate("");
    this.homeIdentityRun = undefined;
    this.notify();
  }

  async refreshHomeIdentity(read: () => Promise<string | null>): Promise<void> {
    await this.identities.refresh("", this.homeAllowed(), true, read);
    this.notifyUpdate();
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
    this.notifyUpdate();
  }

  identityGroups(deviceIds: readonly string[]) {
    return this.identities.groups(deviceIds);
  }

  refreshAll(idle = false): void {
    if (this.disposed) return;
    const now = this.now();
    const clockNow = this.elapsedNow();
    if (!idle) {
      this.lastActiveRound = clockNow;
      this.activeRoundSequence++;
    } else if (
      this.lastActiveRound !== undefined &&
      clockNow >= this.lastActiveRound &&
      clockNow - this.lastActiveRound <= RESOURCE_REFRESH_MS * 2
    )
      return;
    if (
      this.lastRefresh !== undefined &&
      clockNow >= this.lastRefresh &&
      clockNow - this.lastRefresh < RESOURCE_REFRESH_MS
    )
      return;
    this.lastRefresh = clockNow;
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
      void this.refresh(deviceId, idle);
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

  private cancelPending(deviceId: string): void {
    for (const pending of [this.pending, this.pendingPriorities]) {
      pending.get(deviceId)?.cancel();
      pending.delete(deviceId);
    }
  }

  private removeReading(deviceId: string): void {
    const reading = this.readings.get(deviceId);
    if (reading) clearTimeout(reading.expiry);
    this.readings.delete(deviceId);
  }

  private removePriorities(deviceId: string): void {
    const reading = this.priorities.get(deviceId);
    if (reading) clearTimeout(reading.expiry);
    this.priorities.delete(deviceId);
  }

  private boundedRead<T>(
    deviceId: string,
    pendingReads: Map<string, PendingRead>,
    read: () => Promise<T>,
    publish: (value: T, started: number, clockStarted: number) => void,
    remove: () => void,
  ): Promise<void> {
    const grant = this.grants.get(deviceId);
    if (!grant?.enabled || this.work.workSession(deviceId)?.generation !== grant.session)
      return Promise.resolve();
    const existing = pendingReads.get(deviceId);
    if (existing?.grant === grant) return existing.result;
    const started = this.now();
    const clockStarted = this.elapsedNow();
    const current = () =>
      this.grants.get(deviceId) === grant &&
      this.work.workSession(deviceId)?.generation === grant.session;
    let finish: () => void = () => {};
    const result = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      pending.expired = true;
      if (current()) {
        remove();
        this.notify();
      }
      finish();
    }, RESOURCE_READ_TIMEOUT_MS);
    timeout.unref();
    const pending: PendingRead = {
      grant,
      result,
      expired: false,
      idleDue: false,
      cancel: () => {
        timedOut = true;
        clearTimeout(timeout);
        finish();
      },
    };
    pendingReads.set(deviceId, pending);
    void read()
      .then((value) => {
        if (timedOut || !current()) return;
        const elapsed = this.age(started, clockStarted);
        if (elapsed >= RESOURCE_READ_TIMEOUT_MS) remove();
        else publish(value, started, clockStarted);
        this.notifyUpdate();
      })
      .catch(() => {
        if (!timedOut && current()) {
          remove();
          this.notify();
        }
      })
      .finally(() => {
        clearTimeout(timeout);
        if (pendingReads.get(deviceId) === pending) pendingReads.delete(deviceId);
        finish();
      });
    return result;
  }

  refreshPriorities(deviceId: string): Promise<void> {
    return this.boundedRead(
      deviceId,
      this.pendingPriorities,
      () => readPrivateResourcePriorities(this.work, deviceId),
      (counts, at, clockAt) => {
        this.removePriorities(deviceId);
        if (!counts) return;
        const expiry = setTimeout(
          () => {
            this.priorities.delete(deviceId);
            this.notify();
          },
          Math.max(0, RESOURCE_MAX_AGE_MS - this.age(at, clockAt)),
        );
        expiry.unref();
        this.priorities.set(deviceId, { counts, at, clockAt, expiry });
      },
      () => this.removePriorities(deviceId),
    );
  }

  refresh(deviceId: string, idle = false): Promise<void> {
    const grant = this.grants.get(deviceId);
    if (!grant?.enabled || this.work.workSession(deviceId)?.generation !== grant.session)
      return Promise.resolve();
    const startedSequence = this.activeRoundSequence;
    const existing = this.pending.get(deviceId);
    if (idle && existing?.grant === grant) {
      if (existing.expired) {
        grant.missed++;
        grant.failed = true;
        this.notify();
      } else existing.idleDue = true;
    }
    const failed = () => {
      this.removeReading(deviceId);
      grant.failed = true;
      const activeSinceRead = this.activeRoundSequence !== startedSequence;
      if ((idle || this.pending.get(deviceId)?.idleDue) && !activeSinceRead) grant.missed++;
    };
    return this.boundedRead(
      deviceId,
      this.pending,
      () => readPrivateResources(this.work, deviceId),
      (report, at, clockAt) => {
        if (report.status !== "sampled") return failed();
        const activeSinceRead = this.activeRoundSequence !== startedSequence;
        grant.last = { at, clockAt, idle: idle && !activeSinceRead };
        grant.missed = 0;
        grant.failed = false;
        this.removeReading(deviceId);
        const expiry = setTimeout(
          () => {
            this.readings.delete(deviceId);
            this.notify();
          },
          Math.max(0, RESOURCE_MAX_AGE_MS - this.age(at, clockAt)),
        );
        expiry.unref();
        this.readings.set(deviceId, { report, at, clockAt, expiry });
      },
      failed,
    );
  }

  dispose(): void {
    this.disposed = true;
    this.grantVersion++;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = undefined;
    clearInterval(this.idleTimer);
    this.stopFeed();
    this.stop();
    this.identities.invalidate("");
    for (const deviceId of this.grants.keys()) this.identities.invalidate(deviceId);
    this.grants.clear();
    for (const id of new Set([...this.pending.keys(), ...this.pendingPriorities.keys()]))
      this.cancelPending(id);
    this.identityRuns.clear();
    this.homeIdentityRun = undefined;
    for (const id of this.readings.keys()) this.removeReading(id);
    for (const id of this.priorities.keys()) this.removePriorities(id);
    this.pendingPriorities.clear();
    this.pending.clear();
    this.listeners.clear();
  }
}
