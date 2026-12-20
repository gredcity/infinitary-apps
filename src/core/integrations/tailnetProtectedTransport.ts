import { randomUUID } from "node:crypto";
import { httpSecretBroker } from "../secrets/httpBroker";
import type { SignInOwner } from "../secrets/signInOwner";
import type { IntegrationKeys } from "./secrets";
import type { TailnetSyntheticTransport } from "./tailnetAuthorization";
import { parseTailnetToken } from "./tailnetToken";

const TOKEN_URL = "https://api.tailscale.com/api/v2/oauth/token";
const LIST_PREFIX = "https://api.tailscale.com/api/v2/tailnet/";
const BROKER = "tailscale-inventory-client" satisfies SignInOwner;

type Client = { id: string; ref: string };
type Request = Parameters<TailnetSyntheticTransport["exchange"]>[0];

/** A dedicated client's secret stays in Secrets; the broker applies it only to the token exchange. */
export class TailnetProtectedTransport implements TailnetSyntheticTransport {
  private client: Client | null = null;
  private generation = 0;
  private listUrl: string | null = null;
  private issuedBearer: string | null = null;
  private readonly pending = new Map<
    string,
    { client: Client; generation: number; controller: AbortController; current: () => boolean }
  >();
  private readonly active = new Set<AbortController>();

  constructor(
    private readonly keys: IntegrationKeys,
    private readonly send: (url: string, init: RequestInit) => Promise<Response>,
    private readonly copy: { label: string; operation: string; result: string; reason: string },
    private readonly timeoutMs = 10_000,
  ) {
    const brokerFor = (signal?: AbortSignal, current: () => boolean = () => true) =>
      httpSecretBroker({
        id: BROKER,
        label: copy.label,
        signIn: true,
        resolve: (input) => {
          if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
          const ticket = input.ticket;
          if (typeof ticket !== "string") return undefined;
          const held = this.pending.get(ticket);
          if (
            !held ||
            !held.current() ||
            this.client !== held.client ||
            this.generation !== held.generation
          )
            return undefined;
          const client = held.client;
          return {
            url: TOKEN_URL,
            method: "POST",
            headers: { accept: "application/json" },
            form: {
              client_id: client.id,
              grant_type: "client_credentials",
              scope: "devices:core:read",
            },
            credentials: {
              client: { ref: client.ref, delivery: { kind: "form", name: "client_secret" } },
            },
            operation: copy.operation,
            read: false,
            result: copy.result,
          };
        },
        send: (url, init) => {
          if (!current()) throw new Error();
          return send(url, { ...init, signal });
        },
      });
    keys.registerBroker({
      ...brokerFor(),
      prepare: async (input) => {
        const ticket =
          input && typeof input === "object" && !Array.isArray(input) ? input.ticket : undefined;
        if (typeof ticket !== "string") return undefined;
        const held = this.pending.get(ticket);
        if (!held) return undefined;
        const prepared = await brokerFor(held.controller.signal, held.current).prepare(input);
        if (!prepared) return undefined;
        return {
          ...prepared,
          run: async (values) => {
            const held = this.pending.get(ticket);
            if (
              !held ||
              !held.current() ||
              this.client !== held.client ||
              this.generation !== held.generation
            )
              throw new Error();
            return prepared.run(values);
          },
        };
      },
    });
  }

  private invalidate(): void {
    ++this.generation;
    for (const controller of this.active) controller.abort();
  }

  private async bounded<T>(work: (controller: AbortController) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    this.active.add(controller);
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => reject(new Error("Inventory request cancelled")),
          { once: true },
        );
      });
      return await Promise.race([cancelled, work(controller)]);
    } finally {
      clearTimeout(timer);
      this.active.delete(controller);
    }
  }

  async setDedicatedClient(input: {
    id: string;
    secret: Buffer;
    readOnlyClient: true;
    ref?: string;
  }): Promise<boolean> {
    this.invalidate();
    const generation = this.generation;
    const previous = this.client;
    this.listUrl = null;
    this.issuedBearer = null;
    try {
      if (
        !input.id.trim() ||
        input.id !== input.id.trim() ||
        input.id.length > 256 ||
        input.readOnlyClient !== true ||
        !input.secret.length ||
        !this.keys.shown()
      )
        return false;
      const ref = input.ref ?? (previous ? await this.reserveReference() : undefined);
      if (previous && (!ref || ref === previous.ref)) return false;
      const kept = await this.saveCandidate(input.id, input.secret, ref);
      if (!kept) return false;
      if (generation !== this.generation) {
        await this.keys.forgetHidden(kept, BROKER);
        return false;
      }
      if (
        previous &&
        previous.ref !== kept &&
        !(await this.keys.forgetHidden(previous.ref, BROKER))
      ) {
        await this.keys.forgetHidden(kept, BROKER);
        return false;
      }
      if (generation !== this.generation) {
        await this.keys.forgetHidden(kept, BROKER);
        return false;
      }
      this.client = { id: input.id, ref: kept };
      return true;
    } finally {
      input.secret.fill(0);
    }
  }

  async saveCandidate(id: string, secret: Buffer, ref?: string): Promise<string | undefined> {
    if (!id.trim() || id !== id.trim() || id.length > 256 || !secret.length || !this.keys.shown())
      return undefined;
    const kept = await this.keys.keepHidden({
      consumer: BROKER,
      label: this.copy.label,
      value: secret,
      ref,
    });
    if (kept && ref && kept !== ref) {
      await this.keys.forgetHidden(kept, BROKER);
      return undefined;
    }
    return kept;
  }

  async reserveReference(): Promise<string | undefined> {
    return this.keys.shown() ? this.keys.reference(this.copy.label) : undefined;
  }

  async forgetReference(ref: string): Promise<boolean> {
    return this.keys.forgetHidden(ref, BROKER);
  }

  restoreClient(id: string, ref: string): boolean {
    if (!this.keys.shown() || !id || id !== id.trim() || !ref) return false;
    this.invalidate();
    this.client = { id, ref };
    this.listUrl = null;
    this.issuedBearer = null;
    return true;
  }

  async removeClient(): Promise<boolean> {
    this.invalidate();
    const previous = this.client;
    this.client = null;
    this.listUrl = null;
    this.issuedBearer = null;
    return previous ? this.keys.forgetHidden(previous.ref, BROKER) : true;
  }

  async exchange(input: Request): Promise<{ status: number; redirected: boolean; body: string }> {
    const client = this.client;
    if (
      !client ||
      input.credential !== client.ref ||
      input.url !== TOKEN_URL ||
      input.redirect !== "error" ||
      input.form.grant_type !== "client_credentials" ||
      input.form.scope !== "devices:core:read"
    )
      throw new Error();
    this.issuedBearer = null;
    const generation = this.generation;
    const ticket = randomUUID();
    return this.bounded(async (controller) => {
      this.pending.set(ticket, {
        client,
        generation,
        controller,
        current: input.current ?? (() => true),
      });
      try {
        const used = await this.keys.use({
          id: randomUUID(),
          reason: this.copy.reason,
          broker: BROKER,
          input: { ticket },
        });
        if (
          controller.signal.aborted ||
          this.client !== client ||
          this.generation !== generation ||
          used.state !== "completed" ||
          !(used.result instanceof Response)
        )
          throw new Error();
        const result = used.result;
        const body = await result.text();
        if (controller.signal.aborted || this.client !== client || this.generation !== generation)
          throw new Error();
        if (result.status === 200 && !result.redirected) {
          this.issuedBearer = parseTailnetToken(body, 0)?.value ?? null;
        }
        return { status: result.status, redirected: result.redirected, body };
      } finally {
        this.pending.delete(ticket);
      }
    }).finally(() => {
      this.pending.delete(ticket);
    });
  }

  async list(
    input: Parameters<TailnetSyntheticTransport["list"]>[0],
  ): Promise<{ status: number; redirected: boolean; body: string }> {
    const client = this.client;
    const generation = this.generation;
    if (
      !client ||
      input.url !== this.listUrl ||
      !input.url.startsWith(LIST_PREFIX) ||
      !/^https:\/\/api\.tailscale\.com\/api\/v2\/tailnet\/[^/]+\/devices$/.test(input.url) ||
      new URL(input.url).href !== input.url ||
      input.redirect !== "error" ||
      !input.bearer ||
      input.bearer !== this.issuedBearer ||
      /\s/.test(input.bearer)
    )
      throw new Error();
    return this.bounded(async (controller) => {
      const result = await this.send(input.url, {
        method: "GET",
        // i18n-exempt: HTTP authorization scheme, not display text
        headers: { authorization: `Bearer ${input.bearer}`, accept: "application/json" },
        redirect: "error",
        credentials: "omit",
        signal: controller.signal,
      });
      const body = await result.text();
      if (
        controller.signal.aborted ||
        this.client !== client ||
        this.generation !== generation ||
        input.url !== this.listUrl ||
        (input.bearer !== this.issuedBearer &&
          !result.redirected &&
          result.status !== 401 &&
          result.status !== 403)
      )
        throw new Error();
      return { status: result.status, redirected: result.redirected, body };
    });
  }

  clearNamespace(): void {
    this.invalidate();
    this.listUrl = null;
    this.issuedBearer = null;
  }

  selectNamespace(namespace: string): void {
    this.listUrl = `${LIST_PREFIX}${encodeURIComponent(namespace)}/devices`;
    this.issuedBearer = null;
  }

  reference(): string | null {
    return this.client?.ref ?? null;
  }
}
