/**
 * Slots counted in this process alone: what a Redis-backed limit falls back to while Redis can't
 * answer. Each pod then holds up to the cap itself. A slot not freed ends at its expiry.
 */
export class LocalSlots {
  private readonly held = new Map<string, Map<string, number>>();

  take(key: string, token: string, cap: number, ttlMs: number): boolean {
    const now = Date.now();
    const slots = this.held.get(key) ?? new Map<string, number>();
    for (const [t, until] of slots) if (until <= now) slots.delete(t);
    if (!slots.has(token) && slots.size >= cap) return false;
    slots.set(token, now + ttlMs);
    this.held.set(key, slots);
    return true;
  }

  rename(key: string, from: string, to: string): void {
    const slots = this.held.get(key);
    const until = slots?.get(from);
    if (!slots || until === undefined) return;
    slots.delete(from);
    slots.set(to, until);
  }

  free(key: string, token: string): void {
    const slots = this.held.get(key);
    slots?.delete(token);
    if (slots?.size === 0) this.held.delete(key);
  }
}
