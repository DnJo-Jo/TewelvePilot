/**
 * Data-integrity layer (WOW 1), pure part: a report of everything the series dropped, revised or
 * backfilled, and a plain-language explanation of one candle's state. The scene builder draws the
 * states; this module says what they mean. No DOM, no clock (the caller passes `now`).
 */
import { formatDuration, formatFullTime } from './format.ts';
import type { BackfillRegion, Candle, SeriesCounters } from './types.ts';

export type IntegrityState = 'provisional' | 'confirmed' | 'revised';

export interface IntegrityReport {
  /** Ticks offered to the series / accepted. */
  received: number;
  accepted: number;
  /** Ticks dropped as duplicates (same id, or same symbol|time|price|volume within the window). */
  duplicatesDropped: number;
  /** Ticks dropped as too late (includes retentionDrops). */
  lateTicks: number;
  /** Late ticks for buckets already evicted by retention. */
  retentionDrops: number;
  invalidTicks: number;
  /** Changes applied to already-confirmed candles (late ticks or differing history), all time. */
  corrections: number;
  /** Candles currently held, by state. */
  candles: number;
  provisional: number;
  confirmed: number;
  revised: number;
  backfilledCandles: number;
  /** Gaps (runs of missing buckets) between held candles, and the buckets they hide. */
  gaps: number;
  missingBars: number;
  /** Backfill regions recorded after reconnects (most recent 64). */
  backfills: number;
  /** Candles removed by the retention limit. */
  evicted: number;
  historyApplied: number;
  historyRejected: number;
  /** received === accepted + duplicates + late + invalid (should always be true). */
  balanced: boolean;
}

export function integrityState(c: Candle): IntegrityState {
  return !c.confirmed ? 'provisional' : c.revised ? 'revised' : 'confirmed';
}

export function buildIntegrityReport(counters: SeriesCounters, candles: readonly Candle[], backfills: readonly BackfillRegion[]): IntegrityReport {
  let provisional = 0;
  let revised = 0;
  let backfilledCandles = 0;
  let gaps = 0;
  let missingBars = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i]!;
    if (!c.confirmed) provisional++;
    else if (c.revised) revised++;
    if (c.backfilled) backfilledCandles++;
    if (i > 0 && c.gapBefore > 0) {
      gaps++;
      missingBars += c.gapBefore;
    }
  }
  return {
    received: counters.received,
    accepted: counters.accepted,
    duplicatesDropped: counters.duplicates,
    lateTicks: counters.late,
    retentionDrops: counters.retentionDrops,
    invalidTicks: counters.invalid,
    corrections: counters.corrections,
    candles: candles.length,
    provisional,
    confirmed: candles.length - provisional,
    revised,
    backfilledCandles,
    gaps,
    missingBars,
    backfills: backfills.length,
    evicted: counters.evicted,
    historyApplied: counters.historyApplied,
    historyRejected: counters.historyRejected,
    balanced: counters.received === counters.accepted + counters.duplicates + counters.late + counters.invalid,
  };
}

/**
 * Why a candle looks the way it does, as short lines for a tooltip. `now` (server-aligned ms) is
 * only used for the "closes in" countdown of a forming candle; omit it to leave that out.
 */
export function explainCandle(c: Candle, timeframeMs: number, now?: number): string[] {
  const lines: string[] = [];
  const end = c.time + timeframeMs;
  const state = integrityState(c);
  if (state === 'provisional') {
    const left = now === undefined ? '' : end > now ? `, closes in ${formatCountdown(end - now)}` : ', waiting for confirmation';
    lines.push(`Forming: bucket still open, values can change${left}.`);
  } else if (state === 'revised') {
    lines.push(`Revised ×${c.revisions}: changed after it was confirmed (late tick or corrected history).`);
  } else {
    lines.push(c.origin === 'ticks' ? 'Confirmed: built from live ticks; final.' : c.origin === 'history' ? 'Confirmed: from provider history; final.' : 'Confirmed: live ticks reconciled with history; final.');
  }
  if (c.backfilled) lines.push('Backfilled: refetched from history after a reconnect.');
  if (c.gapBefore > 0) lines.push(`Gap before: ${c.gapBefore} missing bar${c.gapBefore === 1 ? '' : 's'} (${formatDuration(c.gapBefore * timeframeMs)}), no data, nothing invented.`);
  if (c.volume === undefined) lines.push('Volume unknown (not reported by the feed), not zero.');
  lines.push(`${formatFullTime(c.time, timeframeMs)} · ${c.tickCount} tick${c.tickCount === 1 ? '' : 's'}`);
  return lines;
}

/** "m:ss" or "h:mm:ss" for a countdown. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
