import type { TailnetSetupInput } from "@shared/channels/ownWindow";
import { type InvokeResponse, invokeContract } from "@shared/ipc";
import type { IpcMainInvokeEvent } from "electron";
import type { Shell } from "./shell";

/** Pin the local connection and main document before sending anything. The page
 * never sees a confirmation ticket, and cancellation never follows a reconnect. */
export function besideInventory(
  shell: Pick<Shell, "inventoryOwner">,
  { sender, senderFrame: frame }: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">,
) {
  const owner = shell.inventoryOwner();
  const welcome = owner?.window.connection()?.welcome;
  const url = frame?.url;
  let ticket: string | null = null;
  let invalid = false;
  const connected = () =>
    owner && welcome !== undefined && owner.window.connection()?.welcome === welcome;
  const current = () =>
    !invalid &&
    connected() &&
    !owner?.signal.aborted &&
    shell.inventoryOwner()?.window === owner?.window &&
    frame &&
    !sender.isDestroyed() &&
    sender.mainFrame === frame &&
    frame.url === url;
  const invalidate = () => {
    invalid = true;
    if (owner && ticket && connected()) {
      void owner.window
        .dispatch("inf:own-window:tailnet-finish", [ticket, "cancel"])
        .catch(() => {});
      ticket = null;
    }
  };
  async function guarded<T>(
    empty: T,
    ask: (window: NonNullable<typeof owner>["window"]) => Promise<T>,
  ): Promise<T> {
    if (!owner || !current()) return empty;
    sender.once("did-start-navigation", invalidate);
    sender.once("destroyed", invalidate);
    sender.once("render-process-gone", invalidate);
    owner.signal.addEventListener("abort", invalidate, { once: true });
    try {
      const result = await ask(owner.window);
      return current() ? result : empty;
    } catch {
      invalidate();
      return empty;
    } finally {
      sender.removeListener("did-start-navigation", invalidate);
      sender.removeListener("destroyed", invalidate);
      sender.removeListener("render-process-gone", invalidate);
      owner.signal.removeEventListener("abort", invalidate);
    }
  }
  return {
    status: () =>
      guarded<InvokeResponse<"inf:tailnet:setup-status">>(
        { available: false, configured: false, enabled: false },
        (window) => window.dispatch("inf:own-window:tailnet-status", []),
      ),
    inventory: () =>
      guarded<InvokeResponse<"inf:tailnet:inventory">>(
        { status: "unavailable", devices: [] },
        (window) => window.dispatch("inf:own-window:tailnet-inventory", []),
      ),
    setup: (input: TailnetSetupInput) =>
      guarded(false, async (window) => {
        ticket = invokeContract["inf:own-window:tailnet-confirm"].response.parse(
          await window.dispatch("inf:own-window:tailnet-confirm", [input]),
        );
        if (!ticket) return false;
        if (!current()) {
          invalidate();
          return false;
        }
        return window.dispatch("inf:own-window:tailnet-finish", [ticket, "apply"]);
      }),
  };
}
