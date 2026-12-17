import { createHash, randomUUID } from "node:crypto";
import type { LocalApprovals } from "../secrets/approvals";
import type { TailnetClientSetup, TailnetProvider } from "./tailnetProvider";

/** The host must bind this fact to its authenticated local window, never to a caller-supplied value. */
export type LocalWindow = () => boolean;

type Reasons = { configure: string; enable: string; disable: string; remove: string };

/** Not registered on any dispatcher: the host must provide a verified local-window context. */
export class TailnetLocalSetup {
  constructor(
    private readonly provider: TailnetProvider,
    private readonly approvals: LocalApprovals,
    private readonly localWindow: LocalWindow,
    private readonly reasons: Reasons,
    private readonly now: () => number = Date.now,
  ) {}

  private async confirm(kind: keyof Reasons, digest: string): Promise<boolean> {
    if (!this.localWindow()) return false;
    const subject = `tailnet-${kind}-${randomUUID()}`;
    const proof = await this.approvals.confirm(
      subject,
      digest,
      this.now() + 60_000,
      this.reasons[kind],
    );
    return !!proof && this.localWindow() && this.approvals.consume(proof, subject, digest);
  }

  async configure(input: TailnetClientSetup): Promise<boolean> {
    const secret = Buffer.from(input.clientSecret);
    const clientId = input.clientId;
    const dedicatedReadOnlyClient = input.dedicatedReadOnlyClient;
    input.clientSecret.fill(0);
    try {
      if (!this.localWindow() || dedicatedReadOnlyClient !== true) return false;
      const digest = createHash("sha256")
        .update(clientId)
        .update("\0")
        .update(secret)
        .digest("hex");
      if (!(await this.confirm("configure", digest))) return false;
      return await this.provider.configure({
        clientId,
        dedicatedReadOnlyClient,
        clientSecret: secret,
      });
    } finally {
      secret.fill(0);
    }
  }

  async enable(apiTailnetId: string): Promise<boolean> {
    const digest = createHash("sha256").update(apiTailnetId).digest("hex");
    if (!(await this.confirm("enable", digest))) return false;
    return (await this.provider.enable(apiTailnetId)).kind === "success";
  }

  async disable(): Promise<boolean> {
    if (!(await this.confirm("disable", "disable"))) return false;
    return this.provider.disable();
  }

  async remove(): Promise<boolean> {
    if (!(await this.confirm("remove", "remove"))) return false;
    return this.provider.remove();
  }
}
