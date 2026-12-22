import { contractChange, listsChange } from "../connection/contractChanges";
import type { HomeLink } from "../devices/homeLink";
import type { ResourceReporting } from "./resourceReporting";

const NOTICE_ACK_TIMEOUT_MS = 2_000;
const NOTICE_RETRY_DELAY_MS = 30_000;
const NOTICE_IMMEDIATE_FAILURES = 2;

export function reportResourcePermission(
  reporting: Pick<ResourceReporting, "state" | "subscribe">,
  link: Pick<HomeLink, "state" | "connection" | "invoke" | "reconnect">,
): { reached(): void; stop(): void } {
  let reading = false;
  let stopped = false;
  // Only this welcome could have received an enable, even if its reply was lost.
  let grantedWelcome: number | undefined;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let pending:
    | {
        welcome: number;
        revision: string;
        enabled: boolean;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  const clear = (attempt: NonNullable<typeof pending>) => {
    clearTimeout(attempt.timer);
    if (pending === attempt) pending = undefined;
  };
  const fail = (attempt: NonNullable<typeof pending>) => {
    if (pending !== attempt) return;
    clear(attempt);
    if (grantedWelcome !== attempt.welcome) return;
    failures++;
    if (failures >= NOTICE_IMMEDIATE_FAILURES && !retry) {
      retry = setTimeout(() => {
        retry = undefined;
        reached();
      }, NOTICE_RETRY_DELAY_MS);
      retry.unref?.();
    }
    link.reconnect(attempt.welcome);
  };
  const reached = () => {
    if (reading || stopped) return;
    const state = link.state();
    const connection = link.connection();
    if (pending && (!connection || pending.welcome !== connection.welcome)) clear(pending);
    if (
      retry ||
      state.contact !== "in-reach" ||
      state.takesWork !== true ||
      !connection ||
      !listsChange(state.homeChanges, contractChange("private-resource-reporting"))
    )
      return;
    reading = true;
    try {
      const permission = reporting.state();
      if (pending) {
        if (pending.revision === permission.revision && pending.enabled === permission.enabled)
          return;
        if (grantedWelcome === pending.welcome) return fail(pending);
        // A first off is informational. A newer permission need not wait for it.
        clear(pending);
      }
      if (permission.enabled) grantedWelcome = connection.welcome;
      const attempt = {
        welcome: connection.welcome,
        revision: permission.revision,
        enabled: permission.enabled,
        timer: setTimeout(() => fail(attempt), NOTICE_ACK_TIMEOUT_MS),
      };
      attempt.timer.unref?.();
      pending = attempt;
      void link.invoke("inf:work:resource-reporting", [permission]).then(
        (answer) => {
          if (answer && typeof answer === "object" && "ok" in answer && answer.ok === true) {
            if (pending === attempt) {
              failures = 0;
              if (!attempt.enabled) grantedWelcome = undefined;
            }
            clear(attempt);
          } else fail(attempt);
        },
        () => fail(attempt),
      );
    } finally {
      reading = false;
    }
  };
  const unsubscribe = reporting.subscribe(reached);
  return {
    reached,
    stop: () => {
      stopped = true;
      unsubscribe();
      if (retry) clearTimeout(retry);
      if (pending) clear(pending);
    },
  };
}
