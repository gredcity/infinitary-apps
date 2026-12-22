export class HomeResourcePermission {
  private enabled = false;
  private revision = 0;
  private readonly listeners = new Set<() => void>();

  state(): { enabled: boolean; revision: number } {
    return { enabled: this.enabled, revision: this.revision };
  }

  set(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.revision++;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
