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
  revision(): number;
  stop(): void;
  status(): { configured: boolean; enabled: boolean };
  configure(input: TailnetClientSetup, current?: () => boolean): Promise<boolean>;
  enable(apiTailnetId: string, current?: () => boolean): Promise<TailnetInventoryResult>;
  disable(): Promise<boolean>;
  remove(): Promise<boolean>;
  resume(): Promise<TailnetInventoryResult>;
  retryCleanup(): Promise<void>;
}

const unavailable = (): TailnetInventoryResult => ({
  kind: "unavailable",
  reason: "authorization-unavailable",
});

/** One owner serializes setup, authorization, restart and cleanup. */
export function createTailnetProvider(
  transport: TailnetProtectedTransport,
  now: () => number,
  store: TailnetClientRecords,
): TailnetProvider {
  let generation = 0;
  const authority = new TailnetAuthorization(transport, now, () => {
    ++generation;
    transport.clearNamespace();
  });
  let busy = false;
  let idle = Promise.resolve();
  let release: (() => void) | undefined;
  const begin = () => {
    busy = true;
    idle = new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  const end = () => {
    busy = false;
    release?.();
    release = undefined;
  };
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
        return false;
      }
    }
    return true;
  };
  const removeRecord = async (record: TailnetClientRecord | null): Promise<boolean> => {
    const loaded = transport.reference();
    const references = new Set([record?.cleanupRef, record?.keyRef]);
    for (const ref of references) {
      if (ref && ref !== loaded && !(await transport.forgetReference(ref))) return false;
    }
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
    revision: () => generation,
    stop: invalidate,
    status: () => ({
      configured: readRecord()?.stage === "ready",
      enabled: authority.inventory.selection() !== null,
    }),
    async configure(input, currentWindow = () => true) {
      if (
        busy ||
        !currentWindow() ||
        !input.clientId.trim() ||
        input.clientId.length > 256 ||
        input.clientId !== input.clientId.trim() ||
        input.dedicatedReadOnlyClient !== true ||
        !input.clientSecret.length
      ) {
        input.clientSecret.fill(0);
        return false;
      }
      begin();
      let pendingRef: string | undefined;
      try {
        const disabling = disable();
        const current = generation;
        if (!(await disabling) || current !== generation || !currentWindow()) return false;
        const previous = readRecord();
        if (previous === undefined || previous?.stage === "pending" || previous?.cleanupRef)
          return false;
        pendingRef = await transport.reserveReference();
        if (
          !pendingRef ||
          pendingRef === previous?.keyRef ||
          current !== generation ||
          !currentWindow()
        )
          return false;
        store.write(
          previous
            ? { ...previous, cleanupRef: pendingRef }
            : {
                version: 1,
                stage: "pending",
                clientId: input.clientId,
                keyRef: pendingRef,
                apiTailnetId: null,
                enabled: false,
              },
        );
        const kept = await transport.saveCandidate(input.clientId, input.clientSecret, pendingRef);
        if (!kept || current !== generation || !currentWindow()) return false;
        store.write({
          version: 1,
          stage: "ready",
          clientId: input.clientId,
          keyRef: pendingRef,
          apiTailnetId: null,
          enabled: false,
          ...(previous ? { cleanupRef: previous.keyRef } : {}),
        });
        if (!transport.restoreClient(input.clientId, pendingRef)) return false;
        pendingRef = undefined;
        if (previous && (await transport.forgetReference(previous.keyRef))) {
          const saved = store.read();
          if (saved?.cleanupRef === previous.keyRef) {
            const { cleanupRef: _cleanupRef, ...clean } = saved;
            store.write(clean);
          }
        }
        return true;
      } catch {
        return false;
      } finally {
        input.clientSecret.fill(0);
        try {
          const record = store.read();
          if (
            pendingRef &&
            ((record?.keyRef === pendingRef && record.stage === "pending") ||
              record?.cleanupRef === pendingRef)
          ) {
            const removed = await transport.forgetReference(pendingRef);
            const latest = store.read();
            if (removed && latest?.keyRef === pendingRef && latest.stage === "pending")
              store.remove();
            else if (removed && latest?.cleanupRef === pendingRef) {
              const { cleanupRef: _cleanupRef, ...clean } = latest;
              store.write(clean);
            }
          }
        } catch {
          // The saved reference remains available for recovery on restart.
        } finally {
          end();
        }
      }
    },
    async enable(apiTailnetId, currentWindow = () => true) {
      if (busy || !currentWindow()) return unavailable();
      begin();
      try {
        const disabling = disable();
        const current = generation;
        if (!(await disabling) || current !== generation || !currentWindow()) return unavailable();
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
        const result = await authority.optIn(apiTailnetId, ref, currentWindow, () => {
          if (current !== generation || !currentWindow())
            throw new Error("The inventory approval is no longer current.");
          try {
            store.write({ ...record, enabled: true, apiTailnetId });
          } catch (error) {
            invalidate();
            throw error;
          }
        });
        if (current !== generation) return unavailable();
        if (!currentWindow()) {
          invalidate();
          return unavailable();
        }
        return result;
      } finally {
        end();
      }
    },
    disable,
    async remove() {
      const disabled = await disable();
      if (!disabled) return false;
      if (busy) await idle;
      if (busy) return false;
      begin();
      try {
        const record = readRecord();
        return record !== undefined && (await removeRecord(record));
      } finally {
        end();
      }
    },
    async retryCleanup() {
      if (busy) return;
      begin();
      const current = generation;
      try {
        let record = readRecord();
        if (!record || (!record.cleanupRef && record.stage !== "pending")) return;
        if (record.cleanupRef) {
          if (!(await transport.forgetReference(record.cleanupRef)) || current !== generation)
            return;
          const { cleanupRef: _cleanupRef, ...clean } = record;
          store.write(clean);
          record = clean;
        }
        if (record.stage === "pending" && (await transport.forgetReference(record.keyRef))) {
          if (current === generation) store.remove();
        } else if (record.stage === "ready" && current === generation && !transport.reference()) {
          transport.restoreClient(record.clientId, record.keyRef);
        }
      } catch {
        // Retain the record for the next Secrets change when cleanup cannot finish.
      } finally {
        end();
      }
    },
    async resume() {
      if (busy) return unavailable();
      begin();
      invalidate();
      try {
        let record = readRecord();
        if (!record) return unavailable();
        if (record.cleanupRef) {
          const current = generation;
          if (!(await transport.forgetReference(record.cleanupRef)) || current !== generation)
            return unavailable();
          const { cleanupRef: _cleanupRef, ...clean } = record;
          store.write(clean);
          record = clean;
        }
        if (record.stage === "pending") {
          if (await transport.forgetReference(record.keyRef)) store.remove();
          return unavailable();
        }
        transport.restoreClient(record.clientId, record.keyRef);
        // An editable record is not proof of a protected inventory grant.
        return unavailable();
      } catch {
        return unavailable();
      } finally {
        end();
      }
    },
  };
}
