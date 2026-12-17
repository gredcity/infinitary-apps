import { randomUUID } from "node:crypto";
import {
  parseTailnetDevices,
  TailnetInventoryController,
  type TailnetInventoryResult,
} from "./tailnetInventory";

const ORIGIN = "https://api.tailscale.com";
const SCOPE = "devices:core:read";

type Response = { status: number; redirected: boolean; body: string };
export type TailnetSyntheticTransport = {
  exchange(input: {
    url: string;
    credential: string;
    form: { grant_type: "client_credentials"; scope: "devices:core:read" };
    redirect: "error";
  }): Promise<Response>;
  list(input: { url: string; bearer: string; redirect: "error" }): Promise<Response>;
};

type Pending = { namespace: string; credential: string; revision: string };

export function validApiTailnetId(value: string): boolean {
  if (!value || value.trim() !== value || ["-", ".", ".."].includes(value)) return false;
  try {
    encodeURIComponent(value);
    return true;
  } catch {
    return false;
  }
}

/** This owner is not registered for production until credential custody and setup are available. */
export class TailnetAuthorization {
  private pending: Pending | null = null;
  private token: { value: string; expires: number; revision: string } | null = null;
  readonly inventory: TailnetInventoryController;

  constructor(
    private readonly transport: TailnetSyntheticTransport,
    private readonly now: () => number,
  ) {
    this.inventory = new TailnetInventoryController((namespace) => this.fetchCurrent(namespace));
  }

  revoke(): void {
    this.pending = null;
    this.token = null;
    this.inventory.replaceVerified(null);
  }

  async optIn(namespace: string, credential: string): Promise<TailnetInventoryResult> {
    this.revoke();
    if (!validApiTailnetId(namespace) || !credential) return this.unavailable();
    const pending = { namespace, credential, revision: randomUUID() };
    this.pending = pending;
    try {
      const body = await this.fetchCurrent(namespace);
      if (this.pending !== pending) return this.unavailable();
      const devices = parseTailnetDevices(body);
      if (!devices) return { kind: "error", reason: "invalid-inventory" };
      this.inventory.replaceVerified(namespace);
      const selection = this.inventory.selection();
      if (!selection) return this.unavailable();
      return { kind: "success", selection, devices };
    } catch {
      return this.pending === pending
        ? { kind: "error", reason: "authorization-failed" }
        : this.unavailable();
    }
  }

  private async fetchCurrent(namespace: string): Promise<unknown> {
    const pending = this.pending;
    if (!pending || pending.namespace !== namespace) throw new Error();
    let token = this.token;
    if (!token || token.revision !== pending.revision || token.expires <= this.now()) {
      try {
        const response = await this.transport.exchange({
          url: `${ORIGIN}/api/v2/oauth/token`,
          credential: pending.credential,
          form: { grant_type: "client_credentials", scope: SCOPE },
          redirect: "error",
        });
        if (this.pending !== pending || response.status !== 200 || response.redirected)
          throw new Error();
        if (response.body.includes("\\") || (response.body.match(/"scope"\s*:/g)?.length ?? 0) > 1)
          throw new Error();
        const body: unknown = JSON.parse(response.body);
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
        const fields = body as Record<string, unknown>;
        if (
          typeof fields.access_token !== "string" ||
          !fields.access_token ||
          /\s/.test(fields.access_token) ||
          typeof fields.token_type !== "string" ||
          fields.token_type.toLowerCase() !== "bearer" ||
          typeof fields.expires_in !== "number" ||
          !Number.isFinite(fields.expires_in) ||
          fields.expires_in <= 0 ||
          (Object.hasOwn(fields, "scope") && fields.scope !== SCOPE)
        )
          throw new Error();
        token = {
          value: fields.access_token,
          expires: this.now() + fields.expires_in * 1000,
          revision: pending.revision,
        };
        if (!Number.isSafeInteger(token.expires)) throw new Error();
        this.token = token;
      } catch (error) {
        if (this.pending === pending) this.revoke();
        throw error;
      }
    }
    const response = await this.transport.list({
      url: `${ORIGIN}/api/v2/tailnet/${encodeURIComponent(namespace)}/devices`,
      bearer: token.value,
      redirect: "error",
    });
    if (
      this.pending !== pending ||
      this.token !== token ||
      token.expires <= this.now() ||
      response.status !== 200 ||
      response.redirected
    )
      throw new Error();
    return JSON.parse(response.body) as unknown;
  }

  private unavailable(): TailnetInventoryResult {
    return { kind: "unavailable", reason: "authorization-unavailable" };
  }
}
