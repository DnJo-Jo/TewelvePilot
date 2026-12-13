import { bucketStart } from './timeframe.ts';
import type { Candle, HistoryCandle } from './types.ts';

/**
 * Aggregate candles into a coarser timeframe (must be a whole multiple of the source).
 * open = first, close = last, high = max, low = min, volume = sum (undefined if none known),
 * tickCount = sum. `confirmed` is true only if every source candle was confirmed; `revised` and
 * `backfilled` if any was; `revisions` = sum. `gapBefore` is recomputed by the series.
 */
export function resample(candles: readonly Candle[], timeframeMs: number): Candle[] {
  const out: Array<{ -readonly [K in keyof Candle]: Candle[K] }> = [];
  for (const c of candles) {
    const time = bucketStart(c.time, timeframeMs);
    const cur = out[out.length - 1];
    if (!cur || cur.time !== time) {
      out.push({ ...c, time });
      continue;
    }
    cur.high = Math.max(cur.high, c.high);
    cur.low = Math.min(cur.low, c.low);
    cur.close = c.close;
    cur.lastTickTime = c.lastTickTime ?? cur.lastTickTime;
    cur.firstTickTime = cur.firstTickTime ?? c.firstTickTime;
    cur.volume = cur.volume === undefined ? c.volume : c.volume === undefined ? cur.volume : cur.volume + c.volume;
    cur.tickCount += c.tickCount;
    cur.confirmed = cur.confirmed && c.confirmed;
    cur.revised = cur.revised || c.revised;
    cur.revisions += c.revisions;
    cur.backfilled = cur.backfilled || c.backfilled;
    if (cur.origin !== c.origin) cur.origin = 'merged';
  }
  return out;
}

/**
 * Aggregate backfill bars into a coarser, epoch-aligned timeframe before mergeHistory().
 * Used when a provider's native bars are offset from the UTC grid (e.g. US-equity 1h bars
 * start at :30), by fetching a finer aligned interval and aggregating up. Input need not be sorted.
 */
export function aggregateHistory(bars: readonly HistoryCandle[], timeframeMs: number): HistoryCandle[] {
  const sorted = [...bars].sort((a, b) => a.time - b.time);
  const out: HistoryCandle[] = [];
  for (const b of sorted) {
    const time = bucketStart(b.time, timeframeMs);
    const cur = out[out.length - 1];
    if (!cur || cur.time !== time) {
      out.push({ ...b, time });
      continue;
    }
    cur.high = Math.max(cur.high, b.high);
    cur.low = Math.min(cur.low, b.low);
    cur.close = b.close;
    if (b.volume !== undefined) cur.volume = (cur.volume ?? 0) + b.volume;
  }
  return out;
}
