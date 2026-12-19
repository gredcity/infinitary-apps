import { PRIVATE_RESOURCE_IDENTITY_ORDER } from "@shared/resources";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";

const PRIVATE_RESOURCE_IDENTITY = contractChange("private-resource-identity");

/** Keep the identity within the home and discard replies from replaced sessions. */
export async function readPrivateResourceIdentity(
  work: Pick<WorkDevices, "workSession" | "ask">,
  deviceId: string,
): Promise<string | null> {
  const session = work.workSession(deviceId);
  if (!session || !listsChange(session.changes, PRIVATE_RESOURCE_IDENTITY)) return null;
  try {
    const identity = await work.ask(deviceId, PRIVATE_RESOURCE_IDENTITY_ORDER, [], {
      binding: session.generation,
    });
    if (work.workSession(deviceId)?.generation !== session.generation) return null;
    return typeof identity === "string" && /^[a-f0-9]{64}$/.test(identity) ? identity : null;
  } catch {
    return null;
  }
}
