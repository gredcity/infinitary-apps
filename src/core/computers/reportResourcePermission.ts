import { contractChange, listsChange } from "../connection/contractChanges";
import type { HomeLink } from "../devices/homeLink";
import type { ResourceReporting } from "./resourceReporting";

export function reportResourcePermission(
  reporting: Pick<ResourceReporting, "state" | "subscribe">,
  link: Pick<HomeLink, "state" | "invoke">,
): { reached(): void; stop(): void } {
  let reading = false;
  const reached = () => {
    if (reading) return;
    const state = link.state();
    if (
      state.contact !== "in-reach" ||
      !listsChange(state.homeChanges, contractChange("private-resource-reporting"))
    )
      return;
    reading = true;
    try {
      const permission = reporting.state();
      void link.invoke("inf:work:resource-reporting", [permission]).catch(() => undefined);
    } finally {
      reading = false;
    }
  };
  return { reached, stop: reporting.subscribe(reached) };
}
