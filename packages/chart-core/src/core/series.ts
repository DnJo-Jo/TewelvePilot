import { DedupeWindow, tickIdentity } from './dedupe.ts';
import { resample } from './resample.ts';
import {
  CandleStore,
  FLAG_BACKFILLED,
  FLAG_CONFIRMED,
  FLAG_REVISED,
  ORIGIN_HISTORY,
  ORIGIN_MERGED,
  ORIGIN_TICKS,
  type CandleColumns,
  type Row,
} from './store.ts';
import { assertTimeframe, bucketStart, parseTimeframe } from './timeframe.ts';
import type {
  BackfillRegion,
  Candle,
  CandleOrigin,
  HistoryCandle,
  SeriesChange,
  SeriesCounters,
  SeriesListener,
  Tick,
  TickResult,
} from './types.ts';

export interface SeriesOptions {
  /** Timeframe in ms, or a string like "1m" / "1h" / "1d". */
  timeframe: number | string;
  /** Retention: oldest candles beyond this are evicted, and ticks for evicted buckets are dropped. Default 10 000. */
  maxCandles?: number;
  /** Number of recent tick identities remembered for dedupe. Default 4096, 0 = off. */
  dedupeWindow?: number;
  /**
   * How long after a bucket ends it stays provisional. Default 0: a bucket is confirmed as soon as
   * any event at or after its end is observed.
   */
  lateToleranceMs?: number;
  /**
   * Retention for revisions: a tick for a bucket that ended more than this long before the watermark
   * is dropped as late instead of revising the candle. Default Infinity (any retained candle can be revised).
   */
  revisionWindowMs?: number;
}

export interface MergeOptions {
  /**
   * Why this backfill happened. 'initial' (the default) is the first load. Any other reason,
   * e.g. 'reconnect' or 'reconcile', marks the touched candles `backfilled` (DECISIONS.md D8).
   */
  reason?: string;
}

const DEFAULT_MAX_CANDLES = 10_000;
const DEFAULT_DEDUPE_WINDOW = 4_096;
const MAX_BACKFILL_REGIONS = 64;
const ORIGINS: readonly CandleOrigin[] = ['ticks', 'history', 'merged'];

function emptyCounters(): SeriesCounters {
  return {
    received: 0,
    accepted: 0,
    duplicates: 0,
    late: 0,
    invalid: 0,
    revisions: 0,
    corrections: 0,
    retentionDrops: 0,
    evicted: 0,
    historyApplied: 0,
    historyRejected: 0,
    resets: 0,
  };
}

function isValidTick(tick: Tick): boolean {
  return (
    tick !== null &&
    typeof tick === 'object' &&
    Number.isFinite(tick.time) &&
    Number.isFinite(tick.price) &&
    (tick.volume === undefined || (Number.isFinite(tick.volume) && tick.volume >= 0))
  );
}

function isValidHistory(c: HistoryCandle, timeframe: number): boolean {
  const finite = [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite);
  return (
    finite &&
    c.time === bucketStart(c.time, timeframe) &&
    c.high >= Math.max(c.open, c.close, c.low) &&
    c.low <= Math.min(c.open, c.close) &&
    (c.volume === undefined || (Number.isFinite(c.volume) && c.volume >= 0))
  );
}

/** NaN-aware equality for the encoded volume column. */
const same = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b));

function valuesDiffer(a: Row, b: Row): boolean {
  return !(same(a.open, b.open) && same(a.high, b.high) && same(a.low, b.low) && same(a.close, b.close) && same(a.volume, b.volume));
}

function rowFromCandle(c: Candle): Row {
  return {
    time: c.time,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume ?? Number.NaN,
    tickCount: c.tickCount,
    firstTick: c.firstTickTime ?? Number.NaN,
    lastTick: c.lastTickTime ?? Number.NaN,
    origin: ORIGINS.indexOf(c.origin),
    flags: (c.confirmed ? FLAG_CONFIRMED : 0) | (c.revised ? FLAG_REVISED : 0) | (c.backfilled ? FLAG_BACKFILLED : 0),
    revisions: c.revisions,
  };
}

/**
 * A single-symbol, single-timeframe candle series built from ticks and/or backfill.
 * Pure and synchronous: no clocks, no timers, no DOM. Deterministic for a given input order.
 *
 * Storage is columnar (`CandleStore`). `getCandles()` returns frozen snapshot objects that are kept
 * in sync row by row, so reading is O(1) per changed candle. `columns()` gives zero-copy typed-array
 * views for renderers and ports.
 */
export class CandleSeries {
  private tf: number;
  private readonly maxCandles: number;
  private readonly tolerance: number;
  private readonly revisionWindow: number;
  private readonly dedupe: DedupeWindow;
  private readonly store = new CandleStore();
  /** Frozen per-row snapshots, index-aligned with the store. */
  private snapshot: Candle[] = [];
  /** Rows [0, confirmedCount) are confirmed (always a prefix, see DECISIONS.md D6). */
  private confirmedCount = 0;
  /** Highest event time observed (ticks, history bar starts, advanceTime). */
  private watermark = Number.NEGATIVE_INFINITY;
  /** Bucket starts below this were evicted; ticks for them are dropped (retention). */
  private horizon = Number.NEGATIVE_INFINITY;
  private backfills: BackfillRegion[] = [];
  private readonly counters = emptyCounters();
  private readonly listeners = new Set<SeriesListener>();
  private structure = 0;

  constructor(options: SeriesOptions) {
    this.tf = typeof options.timeframe === 'string' ? parseTimeframe(options.timeframe) : options.timeframe;
    assertTimeframe(this.tf);
    this.maxCandles = options.maxCandles ?? DEFAULT_MAX_CANDLES;
    if (!Number.isInteger(this.maxCandles) || this.maxCandles < 1) throw new RangeError('maxCandles must be an integer >= 1');
    this.tolerance = options.lateToleranceMs ?? 0;
    if (!Number.isFinite(this.tolerance) || this.tolerance < 0) throw new RangeError('lateToleranceMs must be >= 0');
    this.revisionWindow = options.revisionWindowMs ?? Number.POSITIVE_INFINITY;
    if (Number.isNaN(this.revisionWindow) || this.revisionWindow < 0) throw new RangeError('revisionWindowMs must be >= 0');
    this.dedupe = new DedupeWindow(options.dedupeWindow ?? DEFAULT_DEDUPE_WINDOW);
  }

  // ---------------------------------------------------------------- reading

  get timeframe(): number {
    return this.tf;
  }

  get length(): number {
    return this.store.length;
  }

  /**
   * Increments whenever candle times/count change (append, insert, backfill, eviction, reset).
   * In-place updates to an existing candle do not change it. Lets views cache per-structure work.
   */
  get version(): number {
    return this.structure;
  }

  get lateToleranceMs(): number {
    return this.tolerance;
  }

  /** Frozen snapshots of the candles, oldest first. The array is replaced or updated by mutations; do not mutate it. */
  getCandles(): readonly Candle[] {
    return this.snapshot;
  }

  at(index: number): Candle | undefined {
    return this.snapshot[index];
  }

  last(): Candle | undefined {
    return this.snapshot[this.snapshot.length - 1];
  }

  /** Zero-copy typed-array views of the store (see docs/PORTING.md). Valid until the next mutation. */
  columns(): CandleColumns {
    return this.store.columns();
  }

  getCounters(): Readonly<SeriesCounters> {
    return { ...this.counters };
  }

  /** Highest event time observed; buckets ending (plus tolerance) at or before it are confirmed. */
  getWatermark(): number {
    return this.watermark;
  }

  /** Bucket starts below this are outside retention (evicted); ticks for them are dropped as late. */
  getRetentionHorizon(): number {
    return this.horizon;
  }

  /** Regions written by mergeHistory(), oldest first (at most 64 kept). */
  getBackfills(): readonly BackfillRegion[] {
    return this.backfills;
  }

  /** Index of the candle whose bucket starts at `time`, or -1. */
  indexOfTime(time: number): number {
    const i = this.lowerBound(time);
    return i < this.store.length && this.store.timeAt(i) === time ? i : -1;
  }

  subscribe(listener: SeriesListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ---------------------------------------------------------------- writing

  addTick(tick: Tick): TickResult {
    this.counters.received++;
    if (!isValidTick(tick)) {
      this.counters.invalid++;
      return 'invalid';
    }
    const key = tickIdentity(tick);
    if (this.dedupe.has(key)) {
      this.counters.duplicates++;
      return 'duplicate';
    }
    const bucket = bucketStart(tick.time, this.tf);
    if (this.isStale(bucket)) {
      this.counters.late++;
      if (bucket < this.horizon) this.counters.retentionDrops++;
      return 'late';
    }

    const n = this.store.length;
    const index = n === 0 || bucket > this.store.timeAt(n - 1) ? n : this.lowerBound(bucket);
    const exists = index < n && this.store.timeAt(index) === bucket;
    let result: 'append' | 'update' | 'revise' | 'insert';

    if (exists) {
      const row = this.store.read(index);
      const confirmed = (row.flags & FLAG_CONFIRMED) !== 0;
      // A confirmed bar taken from history is authoritative and already includes this trade.
      if (confirmed && row.origin === ORIGIN_HISTORY) {
        this.counters.late++;
        return 'late';
      }
      this.accept(key);
      const before = { ...row };
      this.applyTick(row, tick);
      if (confirmed && valuesDiffer(before, row)) this.markRevised(row);
      this.store.write(index, row);
      this.refresh(index);
      result = index === n - 1 ? 'update' : 'revise';
    } else {
      this.accept(key);
      const row = this.rowFromTick(bucket, tick);
      this.insertRow(index, row);
      result = index === n ? 'append' : 'insert';
    }
    if (result === 'revise' || result === 'insert') this.counters.revisions++;

    this.emit({ kind: 'tick', index, result });
    this.raiseWatermark(tick.time);
    this.enforceRetention();
    return 'accepted';
  }

  /** Convenience: feeds ticks in order and tallies the results. */
  addTicks(ticks: Iterable<Tick>): Record<TickResult, number> {
    const tally: Record<TickResult, number> = { accepted: 0, duplicate: 0, late: 0, invalid: 0 };
    for (const tick of ticks) tally[this.addTick(tick)]++;
    return tally;
  }

  /**
   * Confirm buckets by (server-aligned) wall-clock time. The core never reads a clock itself;
   * the caller decides which clock is authoritative.
   */
  advanceTime(now: number): void {
    if (Number.isFinite(now)) this.raiseWatermark(now);
  }

  /**
   * Merge a backfill into the series (DECISIONS.md D8). Idempotent: merging the same bars again
   * changes nothing.
   * - Confirmed buckets: history replaces live-built values; a confirmed candle whose values change is marked revised.
   * - Complete bars (every history bar except the newest) replace live values, too.
   * - The newest history bar, if our candle is still provisional: open from history, high/low combined,
   *   close from live if any live tick exists, volume = max of the two partial counts.
   * - Buckets only in history are inserted.
   * - A non-initial `reason` marks every touched candle `backfilled` and is recorded in getBackfills().
   */
  mergeHistory(history: Iterable<HistoryCandle>, options: MergeOptions = {}): { applied: number; rejected: number } {
    const reason = options.reason ?? 'initial';
    const valid: HistoryCandle[] = [];
    let rejected = 0;
    for (const c of history) {
      if (isValidHistory(c, this.tf) && c.time >= this.horizon) valid.push(c);
      else rejected++;
    }
    valid.sort((a, b) => a.time - b.time);
    // Collapse duplicate bucket times: the last occurrence wins.
    const incoming: HistoryCandle[] = [];
    for (const c of valid) {
      if (incoming.length && incoming[incoming.length - 1]!.time === c.time) incoming[incoming.length - 1] = c;
      else incoming.push(c);
    }

    const mark = reason === 'initial' ? 0 : FLAG_BACKFILLED;
    const rows: Row[] = [];
    let i = 0;
    let j = 0;
    const n = this.store.length;
    while (i < n || j < incoming.length) {
      const existing = i < n ? this.store.read(i) : undefined;
      const hist = incoming[j];
      if (hist === undefined || (existing !== undefined && existing.time < hist.time)) {
        rows.push(existing!);
        i++;
      } else if (existing === undefined || hist.time < existing.time) {
        const row = this.rowFromHistory(hist);
        row.flags |= mark;
        rows.push(row);
        j++;
      } else {
        const row = this.combine(existing, hist, j === incoming.length - 1);
        row.flags |= mark;
        rows.push(row);
        i++;
        j++;
      }
    }

    this.store.replaceAll(rows);
    const lastHistory = incoming[incoming.length - 1];
    if (lastHistory) this.watermark = Math.max(this.watermark, lastHistory.time);
    this.recomputeConfirmation();
    this.rebuildSnapshot();

    const dupes = valid.length - incoming.length;
    this.counters.historyApplied += incoming.length;
    this.counters.historyRejected += rejected + dupes;
    if (incoming.length) {
      this.backfills.push({ from: incoming[0]!.time, to: lastHistory!.time, reason, applied: incoming.length });
      if (this.backfills.length > MAX_BACKFILL_REGIONS) this.backfills.shift();
    }
    const result = { applied: incoming.length, rejected: rejected + dupes };
    this.emit({ kind: 'history', ...result });
    this.enforceRetention();
    return result;
  }

  /**
   * Switch timeframe. This replaces the series history (DECISIONS.md D9):
   * candles, watermark, dedupe memory, retention horizon and backfill regions are cleared; counters are kept.
   * With `resample: true` and a target that is a whole multiple of the current timeframe,
   * existing candles are aggregated up as an interim view until a backfill arrives.
   */
  setTimeframe(timeframe: number | string, options: { resample?: boolean } = {}): void {
    const next = typeof timeframe === 'string' ? parseTimeframe(timeframe) : timeframe;
    assertTimeframe(next);
    if (next === this.tf) return;

    const canResample = options.resample === true && next % this.tf === 0;
    const interim = canResample ? resample(this.snapshot, next) : [];
    const previousWatermark = this.watermark;

    this.tf = next;
    this.dedupe.clear();
    this.horizon = Number.NEGATIVE_INFINITY;
    this.backfills = [];
    this.store.replaceAll(interim.map(rowFromCandle));
    this.watermark = canResample ? previousWatermark : Number.NEGATIVE_INFINITY;
    this.recomputeConfirmation();
    this.rebuildSnapshot();
    this.counters.resets++;
    this.emit({ kind: 'reset', reason: 'timeframe' });
    this.enforceRetention();
  }

  /** Remove all candles and forget dedupe/watermark/retention state. Counters are cumulative and kept. */
  clear(): void {
    this.store.clear();
    this.snapshot = [];
    this.confirmedCount = 0;
    this.watermark = Number.NEGATIVE_INFINITY;
    this.horizon = Number.NEGATIVE_INFINITY;
    this.backfills = [];
    this.dedupe.clear();
    this.counters.resets++;
    this.emit({ kind: 'reset', reason: 'clear' });
  }

  // ---------------------------------------------------------------- internals

  private accept(key: string): void {
    this.dedupe.add(key);
    this.counters.accepted++;
  }

  private isClosed(bucket: number): boolean {
    return bucket + this.tf + this.tolerance <= this.watermark;
  }

  /** Older than retention: evicted, or ended more than `revisionWindowMs` before the watermark. */
  private isStale(bucket: number): boolean {
    return bucket < this.horizon || bucket + this.tf + this.revisionWindow < this.watermark;
  }

  private markRevised(row: Row): void {
    row.flags |= FLAG_REVISED;
    row.revisions++;
    this.counters.corrections++;
  }

  /** Insert a new row, confirming (and marking revised) a bucket whose time was already confirmed. */
  private insertRow(index: number, row: Row): void {
    if (this.isClosed(row.time)) {
      // Every earlier row is closed too, so the confirmed prefix still holds.
      row.flags |= FLAG_CONFIRMED;
      this.markRevised(row);
      this.confirmedCount++;
    }
    this.store.insert(index, row);
    this.snapshot.splice(index, 0, this.materialize(index));
    this.refresh(index + 1); // its gapBefore changed
  }

  private raiseWatermark(time: number): void {
    if (time <= this.watermark) return;
    this.watermark = time;
    const before = this.confirmedCount;
    while (this.confirmedCount < this.store.length && this.isClosed(this.store.timeAt(this.confirmedCount))) {
      this.store.setFlag(this.confirmedCount, FLAG_CONFIRMED, true);
      this.refresh(this.confirmedCount);
      this.confirmedCount++;
    }
    if (this.confirmedCount > before) this.emit({ kind: 'confirm', upToIndex: this.confirmedCount - 1 });
  }

  private recomputeConfirmation(): void {
    let count = 0;
    for (let i = 0; i < this.store.length; i++) {
      const closed = this.isClosed(this.store.timeAt(i));
      this.store.setFlag(i, FLAG_CONFIRMED, closed);
      if (closed) count++;
    }
    this.confirmedCount = count;
  }

  private enforceRetention(): void {
    const excess = this.store.length - this.maxCandles;
    if (excess <= 0) return;
    this.horizon = Math.max(this.horizon, this.store.timeAt(excess - 1) + this.tf);
    this.store.removeFront(excess);
    this.snapshot.splice(0, excess);
    this.refresh(0); // the new first candle has no known gap before it
    this.confirmedCount = Math.max(0, this.confirmedCount - excess);
    this.counters.evicted += excess;
    this.emit({ kind: 'evict', count: excess });
  }

  private lowerBound(time: number): number {
    let lo = 0;
    let hi = this.store.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.store.timeAt(mid) < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private materialize(i: number): Candle {
    const r = this.store.read(i);
    const gapBefore = i === 0 ? 0 : Math.max(0, Math.round((r.time - this.store.timeAt(i - 1)) / this.tf) - 1);
    return Object.freeze({
      time: r.time,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: Number.isNaN(r.volume) ? undefined : r.volume,
      tickCount: r.tickCount,
      firstTickTime: Number.isNaN(r.firstTick) ? undefined : r.firstTick,
      lastTickTime: Number.isNaN(r.lastTick) ? undefined : r.lastTick,
      confirmed: (r.flags & FLAG_CONFIRMED) !== 0,
      origin: ORIGINS[r.origin]!,
      revised: (r.flags & FLAG_REVISED) !== 0,
      revisions: r.revisions,
      backfilled: (r.flags & FLAG_BACKFILLED) !== 0,
      gapBefore,
    });
  }

  private refresh(i: number): void {
    if (i >= 0 && i < this.store.length) this.snapshot[i] = this.materialize(i);
  }

  private rebuildSnapshot(): void {
    const next: Candle[] = new Array(this.store.length);
    for (let i = 0; i < this.store.length; i++) next[i] = this.materialize(i);
    this.snapshot = next;
  }

  private rowFromTick(bucket: number, tick: Tick): Row {
    return {
      time: bucket,
      open: tick.price,
      high: tick.price,
      low: tick.price,
      close: tick.price,
      volume: tick.volume ?? Number.NaN,
      tickCount: 1,
      firstTick: tick.time,
      lastTick: tick.time,
      origin: ORIGIN_TICKS,
      flags: 0,
      revisions: 0,
    };
  }

  private rowFromHistory(h: HistoryCandle): Row {
    return {
      time: h.time,
      open: h.open,
      high: h.high,
      low: h.low,
      close: h.close,
      volume: h.volume ?? Number.NaN,
      tickCount: 0,
      firstTick: Number.NaN,
      lastTick: Number.NaN,
      origin: ORIGIN_HISTORY,
      flags: 0,
      revisions: 0,
    };
  }

  private applyTick(c: Row, tick: Tick): void {
    const { time, price, volume } = tick;
    if (price > c.high) c.high = price;
    if (price < c.low) c.low = price;
    if (Number.isNaN(c.firstTick) || time < c.firstTick) {
      // A backfilled bucket saw trades before our first tick, so its open is kept.
      if (c.origin === ORIGIN_TICKS) c.open = price;
      c.firstTick = time;
    }
    if (Number.isNaN(c.lastTick) || time >= c.lastTick) {
      c.close = price;
      c.lastTick = time;
    }
    if (volume !== undefined) c.volume = (Number.isNaN(c.volume) ? 0 : c.volume) + volume;
    c.tickCount++;
    if (c.origin === ORIGIN_HISTORY) c.origin = ORIGIN_MERGED;
  }

  /**
   * @param isNewestBar the provider's last bar, the only one that can still be forming. A history bar
   *   followed by a later bar is complete, so it is authoritative even if our live candle is provisional.
   *   This is what makes mergeHistory idempotent.
   */
  private combine(existing: Row, h: HistoryCandle, isNewestBar: boolean): Row {
    if ((existing.flags & FLAG_CONFIRMED) !== 0 || !isNewestBar) {
      // History is authoritative for finished buckets; a change to a confirmed candle is a revision.
      const next: Row = { ...this.rowFromHistory(h), tickCount: existing.tickCount, flags: existing.flags, revisions: existing.revisions };
      if (valuesDiffer(existing, next)) this.markRevised(next);
      return next;
    }
    const hasLive = !Number.isNaN(existing.lastTick);
    const hv = h.volume ?? Number.NaN;
    return {
      time: h.time,
      open: h.open,
      high: Math.max(h.high, existing.high),
      low: Math.min(h.low, existing.low),
      close: hasLive ? existing.close : h.close,
      volume: Number.isNaN(hv) ? existing.volume : Number.isNaN(existing.volume) ? hv : Math.max(hv, existing.volume),
      tickCount: existing.tickCount,
      firstTick: existing.firstTick,
      lastTick: existing.lastTick,
      flags: existing.flags,
      revisions: existing.revisions,
      origin: existing.tickCount > 0 ? ORIGIN_MERGED : ORIGIN_HISTORY,
    };
  }

  private emit(change: SeriesChange): void {
    if (change.kind !== 'confirm' && !(change.kind === 'tick' && (change.result === 'update' || change.result === 'revise'))) this.structure++;
    for (const listener of this.listeners) listener(change);
  }
}
