import { type BrokeredUse, type SecretBroker, validBrokeredUse } from "./brokers";
import { isProgramKey } from "./ownership";
import type { ProtectedSecrets } from "./protected";
import { newReference } from "./references";
import type { SecretRequests, UseReceipt, UseState } from "./requests";
import { type SignInOwner, signInOwnerSchema } from "./signInOwner";
import type { VaultEntry } from "./vault";

/** What an app service's use reads of Secrets' protected owner (`SecretsSettings`' own). */
type Owner = { protected: ProtectedSecrets; requests: SecretRequests };

/** What `SecretsSettings` lends its app services. */
export type AppServicesHost = {
  /** The controller's options (`SecretsSettingsOptions`, where each is described). */
  options: { changed: () => void };
  /** The protected owner, opened (and set up, with `initialize`) when it is not open yet. */
  ready: (initialize?: boolean) => Promise<Owner | undefined>;
  now: () => number;
  /** The owner open now, without opening one. */
  owner: () => Owner | undefined;
  /** Names the asking task as a requester, so it hears how the use ends. */
  track: (owner: Owner, receipt: UseReceipt, task: string) => void;
  /** Raises a waiting use's approval card. */
  offerUse: (owner: Owner, request: string) => Promise<void>;
  /** Each card choice still running, by its card's group (`SecretsSettings.decide`). */
  deciding: ReadonlyMap<string, Promise<void>>;
};

/** A host consumer's own credential, kept hidden (`SecretAppServices.keepHidden`). */
export type HiddenEntryInput = {
  ref?: string;
  /** Saved references a new entry must not reuse. */
  exclude?: readonly string[];
  /** Keep a reserved reference only if no entry already occupies it. */
  ifAbsent?: true;
  label: string;
  value: Buffer;
  /** Kept for a program the service starts (docs/secrets.md, "Programs that keep running"). */
  forProgram?: true;
  /** The registered broker ID for automatic sign-in; never supplied by a saved reference. */
  consumer?: SignInOwner;
};

/**
 * App services' keys (docs/secrets.md, "Brokered uses and bounded reads",
 * "App services"), for Settings' controller (`SecretsSettings`): the brokers
 * core composition registers, their uses, and the hidden entries each service
 * keeps and forgets, swept once its saved settings no longer name them.
 */
export class SecretAppServices {
  readonly brokers = new Map<string, SecretBroker>();
  /** The sweep of left-over service entries now running, which never rejects. */
  sweeping: Promise<void> = Promise.resolve();
  /** Host consumers awaiting a use's end (`use`), by request. */
  readonly ending = new Map<string, (receipt: UseReceipt) => void>();
  /**
   * Fresh references handed out (`keepHidden`, `reference`) whose entry is
   * not written yet. Two keeps under one label at the same moment would
   * otherwise both read the entries before either writes, pick the same
   * reference, and the second write would replace the first's value.
   */
  private readonly unwritten = new Set<string>();

  constructor(private readonly host: AppServicesHost) {}

  /** Core composition supplies executable adapters, never data from a renderer or agent. */
  registerBroker(broker: SecretBroker): void {
    if (this.brokers.has(broker.id)) throw new Error("Duplicate secret broker.");
    this.host.owner()?.protected.registerBroker(broker);
    this.brokers.set(broker.id, broker);
    const owner = this.host.owner();
    if (owner) this.sweeping = this.sweeping.then(() => this.sweepUnnamed(owner));
  }

  /** The references a service's saved settings name for `consumer`; undefined while unknown. */
  namedFor(consumer: SignInOwner): readonly string[] | undefined {
    const broker = this.brokers.get(consumer);
    return broker?.signIn && broker.keeps?.consumer === consumer ? broker.keeps.named() : undefined;
  }

  /**
   * Forgets each hidden entry a service keeps that its saved settings no
   * longer name, left by a crash between keeping and saving or a forget
   * refused while Secrets was closed (docs/secrets.md, "App sign-ins").
   */
  async sweepUnnamed(owner: Owner): Promise<void> {
    try {
      for (const entry of await owner.protected.metadata()) {
        if (entry.discoverable || entry.forProgram || !entry.consumer) continue;
        const named = this.namedFor(entry.consumer);
        if (named && !named.includes(entry.ref)) {
          await owner.protected.forgetSecret(entry.ref, entry.version, entry.revision);
          this.host.options.changed();
        }
      }
    } catch {
      // A sweep that cannot run now leaves the entry for Forget on the Secrets page.
    }
  }

  /** Host-registered consumers only. The caller keeps raw results inside its trusted boundary. */
  async broker(input: BrokeredUse, task?: string): Promise<UseReceipt> {
    const copied = structuredClone(input);
    if (!validBrokeredUse(copied)) throw new Error("Invalid brokered request.");
    const owner = await this.host.ready();
    if (!owner) return { request: copied.id, state: "unavailable" };
    const receipt = await owner.requests.broker(copied);
    if (task) this.host.track(owner, receipt, task);
    if (receipt.state === "waiting") await this.host.offerUse(owner, receipt.request);
    return receipt;
  }
  async takeBrokerResult(request: string): Promise<unknown> {
    return (await this.host.ready())?.protected.takeBrokerResult(request);
  }

  /**
   * A host-registered consumer's use, awaited to its end (docs/secrets.md,
   * "App services"): the receipt once it is no longer waiting or running,
   * and the broker's private result when it completed. A use with no saved
   * decision raises the ordinary exact-use card and waits on it.
   */
  async use(input: BrokeredUse): Promise<{ state: UseState; result?: unknown }> {
    let resolve: (receipt: UseReceipt) => void = () => {};
    const ended = new Promise<UseReceipt>((done) => {
      resolve = done;
    });
    const owner = await this.host.ready();
    if (!owner) return { state: "unavailable" };
    const receipt = await this.broker(input);
    let final: UseReceipt = receipt;
    if (receipt.state === "waiting" || receipt.state === "executing") {
      this.ending.set(receipt.request, resolve);
      const settled = owner.requests.settled(receipt.request);
      if (settled) resolve(settled);
      // Expiry is read lazily: reading the receipt once its time is up ends it.
      const expires = owner.requests.pending(receipt.request)?.expires;
      const timer =
        expires === undefined
          ? undefined
          : setTimeout(
              () => owner.requests.status(receipt.request),
              Math.max(0, expires - this.host.now()) + 1,
            );
      timer?.unref?.();
      try {
        final = await ended;
      } finally {
        if (timer) clearTimeout(timer);
        this.ending.delete(receipt.request);
      }
    }
    // Always allow saves its rule once the use has begun: the consumer's next use waits for it.
    await this.host.deciding.get(`use-${final.request}`);
    if (final.state !== "completed") return { state: final.state };
    return { state: "completed", result: owner.protected.takeBrokerResult(final.request) };
  }

  /**
   * A host consumer's own credential (docs/secrets.md, "App services"),
   * kept hidden from the crew's catalog and shown in Settings by its label.
   * Without a reference, the controller makes a fresh one no entry, rule,
   * history or other unwritten fresh reference names, and writes it only
   * where no entry stands. Answers the reference, or undefined when
   * protection cannot keep it now.
   */
  async keepHidden(input: HiddenEntryInput): Promise<string | undefined> {
    try {
      if (
        input.consumer !== undefined &&
        (input.forProgram || !signInOwnerSchema.safeParse(input.consumer).success)
      )
        return undefined;
      const owner = await this.host.ready(true);
      if (!owner) return undefined;
      const hidden = {
        discoverable: false,
        ...(input.forProgram ? { forProgram: true as const } : {}),
        ...(input.consumer ? { consumer: input.consumer } : {}),
      };
      if (input.ref) {
        const current = (await owner.protected.metadata()).find((entry) => entry.ref === input.ref);
        // A consumer replaces only its own hidden entry, never one the captain added.
        if (
          current &&
          (input.ifAbsent ||
            current.discoverable ||
            current.consumer !== input.consumer ||
            current.forProgram !== input.forProgram)
        )
          return undefined;
        const written = await owner.protected.putSecret(input.ref, input.label, input.value, {
          ...hidden,
          expectedRevision: current?.revision ?? null,
        });
        if (written) this.unwritten.delete(written.ref);
        return written?.ref;
      }
      for (;;) {
        const ref = await this.freshReference(owner, input.label, input.exclude);
        const written = await owner.protected
          .putSecret(ref, input.label, input.value, {
            ...hidden,
            expectedVersion: 0,
            expectedRevision: null,
          })
          .finally(() => this.unwritten.delete(ref));
        if (written) return written.ref;
        // Refused because another writer, such as the captain saving a secret,
        // took the reference after it was picked: the next pick passes it.
        if (!(await owner.protected.metadata()).some((entry) => entry.ref === ref))
          return undefined;
      }
    } catch {
      return undefined;
    } finally {
      input.value.fill(0);
      this.host.options.changed();
    }
  }

  /**
   * A reference for a hidden entry before it is written, so a move can record
   * it first. No other fresh reference takes it until a keep writes it.
   */
  async reference(label: string, exclude: readonly string[] = []): Promise<string | undefined> {
    const owner = await this.host.ready(true);
    return owner ? this.freshReference(owner, label, exclude) : undefined;
  }

  /**
   * Every hidden entry kept for a program, so its service can forget one no
   * saved program names; undefined when Secrets cannot answer now.
   */
  async programKeys(): Promise<string[] | undefined> {
    try {
      const owner = await this.host.ready();
      if (!owner) return undefined;
      return (await owner.protected.metadata()).filter(isProgramKey).map((entry) => entry.ref);
    } catch {
      return undefined;
    }
  }

  async signInStatus(
    refs: readonly string[],
    consumer: SignInOwner,
  ): Promise<"owned" | "needs-setup" | "unavailable"> {
    try {
      if (refs.length === 0) return "needs-setup";
      const owner = await this.host.ready();
      if (!owner) return "unavailable";
      const entries = await owner.protected.completeMetadata();
      if (!entries || this.host.owner() !== owner) return "unavailable";
      return refs.every((ref) =>
        entries.some(
          (entry) =>
            entry.ref === ref &&
            !entry.discoverable &&
            !entry.forProgram &&
            entry.consumer === consumer,
        ),
      )
        ? "owned"
        : "needs-setup";
    } catch {
      return "unavailable";
    }
  }

  /** A saved reference is only a lookup, never evidence of ownership. */
  forgetHidden(ref: string, owner: SignInOwner): Promise<boolean> {
    return this.forgetMatching(
      ref,
      (entry) =>
        !entry.discoverable &&
        !entry.forProgram &&
        entry.consumer !== undefined &&
        entry.consumer === owner,
    );
  }

  forgetProgramKey(ref: string): Promise<boolean> {
    return this.forgetMatching(ref, isProgramKey);
  }

  private async forgetMatching(
    ref: string,
    belongs: (entry: VaultEntry) => boolean,
  ): Promise<boolean> {
    try {
      const owner = await this.host.ready();
      if (!owner) return false;
      const current = (await owner.protected.metadata()).find((entry) => entry.ref === ref);
      if (!current) {
        const entries = await owner.protected.completeMetadata();
        return entries !== undefined && !entries.some((entry) => entry.ref === ref);
      }
      if (!belongs(current)) return false;
      return await owner.protected.forgetSecret(ref, current.version, current.revision);
    } catch {
      return false;
    } finally {
      this.host.options.changed();
    }
  }

  private async freshReference(
    owner: Owner,
    label: string,
    exclude: readonly string[] = [],
  ): Promise<string> {
    const entries = await owner.protected.metadata();
    const ref = newReference(label, [
      ...entries.map((entry) => entry.ref),
      ...(owner.protected.authority()?.rules.map((rule) => rule.secret) ?? []),
      ...owner.protected.history().flatMap((item) => item.secrets),
      ...this.unwritten,
      ...exclude,
    ]);
    // Taken in the same step it is picked, with no await between, so an overlapping pick passes it.
    this.unwritten.add(ref);
    return ref;
  }
}
