import type { Candle } from './types.ts';
import type { Viewport } from './viewport.ts';

/**
 * Time-slot positioning (DECISIONS.md D10). Every bucket is one slot on the x-axis, so a short
 * gap is shown as EMPTY SLOTS (time stays truthful). A gap longer than `maxGapSlots` buckets
 * (overnight, weekend, halt) is COMPRESSED to `compressedGapSlots` slots and marked, so a 1m chart
 * of a stock isn't 70% blank. Logical x of candle i is `positions[i]`; the viewport works in slots.
 */
export interface TimeScaleOptions {
  /** Gaps with at most this many missing buckets are drawn as empty slots. Default 12. */
  maxGapSlots?: number;
  /** Slots a longer gap is compressed to (holds the gap marker). Default 1. */
  compressedGapSlots?: number;
}

export interface SlotGap {
  /** Index of the first candle after the gap. */
  index: number;
  missingBuckets: number;
  fromTime: number;
  toTime: number;
  compressed: boolean;
  /** Logical x of the gap centre (where a marker is drawn). */
  position: number;
}

export interface TimeScale {
  readonly positions: Float64Array;
  /** Candle open times (ms), parallel to `positions`. */
  readonly times: Float64Array;
  /** Number of slots spanned: last position + 1 (0 when empty). */
  readonly extent: number;
  readonly gaps: readonly SlotGap[];
  readonly timeframeMs: number;
}

export const DEFAULT_TIME_SCALE: Required<TimeScaleOptions> = { maxGapSlots: 12, compressedGapSlots: 1 };

export function buildTimeScale(candles: readonly Candle[], timeframeMs: number, options: TimeScaleOptions = {}): TimeScale {
  const maxGap = options.maxGapSlots ?? DEFAULT_TIME_SCALE.maxGapSlots;
  const compressed = options.compressedGapSlots ?? DEFAULT_TIME_SCALE.compressedGapSlots;
  if (!(maxGap >= 0) || !(compressed >= 0)) throw new RangeError('time scale gap options must be >= 0');
  const positions = new Float64Array(candles.length);
  const times = new Float64Array(candles.length);
  for (let i = 0; i < candles.length; i++) times[i] = candles[i]!.time;
  const gaps: SlotGap[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1]!;
    const cur = candles[i]!;
    const missing = Math.max(0, Math.round((cur.time - prev.time) / timeframeMs) - 1);
    const isCompressed = missing > maxGap;
    const step = (isCompressed ? compressed : missing) + 1;
    positions[i] = positions[i - 1]! + step;
    if (missing > 0) {
      gaps.push({
        index: i,
        missingBuckets: missing,
        fromTime: prev.time + timeframeMs,
        toTime: cur.time,
        compressed: isCompressed,
        position: (positions[i - 1]! + positions[i]!) / 2,
      });
    }
  }
  const extent = candles.length ? positions[candles.length - 1]! + 1 : 0;
  return { positions, times, extent, gaps, timeframeMs };
}

/** First index whose position is >= x (positions are strictly increasing). */
export function indexAtOrAfter(scale: TimeScale, x: number): number {
  const p = scale.positions;
  let lo = 0;
  let hi = p.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (p[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Candle occupying the slot nearest to logical x, or null when that slot is empty. */
export function candleAtPosition(scale: TimeScale, x: number): number | null {
  const n = scale.positions.length;
  if (!n) return null;
  const i = indexAtOrAfter(scale, x);
  let best: number | null = null;
  for (const j of [i - 1, i]) {
    if (j < 0 || j >= n) continue;
    if (Math.abs(scale.positions[j]! - x) <= 0.5 && (best === null || Math.abs(scale.positions[j]! - x) < Math.abs(scale.positions[best]! - x))) best = j;
  }
  return best;
}

/** Candle indices whose slot intersects the viewport (a slot spans position ± 0.5). */
export function visibleIndices(scale: TimeScale, vp: Viewport): { first: number; last: number } | null {
  const first = indexAtOrAfter(scale, vp.from - 0.5);
  const last = indexAtOrAfter(scale, vp.to + 0.5 + 1e-9) - 1;
  return last >= first && first < scale.positions.length ? { first, last } : null;
}

/** Last index i with arr[i] <= v, or -1. */
function floorIndex(arr: Float64Array, v: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

/**
 * Time (ms) → logical slot. Exact inverse of slotToTime. Between two candles the mapping is linear
 * over the slots they span: one slot per bucket across short gaps, and the whole hidden duration
 * squeezed into the compressed slots across a long gap. Outside the data it extends at one slot per
 * bucket. Returns NaN for an empty scale.
 */
export function timeToSlot(scale: TimeScale, time: number): number {
  const { times, positions: pos, timeframeMs: tf } = scale;
  const n = times.length;
  if (!n) return Number.NaN;
  const i = floorIndex(times, time);
  if (i < 0) return pos[0]! - (times[0]! - time) / tf;
  if (i >= n - 1) return pos[n - 1]! + (time - times[n - 1]!) / tf;
  return pos[i]! + ((time - times[i]!) / (times[i + 1]! - times[i]!)) * (pos[i + 1]! - pos[i]!);
}

/** Logical slot → time (ms). Exact inverse of timeToSlot. NaN for an empty scale. */
export function slotToTime(scale: TimeScale, slot: number): number {
  const { times, positions: pos, timeframeMs: tf } = scale;
  const n = times.length;
  if (!n) return Number.NaN;
  const i = floorIndex(pos, slot);
  if (i < 0) return times[0]! - (pos[0]! - slot) * tf;
  if (i >= n - 1) return times[n - 1]! + (slot - pos[n - 1]!) * tf;
  return times[i]! + ((slot - pos[i]!) / (pos[i + 1]! - pos[i]!)) * (times[i + 1]! - times[i]!);
}
