/**
 * Core data model. All times are UTC epoch MILLISECONDS (integers recommended).
 * See DECISIONS.md for the rules behind every field.
 */

/** One price event fed into a series. */
export interface Tick {
  /** UTC epoch ms of the event. */
  time: number;
  price: number;
  /** Traded quantity of THIS event (a delta, never cumulative). Omit when unknown. */
  volume?: number;
  /**
   * Stable upstream identity, used for dedupe when present. It is optional: the public Twelve Data
   * price event has none. Without it, identity is the content key `symbol|time:price:volume`
   * (DECISIONS.md D2).
   */
  id?: string;
  /** Instrument; part of the content key. */
  symbol?: string;
}

/** A historical OHLC bar, e.g. from a REST backfill. */
export interface HistoryCandle {
  /** Bucket start, UTC epoch ms. Must be aligned to the series timeframe. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/**
 * Where a candle's values came from.
 * - `ticks`:   built only from live ticks
 * - `history`: taken from a backfill (authoritative)
 * - `merged`:  backfill bar for the still-open bucket, combined with live ticks
 */
export type CandleOrigin = 'ticks' | 'history' | 'merged';

export interface Candle {
  /** Bucket start, UTC epoch ms. */
  readonly time: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  /** Sum of tick volumes (or backfill volume). `undefined` = no volume information, NOT zero. */
  readonly volume: number | undefined;
  /** Number of live ticks accepted into this bucket (0 for pure history). */
  readonly tickCount: number;
  /** Time of the tick that set `open` (live ticks only). */
  readonly firstTickTime: number | undefined;
  /** Time of the tick that set `close` (live ticks only). */
  readonly lastTickTime: number | undefined;
  /**
   * The bucket has ended and its late-tick tolerance has passed (DECISIONS.md D6). A later correction
   * (a late tick, or history with different values) does not undo this; it sets `revised`.
   */
  readonly confirmed: boolean;
  readonly origin: CandleOrigin;
  /** Changed after it was confirmed (DECISIONS.md D7). */
  readonly revised: boolean;
  /** Number of changes applied after confirmation. */
  readonly revisions: number;
  /** Written or touched by a non-initial backfill, such as after a reconnect (DECISIONS.md D8). */
  readonly backfilled: boolean;
  /** Missing buckets between the previous candle and this one (0 for the first candle). Never filled. */
  readonly gapBefore: number;
}

/** A region written by mergeHistory(). */
export interface BackfillRegion {
  /** First and last bucket start touched. */
  readonly from: number;
  readonly to: number;
  readonly reason: string;
  readonly applied: number;
}

export type TickResult = 'accepted' | 'duplicate' | 'late' | 'invalid';

export interface SeriesCounters {
  /** Every call to addTick. */
  received: number;
  accepted: number;
  /** Same identity seen within the dedupe window. */
  duplicates: number;
  /**
   * Tick that was dropped as too late: older than the retention horizon (evicted or outside
   * `revisionWindowMs`), or aimed at a confirmed candle taken from authoritative history.
   */
  late: number;
  /** Subset of `late`: ticks for buckets older than the retention horizon (already evicted). */
  retentionDrops: number;
  /** Non-finite time/price, or negative/non-finite volume. */
  invalid: number;
  /** Accepted ticks that landed in a bucket other than the newest one. */
  revisions: number;
  /** Changes to already-confirmed candles (late ticks or differing history): candles marked revised. */
  corrections: number;
  /** Candles removed from the front by the retention limit. */
  evicted: number;
  /** Backfill candles applied. */
  historyApplied: number;
  /** Backfill candles rejected (misaligned, inconsistent OHLC, non-finite). */
  historyRejected: number;
  /** Times the series was cleared (timeframe switch / clear()). */
  resets: number;
}

export type SeriesChange =
  | { kind: 'tick'; index: number; result: 'append' | 'update' | 'revise' | 'insert' }
  | { kind: 'confirm'; upToIndex: number }
  | { kind: 'history'; applied: number; rejected: number }
  | { kind: 'evict'; count: number }
  | { kind: 'reset'; reason: 'clear' | 'timeframe' };

export type SeriesListener = (change: SeriesChange) => void;
