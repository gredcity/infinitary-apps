import type { ResourceReporting } from "./resourceReporting";

type Session = { current(): boolean; guard?(check: () => boolean): void };

/** A physical grouping identity is private to the reporting grant and work session. */
export async function readResourceIdentity(
  reporting: Pick<ResourceReporting, "state">,
  session: Session,
  read: () => Promise<string | null>,
): Promise<string | null> {
  const before = reporting.state();
  if (!before.enabled || !session.current()) return null;
  const authorized = () => {
    const state = reporting.state();
    return state.enabled && state.revision === before.revision && session.current();
  };
  session.guard?.(authorized);
  try {
    const identity = await read();
    return authorized() && identity && /^[a-f0-9]{64}$/.test(identity) ? identity : null;
  } catch {
    return null;
  }
}
