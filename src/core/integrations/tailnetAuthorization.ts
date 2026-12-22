import { randomUUID } from "node:crypto";
import {
  parseTailnetDevices,
  TailnetInventoryController,
  type TailnetInventoryResult,
} from "./tailnetInventory";
import { parseTailnetToken } from "./tailnetToken";

class AuthorizationDenied extends Error {}

const ORIGIN = "https://api.tailscale.com";
const SCOPE = "devices:core:read";

type Response = { status: number; redirected: boolean; body: string };
export type TailnetSyntheticTransport = {
  exchange(input: {
    url: string;
    credential: string;
    form: { grant_type: "client_credentials"; scope: "devices:core:read" };
    redirect: "error";
    current?: () => boolean;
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

export class TailnetAuthorization {
  private pending: Pending | null = null;
  private token: { value: string; expires: number; revision: string } | null = null;
  readonly inventory: TailnetInventoryController;

  constructor(
    private readonly transport: TailnetSyntheticTransport,
    private readonly now: () => number,
    private readonly onDenied: () => void = () => {},
  ) {
    this.inventory = new TailnetInventoryController((namespace) => this.fetchCurrent(namespace));
  }

  revoke(): void {
    this.pending = null;
    this.token = null;
    this.inventory.replaceVerified(null);
  }

  private deny(): void {
    this.onDenied();
    this.revoke();
  }

  async optIn(
    namespace: string,
    credential: string,
    current: () => boolean = () => true,
    beforeActivate: () => void = () => {},
  ): Promise<TailnetInventoryResult> {
    this.revoke();
    if (!current() || !validApiTailnetId(namespace) || !credential) return this.unavailable();
    const pending = { namespace, credential, revision: randomUUID() };
    this.pending = pending;
    try {
      const body = await this.fetchCurrent(namespace, current);
      if (this.pending !== pending || !current()) return this.unavailable();
      const devices = parseTailnetDevices(body);
      if (!devices) return { kind: "error", reason: "invalid-inventory" };
      const readAt = this.now();
      beforeActivate();
      if (this.pending !== pending || !current()) return this.unavailable();
      this.inventory.replaceVerified(namespace, devices, readAt);
      const selection = this.inventory.selection();
      if (!selection) return this.unavailable();
      return { kind: "success", selection, devices };
    } catch {
      return this.pending === pending
        ? { kind: "error", reason: "authorization-failed" }
        : this.unavailable();
    }
  }

  private async fetchCurrent(
    namespace: string,
    current: () => boolean = () => true,
  ): Promise<unknown> {
    const pending = this.pending;
    if (!current() || !pending || pending.namespace !== namespace) throw new Error();
    let token = this.token;
    if (!token || token.revision !== pending.revision || token.expires <= this.now()) {
      try {
        const response = await this.transport.exchange({
          url: `${ORIGIN}/api/v2/oauth/token`,
          credential: pending.credential,
          form: { grant_type: "client_credentials", scope: SCOPE },
          redirect: "error",
          current,
        });
        if (this.pending !== pending || !current()) throw new Error();
        if (
          response.redirected ||
          (response.status >= 400 && response.status < 500 && response.status !== 429)
        )
          throw new AuthorizationDenied();
        if (response.status !== 200) throw new Error();
        const parsed = parseTailnetToken(response.body, this.now());
        if (!parsed) throw new AuthorizationDenied();
        token = { ...parsed, revision: pending.revision };
        this.token = token;
      } catch (error) {
        if (this.pending === pending && error instanceof AuthorizationDenied) this.deny();
        throw error;
      }
    }
    if (!current()) throw new Error();
    const response = await this.transport.list({
      url: `${ORIGIN}/api/v2/tailnet/${encodeURIComponent(namespace)}/devices`,
      bearer: token.value,
      redirect: "error",
    });
    if (
      this.pending === pending &&
      (response.redirected || response.status === 401 || response.status === 403)
    ) {
      this.deny();
      throw new AuthorizationDenied();
    }
    if (
      this.pending !== pending ||
      !current() ||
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
