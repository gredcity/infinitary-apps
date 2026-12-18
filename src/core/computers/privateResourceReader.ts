import { PRIVATE_RESOURCE_ORDER, privateResourceReportSchema } from "@shared/resources";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { WorkDevices } from "../placed/workDevices";

const PRIVATE_REPORTING = contractChange("private-resource-reporting");
const unavailable = { status: "unavailable" } as const;

/** A private report belongs only to the work session that answered it. */
export async function readPrivateResources(
  work: Pick<WorkDevices, "workSession" | "ask">,
  deviceId: string,
) {
  const session = work.workSession(deviceId);
  if (!session || !listsChange(session.changes, PRIVATE_REPORTING)) return unavailable;
  try {
    const raw = await work.ask(deviceId, PRIVATE_RESOURCE_ORDER, [], {
      binding: session.generation,
    });
    if (work.workSession(deviceId)?.generation !== session.generation) return unavailable;
    const parsed = privateResourceReportSchema.safeParse(raw);
    if (!parsed.success) return unavailable;
    if (
      parsed.data.status === "sampled" &&
      parsed.data.memoryUsedBytes !== undefined &&
      parsed.data.memoryUsedBytes > parsed.data.memoryTotalBytes
    )
      return unavailable;
    return parsed.data;
  } catch {
    return unavailable;
  }
}
