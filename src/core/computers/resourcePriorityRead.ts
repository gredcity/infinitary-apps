import { loadPriority, loadSnapshotSchema } from "@shared/load";
import type { ResourceReporting } from "./resourceReporting";

type Session = { current(): boolean; guard?(check: () => boolean): void };

/** Priority totals disclose no task names, commands, or process identifiers. */
export function readResourcePriorities(
  reporting: Pick<ResourceReporting, "state">,
  session: Session,
  read: () => unknown,
): [number, number, number, number] | null {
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
    const counts: [number, number, number, number] = [0, 0, 0, 0];
    for (const run of parsed.data.runs) {
      const priority = loadPriority(run.priority);
      counts[priority] = (counts[priority] ?? 0) + 1;
    }
    return counts;
  } catch {
    return null;
  }
}
