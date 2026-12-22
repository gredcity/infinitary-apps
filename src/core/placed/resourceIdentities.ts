type IdentityAnswer = string | null;
type Entry = { generation: number; identity?: IdentityAnswer };

/** Identity hashes stay inside the owner; callers receive only ephemeral group numbers. */
export class ResourceIdentities {
  private readonly entries = new Map<string, Entry>();
  private nextGeneration = 0;

  invalidate(endpoint: string): void {
    this.entries.set(endpoint, { generation: ++this.nextGeneration });
  }

  async refresh(
    endpoint: string,
    allowed: boolean,
    supported: boolean,
    read: () => Promise<IdentityAnswer>,
  ): Promise<void> {
    this.invalidate(endpoint);
    const entry = this.entries.get(endpoint);
    if (!entry || !allowed || !supported) return;
    let identity: IdentityAnswer;
    try {
      identity = await read();
    } catch {
      identity = null;
    }
    if (this.entries.get(endpoint) !== entry) return;
    entry.identity = identity && /^[a-f0-9]{64}$/.test(identity) ? identity : null;
  }

  groups(endpoints: readonly string[]): {
    groups: { endpoint: string; group: number | null }[];
    partial: boolean;
  } {
    const numbers = new Map<string, number>();
    let partial = false;
    const groups = endpoints.map((endpoint) => {
      const identity = this.entries.get(endpoint)?.identity;
      if (!identity) {
        partial = true;
        return { endpoint, group: null };
      }
      if (!numbers.has(identity)) numbers.set(identity, numbers.size + 1);
      return { endpoint, group: numbers.get(identity) ?? null };
    });
    return { groups, partial: partial || endpoints.length === 0 };
  }
}
