import { homeResourceSchema } from "@shared/resources";
import type { ComputerLoads } from "../placed/computerLoads";
import type { ComputerResources } from "../placed/computerResources";
import type { HomeResourcePermission } from "./homeResourcePermission";

type HomeSample = Pick<ComputerResources, "refresh" | "dispose">;

/** Private sampling never shares a window begun under another permission revision. */
export class HomeResourceSamples {
  private pending: { revision: number; result: ReturnType<HomeSample["refresh"]> } | undefined;

  constructor(
    private readonly permission: Pick<HomeResourcePermission, "state">,
    private readonly makeSample: () => HomeSample,
  ) {}

  refresh(_deviceId: null): ReturnType<HomeSample["refresh"]> {
    const grant = this.permission.state();
    if (!grant.enabled) return Promise.resolve({ status: "unknown", reason: "unavailable" });
    if (this.pending?.revision === grant.revision) return this.pending.result;
    const sample = this.makeSample();
    const result = sample.refresh(null).finally(() => {
      sample.dispose();
      if (this.pending?.result === result) this.pending = undefined;
    });
    this.pending = { revision: grant.revision, result };
    return result;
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
