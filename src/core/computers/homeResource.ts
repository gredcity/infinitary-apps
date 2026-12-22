import {
  type ComputerResourceReading,
  homeResourceSchema,
  RESOURCE_DEMAND_LEASE_MS,
  RESOURCE_MAX_AGE_MS,
  RESOURCE_READ_TIMEOUT_MS,
  RESOURCE_REFRESH_MS,
} from "@shared/resources";
import type { ComputerLoads } from "../placed/computerLoads";
import type { ComputerResources } from "../placed/computerResources";
import type { HomeResourcePermission } from "./homeResourcePermission";

type HomeSample = Pick<ComputerResources, "refresh" | "dispose">;

const IDLE_MS = 60_000;
const unavailable = { status: "unknown", reason: "unavailable" } as const;
const gap = { status: "unknown", reason: "missing" } as const;
const stamp = () => ({ wall: Date.now(), clock: performance.now() });
type Stamp = ReturnType<typeof stamp>;
function elapsed(start: Stamp) {
  const wall = Date.now() - start.wall;
  const clock = performance.now() - start.clock;
  return wall < 0 || clock < 0 ? Infinity : Math.max(wall, clock);
}

/** One private cadence per home. Public work rounds supply ticks, never data or demand. */
export class HomeResourceSamples {
  private sample?: HomeSample;
  private round:
    | { started: Stamp; result: Promise<ComputerResourceReading>; completed?: Stamp }
    | undefined;
  private lastCheck = stamp();
  private demand?: Stamp;
  private timer?: ReturnType<typeof setTimeout>;
  private missed = 0;
  private stopped = false;
  private readonly offPermission: () => void;
  private readonly offFeed: () => void;

  constructor(
    private readonly permission: Pick<HomeResourcePermission, "state" | "subscribe">,
    private readonly makeSample: () => HomeSample,
    onSample: (listener: () => void) => () => void = () => () => {},
  ) {
    this.offFeed = onSample(() => {
      void this.collect(false);
    });
    this.offPermission = permission.subscribe(() => this.reset());
    this.reset();
  }

  private reset(): void {
    clearTimeout(this.timer);
    this.sample?.dispose();
    this.sample = undefined;
    this.lastCheck = stamp();
    this.round = undefined;
    this.demand = undefined;
    this.missed = 0;
    if (!this.stopped && this.permission.state().enabled) this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.round && !this.round.completed) return;
    const active = this.demand && elapsed(this.demand) < RESOURCE_DEMAND_LEASE_MS;
    const period = active ? RESOURCE_REFRESH_MS : IDLE_MS;
    const age = this.round ? elapsed(this.round.started) : 0;
    this.timer = setTimeout(
      () => {
        void this.collect(!active);
      },
      Math.max(1, period - age),
    );
    this.timer.unref();
  }

  refresh(_deviceId: null): Promise<ComputerResourceReading> {
    if (this.stopped || !this.permission.state().enabled) return Promise.resolve(unavailable);
    this.demand = stamp();
    const result = this.collect(false);
    // A new viewer sees the gap even if it also started the recovery round.
    return this.missed >= 2 ? Promise.resolve(gap) : result;
  }

  private async collect(idle: boolean): Promise<ComputerResourceReading> {
    if (this.stopped || !this.permission.state().enabled) return unavailable;
    const previous = this.round;
    if (previous && (!previous.completed || elapsed(previous.started) < RESOURCE_REFRESH_MS)) {
      this.schedule();
      const reading = await previous.result;
      if (previous !== this.round || !previous.completed) return unavailable;
      if (reading.status !== "fresh") return reading;
      const ageMs = reading.ageMs + elapsed(previous.completed);
      return ageMs < RESOURCE_MAX_AGE_MS ? { ...reading, ageMs } : unavailable;
    }
    const started = stamp();
    this.lastCheck = started;
    this.sample ??= this.makeSample();
    const result: Promise<ComputerResourceReading> = this.sample
      .refresh(null)
      .catch(() => unavailable)
      .then((reading) => {
        if (this.round?.result !== result) return unavailable;
        const age = elapsed(started);
        this.round.completed = stamp();
        this.schedule();
        if (
          reading.status === "fresh" &&
          age < RESOURCE_READ_TIMEOUT_MS &&
          reading.ageMs < RESOURCE_MAX_AGE_MS
        ) {
          this.missed = 0;
          return { ...reading, ageMs: Math.max(age, reading.ageMs) };
        }
        if (idle) this.missed++;
        return reading.status === "unknown" ? reading : unavailable;
      });
    this.round = { started, result };
    this.schedule();
    return result;
  }

  /** Never finish a CPU window across sleep, even when the sampling clock paused. */
  resume(): void {
    if (this.stopped || !this.permission.state().enabled) return;
    const missed = this.missed + Math.floor(elapsed(this.lastCheck) / IDLE_MS);
    this.reset();
    this.missed = missed;
    void this.collect(false);
  }

  dispose(): void {
    this.stopped = true;
    this.offPermission();
    this.offFeed();
    this.reset();
  }
}

/** A local dashboard read never starts the public feed's remote-computer rounds. */
export async function readHomeResource(
  resources: { refresh(deviceId: null): ReturnType<ComputerResources["refresh"]> },
  loads: Pick<ComputerLoads, "read">,
  permission: Pick<HomeResourcePermission, "state">,
) {
  const grant = permission.state();
  const unavailable = () =>
    homeResourceSchema.parse({ reading: { status: "unknown", reason: "unavailable" } });
  if (!grant.enabled) return unavailable();
  const reading = await resources.refresh(null);
  const current = permission.state();
  if (!current.enabled || current.revision !== grant.revision) return unavailable();
  const load = loads.read(null);
  return homeResourceSchema.parse({ reading, ...(load ? { load } : {}) });
}
