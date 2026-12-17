import { randomUUID } from "node:crypto";
import { httpSecretBroker } from "../secrets/httpBroker";
import type { IntegrationKeys } from "./secrets";
import type { TailnetSyntheticTransport } from "./tailnetAuthorization";

const TOKEN_URL = "https://api.tailscale.com/api/v2/oauth/token";
const LIST_PREFIX = "https://api.tailscale.com/api/v2/tailnet/";
const BROKER = "tailscale-inventory-client";

type Client = { id: string; ref: string };
type Request = Parameters<TailnetSyntheticTransport["exchange"]>[0];

/** A dedicated client's secret stays in Secrets; the broker applies it only to the token exchange. */
export class TailnetProtectedTransport implements TailnetSyntheticTransport {
  private client: Client | null = null;
  private generation = 0;
  private listUrl: string | null = null;
  private issuedBearer: string | null = null;
  private readonly pending = new Map<string, Client>();

  constructor(
    private readonly keys: IntegrationKeys,
    private readonly send: (url: string, init: RequestInit) => Promise<Response>,
    private readonly copy: { label: string; operation: string; result: string; reason: string },
  ) {
    keys.registerBroker(
      httpSecretBroker({
        id: BROKER,
        label: copy.label,
        signIn: true,
        resolve: (input) => {
          if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
          const ticket = input.ticket;
          if (typeof ticket !== "string") return undefined;
          const client = this.pending.get(ticket);
          if (!client || this.client !== client) return undefined;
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
        send,
      }),
    );
  }

  async setDedicatedClient(input: {
    id: string;
    secret: Buffer;
    readOnlyClient: true;
  }): Promise<boolean> {
    const generation = ++this.generation;
    const previous = this.client;
    this.client = null;
    this.listUrl = null;
    this.issuedBearer = null;
    let ref: string | undefined;
    try {
      if (previous) await this.keys.forgetHidden(previous.ref);
      if (
        !input.id.trim() ||
        input.id !== input.id.trim() ||
        input.readOnlyClient !== true ||
        !input.secret.length ||
        !this.keys.shown()
      )
        return false;
      ref = await this.keys.keepHidden({
        label: this.copy.label,
        value: input.secret,
      });
    } finally {
      input.secret.fill(0);
    }
    if (!ref) return false;
    if (generation !== this.generation) {
      await this.keys.forgetHidden(ref);
      return false;
    }
    this.client = { id: input.id, ref };
    return true;
  }

  async removeClient(): Promise<void> {
    ++this.generation;
    const previous = this.client;
    this.client = null;
    this.listUrl = null;
    this.issuedBearer = null;
    if (previous) await this.keys.forgetHidden(previous.ref);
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
    const ticket = randomUUID();
    this.pending.set(ticket, client);
    try {
      const used = await this.keys.use({
        id: randomUUID(),
        reason: this.copy.reason,
        broker: BROKER,
        input: { ticket },
      });
      if (
        this.client !== client ||
        used.state !== "completed" ||
        !(used.result instanceof Response)
      )
        throw new Error();
      const result = used.result;
      const body = await result.text();
      if (this.client !== client) throw new Error();
      if (
        result.status === 200 &&
        !result.redirected &&
        !body.includes("\\") &&
        (body.match(/"scope"\s*:/g)?.length ?? 0) <= 1
      ) {
        const parsed: unknown = JSON.parse(body);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const fields = parsed as Record<string, unknown>;
          if (
            typeof fields.access_token === "string" &&
            fields.access_token &&
            !/\s/.test(fields.access_token) &&
            typeof fields.token_type === "string" &&
            fields.token_type.toLowerCase() === "bearer" &&
            typeof fields.expires_in === "number" &&
            Number.isFinite(fields.expires_in) &&
            fields.expires_in > 0 &&
            (!Object.hasOwn(fields, "scope") || fields.scope === "devices:core:read")
          )
            this.issuedBearer = fields.access_token;
        }
      }
      return { status: result.status, redirected: result.redirected, body };
    } finally {
      this.pending.delete(ticket);
    }
  }

  async list(
    input: Parameters<TailnetSyntheticTransport["list"]>[0],
  ): Promise<{ status: number; redirected: boolean; body: string }> {
    const client = this.client;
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
    const result = await this.send(input.url, {
      method: "GET",
      // i18n-exempt: HTTP authorization scheme, not display text
      headers: { authorization: `Bearer ${input.bearer}`, accept: "application/json" },
      redirect: "error",
      credentials: "omit",
    });
    const body = await result.text();
    if (this.client !== client || input.bearer !== this.issuedBearer || input.url !== this.listUrl)
      throw new Error();
    return { status: result.status, redirected: result.redirected, body };
  }

  selectNamespace(namespace: string): void {
    this.listUrl = `${LIST_PREFIX}${encodeURIComponent(namespace)}/devices`;
    this.issuedBearer = null;
  }

  reference(): string | null {
    return this.client?.ref ?? null;
  }
}
