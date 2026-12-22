import { homeResourceSchema } from "@shared/resources";
import type { ComputerLoads } from "../placed/computerLoads";
import type { ComputerResources } from "../placed/computerResources";
import type { HomeResourcePermission } from "./homeResourcePermission";

/** A local dashboard read never starts the public feed's remote-computer rounds. */
export async function readHomeResource(
  resources: Pick<ComputerResources, "refresh">,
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
