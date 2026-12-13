import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { computeLayout, priceToY, yToPrice } from '../../src/core/layout.ts';
import { buildDataScene, timeToX, xToTime, type SceneInput } from '../../src/core/scene.ts';
import { CandleSeries } from '../../src/core/series.ts';
import { darkTheme } from '../../src/core/theme.ts';
import { buildTimeScale, DEFAULT_TIME_SCALE, slotToTime, timeToSlot } from '../../src/core/timescale.ts';
import type { Candle } from '../../src/core/types.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

const at = (minutes: number[]): Candle[] =>
  minutes.map((m) => ({ time: T0 + m * MIN, open: 1, high: 1, low: 1, close: 1, volume: undefined, tickCount: 1, firstTickTime: undefined, lastTickTime: undefined, confirmed: true, origin: 'history', revised: false, revisions: 0, backfilled: false, gapBefore: 0 }) as Candle);

/** Series with a short gap (12 missing, kept) and a long one (200 missing, compressed). */
function gappySeries(): CandleSeries {
  const s = new CandleSeries({ timeframe: '1m' });
  const minutes = [...Array.from({ length: 30 }, (_, i) => i), ...Array.from({ length: 30 }, (_, i) => 42 + i), ...Array.from({ length: 30 }, (_, i) => 273 + i)];
  for (const m of minutes) s.addTick(tick(T0 + m * MIN, 100 + (m % 7)));
  return s;
}

function scene(s: CandleSeries, overrides: Partial<SceneInput> = {}) {
  return buildDataScene({
    width: 800, height: 400, pixelRatio: 2, candles: s.getCandles(), timeframeMs: s.timeframe,
    viewport: { from: -3.5, to: 80 }, theme: darkTheme, precision: 2, ...overrides,
  });
}

describe('time axis policy (D10 change request)', () => {
  test('default threshold is 12: 12 missing buckets stay as empty slots, 13 are compressed', () => {
    assert.equal(DEFAULT_TIME_SCALE.maxGapSlots, 12);
    assert.deepEqual([...buildTimeScale(at([0, 13]), MIN).positions], [0, 13]);
    const compressed = buildTimeScale(at([0, 14]), MIN);
    assert.deepEqual([...compressed.positions], [0, 2]);
    assert.equal(compressed.gaps[0]!.compressed, true);
  });

  test('the compressed break is labelled with its hidden duration, e.g. "gap 3h 20m"', () => {
    const s = new CandleSeries({ timeframe: '1m' });
    for (const m of [0, 1, 2, 203, 204]) s.addTick(tick(T0 + m * MIN, 100));
    const texts = scene(s, { viewport: { from: -0.5, to: 8 } }).primitives.flatMap((p) => (p.op === 'text' ? [p.text] : []));
    assert.ok(texts.includes('gap 3h 20m'), texts.join('|'));
  });
});

describe('coordinate round trips', () => {
  test('timeToSlot / slotToTime are inverse across empty slots, compressed gaps and beyond the data', () => {
    const s = gappySeries();
    const scale = buildTimeScale(s.getCandles(), s.timeframe);
    for (let m = -20; m <= 330; m += 0.37) {
      const t = T0 + m * MIN;
      assert.ok(Math.abs(slotToTime(scale, timeToSlot(scale, t)) - t) < 1e-3, `t at ${m}m`);
    }
    for (let slot = -5; slot <= scale.extent + 5; slot += 0.29) {
      assert.ok(Math.abs(timeToSlot(scale, slotToTime(scale, slot)) - slot) < 1e-9, `slot ${slot}`);
    }
  });

  test('a candle time maps exactly to its slot; empty-slot times fall between neighbours', () => {
    const s = gappySeries();
    const scale = buildTimeScale(s.getCandles(), s.timeframe);
    s.getCandles().forEach((c, i) => assert.equal(timeToSlot(scale, c.time), scale.positions[i]));
    // Minute 35 is inside the 12-bucket (uncompressed) gap: exactly one slot per bucket.
    assert.equal(timeToSlot(scale, T0 + 35 * MIN), 35);
  });

  test('timeToX / xToTime round-trip in a rendered frame, at several zooms, pans and sizes', () => {
    const s = gappySeries();
    for (const [width, vp] of [[800, { from: -3.5, to: 80 }], [400, { from: 20, to: 45 }], [1600, { from: -10, to: 120 }]] as const) {
      const g = scene(s, { width, viewport: vp }).geometry;
      for (let x = 0; x <= g.layout.plot.width; x += 13.7) {
        assert.ok(Math.abs(timeToX(g, xToTime(g, x)) - x) < 1e-6, `x ${x} at width ${width}`);
      }
      for (const c of s.getCandles()) assert.ok(Math.abs(xToTime(g, timeToX(g, c.time)) - c.time) < 1e-3);
    }
  });

  test('priceToY / yToPrice round-trip', () => {
    const area = computeLayout(800, 400).plot;
    for (const extent of [{ min: 0.9, max: 1.2 }, { min: 61_000, max: 64_500 }, { min: -5, max: 5 }]) {
      for (let y = area.y; y <= area.y + area.height; y += 7.3) {
        assert.ok(Math.abs(priceToY(yToPrice(y, extent, area), extent, area) - y) < 1e-6);
      }
      const mid = (extent.min + extent.max) / 2;
      assert.ok(Math.abs(yToPrice(priceToY(mid, extent, area), extent, area) - mid) < 1e-9 * Math.max(1, Math.abs(mid)));
    }
  });

  test('candle width is the same for every candle in a frame and depends only on zoom and plot width', () => {
    const s = gappySeries();
    const widths = (sc: ReturnType<typeof scene>) =>
      new Set(sc.primitives.flatMap((p) => (p.op === 'rect' && (p.fill === darkTheme.up || p.fill === darkTheme.down) ? [p.w.toFixed(9)] : [])));
    const a = widths(scene(s, { viewport: { from: -0.5, to: 40 } }));
    const panned = widths(scene(s, { viewport: { from: 30, to: 70.5 } }));
    assert.equal(a.size, 1);
    assert.deepEqual(panned, a);
  });
});
