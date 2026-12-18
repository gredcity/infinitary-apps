import { resourceObservationSchema, validResourceMemory } from "@shared/resources";
import { memoryUsedBytes } from "../placed/memoryUsed";
import type { ResourceReporting } from "./resourceReporting";

type Session = { current(): boolean; guard?(check: () => boolean): void };

/** A report contains only aggregate measurements, never a process table or identity. */
export async function readResourceReporting(
  reporting: Pick<ResourceReporting, "state">,
  session: Session,
  sample: () => Promise<unknown>,
) {
  const before = reporting.state();
  if (!before.enabled || !session.current()) return { status: "unavailable" } as const;
  const authorized = () => {
    const state = reporting.state();
    return state.enabled && state.revision === before.revision && session.current();
  };
  session.guard?.(authorized);
  let raw: unknown;
  try {
    raw = await sample();
  } catch {
    return { status: "unavailable" } as const;
  }
  if (!authorized()) return { status: "unavailable" } as const;
  const parsed = resourceObservationSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.status !== "sampled" ||
    !validResourceMemory(parsed.data.memory)
  )
    return { status: "unavailable" } as const;
  const used = memoryUsedBytes(parsed.data.memory);
  return {
    status: "sampled",
    sampleMs: parsed.data.sampleMs,
    logicalCpus: parsed.data.cpu.logicalCpus,
    idleFraction: parsed.data.cpu.idleFraction,
    memoryTotalBytes: parsed.data.memory.totalBytes,
    ...(used === undefined ? {} : { memoryUsedBytes: used }),
  } as const;
}
