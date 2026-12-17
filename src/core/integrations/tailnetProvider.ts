import { TailnetAuthorization, validApiTailnetId } from "./tailnetAuthorization";
import type { TailnetClientRecord, TailnetClientRecords } from "./tailnetClientStore";
import type { TailnetInventoryAccess, TailnetInventoryResult } from "./tailnetInventory";
import type { TailnetProtectedTransport } from "./tailnetProtectedTransport";

export type TailnetClientSetup = {
  clientId: string;
  clientSecret: Buffer;
  dedicatedReadOnlyClient: true;
};

/** Internal capability, not an authenticated window or an agent-facing API. */
export interface TailnetProvider {
  inventory: TailnetInventoryAccess;
  configure(input: TailnetClientSetup): Promise<boolean>;
  enable(apiTailnetId: string): Promise<TailnetInventoryResult>;
  disable(): Promise<boolean>;
  remove(): Promise<boolean>;
  resume(): Promise<TailnetInventoryResult>;
}

const unavailable = (): TailnetInventoryResult => ({
  kind: "unavailable",
  reason: "authorization-unavailable",
});

/** One owner for setup, authorization, restart and cleanup; production does not register it yet. */
export function createTailnetProvider(
  transport: TailnetProtectedTransport,
  now: () => number,
  store: TailnetClientRecords,
): TailnetProvider {
  const authority = new TailnetAuthorization(transport, now);
  let generation = 0;
  let busy = false;
  const invalidate = () => {
    ++generation;
    authority.revoke();
    transport.clearNamespace();
  };
  const readRecord = (): TailnetClientRecord | null | undefined => {
    const record = store.read();
    return record ?? (store.present() ? undefined : null);
  };
  const disable = async (): Promise<boolean> => {
    invalidate();
    const record = readRecord();
    if (record === undefined) return false;
    if (record?.enabled) {
      try {
        store.write({ ...record, enabled: false });
      } catch {
        // If the opt-out cannot be saved, make the old reference unusable where possible.
        await transport.forgetReference(record.keyRef);
        return false;
      }
    }
    return true;
  };
  const removeRecord = async (record: TailnetClientRecord | null): Promise<boolean> => {
    if (record && !(await transport.forgetReference(record.keyRef))) return false;
    if (!(await transport.removeClient())) return false;
    try {
      store.remove();
      return true;
    } catch {
      return false;
    }
  };
  return {
    inventory: authority.inventory,
    async configure(input) {
      if (busy) {
        input.clientSecret.fill(0);
        return false;
      }
      busy = true;
      let pendingRef: string | undefined;
      try {
        const disabling = disable();
        const current = generation;
        if (!(await disabling) || current !== generation) return false;
        const previous = readRecord();
        if (previous === undefined || !(await removeRecord(previous)) || current !== generation)
          return false;
        pendingRef = await transport.reserveReference();
        if (!pendingRef || current !== generation) return false;
        store.write({
          version: 1,
          stage: "pending",
          clientId: input.clientId,
          keyRef: pendingRef,
          apiTailnetId: null,
          enabled: false,
        });
        const kept = await transport.setDedicatedClient({
          id: input.clientId,
          secret: input.clientSecret,
          readOnlyClient: input.dedicatedReadOnlyClient,
          ref: pendingRef,
        });
        if (!kept || current !== generation) return false;
        if (pendingRef)
          store.write({
            version: 1,
            stage: "ready",
            clientId: input.clientId,
            keyRef: pendingRef,
            apiTailnetId: null,
            enabled: false,
          });
        return true;
      } catch {
        return false;
      } finally {
        input.clientSecret.fill(0);
        try {
          if (pendingRef && store.read()?.stage === "pending") {
            invalidate();
            await transport.removeClient();
            const removed = await transport.forgetReference(pendingRef);
            if (removed && store.read()?.keyRef === pendingRef) {
              try {
                store.remove();
              } catch {
                /* Retry cleanup on restart. */
              }
            }
          }
        } finally {
          busy = false;
        }
      }
    },
    async enable(apiTailnetId) {
      if (busy) return unavailable();
      busy = true;
      try {
        const disabling = disable();
        const current = generation;
        if (!(await disabling) || current !== generation) return unavailable();
        const record = readRecord();
        const ref = transport.reference();
        if (
          !ref ||
          !validApiTailnetId(apiTailnetId) ||
          record === undefined ||
          record?.stage !== "ready" ||
          record.keyRef !== ref
        )
          return unavailable();
        transport.selectNamespace(apiTailnetId);
        const result = await authority.optIn(apiTailnetId, ref);
        if (current !== generation) return unavailable();
        if (result.kind === "success" && record) {
          try {
            store.write({ ...record, enabled: true, apiTailnetId });
          } catch {
            invalidate();
            return unavailable();
          }
        }
        return result;
      } finally {
        busy = false;
      }
    },
    disable,
    async remove() {
      const disabled = await disable();
      if (!disabled || busy) return false;
      busy = true;
      try {
        const record = readRecord();
        return record !== undefined && (await removeRecord(record));
      } finally {
        busy = false;
      }
    },
    async resume() {
      if (busy) return unavailable();
      busy = true;
      invalidate();
      try {
        const record = readRecord();
        if (!record) return unavailable();
        if (record.stage === "pending") {
          if (await transport.forgetReference(record.keyRef)) store.remove();
          return unavailable();
        }
        if (
          !transport.restoreClient(record.clientId, record.keyRef) ||
          !record.enabled ||
          !record.apiTailnetId
        )
          return unavailable();
        const current = generation;
        transport.selectNamespace(record.apiTailnetId);
        const result = await authority.optIn(record.apiTailnetId, record.keyRef);
        return current === generation ? result : unavailable();
      } catch {
        return unavailable();
      } finally {
        busy = false;
      }
    },
  };
}
