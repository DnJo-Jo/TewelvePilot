// The update-rule table (DECISIONS.md "Update rules", U1–U10), one describe block per rule.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import { CandleStore, FLAG_BACKFILLED, FLAG_CONFIRMED, FLAG_REVISED } from '../../src/core/store.ts';
import type { Candle, HistoryCandle, Tick } from '../../src/core/types.ts';
import { MIN, SEC, T0, rng, shuffle, tick } from '../helpers/fixtures.ts';

const s1m = (opts: Partial<ConstructorParameters<typeof CandleSeries>[0]> = {}) => new CandleSeries({ timeframe: '1m', ...opts });
const ohlcv = (c: Candle) => [c.time, c.open, c.high, c.low, c.close, c.volume];
const bar = (i: number, o: number, h: number, l: number, c: number, volume?: number): HistoryCandle => ({
  time: T0 + i * MIN, open: o, high: h, low: l, close: c, ...(volume === undefined ? {} : { volume }),
});

describe('U1 tick in the current bucket', () => {
  test('extends high/low, adds volume; close moves only for a tick at or after the last tick time', () => {
    const s = s1m();
    s.addTicks([tick(T0 + 10 * SEC, 10, { volume: 1 }), tick(T0 + 30 * SEC, 12, { volume: 2 }), tick(T0 + 20 * SEC, 8, { volume: 3 })]);
    const c = s.at(0)!;
    assert.deepEqual([c.open, c.high, c.low, c.close, c.volume, c.lastTickTime], [10, 12, 8, 12, 6, T0 + 30 * SEC]);
  });
});

describe('U2 tick in a later bucket', () => {
  test('opens a new candle; the previous one is confirmed once its end passes; skipped buckets are recorded as a gap, never fabricated', () => {
    const s = s1m();
    s.addTicks([tick(T0, 1), tick(T0 + 4 * MIN + SEC, 2)]);
    assert.equal(s.length, 2, 'no synthetic candles');
    assert.deepEqual(s.getCandles().map((c) => [c.confirmed, c.gapBefore]), [[true, 0], [false, 3]]);
  });
  test('gapBefore is updated when a gap is later filled', () => {
    const s = s1m({ lateToleranceMs: 10 * MIN });
    s.addTicks([tick(T0, 1), tick(T0 + 4 * MIN, 2), tick(T0 + 2 * MIN, 3)]);
    assert.deepEqual(s.getCandles().map((c) => c.gapBefore), [0, 1, 1]);
  });
});

describe('U3 tick for an earlier existing bucket', () => {
  test('provisional earlier bucket: revised in place, counted, not flagged', () => {
    const s = s1m({ lateToleranceMs: 5 * MIN });
    s.addTicks([tick(T0, 10), tick(T0 + MIN, 20), tick(T0 + 30 * SEC, 15)]);
    assert.deepEqual([s.at(0)!.close, s.at(0)!.revised, s.getCounters().revisions], [15, false, 1]);
  });
  test('confirmed earlier bucket: revised, flagged, counters kept balanced', () => {
    const s = s1m();
    s.addTicks([tick(T0, 10), tick(T0 + MIN, 20), tick(T0 + 30 * SEC, 15)]);
    const k = s.getCounters();
    assert.deepEqual([s.at(0)!.revised, s.at(0)!.revisions, k.corrections], [true, 1, 1]);
    assert.equal(k.received, k.accepted + k.duplicates + k.late + k.invalid);
  });
});

describe('U4 out-of-order tick inside a candle', () => {
  test('extends high/low; close only if newer; open only if older', () => {
    const s = s1m();
    s.addTicks([tick(T0 + 30 * SEC, 10), tick(T0 + 40 * SEC, 11), tick(T0 + 5 * SEC, 20), tick(T0 + 35 * SEC, 1)]);
    const c = s.at(0)!;
    assert.deepEqual([c.open, c.high, c.low, c.close], [20, 20, 1, 11]);
  });
});

describe('U5 duplicates (id optional, content-key fallback)', () => {
  test('idempotent with or without id; content key includes the symbol', () => {
    const s = s1m();
    const t = tick(T0, 5, { symbol: 'BTC/USD', volume: 1 });
    s.addTicks([t, t, { ...t, id: 'x' }, { ...t, id: 'x', price: 6 }]);
    assert.deepEqual([s.at(0)!.close, s.at(0)!.volume, s.getCounters().duplicates], [5, 2, 2]);
  });
});

describe('U6 older than retention', () => {
  test('a tick for an evicted bucket is dropped and counted as late (not recreated)', () => {
    const s = s1m({ maxCandles: 2 });
    s.addTicks([tick(T0, 1), tick(T0 + MIN, 2), tick(T0 + 2 * MIN, 3)]);
    assert.equal(s.getRetentionHorizon(), T0 + MIN);
    assert.equal(s.addTick(tick(T0 + 5 * SEC, 9)), 'late');
    assert.deepEqual([s.length, s.getCounters().late, s.getCounters().evicted], [2, 1, 1]);
  });
  test('history older than the horizon is rejected', () => {
    const s = s1m({ maxCandles: 1 });
    s.addTicks([tick(T0, 1), tick(T0 + MIN, 2)]);
    assert.deepEqual(s.mergeHistory([bar(0, 1, 1, 1, 1)]), { applied: 0, rejected: 1 });
  });
});

describe('U7 reconnect backfill', () => {
  const live = (): CandleSeries => {
    const s = s1m();
    s.mergeHistory([bar(0, 10, 11, 9, 10), bar(1, 10, 12, 10, 11)]);
    s.addTicks([tick(T0 + MIN + 30 * SEC, 11.5), tick(T0 + 2 * MIN + 10 * SEC, 12)]); // then a disconnect
    return s;
  };
  test('merging from the last known time is idempotent and marks the backfilled region', () => {
    const s = live();
    const backfill = [bar(2, 11.5, 13, 11, 12.5), bar(3, 12.5, 13, 12, 12.8), bar(4, 12.8, 14, 12.7, 13.9)];
    s.mergeHistory(backfill, { reason: 'reconnect' });
    const once = s.getCandles().map(ohlcv);
    s.mergeHistory(backfill, { reason: 'reconnect' });
    assert.deepEqual(s.getCandles().map(ohlcv), once, 'idempotent');
    assert.deepEqual(s.getCandles().map((c) => c.backfilled), [false, false, true, true, true]);
    assert.deepEqual(s.getBackfills().map((b) => [b.reason, b.from, b.to, b.applied]), [
      ['initial', T0, T0 + MIN, 2], ['reconnect', T0 + 2 * MIN, T0 + 4 * MIN, 3], ['reconnect', T0 + 2 * MIN, T0 + 4 * MIN, 3],
    ]);
  });
  test('the initial load is not marked backfilled', () => {
    assert.ok(live().getCandles().every((c) => !c.backfilled));
  });
});

describe('U8 confirmation and correction', () => {
  test('history that differs from a confirmed live-built candle marks it revised; identical history does not', () => {
    const s = s1m();
    s.addTicks([tick(T0 + 5 * SEC, 10), tick(T0 + 50 * SEC, 11), tick(T0 + MIN, 12)]);
    s.mergeHistory([bar(0, 10, 11, 10, 11)], { reason: 'reconcile' });
    assert.equal(s.at(0)!.revised, false, 'same values: not a revision');
    s.mergeHistory([bar(0, 10, 11.2, 9.9, 11.1)], { reason: 'reconcile' });
    assert.deepEqual([s.at(0)!.revised, s.at(0)!.revisions, s.at(0)!.origin, s.getCounters().corrections], [true, 1, 'history', 1]);
  });
});

describe('U9 property: shuffled, duplicated and delayed streams', () => {
  test('final candles equal those of the ordered stream; only late-arriving buckets are flagged revised (40 seeds)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const random = rng(seed);
      const ordered: Tick[] = [];
      let price = 100;
      for (let i = 0; i < 300; i++) {
        price += (random() - 0.5) * 2;
        ordered.push({ time: T0 + i * 7_000 + Math.floor(random() * 6_000), price: Math.round(price * 100) / 100, volume: 1 + Math.floor(random() * 5), symbol: 'X' });
      }
      const reference = s1m();
      reference.addTicks(ordered);

      // Chaos: local shuffles, delays of up to 3 minutes and duplicates.
      const delayed = ordered.map((t, i) => ({ t, at: i * 7_000 + (random() < 0.15 ? random() * 180_000 : random() * 20_000) }));
      delayed.sort((a, b) => a.at - b.at);
      let stream = delayed.map((d) => d.t);
      const dupes = Math.floor(random() * 30);
      for (let k = 0; k < dupes; k++) stream.splice(Math.floor(random() * stream.length), 0, stream[Math.floor(random() * stream.length)]!);
      stream = shuffle(stream.slice(0, 20), random).concat(stream.slice(20));

      const chaos = s1m();
      const arrivedWhileConfirmed = new Set<number>();
      for (const t of stream) {
        const bucket = Math.floor(t.time / MIN) * MIN;
        const i = chaos.indexOfTime(bucket);
        if ((i >= 0 && chaos.at(i)!.confirmed) || (i < 0 && bucket + MIN <= chaos.getWatermark())) arrivedWhileConfirmed.add(bucket);
        chaos.addTick(t);
      }

      assert.deepEqual(chaos.getCandles().map(ohlcv), reference.getCandles().map(ohlcv), `seed ${seed}: OHLCV`);
      assert.equal(chaos.getCounters().duplicates, dupes, `seed ${seed}: every duplicate counted`);
      for (const c of chaos.getCandles()) if (c.revised) assert.ok(arrivedWhileConfirmed.has(c.time), `seed ${seed}: revised only if a tick arrived after confirmation`);
      assert.ok(reference.getCandles().every((c) => !c.revised), 'ordered stream never revises');
    }
  });
});

describe('U10 columnar store', () => {
  test('columns() mirrors the snapshots, with NaN for unknown volume', () => {
    const s = s1m();
    s.addTicks([tick(T0, 1, { volume: 2 }), tick(T0 + MIN, 3), tick(T0 + 3 * MIN, 4)]);
    const col = s.columns();
    assert.equal(col.length, 3);
    assert.deepEqual([...col.time], s.getCandles().map((c) => c.time));
    assert.deepEqual([...col.close], [1, 3, 4]);
    assert.ok(Number.isNaN(col.volume[1]!));
    assert.equal(col.flags[0]! & FLAG_CONFIRMED, FLAG_CONFIRMED);
  });
  test('store insert, front removal, compaction and growth keep rows in order', () => {
    const st = new CandleStore(4);
    const row = (t: number) => ({ time: t, open: t, high: t, low: t, close: t, volume: Number.NaN, tickCount: 1, firstTick: t, lastTick: t, origin: 0, flags: 0, revisions: 0 });
    for (let t = 0; t < 10; t++) st.insert(st.length, row(t * 2));
    st.insert(3, row(5)); // middle insert
    st.removeFront(4);
    for (let t = 100; t < 120; t++) st.insert(st.length, row(t)); // forces compaction and growth
    st.setFlag(0, FLAG_REVISED | FLAG_BACKFILLED, true);
    const times = [...st.columns().time];
    assert.deepEqual(times.slice(0, 7), [6, 8, 10, 12, 14, 16, 18]);
    assert.equal(times.length, 7 + 20);
    assert.ok(times.every((v, i) => i === 0 || v > times[i - 1]!), 'sorted');
    assert.equal(st.flagsAt(0), FLAG_REVISED | FLAG_BACKFILLED);
  });
});
