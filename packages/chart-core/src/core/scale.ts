import type { Candle } from './types.ts';

export interface Extent {
  min: number;
  max: number;
}

/** Price extent (wick to wick) over candles[first..last], padded by `padding` of the span. */
export function priceExtent(candles: readonly Candle[], first: number, last: number, padding = 0.08): Extent | null {
  let min = Infinity;
  let max = -Infinity;
  for (let i = Math.max(0, first); i <= last && i < candles.length; i++) {
    const c = candles[i]!;
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  const span = max - min || Math.abs(max) * 0.01 || 1;
  return { min: min - span * padding, max: max + span * padding };
}

export function volumeMax(candles: readonly Candle[], first: number, last: number): number {
  let max = 0;
  for (let i = Math.max(0, first); i <= last && i < candles.length; i++) {
    const v = candles[i]!.volume;
    if (v !== undefined && v > max) max = v;
  }
  return max;
}

/** "Nice" axis ticks (1/2/5 × 10^k) covering [min, max] with at most `maxTicks` values. */
export function niceTicks(min: number, max: number, maxTicks = 8): number[] {
  if (!(max > min) || maxTicks < 2) return [];
  const raw = (max - min) / (maxTicks - 1);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? 10 * magnitude);
  const ticks: number[] = [];
  const decimals = Math.max(0, -Math.floor(Math.log10(step)) + 1);
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) {
    ticks.push(Number(v.toFixed(decimals)));
  }
  return ticks;
}

/**
 * Decimals a price was quoted with, tolerating provider float noise: a value within 1% of one
 * unit in the d-th decimal of a d-decimal number counts as d decimals (338.92001 → 2).
 */
function decimalsOf(value: number): number {
  for (let d = 0; d < 8; d++) {
    if (Math.abs(Number(value.toFixed(d)) - value) <= 0.01 * 10 ** -d) return d;
  }
  return 8;
}

/**
 * Display precision inferred from recent opens/closes: the most COMMON decimal count (ties → more
 * decimals), clamped to [2, 8]. The mode rather than the max, because a single noisy value
 * observed live from Twelve Data (e.g. 339.042206 for AAPL) must not force 6 decimals.
 */
export function inferPrecision(candles: readonly Candle[], sample = 50): number {
  const counts = new Map<number, number>();
  for (let i = Math.max(0, candles.length - sample); i < candles.length; i++) {
    const c = candles[i]!;
    for (const v of [c.open, c.close]) {
      const d = decimalsOf(v);
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
  }
  let best = 2;
  let bestCount = -1;
  for (const [d, n] of counts) {
    if (n > bestCount || (n === bestCount && d > best)) {
      best = d;
      bestCount = n;
    }
  }
  return Math.min(Math.max(best, 2), 8);
}
