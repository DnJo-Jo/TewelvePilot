import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DedupeWindow, tickIdentity } from '../../src/core/dedupe.ts';
import { formatAxisTime, formatFullTime, formatPrice, formatVolume } from '../../src/core/format.ts';
import { findGaps } from '../../src/core/gaps.ts';
import { computeLayout, indexToX, priceToY, xToIndex, yToPrice } from '../../src/core/layout.ts';
import { resample } from '../../src/core/resample.ts';
import { inferPrecision, niceTicks, priceExtent, volumeMax } from '../../src/core/scale.ts';
import { computeRangeStats } from '../../src/core/stats.ts';
import { bucketStart, formatTimeframe, parseTimeframe } from '../../src/core/timeframe.ts';
import type { Candle } from '../../src/core/types.ts';
import {
  clampViewport,
  fitViewport,
  isAtRightEdge,
  panViewport,
  visibleRange,
  viewportWidth,
  zoomViewport,
} from '../../src/core/viewport.ts';
import { MIN, T0 } from '../helpers/fixtures.ts';

const candle = (i: number, o: number, h: number, l: number, c: number, extra: Partial<Candle> = {}): Candle => ({
  time: T0 + i * MIN, open: o, high: h, low: l, close: c, volume: undefined, tickCount: 1,
  firstTickTime: undefined, lastTickTime: undefined, confirmed: true, origin: 'ticks',
  revised: false, revisions: 0, backfilled: false, gapBefore: 0, ...extra,
});

describe('timeframe', () => {
  test('parse/format round-trip', () => {
    for (const s of ['30s', '1m', '5m', '15m', '1h', '4h', '1d', '1w']) assert.equal(formatTimeframe(parseTimeframe(s)), s);
    assert.equal(parseTimeframe(' 2h '), 7_200_000);
  });
  test('rejects bad input', () => {
    for (const s of ['', 'm', '0m', '1y', '1.5m', '-1m']) assert.throws(() => parseTimeframe(s), RangeError, s);
  });
  test('bucketStart floors to the epoch grid', () => {
    assert.equal(bucketStart(T0 + 59_999, MIN), T0);
    assert.equal(bucketStart(T0 + 60_000, MIN), T0 + MIN);
    assert.equal(bucketStart(Date.UTC(2026, 0, 5, 23, 59), 86_400_000), Date.UTC(2026, 0, 5));
  });
});

describe('dedupe window', () => {
  test('FIFO eviction at capacity', () => {
    const d = new DedupeWindow(2);
    d.add('a'); d.add('b'); d.add('c');
    assert.deepEqual([d.has('a'), d.has('b'), d.has('c'), d.size], [false, true, true, 2]);
  });
  test('identity prefers explicit id', () => {
    assert.equal(tickIdentity({ id: 'x', time: 1, price: 2 }), 'x');
    assert.equal(tickIdentity({ time: 1, price: 2 }), '|1:2:');
    assert.equal(tickIdentity({ time: 1, price: 2, volume: 0 }), '|1:2:0');
    assert.equal(tickIdentity({ symbol: 'BTC/USD', time: 1, price: 2 }), 'BTC/USD|1:2:');
    assert.notEqual(tickIdentity({ symbol: 'A', time: 1, price: 2 }), tickIdentity({ symbol: 'B', time: 1, price: 2 }));
  });
});

describe('resample', () => {
  test('aggregates OHLCV, sums ticks, keeps unknown volume undefined', () => {
    const out = resample(
      [candle(0, 10, 12, 9, 11, { volume: 1 }), candle(1, 11, 15, 10, 14), candle(2, 14, 14, 8, 9, { volume: 2, confirmed: false })],
      5 * MIN,
    );
    assert.equal(out.length, 1);
    assert.deepEqual([out[0]!.open, out[0]!.high, out[0]!.low, out[0]!.close, out[0]!.volume, out[0]!.tickCount, out[0]!.confirmed], [10, 15, 8, 9, 3, 3, false]);
    assert.equal(resample([candle(0, 1, 1, 1, 1)], 5 * MIN)[0]!.volume, undefined);
  });
});

describe('range statistics', () => {
  const candles = [
    candle(0, 100, 110, 95, 105, { volume: 10 }),
    candle(1, 105, 120, 100, 115, { volume: 30 }),
    candle(2, 115, 118, 90, 92, { confirmed: false }),
  ];
  test('definitions over the full range', () => {
    const s = computeRangeStats(candles)!;
    assert.deepEqual(
      [s.count, s.open, s.close, s.high, s.low, s.change, s.range, s.volume, s.tickCount, s.includesUnconfirmed],
      [3, 100, 92, 120, 90, -8, 30, 40, 3, true],
    );
    assert.equal(s.changePercent, -8);
    assert.ok(Math.abs(s.volumeCoverage - 2 / 3) < 1e-12);
    const tp0 = (110 + 95 + 105) / 3;
    const tp1 = (120 + 100 + 115) / 3;
    assert.ok(Math.abs(s.vwap! - (tp0 * 10 + tp1 * 30) / 40) < 1e-9);
  });
  test('sub-range, clamping, empty range and no-volume range', () => {
    assert.equal(computeRangeStats(candles, 1, 1)!.open, 105);
    assert.equal(computeRangeStats(candles, -5, 99)!.count, 3);
    assert.equal(computeRangeStats(candles, 2, 1), null);
    assert.equal(computeRangeStats([]), null);
    const s = computeRangeStats(candles, 2, 2)!;
    assert.deepEqual([s.volume, s.vwap, s.volumeCoverage], [undefined, undefined, 0]);
  });
  test('changePercent is undefined when open is 0', () => {
    assert.equal(computeRangeStats([candle(0, 0, 1, 0, 1)])!.changePercent, undefined);
  });
});

describe('gaps', () => {
  test('reports missing buckets without inventing candles', () => {
    const gaps = findGaps([candle(0, 1, 1, 1, 1), candle(1, 1, 1, 1, 1), candle(4, 1, 1, 1, 1)], MIN);
    assert.deepEqual(gaps, [{ index: 2, missingBuckets: 2, fromTime: T0 + 2 * MIN, toTime: T0 + 4 * MIN }]);
    assert.deepEqual(findGaps([candle(0, 1, 1, 1, 1)], MIN), []);
  });
});

describe('viewport math', () => {
  test('fit shows the latest bars with right padding', () => {
    assert.deepEqual(fitViewport(1000, 3, 100), { from: 899.5, to: 1002.5 });
    assert.deepEqual(fitViewport(10, 3, 100), { from: -0.5, to: 12.5 });
  });
  test('zoom keeps the anchor fixed', () => {
    const vp = { from: 0, to: 100 };
    const z = zoomViewport(vp, 0.5, 80);
    assert.equal(viewportWidth(z), 50);
    assert.ok(Math.abs((80 - z.from) / viewportWidth(z) - 0.8) < 1e-12);
  });
  test('pan shifts both edges', () => {
    assert.deepEqual(panViewport({ from: 0, to: 10 }, 2.5), { from: 2.5, to: 12.5 });
  });
  test('clamp enforces width limits and keeps data on screen', () => {
    assert.equal(viewportWidth(clampViewport({ from: 0, to: 1 }, 100)), 5);
    assert.equal(viewportWidth(clampViewport({ from: 0, to: 1e9 }, 100, { minBars: 5, maxBars: 300 })), 300);
    const far = clampViewport({ from: 5000, to: 5050 }, 100);
    assert.ok(visibleRange(far, 100) !== null);
    const left = clampViewport({ from: -5000, to: -4950 }, 100);
    assert.ok(visibleRange(left, 100) !== null);
    assert.deepEqual(clampViewport({ from: Number.NaN, to: Number.NaN }, 10), { from: 0, to: 5 });
  });
  test('visible range and right-edge detection', () => {
    assert.deepEqual(visibleRange({ from: 2.2, to: 5.6 }, 10), { first: 2, last: 6 });
    assert.equal(visibleRange({ from: 20, to: 30 }, 10), null);
    assert.equal(isAtRightEdge({ from: 0, to: 9.5 }, 10), true);
    assert.equal(isAtRightEdge({ from: 0, to: 8 }, 10), false);
  });
});

describe('scales and layout', () => {
  const cs = [candle(0, 10, 12, 8, 11, { volume: 5 }), candle(1, 11, 20, 9, 19, { volume: 9 })];
  test('price extent pads the wick range; volume max', () => {
    const e = priceExtent(cs, 0, 1, 0.1)!;
    assert.ok(Math.abs(e.min - 6.8) < 1e-9 && Math.abs(e.max - 21.2) < 1e-9);
    assert.equal(priceExtent([], 0, 0), null);
    assert.equal(volumeMax(cs, 0, 1), 9);
  });
  test('flat price range still yields a usable extent', () => {
    const e = priceExtent([candle(0, 5, 5, 5, 5)], 0, 0)!;
    assert.ok(e.max > e.min);
  });
  test('nice ticks use 1/2/2.5/5 steps inside the range', () => {
    assert.deepEqual(niceTicks(0, 10, 6), [0, 2, 4, 6, 8, 10]);
    const t = niceTicks(1.07, 1.09, 5);
    assert.ok(t.length >= 3 && t.every((v) => v >= 1.07 && v <= 1.09));
    assert.deepEqual(niceTicks(5, 5), []);
  });
  test('precision inference', () => {
    assert.equal(inferPrecision([candle(0, 100, 100, 100, 100)]), 2);
    assert.equal(inferPrecision([candle(0, 1.08123, 1.1, 1, 1.0812)]), 5);
    // Real Twelve Data REST values captured 2026-12-13 (float noise on equities):
    const aapl = [[338.92001, 338.45001], [338.82001, 338.93939], [341.42001, 338.64999], [340.56, 339.48999], [339.48001, 338.45001]];
    assert.equal(inferPrecision(aapl.map(([o, c], i) => candle(i, o!, 400, 300, c!))), 2);
    const eurusd = [[1.07896, 1.07896], [1.07896, 1.07899], [1.0790, 1.07901]];
    assert.equal(inferPrecision(eurusd.map(([o, c], i) => candle(i, o!, 2, 1, c!))), 5);
    assert.equal(inferPrecision([candle(0, 47906.03, 5e4, 4e4, 47913.13), candle(1, 47944.46, 5e4, 4e4, 47950.8)]), 2);
  });
  test('layout mapping functions are inverse', () => {
    const layout = computeLayout(800, 400);
    assert.deepEqual(layout.plot, { x: 0, y: 0, width: 732, height: 376 });
    const vp = { from: 10, to: 110 };
    assert.ok(Math.abs(xToIndex(indexToX(42.5, vp, layout.plot), vp, layout.plot) - 42.5) < 1e-9);
    const ext = { min: 90, max: 110 };
    assert.ok(Math.abs(yToPrice(priceToY(101.3, ext, layout.plot), ext, layout.plot) - 101.3) < 1e-9);
    assert.equal(computeLayout(800, 400, { showVolume: false }).volume.height, 0);
  });
});

describe('formatting (UTC)', () => {
  test('prices, volumes and times', () => {
    assert.equal(formatPrice(1.5, 3), '1.500');
    assert.deepEqual([formatVolume(undefined), formatVolume(999), formatVolume(1500), formatVolume(2_500_000), formatVolume(3e9)], ['—', '999', '1.5K', '2.50M', '3.00B']);
    assert.equal(formatAxisTime(T0 + 5 * MIN, MIN, T0), '14:05');
    assert.equal(formatAxisTime(Date.UTC(2026, 0, 6), MIN, T0), 'Jan 6');
    assert.equal(formatFullTime(T0, MIN), '2026-01-05 14:00 UTC');
    assert.equal(formatFullTime(T0, 86_400_000), '2026-01-05');
  });
});

describe('aggregateHistory', () => {
  test('floors offset bars onto the UTC grid and aggregates OHLCV', async () => {
    const { aggregateHistory } = await import('../../src/core/resample.ts');
    const H = 3_600_000;
    const bars = [
      { time: T0 + 30 * MIN, open: 2, high: 4, low: 1, close: 3, volume: 5 },
      { time: T0, open: 1, high: 2, low: 0.5, close: 2, volume: 1 },
      { time: T0 + H, open: 3, high: 3, low: 3, close: 3 },
    ];
    assert.deepEqual(aggregateHistory(bars, H), [
      { time: T0, open: 1, high: 4, low: 0.5, close: 3, volume: 6 },
      { time: T0 + H, open: 3, high: 3, low: 3, close: 3 },
    ]);
  });
});
