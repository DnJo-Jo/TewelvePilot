import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildTimeScale, candleAtPosition, indexAtOrAfter, visibleIndices } from '../../src/core/timescale.ts';
import type { Candle } from '../../src/core/types.ts';
import { visibleRange } from '../../src/core/viewport.ts';
import { MIN, T0 } from '../helpers/fixtures.ts';

const at = (minutes: number[]): Candle[] =>
  minutes.map((m) => ({
    time: T0 + m * MIN, open: 1, high: 1, low: 1, close: 1, volume: undefined, tickCount: 1,
    firstTickTime: undefined, lastTickTime: undefined, confirmed: true, origin: 'ticks',
  revised: false, revisions: 0, backfilled: false, gapBefore: 0,
  }));

describe('time-slot positioning (D10)', () => {
  test('contiguous candles: position = index, no gaps', () => {
    const s = buildTimeScale(at([0, 1, 2, 3]), MIN);
    assert.deepEqual([...s.positions], [0, 1, 2, 3]);
    assert.equal(s.extent, 4);
    assert.deepEqual(s.gaps, []);
  });
  test('short gap keeps true time: empty slots', () => {
    const s = buildTimeScale(at([0, 1, 4, 5]), MIN);
    assert.deepEqual([...s.positions], [0, 1, 4, 5]);
    assert.deepEqual(s.gaps, [{ index: 2, missingBuckets: 2, fromTime: T0 + 2 * MIN, toTime: T0 + 4 * MIN, compressed: false, position: 2.5 }]);
  });
  test('gap beyond maxGapSlots is compressed to compressedGapSlots', () => {
    const s = buildTimeScale(at([0, 1, 100, 101]), MIN);
    assert.deepEqual([...s.positions], [0, 1, 3, 4]);
    assert.equal(s.gaps[0]!.compressed, true);
    assert.equal(s.gaps[0]!.missingBuckets, 98);
    assert.equal(s.gaps[0]!.position, 2);
  });
  test('options: threshold and compressed width are configurable; 0 = index-like', () => {
    assert.deepEqual([...buildTimeScale(at([0, 3]), MIN, { maxGapSlots: 1 }).positions], [0, 2]);
    assert.deepEqual([...buildTimeScale(at([0, 3]), MIN, { maxGapSlots: 1, compressedGapSlots: 3 }).positions], [0, 4]);
    assert.deepEqual([...buildTimeScale(at([0, 3, 9]), MIN, { maxGapSlots: 0, compressedGapSlots: 0 }).positions], [0, 1, 2]);
    assert.throws(() => buildTimeScale(at([0]), MIN, { maxGapSlots: -1 }), RangeError);
  });
  test('empty series', () => {
    const s = buildTimeScale([], MIN);
    assert.equal(s.extent, 0);
    assert.equal(visibleIndices(s, { from: 0, to: 10 }), null);
    assert.equal(candleAtPosition(s, 0), null);
  });
  test('lookups: nearest occupied slot, empty slot → null, index search', () => {
    const s = buildTimeScale(at([0, 1, 4, 5]), MIN);
    assert.equal(candleAtPosition(s, 1.4), 1);
    assert.equal(candleAtPosition(s, 2.6), null);
    assert.equal(candleAtPosition(s, 3.6), 2);
    assert.equal(indexAtOrAfter(s, 2), 2);
    assert.deepEqual(visibleIndices(s, { from: 1.6, to: 3.4 }), null);
    assert.deepEqual(visibleIndices(s, { from: 0.4, to: 4.2 }), { first: 0, last: 2 }); // slot 0 spans [-0.5, 0.5]
  });
  test('without gaps, visibleIndices matches index-space visibleRange', () => {
    const s = buildTimeScale(at(Array.from({ length: 50 }, (_, i) => i)), MIN);
    for (const vp of [{ from: 2.2, to: 5.6 }, { from: -3, to: 4 }, { from: 40.5, to: 80 }, { from: 399.5, to: 449.5 }]) {
      assert.deepEqual(visibleIndices(s, vp), visibleRange(vp, 50), JSON.stringify(vp));
    }
  });
});
