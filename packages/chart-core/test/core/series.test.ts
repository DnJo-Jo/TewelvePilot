import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import type { Candle, SeriesChange } from '../../src/core/types.ts';
import { MIN, SEC, T0, rng, shuffle, tick } from '../helpers/fixtures.ts';

const series1m = (opts: Partial<ConstructorParameters<typeof CandleSeries>[0]> = {}) =>
  new CandleSeries({ timeframe: '1m', ...opts });

const ohlc = (c: Candle | undefined) => c && [c.open, c.high, c.low, c.close];

describe('construction', () => {
  test('accepts string and ms timeframes', () => {
    assert.equal(new CandleSeries({ timeframe: '5m' }).timeframe, 5 * MIN);
    assert.equal(new CandleSeries({ timeframe: 900_000 }).timeframe, 15 * MIN);
  });
  test('rejects invalid options', () => {
    assert.throws(() => new CandleSeries({ timeframe: 0 }), RangeError);
    assert.throws(() => new CandleSeries({ timeframe: '7x' }), RangeError);
    assert.throws(() => series1m({ maxCandles: 0 }), RangeError);
    assert.throws(() => series1m({ dedupeWindow: -1 }), RangeError);
    assert.throws(() => series1m({ lateToleranceMs: -5 }), RangeError);
  });
});

describe('R1 bucketing', () => {
  test('a tick exactly on a boundary opens the new bucket', () => {
    const s = series1m();
    s.addTick(tick(T0 + MIN - 1, 10));
    s.addTick(tick(T0 + MIN, 11));
    assert.deepEqual(s.getCandles().map((c) => c.time), [T0, T0 + MIN]);
  });
  test('buckets align to the UTC epoch, also for negative times', () => {
    const s = series1m();
    s.addTick(tick(-1, 5));
    assert.equal(s.at(0)!.time, -MIN);
  });
});

describe('R2 first tick / same-bucket updates', () => {
  test('first tick creates O=H=L=C with tick metadata', () => {
    const s = series1m();
    assert.equal(s.addTick(tick(T0 + 5 * SEC, 100, { volume: 3 })), 'accepted');
    assert.deepEqual(s.at(0), {
      time: T0, open: 100, high: 100, low: 100, close: 100, volume: 3, tickCount: 1,
      firstTickTime: T0 + 5 * SEC, lastTickTime: T0 + 5 * SEC, confirmed: false, origin: 'ticks',
      revised: false, revisions: 0, backfilled: false, gapBefore: 0,
    });
    assert.ok(Object.isFrozen(s.at(0)), 'snapshots are immutable');
  });
  test('later ticks update high, low and close; open is kept', () => {
    const s = series1m();
    s.addTicks([tick(T0, 100), tick(T0 + 1, 105), tick(T0 + 2, 95), tick(T0 + 3, 101)]);
    assert.deepEqual(ohlc(s.at(0)), [100, 105, 95, 101]);
    assert.equal(s.at(0)!.tickCount, 4);
  });
});

describe('R3 first/last tick timestamps (event time, not arrival)', () => {
  test('an out-of-order earlier tick becomes the open; an older tick does not change close', () => {
    const s = series1m();
    s.addTick(tick(T0 + 30 * SEC, 100));
    s.addTick(tick(T0 + 40 * SEC, 102)); // close
    s.addTick(tick(T0 + 10 * SEC, 99)); // earlier → new open
    s.addTick(tick(T0 + 35 * SEC, 110)); // older than last → only affects high
    const c = s.at(0)!;
    assert.deepEqual(ohlc(c), [99, 110, 99, 102]);
    assert.equal(c.firstTickTime, T0 + 10 * SEC);
    assert.equal(c.lastTickTime, T0 + 40 * SEC);
  });
  test('ties: same time as last tick → later arrival sets close; same as first → open kept', () => {
    const s = series1m();
    s.addTick(tick(T0 + 1000, 100, { id: 'a' }));
    s.addTick(tick(T0 + 1000, 101, { id: 'b' }));
    assert.equal(s.at(0)!.open, 100);
    assert.equal(s.at(0)!.close, 101);
  });
  test('result is independent of arrival order for distinct timestamps (property, 50 seeds)', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const r = rng(seed);
      const ticks = Array.from({ length: 40 }, (_, i) => tick(T0 + i * 1500, Math.round(100 + r() * 20), { volume: 1 + Math.floor(r() * 5) }));
      const ordered = series1m({ lateToleranceMs: 10 * MIN });
      ordered.addTicks(ticks);
      const shuffled = series1m({ lateToleranceMs: 10 * MIN });
      shuffled.addTicks(shuffle(ticks, r));
      assert.deepEqual(shuffled.getCandles(), ordered.getCandles(), `seed ${seed}`);
    }
  });
});

describe('R4 tick volume', () => {
  test('volume is the sum of per-tick volumes', () => {
    const s = series1m();
    s.addTicks([tick(T0, 1, { volume: 2 }), tick(T0 + 1, 1, { volume: 3 }), tick(T0 + 2, 1, { volume: 0 })]);
    assert.equal(s.at(0)!.volume, 5);
  });
  test('no volume information stays undefined (not 0)', () => {
    const s = series1m();
    s.addTicks([tick(T0, 1), tick(T0 + 1, 2)]);
    assert.equal(s.at(0)!.volume, undefined);
  });
  test('mixed: ticks without volume do not reset the known sum', () => {
    const s = series1m();
    s.addTicks([tick(T0, 1), tick(T0 + 1, 2, { volume: 4 }), tick(T0 + 2, 3)]);
    assert.equal(s.at(0)!.volume, 4);
  });
});

describe('R5 dedupe (event identity)', () => {
  test('same explicit id is rejected as duplicate', () => {
    const s = series1m();
    assert.equal(s.addTick(tick(T0, 1, { id: 'x' })), 'accepted');
    assert.equal(s.addTick(tick(T0 + 5, 2, { id: 'x' })), 'duplicate');
    assert.equal(s.at(0)!.tickCount, 1);
    assert.equal(s.getCounters().duplicates, 1);
  });
  test('without id, identity is time:price:volume', () => {
    const s = series1m();
    s.addTick(tick(T0, 1, { volume: 2 }));
    assert.equal(s.addTick(tick(T0, 1, { volume: 2 })), 'duplicate');
    assert.equal(s.addTick(tick(T0, 1, { volume: 3 })), 'accepted');
    assert.equal(s.addTick(tick(T0, 1)), 'accepted');
  });
  test('distinct ids with identical content are both accepted', () => {
    const s = series1m();
    s.addTick(tick(T0, 1, { id: 'a' }));
    assert.equal(s.addTick(tick(T0, 1, { id: 'b' })), 'accepted');
  });
  test('the window is bounded: identities older than capacity are forgotten', () => {
    const s = series1m({ dedupeWindow: 2 });
    s.addTicks([tick(T0, 1, { id: 'a' }), tick(T0 + 1, 1, { id: 'b' }), tick(T0 + 2, 1, { id: 'c' })]);
    assert.equal(s.addTick(tick(T0 + 3, 1, { id: 'a' })), 'accepted');
    assert.equal(s.addTick(tick(T0 + 4, 1, { id: 'c' })), 'duplicate');
  });
  test('dedupeWindow 0 disables dedupe', () => {
    const s = series1m({ dedupeWindow: 0 });
    s.addTick(tick(T0, 1, { id: 'a' }));
    assert.equal(s.addTick(tick(T0, 1, { id: 'a' })), 'accepted');
  });
  test('content-key fallback is unsafe on coarse timestamps: A-B-A loses the final A (why the relay refines stamps)', () => {
    // Evidence for DECISIONS.md D2: Twelve Data stamps are minute-truncated.
    const raw = series1m();
    raw.addTicks([tick(T0, 100), tick(T0, 101), tick(T0, 100)]);
    assert.equal(raw.at(0)!.close, 101, 'raw stamps: the last 100 is wrongly treated as a duplicate');
    assert.equal(raw.getCounters().duplicates, 1);
    const refined = series1m();
    refined.addTicks([tick(T0 + 1200, 100), tick(T0 + 1900, 101), tick(T0 + 2600, 100)]);
    assert.equal(refined.at(0)!.close, 100, 'refined stamps: correct close');
    assert.equal(refined.getCounters().duplicates, 0);
  });
  test('rejected ticks do not enter the dedupe memory', () => {
    const s = series1m({ revisionWindowMs: 0 });
    s.addTicks([tick(T0, 1), tick(T0 + 5 * MIN, 1)]);
    assert.equal(s.addTick(tick(T0, 5, { id: 'late' })), 'late');
    assert.equal(s.addTick(tick(T0, 5, { id: 'late' })), 'late'); // still late, not duplicate
  });
  test('content key includes the symbol; two identical events are merged (documented trade-off)', () => {
    const s = series1m();
    assert.equal(s.addTick(tick(T0, 5, { symbol: 'A' })), 'accepted');
    assert.equal(s.addTick(tick(T0, 5, { symbol: 'B' })), 'accepted');
    assert.equal(s.addTick(tick(T0, 5, { symbol: 'A' })), 'duplicate');
    assert.equal(s.getCounters().duplicates, 1);
  });
});

describe('R6 validation', () => {
  for (const [name, bad] of [
    ['NaN price', tick(T0, Number.NaN)],
    ['infinite price', tick(T0, Infinity)],
    ['non-finite time', tick(Number.POSITIVE_INFINITY, 1)],
    ['negative volume', tick(T0, 1, { volume: -1 })],
    ['NaN volume', tick(T0, 1, { volume: Number.NaN })],
    ['null', null as never],
  ] as const) {
    test(`rejects ${name}`, () => {
      const s = series1m();
      assert.equal(s.addTick(bad), 'invalid');
      assert.equal(s.length, 0);
      assert.equal(s.getCounters().invalid, 1);
    });
  }
  test('zero and negative prices are valid (spreads, some futures)', () => {
    const s = series1m();
    assert.equal(s.addTick(tick(T0, 0)), 'accepted');
    assert.equal(s.addTick(tick(T0 + 1, -3.5)), 'accepted');
  });
});

describe('R7 confirmation', () => {
  test('a tick at/after a bucket end confirms it (tolerance 0)', () => {
    const s = series1m();
    const events: SeriesChange[] = [];
    s.subscribe((e) => events.push(e));
    s.addTick(tick(T0, 1));
    assert.equal(s.at(0)!.confirmed, false);
    s.addTick(tick(T0 + MIN, 2));
    assert.equal(s.at(0)!.confirmed, true);
    assert.equal(s.at(1)!.confirmed, false);
    assert.deepEqual(events.at(-1), { kind: 'confirm', upToIndex: 0 });
  });
  test('with lateToleranceMs the bucket stays open until end + tolerance', () => {
    const s = series1m({ lateToleranceMs: 5 * SEC });
    s.addTick(tick(T0, 1));
    s.addTick(tick(T0 + MIN + 4 * SEC, 2));
    assert.equal(s.at(0)!.confirmed, false);
    s.addTick(tick(T0 + MIN + 5 * SEC, 3));
    assert.equal(s.at(0)!.confirmed, true);
  });
  test('advanceTime confirms by caller-supplied clock; ignores non-finite/backwards values', () => {
    const s = series1m();
    s.addTick(tick(T0, 1));
    s.advanceTime(Number.NaN);
    s.advanceTime(T0 - 10 * MIN);
    assert.equal(s.at(0)!.confirmed, false);
    s.advanceTime(T0 + MIN);
    assert.equal(s.at(0)!.confirmed, true);
    assert.equal(s.getWatermark(), T0 + MIN);
  });
  test('confirmed candles always form a prefix', () => {
    const s = series1m({ lateToleranceMs: 2 * MIN });
    for (let i = 0; i < 10; i++) s.addTick(tick(T0 + i * MIN, i));
    const flags = s.getCandles().map((c) => c.confirmed);
    const firstOpen = flags.indexOf(false);
    assert.ok(flags.slice(firstOpen).every((f) => !f));
    assert.deepEqual(flags, [...Array(7).fill(true), false, false, false]);
  });
});

describe('R8 late ticks and earlier-bucket revisions', () => {
  test('a late tick for a confirmed live-built candle revises it and marks it revised', () => {
    const s = series1m();
    s.addTicks([tick(T0, 10), tick(T0 + MIN, 20)]);
    assert.equal(s.at(0)!.confirmed, true);
    assert.equal(s.addTick(tick(T0 + 30 * SEC, 999)), 'accepted');
    const c = s.at(0)!;
    assert.deepEqual([...ohlc(c)!, c.confirmed, c.revised, c.revisions], [10, 999, 10, 999, true, true, 1]);
    const k = s.getCounters();
    assert.deepEqual([k.late, k.revisions, k.corrections], [0, 1, 1]);
  });
  test('a late tick that changes nothing does not mark the candle revised', () => {
    const s = series1m();
    s.addTicks([tick(T0, 10), tick(T0 + 50 * SEC, 12), tick(T0 + MIN, 20)]);
    s.addTick(tick(T0 + 30 * SEC, 11)); // inside the range and older than the close
    assert.equal(s.at(0)!.revised, false);
    assert.equal(s.at(0)!.tickCount, 3);
  });
  test('a never-seen but already closed earlier bucket is inserted, confirmed and marked revised', () => {
    const s = series1m();
    s.addTick(tick(T0 + 5 * MIN, 1));
    assert.equal(s.addTick(tick(T0, 2)), 'accepted');
    assert.deepEqual(s.getCandles().map((c) => [c.time, c.confirmed, c.revised, c.gapBefore]), [
      [T0, true, true, 0],
      [T0 + 5 * MIN, false, false, 4],
    ]);
  });
  test('a confirmed candle from history is authoritative: late ticks for it are dropped as late', () => {
    const s = series1m();
    s.mergeHistory([{ time: T0, open: 1, high: 2, low: 1, close: 2 }, { time: T0 + MIN, open: 2, high: 3, low: 2, close: 3 }]);
    assert.equal(s.addTick(tick(T0 + 5 * SEC, 99)), 'late');
    assert.deepEqual(ohlc(s.at(0)), [1, 2, 1, 2]);
  });
  test('older than retention: outside revisionWindowMs is dropped and counted', () => {
    const s = series1m({ revisionWindowMs: 2 * MIN });
    s.addTicks([tick(T0, 1), tick(T0 + 10 * MIN, 2)]);
    assert.equal(s.addTick(tick(T0 + 9 * MIN, 3)), 'accepted'); // ended 0 min before the watermark
    assert.equal(s.addTick(tick(T0 + 2 * MIN, 3)), 'late'); // ended 7 min before the watermark
    assert.equal(s.getCounters().late, 1);
  });
  test('within tolerance, an earlier open bucket is revised', () => {
    const s = series1m({ lateToleranceMs: MIN });
    const events: SeriesChange[] = [];
    s.subscribe((e) => events.push(e));
    s.addTicks([tick(T0, 10), tick(T0 + MIN, 20)]);
    assert.equal(s.addTick(tick(T0 + 59 * SEC, 30)), 'accepted');
    assert.deepEqual(ohlc(s.at(0)), [10, 30, 10, 30]);
    assert.equal(s.getCounters().revisions, 1);
    assert.ok(events.some((e) => e.kind === 'tick' && e.result === 'revise' && e.index === 0));
  });
  test('within tolerance, a missing earlier bucket is inserted in order', () => {
    const s = series1m({ lateToleranceMs: 3 * MIN });
    s.addTicks([tick(T0, 1), tick(T0 + 2 * MIN, 3)]);
    const results: string[] = [];
    s.subscribe((e) => e.kind === 'tick' && results.push(e.result));
    s.addTick(tick(T0 + MIN + 1, 2));
    assert.deepEqual(s.getCandles().map((c) => c.close), [1, 2, 3]);
    assert.deepEqual(results, ['insert']);
  });
});

describe('R9 retention and dropped-event counters', () => {
  test('oldest candles are evicted beyond maxCandles and counted', () => {
    const s = series1m({ maxCandles: 3 });
    const evictions: number[] = [];
    s.subscribe((e) => e.kind === 'evict' && evictions.push(e.count));
    for (let i = 0; i < 5; i++) s.addTick(tick(T0 + i * MIN, i));
    assert.deepEqual(s.getCandles().map((c) => c.close), [2, 3, 4]);
    assert.equal(s.getCounters().evicted, 2);
    assert.deepEqual(evictions, [1, 1]);
    assert.deepEqual(s.getCandles().map((c) => c.confirmed), [true, true, false]);
  });
  test('counters always balance: received = accepted + duplicates + late + invalid', () => {
    const s = series1m();
    const s2 = series1m({ revisionWindowMs: 0 });
    s2.addTicks([tick(T0, 1, { id: 'a' }), tick(T0, 1, { id: 'a' }), tick(T0 + 2 * MIN, 2), tick(T0, 3), tick(T0, Number.NaN)]);
    const c = s2.getCounters();
    assert.deepEqual([c.received, c.accepted, c.duplicates, c.late, c.invalid], [5, 2, 1, 1, 1]);
    void s;
  });
  test('getCounters returns a copy', () => {
    const s = series1m();
    const c = s.getCounters() as { accepted: number };
    c.accepted = 99;
    assert.equal(s.getCounters().accepted, 0);
  });
});

describe('R10 backfill merging', () => {
  const bar = (i: number, close: number, volume?: number) => ({
    time: T0 + i * MIN, open: close - 1, high: close + 1, low: close - 2, close, ...(volume === undefined ? {} : { volume }),
  });

  test('into an empty series: inserted, sorted, all but the last confirmed', () => {
    const s = series1m();
    const r = s.mergeHistory([bar(2, 12), bar(0, 10), bar(1, 11)]);
    assert.deepEqual(r, { applied: 3, rejected: 0 });
    assert.deepEqual(s.getCandles().map((c) => [c.close, c.confirmed, c.origin, c.tickCount]), [
      [10, true, 'history', 0], [11, true, 'history', 0], [12, false, 'history', 0],
    ]);
    assert.equal(s.getWatermark(), T0 + 2 * MIN);
  });
  test('rejects misaligned, inconsistent or non-finite bars, and collapses duplicate times (last wins)', () => {
    const s = series1m();
    const r = s.mergeHistory([
      { ...bar(0, 10), time: T0 + 1 }, // misaligned
      { ...bar(1, 10), high: 5 }, // high < close
      { ...bar(2, 10), low: 20 }, // low > open
      { ...bar(3, 10), open: Number.NaN },
      { ...bar(4, 10), volume: -1 },
      bar(5, 10),
      bar(5, 15), // duplicate time → replaces previous
    ]);
    assert.deepEqual(r, { applied: 1, rejected: 6 });
    assert.equal(s.at(0)!.close, 15);
    assert.equal(s.getCounters().historyRejected, 6);
  });
  test('history replaces confirmed live-built candles', () => {
    const s = series1m();
    s.addTicks([tick(T0, 50, { volume: 1 }), tick(T0 + MIN, 60)]);
    s.mergeHistory([bar(0, 10, 500)]);
    const c = s.at(0)!;
    assert.deepEqual([...ohlc(c)!, c.volume, c.origin, c.confirmed, c.tickCount], [9, 11, 8, 10, 500, 'history', true, 1]);
  });
  test('open bucket: open from history, high/low combined, close from live, volume = max', () => {
    const s = series1m();
    s.addTicks([tick(T0 + 30 * SEC, 13, { volume: 4 }), tick(T0 + 40 * SEC, 7, { volume: 1 })]);
    s.mergeHistory([{ time: T0, open: 10, high: 12, low: 9, close: 11, volume: 3 }]);
    const c = s.at(0)!;
    assert.deepEqual([...ohlc(c)!, c.volume, c.origin, c.confirmed], [10, 13, 7, 7, 5, 'merged', false]);
  });
  test('live ticks after backfill: open kept, close and volume continue', () => {
    const s = series1m();
    s.mergeHistory([bar(0, 10, 100)]);
    s.addTick(tick(T0 + 50 * SEC, 8, { volume: 2 }));
    const c = s.at(0)!;
    assert.deepEqual([...ohlc(c)!, c.volume, c.origin, c.tickCount], [9, 11, 8, 8, 102, 'merged', 1]);
  });
  test('ticks for confirmed history buckets are late', () => {
    const s = series1m();
    s.mergeHistory([bar(0, 10), bar(1, 11)]);
    assert.equal(s.addTick(tick(T0 + 5 * SEC, 99)), 'late');
  });
  test('backfill older than live data is merged in front', () => {
    const s = series1m();
    s.addTick(tick(T0 + 10 * MIN, 50));
    s.mergeHistory([bar(0, 10), bar(1, 11)]);
    assert.deepEqual(s.getCandles().map((c) => c.time), [T0, T0 + MIN, T0 + 10 * MIN]);
    assert.equal(s.at(2)!.confirmed, false);
  });
  test('backfill respects retention', () => {
    const s = series1m({ maxCandles: 2 });
    s.mergeHistory([bar(0, 1), bar(1, 2), bar(2, 3)]);
    assert.deepEqual(s.getCandles().map((c) => c.close), [2, 3]);
    assert.equal(s.getCounters().evicted, 1);
  });
});

describe('R11 timeframe switching and history replacement', () => {
  test('switching clears candles, watermark and dedupe; counters are kept', () => {
    const s = series1m();
    const events: SeriesChange[] = [];
    s.subscribe((e) => events.push(e));
    s.addTicks([tick(T0, 1, { id: 'a' }), tick(T0 + MIN, 2)]);
    s.setTimeframe('5m');
    assert.equal(s.timeframe, 5 * MIN);
    assert.equal(s.length, 0);
    assert.equal(s.getWatermark(), -Infinity);
    assert.equal(s.getCounters().accepted, 2);
    assert.equal(s.getCounters().resets, 1);
    assert.deepEqual(events.at(-1), { kind: 'reset', reason: 'timeframe' });
    assert.equal(s.addTick(tick(T0, 1, { id: 'a' })), 'accepted'); // dedupe was cleared
  });
  test('same timeframe is a no-op', () => {
    const s = series1m();
    s.addTick(tick(T0, 1));
    s.setTimeframe(MIN);
    assert.equal(s.length, 1);
    assert.equal(s.getCounters().resets, 0);
  });
  test('resample: true aggregates up when the target is a whole multiple', () => {
    const s = series1m();
    for (let i = 0; i < 7; i++) s.addTick(tick(T0 + i * MIN, 10 + i, { volume: 1 }));
    s.setTimeframe('5m', { resample: true });
    assert.deepEqual(s.getCandles().map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume, c.confirmed]), [
      [T0, 10, 14, 10, 14, 5, true],
      [T0 + 5 * MIN, 15, 16, 15, 16, 2, false],
    ]);
  });
  test('resample is skipped when the target is not a multiple', () => {
    const s = new CandleSeries({ timeframe: '2m' });
    s.addTick(tick(T0, 1));
    s.setTimeframe('3m', { resample: true });
    assert.equal(s.length, 0);
  });
  test('clear() empties the series and emits reset', () => {
    const s = series1m();
    s.addTick(tick(T0, 1));
    let reason = '';
    s.subscribe((e) => { if (e.kind === 'reset') reason = e.reason; });
    s.clear();
    assert.equal(s.length, 0);
    assert.equal(reason, 'clear');
  });
});

describe('events and queries', () => {
  test('tick events report append/update and the affected index', () => {
    const s = series1m();
    const seen: string[] = [];
    s.subscribe((e) => e.kind === 'tick' && seen.push(`${e.result}@${e.index}`));
    s.addTicks([tick(T0, 1), tick(T0 + 1, 2), tick(T0 + MIN, 3)]);
    assert.deepEqual(seen, ['append@0', 'update@0', 'append@1']);
  });
  test('unsubscribe stops notifications', () => {
    const s = series1m();
    let n = 0;
    const off = s.subscribe(() => n++);
    s.addTick(tick(T0, 1));
    off();
    s.addTick(tick(T0 + 1, 2));
    assert.equal(n, 1);
  });
  test('indexOfTime finds bucket starts', () => {
    const s = series1m();
    s.addTicks([tick(T0, 1), tick(T0 + 2 * MIN, 1)]);
    assert.equal(s.indexOfTime(T0 + 2 * MIN), 1);
    assert.equal(s.indexOfTime(T0 + MIN), -1);
  });
});

describe('fuzz invariants (seeded)', () => {
  test('random out-of-order, duplicate and invalid input keeps every invariant', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const s = series1m({ maxCandles: 50, lateToleranceMs: Math.floor(r() * 3) * MIN, dedupeWindow: 64 });
      let t = T0;
      for (let i = 0; i < 2_000; i++) {
        t += Math.floor(r() * 4 * SEC);
        const jitter = r() < 0.15 ? -Math.floor(r() * 3 * MIN) : 0;
        const price = r() < 0.01 ? Number.NaN : Math.round((100 + Math.sin(i / 50) * 10 + r()) * 100) / 100;
        const id = r() < 0.1 ? `dup-${Math.floor(r() * 20)}` : `id-${i}`;
        s.addTick({ time: t + jitter, price, id, ...(r() < 0.7 ? { volume: Math.floor(r() * 10) } : {}) });
        if (r() < 0.002) s.mergeHistory([{ time: Math.floor((t - 5 * MIN) / MIN) * MIN, open: 100, high: 120, low: 80, close: 101 }]);
      }
      const candles = s.getCandles();
      const c = s.getCounters();
      assert.equal(c.received, c.accepted + c.duplicates + c.late + c.invalid, `seed ${seed} counters`);
      assert.ok(candles.length <= 50);
      let seenOpen = false;
      for (let i = 0; i < candles.length; i++) {
        const k = candles[i]!;
        assert.equal(k.time % MIN, 0, 'aligned');
        if (i) assert.ok(k.time > candles[i - 1]!.time, 'strictly increasing');
        assert.ok(k.low <= Math.min(k.open, k.close) && k.high >= Math.max(k.open, k.close), `seed ${seed} ohlc`);
        if (!k.confirmed) seenOpen = true;
        else assert.ok(!seenOpen, 'confirmed prefix');
      }
    }
  });
});

describe('structure version (cache key for views)', () => {
  test('changes on append/insert/history/evict/reset, not on in-place updates or confirmation', () => {
    const s = series1m({ lateToleranceMs: 2 * MIN, maxCandles: 3 });
    const v = () => s.version;
    const v0 = v();
    s.addTick(tick(T0, 1));
    const v1 = v();
    assert.ok(v1 > v0, 'append');
    s.addTick(tick(T0 + 1, 2));
    assert.equal(v(), v1, 'update');
    s.advanceTime(T0 + 10 * MIN);
    assert.equal(v(), v1, 'confirm');
    s.clear();
    assert.ok(v() > v1, 'reset');
  });
});
