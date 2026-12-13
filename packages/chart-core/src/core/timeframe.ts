/** Timeframes are fixed durations in milliseconds, aligned to the UTC epoch. */

const UNIT_MS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 } as const;
type Unit = keyof typeof UNIT_MS;

/** Parse "1m", "15m", "4h", "1d", "30s" into milliseconds. Throws on invalid input. */
export function parseTimeframe(input: string): number {
  const match = /^(\d+)([smhdw])$/.exec(input.trim());
  if (!match) throw new RangeError(`Invalid timeframe "${input}" (expected e.g. 1m, 5m, 1h, 1d)`);
  const count = Number(match[1]);
  if (count <= 0) throw new RangeError(`Timeframe must be positive: "${input}"`);
  return count * UNIT_MS[match[2] as Unit];
}

export function formatTimeframe(ms: number): string {
  for (const unit of ['w', 'd', 'h', 'm', 's'] as const) {
    if (ms % UNIT_MS[unit] === 0) return `${ms / UNIT_MS[unit]}${unit}`;
  }
  return `${ms}ms`;
}

export function assertTimeframe(ms: number): void {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new RangeError(`Timeframe must be a positive integer of ms, got ${ms}`);
}

/**
 * Start of the bucket containing `time`. Buckets are [start, start + tf).
 * A tick exactly on a boundary belongs to the NEW bucket. Works for negative times.
 * Note: weekly buckets align to the epoch (Thursday 1970-01-01), not to Monday.
 */
export function bucketStart(time: number, timeframeMs: number): number {
  return Math.floor(time / timeframeMs) * timeframeMs;
}
