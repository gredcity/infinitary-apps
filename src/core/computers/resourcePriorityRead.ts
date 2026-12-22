import { loadSnapshotSchema } from "@shared/load";
import { runPriorityCounts } from "@shared/resourceDashboard";
import type { PrivateResourcePriorities } from "@shared/resources";
import type { ResourceReporting } from "./resourceReporting";

type Session = { current(): boolean; guard?(check: () => boolean): void };

/** Priority totals disclose no task names, commands, or process identifiers. */
export function readResourcePriorities(
  reporting: Pick<ResourceReporting, "state">,
  session: Session,
  read: () => unknown,
): PrivateResourcePriorities | null {
  const before = reporting.state();
  if (!before.enabled || !session.current()) return null;
  const current = () => {
    const state = reporting.state();
    return state.enabled && state.revision === before.revision && session.current();
  };
  session.guard?.(current);
  try {
    const parsed = loadSnapshotSchema.safeParse(read());
    if (!parsed.success || !current()) return null;
    return runPriorityCounts(parsed.data.runs);
  } catch {
    return null;
  }
}
