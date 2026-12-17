import { TailnetAuthorization, validApiTailnetId } from "./tailnetAuthorization";
import type { TailnetInventoryAccess, TailnetInventoryResult } from "./tailnetInventory";
import type { TailnetProtectedTransport } from "./tailnetProtectedTransport";

export type TailnetClientSetup = {
  apiTailnetId: string;
  clientId: string;
  clientSecret: Buffer;
  dedicatedReadOnlyClient: true;
};

export interface TailnetProvider {
  inventory: TailnetInventoryAccess;
  setup(input: TailnetClientSetup): Promise<TailnetInventoryResult>;
  remove(): Promise<void>;
}

export function unavailableTailnetSetup(): Pick<TailnetProvider, "setup" | "remove"> {
  return {
    async setup(input) {
      input.clientSecret.fill(0);
      return { kind: "unavailable", reason: "authorization-unavailable" };
    },
    async remove() {},
  };
}

/** Composition only: no production host installs this provider until its consent and custody wiring exist. */
export function createTailnetProvider(
  transport: TailnetProtectedTransport,
  now: () => number,
): TailnetProvider {
  const authority = new TailnetAuthorization(transport, now);
  let generation = 0;
  return {
    inventory: authority.inventory,
    async setup(input) {
      const current = ++generation;
      authority.revoke();
      if (!validApiTailnetId(input.apiTailnetId)) {
        input.clientSecret.fill(0);
        await transport.removeClient();
        return { kind: "unavailable", reason: "authorization-unavailable" };
      }
      const kept = await transport.setDedicatedClient({
        id: input.clientId,
        secret: input.clientSecret,
        readOnlyClient: input.dedicatedReadOnlyClient,
      });
      if (!kept || current !== generation)
        return { kind: "unavailable", reason: "authorization-unavailable" };
      const ref = transport.reference();
      if (!ref) return { kind: "unavailable", reason: "authorization-unavailable" };
      transport.selectNamespace(input.apiTailnetId);
      return authority.optIn(input.apiTailnetId, ref);
    },
    async remove() {
      ++generation;
      authority.revoke();
      await transport.removeClient();
    },
  };
}
