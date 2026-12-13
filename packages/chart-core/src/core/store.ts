/**
 * Columnar candle store: one typed array per field (structure of arrays).
 * This is the series' source of truth (see docs/PORTING.md). Every field is a number, so the layout
 * maps 1:1 onto Dart's Float64List / Uint32List / Uint8List.
 *
 * Encoding:
 *   - volume, firstTick, lastTick: NaN means "unknown / none" (never 0).
 *   - origin: ORIGIN_TICKS | ORIGIN_HISTORY | ORIGIN_MERGED.
 *   - flags: bit set of FLAG_CONFIRMED | FLAG_REVISED | FLAG_BACKFILLED.
 * Rows live in [head, head + length) of each array. Evicting from the front only moves `head`,
 * inserting shifts the tail, and growth doubles the capacity and compacts.
 */
export const ORIGIN_TICKS = 0;
export const ORIGIN_HISTORY = 1;
export const ORIGIN_MERGED = 2;

export const FLAG_CONFIRMED = 1;
export const FLAG_REVISED = 2;
export const FLAG_BACKFILLED = 4;

/** Zero-copy, read-only views of the live rows. Valid until the next mutation of the series. */
export interface CandleColumns {
  readonly length: number;
  readonly time: Float64Array;
  readonly open: Float64Array;
  readonly high: Float64Array;
  readonly low: Float64Array;
  readonly close: Float64Array;
  /** NaN = unknown volume. */
  readonly volume: Float64Array;
  readonly tickCount: Uint32Array;
  /** NaN = no live tick. */
  readonly firstTick: Float64Array;
  /** NaN = no live tick. */
  readonly lastTick: Float64Array;
  readonly origin: Uint8Array;
  readonly flags: Uint8Array;
  /** Changes applied after the candle was confirmed. */
  readonly revisions: Uint32Array;
}

/** One row as plain numbers (the store's write/read unit). */
export interface Row {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tickCount: number;
  firstTick: number;
  lastTick: number;
  origin: number;
  flags: number;
  revisions: number;
}

type F64 = 'time' | 'open' | 'high' | 'low' | 'close' | 'volume' | 'firstTick' | 'lastTick';
const F64_FIELDS: readonly F64[] = ['time', 'open', 'high', 'low', 'close', 'volume', 'firstTick', 'lastTick'];

export class CandleStore {
  private cap: number;
  private head = 0;
  private len = 0;
  private time: Float64Array;
  private open: Float64Array;
  private high: Float64Array;
  private low: Float64Array;
  private close: Float64Array;
  private volume: Float64Array;
  private firstTick: Float64Array;
  private lastTick: Float64Array;
  private tickCount: Uint32Array;
  private origin: Uint8Array;
  private flags: Uint8Array;
  private revisions: Uint32Array;
  private views: CandleColumns | null = null;

  constructor(initialCapacity = 256) {
    this.cap = Math.max(4, initialCapacity);
    this.time = new Float64Array(this.cap);
    this.open = new Float64Array(this.cap);
    this.high = new Float64Array(this.cap);
    this.low = new Float64Array(this.cap);
    this.close = new Float64Array(this.cap);
    this.volume = new Float64Array(this.cap);
    this.firstTick = new Float64Array(this.cap);
    this.lastTick = new Float64Array(this.cap);
    this.tickCount = new Uint32Array(this.cap);
    this.origin = new Uint8Array(this.cap);
    this.flags = new Uint8Array(this.cap);
    this.revisions = new Uint32Array(this.cap);
  }

  get length(): number {
    return this.len;
  }

  timeAt(i: number): number {
    return this.time[this.head + i]!;
  }

  flagsAt(i: number): number {
    return this.flags[this.head + i]!;
  }

  originAt(i: number): number {
    return this.origin[this.head + i]!;
  }

  setFlag(i: number, flag: number, on: boolean): void {
    const k = this.head + i;
    this.flags[k] = on ? this.flags[k]! | flag : this.flags[k]! & ~flag;
  }

  read(i: number): Row {
    const k = this.head + i;
    return {
      time: this.time[k]!,
      open: this.open[k]!,
      high: this.high[k]!,
      low: this.low[k]!,
      close: this.close[k]!,
      volume: this.volume[k]!,
      tickCount: this.tickCount[k]!,
      firstTick: this.firstTick[k]!,
      lastTick: this.lastTick[k]!,
      origin: this.origin[k]!,
      flags: this.flags[k]!,
      revisions: this.revisions[k]!,
    };
  }

  write(i: number, r: Row): void {
    const k = this.head + i;
    this.time[k] = r.time;
    this.open[k] = r.open;
    this.high[k] = r.high;
    this.low[k] = r.low;
    this.close[k] = r.close;
    this.volume[k] = r.volume;
    this.tickCount[k] = r.tickCount;
    this.firstTick[k] = r.firstTick;
    this.lastTick[k] = r.lastTick;
    this.origin[k] = r.origin;
    this.flags[k] = r.flags;
    this.revisions[k] = r.revisions;
  }

  /** Insert a row at index i (0..length), shifting later rows right. */
  insert(i: number, r: Row): void {
    if (this.head + this.len + 1 > this.cap) this.reserve(this.len + 1);
    const from = this.head + i;
    const end = this.head + this.len;
    if (from < end) {
      for (const f of F64_FIELDS) this[f].copyWithin(from + 1, from, end);
      this.tickCount.copyWithin(from + 1, from, end);
      this.origin.copyWithin(from + 1, from, end);
      this.flags.copyWithin(from + 1, from, end);
      this.revisions.copyWithin(from + 1, from, end);
    }
    this.len++;
    this.views = null;
    this.write(i, r);
  }

  /** Drop the first k rows (O(1): moves the head). */
  removeFront(k: number): void {
    const n = Math.min(k, this.len);
    this.head += n;
    this.len -= n;
    if (this.len === 0) this.head = 0;
    this.views = null;
  }

  clear(): void {
    this.head = 0;
    this.len = 0;
    this.views = null;
  }

  /** Replace every row. */
  replaceAll(rows: readonly Row[]): void {
    this.clear();
    this.reserve(rows.length);
    for (let i = 0; i < rows.length; i++) this.insert(i, rows[i]!);
  }

  columns(): CandleColumns {
    if (this.views) return this.views;
    const a = this.head;
    const b = this.head + this.len;
    this.views = {
      length: this.len,
      time: this.time.subarray(a, b),
      open: this.open.subarray(a, b),
      high: this.high.subarray(a, b),
      low: this.low.subarray(a, b),
      close: this.close.subarray(a, b),
      volume: this.volume.subarray(a, b),
      tickCount: this.tickCount.subarray(a, b),
      firstTick: this.firstTick.subarray(a, b),
      lastTick: this.lastTick.subarray(a, b),
      origin: this.origin.subarray(a, b),
      flags: this.flags.subarray(a, b),
      revisions: this.revisions.subarray(a, b),
    };
    return this.views;
  }

  /** Ensure room for `rows` rows from index 0, compacting (head → 0) and growing as needed. */
  private reserve(rows: number): void {
    let cap = this.cap;
    while (cap < rows) cap *= 2;
    if (cap === this.cap && this.head === 0) return;
    if (cap === this.cap && this.head > 0 && rows <= this.cap) {
      // Compact in place.
      const a = this.head;
      const b = this.head + this.len;
      for (const f of F64_FIELDS) this[f].copyWithin(0, a, b);
      this.tickCount.copyWithin(0, a, b);
      this.origin.copyWithin(0, a, b);
      this.flags.copyWithin(0, a, b);
      this.revisions.copyWithin(0, a, b);
      this.head = 0;
      this.views = null;
      return;
    }
    const grow = <T extends Float64Array | Uint32Array | Uint8Array>(src: T, make: (n: number) => T): T => {
      const dst = make(cap);
      dst.set(src.subarray(this.head, this.head + this.len));
      return dst;
    };
    this.time = grow(this.time, (n) => new Float64Array(n));
    this.open = grow(this.open, (n) => new Float64Array(n));
    this.high = grow(this.high, (n) => new Float64Array(n));
    this.low = grow(this.low, (n) => new Float64Array(n));
    this.close = grow(this.close, (n) => new Float64Array(n));
    this.volume = grow(this.volume, (n) => new Float64Array(n));
    this.firstTick = grow(this.firstTick, (n) => new Float64Array(n));
    this.lastTick = grow(this.lastTick, (n) => new Float64Array(n));
    this.tickCount = grow(this.tickCount, (n) => new Uint32Array(n));
    this.origin = grow(this.origin, (n) => new Uint8Array(n));
    this.flags = grow(this.flags, (n) => new Uint8Array(n));
    this.revisions = grow(this.revisions, (n) => new Uint32Array(n));
    this.cap = cap;
    this.head = 0;
    this.views = null;
  }
}
