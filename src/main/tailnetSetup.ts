import { AsyncLocalStorage } from "node:async_hooks";
import { LocalApprovals, type FreshAuthentication } from "@core/secrets/approvals";
import { TailnetLocalSetup } from "@core/integrations/tailnetLocalSetup";
import type { TailnetProvider } from "@core/integrations/tailnetProvider";

type WindowContext = { document: object; current: () => boolean };

type Reasons = { configure: string; enable: string; disable: string; remove: string };

export class TailnetWindowSetup {
  private readonly context = new AsyncLocalStorage<WindowContext>();
  private readonly setup: TailnetLocalSetup;

  constructor(
    provider: TailnetProvider,
    authentication: FreshAuthentication | undefined,
    reasons: Reasons,
  ) {
    const local = new LocalApprovals(authentication);
    this.setup = new TailnetLocalSetup(
      provider,
      local,
      () => {
        const context = this.context.getStore();
        return context?.current() ? context.document : null;
      },
      reasons,
    );
  }

  configure(
    context: WindowContext,
    clientId: string,
    clientSecret: string,
    dedicatedReadOnlyClient: boolean,
  ): Promise<boolean> {
    if (!dedicatedReadOnlyClient) return Promise.resolve(false);
    return this.context.run(context, () =>
      this.setup.configure({
        clientId,
        clientSecret: Buffer.from(clientSecret, "utf8"),
        dedicatedReadOnlyClient: true,
      }),
    );
  }

  enable(context: WindowContext, network: string): Promise<boolean> {
    return this.context.run(context, () => this.setup.enable(network));
  }

  disable(context: WindowContext): Promise<boolean> {
    return this.context.run(context, () => this.setup.disable());
  }

  remove(context: WindowContext): Promise<boolean> {
    return this.context.run(context, () => this.setup.remove());
  }
}
