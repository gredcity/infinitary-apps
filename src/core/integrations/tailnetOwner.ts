import { randomUUID } from "node:crypto";
import {
  TAILNET_OWNER_CHANNELS,
  type TailnetOwnerChannel,
  type TailnetSetupInput,
} from "@shared/channels/ownWindow";
import * as m from "@shared/i18n/messages.generated";
import { type CoreInvokeChannel, parseInvokeRequest } from "@shared/ipc";
import type { CoreServices } from "../coreServices";
import { type FreshAuthentication, LocalApprovals } from "../secrets/approvals";
import { TailnetLocalSetup } from "./tailnetLocalSetup";

export type OwnerConnection = {
  registration?: AbortSignal;
  current(): boolean;
  changed(): void;
  /** A cancellation can only withdraw the operation this socket already confirmed. */
  withdraw?: (ticket: string) => void;
};
const channels = new Set<CoreInvokeChannel>(TAILNET_OWNER_CHANNELS);
export const tailnetConfirmationReasons = {
  get configure() {
    return m.tailnetConfirmConfigure();
  },
  get enable() {
    return m.tailnetConfirmEnable();
  },
  get disable() {
    return m.tailnetConfirmDisable();
  },
  get remove() {
    return m.tailnetConfirmRemove();
  },
};

/** A system confirmation never crosses the door. Its one waiting operation can only
 * continue when the originating window still has the requesting document. */
export class TailnetOwner {
  private pending:
    | {
        owner: OwnerConnection;
        id: string;
        cancel(): void;
        apply(): Promise<boolean>;
      }
    | undefined;
  private readonly approvals: LocalApprovals;
  private readonly watching = new WeakSet<AbortSignal>();

  constructor(
    private readonly services: Pick<CoreServices, "tailnet" | "tailnetInventory">,
    authentication: FreshAuthentication | undefined,
  ) {
    this.approvals = new LocalApprovals(authentication);
  }

  handles(channel: CoreInvokeChannel): channel is TailnetOwnerChannel {
    return channels.has(channel);
  }

  async answer(
    channel: TailnetOwnerChannel,
    rawArgs: unknown,
    owner: OwnerConnection,
    registration: AbortSignal,
  ) {
    const current = () => owner.current() && !registration.aborted;
    const { tailnet, tailnetInventory } = this.services;
    if (!current()) throw new Error("The local window closed.");
    if (!this.watching.has(registration)) {
      this.watching.add(registration);
      const stop = tailnetInventory.subscribe(() => {
        if (current()) owner.changed();
      });
      registration.addEventListener(
        "abort",
        () => {
          stop();
          if (this.pending?.owner === owner) this.pending.cancel();
        },
        { once: true },
      );
    }
    switch (channel) {
      case "inf:own-window:tailnet-status":
        parseInvokeRequest(channel, rawArgs);
        return { available: true, ...tailnet.status() };
      case "inf:own-window:tailnet-inventory":
        parseInvokeRequest(channel, rawArgs);
        await tailnetInventory.refresh();
        if (!current()) return { status: "unavailable", devices: [] };
        return { ...tailnetInventory.state(), devices: tailnetInventory.devices() };
      case "inf:own-window:tailnet-confirm": {
        const [input] = parseInvokeRequest(channel, rawArgs);
        return this.confirm(input, owner, current);
      }
      case "inf:own-window:tailnet-finish": {
        const [id, step] = parseInvokeRequest(channel, rawArgs);
        const pending = this.pending;
        if (!pending || pending.owner !== owner || pending.id !== id) return false;
        if (step === "apply") return pending.apply();
        pending.cancel();
        return false;
      }
    }
  }

  private confirm(input: TailnetSetupInput, owner: OwnerConnection, current: () => boolean) {
    this.pending?.cancel();
    const id = randomUUID();
    let reply!: (ticket: string | null) => void;
    let resume!: (current: boolean) => void;
    const ticket = new Promise<string | null>((resolve) => {
      reply = resolve;
    });
    const document = new Promise<boolean>((resolve) => {
      resume = resolve;
    });
    let waiting = false;
    const active = () => this.pending?.id === id && current();
    const cancel = () => {
      if (this.pending?.id === id) {
        this.pending = undefined;
        delete owner.withdraw;
      }
      reply(null);
      resume(false);
    };
    const setup = new TailnetLocalSetup(
      this.services.tailnet,
      this.approvals,
      () => (active() ? owner : null),
      tailnetConfirmationReasons,
      Date.now,
      () => {
        waiting = true;
        owner.withdraw = (ticket) => {
          if (ticket === id) cancel();
        };
        reply(id);
        return document;
      },
    );
    this.pending = {
      owner,
      id,
      cancel,
      apply: async () => {
        if (!active() || !waiting) return false;
        waiting = false;
        resume(true);
        return result;
      },
    };
    // Bound an abandoned document's wait even if the window stays connected.
    const expiry = setTimeout(cancel, 60_000);
    expiry.unref();
    const result: Promise<boolean> = runTailnetSetup(setup, input)
      .catch(() => false)
      .finally(() => {
        clearTimeout(expiry);
        cancel();
      });
    return ticket;
  }
}

function runTailnetSetup(setup: TailnetLocalSetup, input: TailnetSetupInput) {
  switch (input.kind) {
    case "configure":
      return setup.configure({
        clientId: input.clientId,
        clientSecret: Buffer.from(input.secret, "utf8"),
        dedicatedReadOnlyClient: input.dedicated,
      });
    case "enable":
      return setup.enable(input.network);
    case "disable":
      return setup.disable();
    case "remove":
      return setup.remove();
  }
}
