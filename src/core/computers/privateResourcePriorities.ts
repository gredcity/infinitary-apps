import {
  PRIVATE_RESOURCE_PRIORITIES_ORDER,
  privateResourcePrioritiesSchema,
} from "@shared/resources";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";

const PRIVATE_RESOURCE_PRIORITIES = contractChange("private-resource-priorities");

export async function readPrivateResourcePriorities(
  work: Pick<WorkDevices, "workSession" | "ask">,
  deviceId: string,
) {
  const session = work.workSession(deviceId);
  if (!session || !listsChange(session.changes, PRIVATE_RESOURCE_PRIORITIES)) return null;
  try {
    const answer = await work.ask(deviceId, PRIVATE_RESOURCE_PRIORITIES_ORDER, [], {
      binding: session.generation,
    });
    if (work.workSession(deviceId)?.generation !== session.generation) return null;
    const parsed = privateResourcePrioritiesSchema.safeParse(answer);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
