import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildDataScene, buildOverlayScene, hitTest, type SceneInput } from '../../src/core/scene.ts';
import { CandleSeries } from '../../src/core/series.ts';
import { darkTheme } from '../../src/core/theme.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function seriesOf(n: number, base = 100): CandleSeries {
  const s = new CandleSeries({ timeframe: '1m' });
  for (let i = 0; i < n; i++) s.addTick(tick(T0 + i * MIN, base + (i % 7), { volume: 1 }));
  return s;
}

function input(s: CandleSeries, overrides: Partial<SceneInput> = {}): SceneInput {
  return {
    width: 800, height: 400, pixelRatio: 2, candles: s.getCandles(), timeframeMs: s.timeframe,
    viewport: { from: s.length - 100.5, to: s.length + 2.5 }, theme: darkTheme, precision: 2, ...overrides,
  };
}

describe('scene builder (plain primitives, no canvas)', () => {
  test('primitives are plain data: a JSON round trip is lossless', () => {
    const data = buildDataScene(input(seriesOf(50)));
    const overlay = buildOverlayScene(data.geometry, seriesOf(50).getCandles(), darkTheme, { pointer: { x: 200, y: 100 }, selection: { first: 10, last: 20 } });
    for (const prims of [data.primitives, overlay.primitives]) {
      assert.deepEqual(JSON.parse(JSON.stringify(prims)), prims);
      assert.ok(prims.every((p) => Object.getPrototypeOf(p) === Object.prototype));
    }
  });

  test('data layer cost is O(visible): primitive count does not grow with history', () => {
    const small = buildDataScene(input(seriesOf(200)));
    const large = buildDataScene(input(seriesOf(20_000)));
    assert.equal(large.primitives.length, small.primitives.length);
    assert.equal(large.drawn, small.drawn);
  });

  test('overlay never visits the visible slice: same output for 1k and 20k candles', () => {
    const sizes = [1_000, 20_000].map((n) => {
      const s = seriesOf(n);
      const data = buildDataScene(input(s));
      return buildOverlayScene(data.geometry, s.getCandles(), darkTheme, { pointer: { x: 300, y: 100 }, selection: null }).primitives.length;
    });
    assert.equal(sizes[0], sizes[1]);
    assert.ok(sizes[0]! <= 10, `overlay has ${sizes[0]} primitives`);
  });

  test('fixed price-axis width: the plot does not move when price magnitude changes', () => {
    const a = buildDataScene(input(seriesOf(50, 1)));
    const b = buildDataScene(input(seriesOf(50, 1_234_567)));
    assert.deepEqual(a.geometry.layout.plot, b.geometry.layout.plot);
    assert.equal(a.geometry.layout.priceAxis.width, 68);
    const wide = buildDataScene(input(seriesOf(50), { priceAxisWidth: 90 }));
    assert.equal(wide.geometry.layout.plot.width, 800 - 90);
  });

  test('every clip is closed and 1px lines are snapped to the device grid', () => {
    const data = buildDataScene(input(seriesOf(50)));
    const clips = data.primitives.filter((p) => p.op === 'clip').length;
    assert.equal(clips, data.primitives.filter((p) => p.op === 'unclip').length);
    const grid = data.primitives.find((p) => p.op === 'lines')!;
    assert.ok(grid.op === 'lines');
    for (const v of grid.coords) {
      const frac = (v * 2) % 1;
      assert.ok(Math.abs(frac - 0.5) < 1e-9 || Number.isInteger(v * 2) || v === 0 || v === 732, `unsnapped ${v}`);
    }
  });

  test('selection: shaded band plus stats for exactly the selected candles', () => {
    const s = seriesOf(120);
    const data = buildDataScene(input(s));
    const overlay = buildOverlayScene(data.geometry, s.getCandles(), darkTheme, { pointer: null, selection: { first: 100, last: 109 } });
    assert.equal(overlay.selectionStats!.count, 10);
    assert.equal(overlay.selectionStats!.fromIndex, 100);
    assert.ok(overlay.primitives.some((p) => p.op === 'rect' && p.fill === darkTheme.selection));
    assert.ok(overlay.primitives.some((p) => p.op === 'label' && p.text.startsWith('10 bars')));
  });

  test('legend marks revised candles', () => {
    const s = new CandleSeries({ timeframe: '1m', revisionWindowMs: 10 * MIN });
    s.addTick(tick(T0, 100));
    s.addTick(tick(T0 + MIN, 101)); // confirms candle 0
    s.addTick(tick(T0 + 30_000, 150)); // late: revises candle 0
    const data = buildDataScene(input(s, { viewport: { from: -0.5, to: 4 } }));
    const x = data.geometry.layout.plot.width * (0.5 / 4.5);
    assert.equal(hitTest(data.geometry, x, 100), 0);
    const overlay = buildOverlayScene(data.geometry, s.getCandles(), darkTheme, { pointer: { x, y: 100 }, selection: null });
    assert.ok(overlay.primitives.some((p) => p.op === 'text' && p.text.includes('(revised ×1)')));
  });
});
