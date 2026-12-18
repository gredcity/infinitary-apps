import { contractChange, listsChange } from "../connection/contractChanges";
import type { HomeLink } from "../devices/homeLink";
import type { ResourceReporting } from "./resourceReporting";

export function reportResourcePermission(
  reporting: Pick<ResourceReporting, "state" | "subscribe">,
  link: Pick<HomeLink, "state" | "invoke">,
): { reached(): void; stop(): void } {
  const reached = () => {
    const state = link.state();
    if (
      state.contact !== "in-reach" ||
      !listsChange(state.homeChanges, contractChange("private-resource-reporting"))
    )
      return;
    void link.invoke("inf:work:resource-reporting", [reporting.state()]).catch(() => undefined);
  };
  return { reached, stop: reporting.subscribe(reached) };
}
