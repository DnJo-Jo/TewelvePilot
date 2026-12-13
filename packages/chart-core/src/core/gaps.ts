import type { Candle } from './types.ts';

/**
 * Gaps are NOT stored as synthetic candles (DECISIONS.md D10). A gap exists before candle i
 * when candles[i].time - candles[i-1].time > timeframe.
 */
export interface Gap {
  /** Index of the first candle after the gap. */
  index: number;
  /** Number of empty buckets. */
  missingBuckets: number;
  fromTime: number;
  toTime: number;
}

export function findGaps(candles: readonly Candle[], timeframeMs: number, from = 1, to = candles.length - 1): Gap[] {
  const gaps: Gap[] = [];
  for (let i = Math.max(1, from); i <= to && i < candles.length; i++) {
    const prev = candles[i - 1]!;
    const cur = candles[i]!;
    const missing = Math.round((cur.time - prev.time) / timeframeMs) - 1;
    if (missing > 0) gaps.push({ index: i, missingBuckets: missing, fromTime: prev.time + timeframeMs, toTime: cur.time });
  }
  return gaps;
}
