import { homeResourceSchema } from "@shared/resources";
import type { ComputerLoads } from "../placed/computerLoads";
import type { ComputerResources } from "../placed/computerResources";

/** A local dashboard read never starts the public feed's remote-computer rounds. */
export async function readHomeResource(
  resources: Pick<ComputerResources, "refresh">,
  loads: Pick<ComputerLoads, "read">,
) {
  const reading = await resources.refresh(null);
  const load = loads.read(null);
  return homeResourceSchema.parse({ reading, ...(load ? { load } : {}) });
}
