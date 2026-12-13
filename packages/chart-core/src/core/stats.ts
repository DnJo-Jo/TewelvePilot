import type { Candle } from './types.ts';

/**
 * Statistics over candles[from..to] (inclusive indices, clamped). Pure; definitions are part of
 * the contract (DECISIONS.md D11):
 *
 * - open: first candle's open; close: last candle's close
 * - change = close - open; changePercent ("return %") = change / open * 100 (undefined if open is 0)
 * - high/low: extreme wick values in the range; highTime/lowTime: open time of the FIRST candle
 *   that reached them
 * - maxDrawdown: largest peak-to-trough decline of CLOSES within the range, as a fraction of the
 *   peak close: max over j of (max_{i<=j} close_i - close_j) / max_{i<=j} close_i. Wicks are not
 *   used. 0 when closes never fall below an earlier close in the range. Undefined for one candle.
 * - volatility: realized volatility PER BAR = sample standard deviation (n - 1) of the natural log
 *   returns ln(close_i / close_{i-1}) between ADJACENT buckets. A return across a gap (missing
 *   buckets) spans several bars and is skipped (counted in returnsSkippedForGaps). Not annualized:
 *   annualizing needs a trading calendar (24/7 crypto vs exchange hours) the chart does not know.
 *   Undefined with fewer than 2 usable returns.
 * - gaps / missingBars: gaps strictly INSIDE the range (between its candles), from `gapBefore`
 * - volume: sum over candles that HAVE volume; undefined if none do (unknown is never 0)
 * - volumeCoverage: fraction of candles with volume (1 = complete)
 * - vwap: Σ(typical × volume) / Σ volume with typical = (h + l + c) / 3, an approximation
 *   from bars, not trade-level VWAP; undefined without volume
 * - provisional / revised / backfilled: candle counts by integrity state
 * - includesUnconfirmed: true if any candle in range is still open
 */
export interface RangeStats {
  count: number;
  fromIndex: number;
  toIndex: number;
  firstTime: number;
  lastTime: number;
  open: number;
  close: number;
  high: number;
  highTime: number;
  low: number;
  lowTime: number;
  change: number;
  changePercent: number | undefined;
  range: number;
  maxDrawdown: { fraction: number; peak: number; peakTime: number; trough: number; troughTime: number } | undefined;
  volatility: number | undefined;
  volatilityReturns: number;
  returnsSkippedForGaps: number;
  gaps: number;
  missingBars: number;
  volume: number | undefined;
  volumeCoverage: number;
  vwap: number | undefined;
  tickCount: number;
  provisional: number;
  revised: number;
  backfilled: number;
  includesUnconfirmed: boolean;
}

export function computeRangeStats(candles: readonly Candle[], from = 0, to = candles.length - 1): RangeStats | null {
  const start = Math.max(0, Math.ceil(from));
  const end = Math.min(candles.length - 1, Math.floor(to));
  if (end < start) return null;

  const first = candles[start]!;
  const last = candles[end]!;
  let high = -Infinity;
  let highTime = first.time;
  let low = Infinity;
  let lowTime = first.time;
  let volume = 0;
  let withVolume = 0;
  let pv = 0;
  let tickCount = 0;
  let provisional = 0;
  let revised = 0;
  let backfilled = 0;
  let gaps = 0;
  let missingBars = 0;
  // Drawdown on closes.
  let peak = first.close;
  let peakTime = first.time;
  let dd: RangeStats['maxDrawdown'] = undefined;
  // Welford for log returns.
  let n = 0;
  let mean = 0;
  let m2 = 0;
  let skipped = 0;

  for (let i = start; i <= end; i++) {
    const c = candles[i]!;
    if (c.high > high) {
      high = c.high;
      highTime = c.time;
    }
    if (c.low < low) {
      low = c.low;
      lowTime = c.time;
    }
    tickCount += c.tickCount;
    if (!c.confirmed) provisional++;
    if (c.revised) revised++;
    if (c.backfilled) backfilled++;
    if (c.volume !== undefined) {
      volume += c.volume;
      withVolume++;
      pv += ((c.high + c.low + c.close) / 3) * c.volume;
    }
    if (i > start) {
      if (c.gapBefore > 0) {
        gaps++;
        missingBars += c.gapBefore;
        skipped++;
      } else {
        const prev = candles[i - 1]!.close;
        if (prev > 0 && c.close > 0) {
          const r = Math.log(c.close / prev);
          n++;
          const d = r - mean;
          mean += d / n;
          m2 += d * (r - mean);
        }
      }
      if (c.close > peak) {
        peak = c.close;
        peakTime = c.time;
      }
      const fraction = peak > 0 ? (peak - c.close) / peak : 0;
      if (!dd || fraction > dd.fraction) dd = { fraction, peak, peakTime, trough: c.close, troughTime: c.time };
    }
  }

  const count = end - start + 1;
  const change = last.close - first.open;
  return {
    count,
    fromIndex: start,
    toIndex: end,
    firstTime: first.time,
    lastTime: last.time,
    open: first.open,
    close: last.close,
    high,
    highTime,
    low,
    lowTime,
    change,
    changePercent: first.open === 0 ? undefined : (change / first.open) * 100,
    range: high - low,
    maxDrawdown: dd,
    volatility: n >= 2 ? Math.sqrt(m2 / (n - 1)) : undefined,
    volatilityReturns: n,
    returnsSkippedForGaps: skipped,
    gaps,
    missingBars,
    volume: withVolume ? volume : undefined,
    volumeCoverage: withVolume / count,
    vwap: withVolume && volume > 0 ? pv / volume : undefined,
    tickCount,
    provisional,
    revised,
    backfilled,
    includesUnconfirmed: provisional > 0,
  };
}
