import { createHash, randomUUID } from "node:crypto";
import type { LocalApprovals } from "../secrets/approvals";
import type { TailnetClientSetup, TailnetProvider } from "./tailnetProvider";

/** The host supplies the identity of the authenticated local window and its current document. */
export type LocalWindow = () => object | null;

type Reasons = { configure: string; enable: string; disable: string; remove: string };

/** Not registered on any dispatcher: the host must provide a verified local-window context. */
export class TailnetLocalSetup {
  private generation = 0;

  constructor(
    private readonly provider: TailnetProvider,
    private readonly approvals: LocalApprovals,
    private readonly localWindow: LocalWindow,
    private readonly reasons: Reasons,
    private readonly now: () => number = Date.now,
    /** A separate window must still hold the requesting document after system confirmation. */
    private readonly documentReady?: () => Promise<boolean>,
  ) {}

  private current(generation: number, revision: number, window: object | null): boolean {
    return (
      window !== null &&
      this.generation === generation &&
      this.provider.revision() === revision &&
      this.localWindow() === window
    );
  }

  private async confirm(
    kind: keyof Reasons,
    digest: string,
    generation: number,
    revision: number,
    window: object | null,
  ): Promise<boolean> {
    if (!this.current(generation, revision, window)) return false;
    const subject = `tailnet-${kind}-${randomUUID()}`;
    const proof = await this.approvals.confirm(
      subject,
      digest,
      this.now() + 60_000,
      this.reasons[kind],
    );
    return (
      !!proof &&
      this.current(generation, revision, window) &&
      (!this.documentReady || (await this.documentReady())) &&
      this.current(generation, revision, window) &&
      this.approvals.consume(proof, subject, digest)
    );
  }

  async configure(input: TailnetClientSetup): Promise<boolean> {
    const generation = ++this.generation;
    const revision = this.provider.revision();
    const window = this.localWindow();
    const secret = Buffer.from(input.clientSecret);
    const clientId = input.clientId;
    const dedicatedReadOnlyClient = input.dedicatedReadOnlyClient;
    input.clientSecret.fill(0);
    try {
      if (!window || dedicatedReadOnlyClient !== true) return false;
      const digest = createHash("sha256")
        .update(clientId)
        .update("\0")
        .update(secret)
        .digest("hex");
      if (
        !(await this.confirm("configure", digest, generation, revision, window)) ||
        !this.current(generation, revision, window)
      )
        return false;
      return await this.provider.configure(
        { clientId, dedicatedReadOnlyClient, clientSecret: secret },
        () => this.generation === generation && this.localWindow() === window,
      );
    } finally {
      secret.fill(0);
    }
  }

  async enable(apiTailnetId: string): Promise<boolean> {
    const generation = ++this.generation;
    const revision = this.provider.revision();
    const window = this.localWindow();
    const digest = createHash("sha256").update(apiTailnetId).digest("hex");
    if (
      !(await this.confirm("enable", digest, generation, revision, window)) ||
      !this.current(generation, revision, window)
    )
      return false;
    return (
      (
        await this.provider.enable(
          apiTailnetId,
          () => this.generation === generation && this.localWindow() === window,
        )
      ).kind === "success"
    );
  }

  async disable(): Promise<boolean> {
    const generation = ++this.generation;
    const revision = this.provider.revision();
    const window = this.localWindow();
    if (
      !(await this.confirm("disable", "disable", generation, revision, window)) ||
      !this.current(generation, revision, window)
    )
      return false;
    return this.provider.disable();
  }

  async remove(): Promise<boolean> {
    const generation = ++this.generation;
    const revision = this.provider.revision();
    const window = this.localWindow();
    if (
      !(await this.confirm("remove", "remove", generation, revision, window)) ||
      !this.current(generation, revision, window)
    )
      return false;
    return this.provider.remove();
  }
}
