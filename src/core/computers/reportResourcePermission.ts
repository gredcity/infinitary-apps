import { contractChange, listsChange } from "../connection/contractChanges";
import type { HomeLink } from "../devices/homeLink";
import type { ResourceReporting } from "./resourceReporting";

const NOTICE_ACK_TIMEOUT_MS = 2_000;

export function reportResourcePermission(
  reporting: Pick<ResourceReporting, "state" | "subscribe">,
  link: Pick<HomeLink, "state" | "connection" | "invoke" | "reconnect">,
): { reached(): void; stop(): void } {
  let reading = false;
  let stopped = false;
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
    link.reconnect(attempt.welcome);
  };
  const reached = () => {
    if (reading || stopped) return;
    const state = link.state();
    const connection = link.connection();
    if (
      state.contact !== "in-reach" ||
      !connection ||
      !listsChange(state.homeChanges, contractChange("private-resource-reporting"))
    )
      return;
    reading = true;
    try {
      const permission = reporting.state();
      if (pending) {
        if (pending.welcome === connection.welcome) {
          if (pending.revision !== permission.revision || pending.enabled !== permission.enabled)
            fail(pending);
          return;
        }
        clear(pending);
      }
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
          if (answer && typeof answer === "object" && "ok" in answer && answer.ok === true)
            clear(attempt);
          else fail(attempt);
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
      if (pending) clear(pending);
    },
  };
}
