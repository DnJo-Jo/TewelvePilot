/** Bounded FIFO set of recently seen identities. Capacity 0 disables dedupe. */
export class DedupeWindow {
  readonly capacity: number;
  private readonly keys = new Set<string>();

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 0) throw new RangeError('dedupeWindow must be an integer >= 0');
    this.capacity = capacity;
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  add(key: string): void {
    if (this.capacity === 0) return;
    this.keys.add(key);
    if (this.keys.size > this.capacity) {
      // Set iterates in insertion order: the first key is the oldest.
      const oldest = this.keys.values().next().value as string;
      this.keys.delete(oldest);
    }
  }

  clear(): void {
    this.keys.clear();
  }

  get size(): number {
    return this.keys.size;
  }
}

/**
 * Identity for dedupe (DECISIONS.md D2): the upstream id when present, otherwise the content key
 * `symbol|time:price:volume`. Trade-off: two genuinely identical events (same symbol, time, price and
 * volume) inside the dedupe window are merged into one, and the second is counted as a duplicate.
 */
export function tickIdentity(tick: { id?: string; symbol?: string; time: number; price: number; volume?: number }): string {
  return tick.id ?? `${tick.symbol ?? ''}|${tick.time}:${tick.price}:${tick.volume ?? ''}`;
}
