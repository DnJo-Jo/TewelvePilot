import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import { renderScene, type Scene } from '../../src/render-canvas/renderer.ts';
import { darkTheme } from '../../src/render-canvas/theme.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';
import { RecordingContext } from '../helpers/recording-context.ts';

function seriesOf(n: number, { volume = true, gapAt = -1 } = {}): CandleSeries {
  const s = new CandleSeries({ timeframe: '1m' });
  for (let i = 0; i < n; i++) {
    const t = T0 + (i >= gapAt && gapAt >= 0 ? i + 5 : i) * MIN;
    s.addTick(tick(t, 100 + (i % 7), volume ? { volume: 10 + i } : {}));
    s.addTick(tick(t + 30_000, 100 + (i % 5), volume ? { volume: 1 } : {}));
  }
  return s;
}

function scene(s: CandleSeries, overrides: Partial<Scene> = {}): Scene {
  return {
    width: 800, height: 400, pixelRatio: 2, candles: s.getCandles(), timeframeMs: s.timeframe,
    viewport: { from: -0.5, to: s.length + 2.5 }, theme: darkTheme, precision: 2, ...overrides,
  };
}

describe('renderScene', () => {
  test('applies the device pixel ratio and paints the background first', () => {
    const ctx = new RecordingContext();
    renderScene(ctx, scene(seriesOf(10)));
    assert.deepEqual(ctx.calls[0], { op: 'setTransform', args: [2, 0, 0, 2, 0, 0], fillStyle: '#000', strokeStyle: '#000' });
    assert.equal(ctx.calls[1]!.op, 'fillRect');
    assert.equal(ctx.calls[1]!.fillStyle, darkTheme.background);
  });

  test('draws one body per visible candle and only visits the viewport', () => {
    const s = seriesOf(500);
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(s, { viewport: { from: 399.5, to: 449.5 } }));
    // Bars whose slot touches an edge (399, 450) are included and clipped.
    assert.deepEqual([info.first, info.last], [399, 450]);
    assert.equal(info.drawn, 52);
  });

  test('marks the unconfirmed candle with the pending outline', () => {
    const ctx = new RecordingContext();
    renderScene(ctx, scene(seriesOf(5), { integrity: false }));
    const outlines = ctx.calls.filter((c) => c.op === 'strokeRect');
    assert.equal(outlines.length, 1);
    assert.equal(outlines[0]!.strokeStyle, darkTheme.pending);
  });

  test('draws volume bars only when candles carry volume', () => {
    const withVol = new RecordingContext();
    renderScene(withVol, scene(seriesOf(5)));
    const noVol = new RecordingContext();
    const info = renderScene(noVol, scene(seriesOf(5, { volume: false })));
    const volBars = (ctx: RecordingContext) => ctx.calls.filter((c) => c.op === 'fillRect' && (c.fillStyle === darkTheme.upVolume || c.fillStyle === darkTheme.downVolume)).length;
    assert.equal(volBars(withVol), 5);
    assert.equal(volBars(noVol), 0);
    assert.equal(info.layout.volume.height, 0);
  });

  test('short gaps are empty time slots: no synthetic candles, no marker', () => {
    const s = seriesOf(20, { gapAt: 10 }); // 5 missing buckets ≤ maxGapSlots (5)
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(s, { viewport: { from: -0.5, to: 30 } }));
    assert.equal(info.drawn, 20);
    assert.equal(info.gapMarkers, 0);
    assert.equal(info.timeScale.extent, 25);
    assert.equal(info.timeScale.positions[10], 15);
  });

  test('long gaps are compressed to one slot with a dashed marker showing the hidden duration', () => {
    const s = new CandleSeries({ timeframe: '1m' });
    for (let i = 0; i < 10; i++) s.addTick(tick(T0 + i * MIN, 100 + i));
    for (let i = 0; i < 10; i++) s.addTick(tick(T0 + (1000 + i) * MIN, 100 + i)); // 990 missing
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(s, { viewport: { from: -0.5, to: 25 } }));
    assert.equal(info.timeScale.extent, 21);
    assert.equal(info.gapMarkers, 1);
    assert.ok(ctx.texts().includes('gap 16h'), ctx.texts().join('|'));
    assert.ok(ctx.calls.some((c) => c.op === 'setLineDash' && (c.args[0] as number[])[0] === 3));
  });

  test('crosshair over an empty slot hovers nothing', () => {
    const s = seriesOf(20, { gapAt: 10 });
    const ctx = new RecordingContext();
    const vp = { from: -0.5, to: 24.5 };
    const plotW = 800 - 68;
    const xOfSlot = (slot: number) => ((slot - vp.from) / (vp.to - vp.from)) * plotW;
    assert.equal(renderScene(ctx, scene(s, { viewport: vp, crosshair: { x: xOfSlot(12), y: 100 } })).hoverIndex, null);
    assert.equal(renderScene(ctx, scene(s, { viewport: vp, crosshair: { x: xOfSlot(15), y: 100 } })).hoverIndex, 10);
  });

  test('crosshair snaps to a candle and shows its OHLC legend', () => {
    const s = seriesOf(10);
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(s, { crosshair: { x: 100, y: 100 } }));
    assert.ok(info.hoverIndex !== null && info.hoverIndex >= 0 && info.hoverIndex < 10);
    const legend = ctx.texts().find((t) => t.startsWith('O '));
    const c = s.at(info.hoverIndex!)!;
    assert.ok(legend?.includes(`C ${c.close.toFixed(2)}`));
  });

  test('crosshair outside the plot is ignored', () => {
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(seriesOf(10), { crosshair: { x: 790, y: 395 } }));
    assert.equal(info.hoverIndex, null);
  });

  test('watermark text is rendered (simulation must be visibly labelled)', () => {
    const ctx = new RecordingContext();
    renderScene(ctx, scene(seriesOf(3), { watermark: 'SIMULATION' }));
    assert.ok(ctx.texts().includes('SIMULATION'));
  });

  test('empty series renders background and axes without throwing', () => {
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(new CandleSeries({ timeframe: '1m' }), { viewport: { from: -0.5, to: 10 } }));
    assert.deepEqual([info.drawn, info.extent, info.last], [0, null, -1]);
  });

  test('very dense zoom falls back to wick-only drawing', () => {
    const s = seriesOf(2000);
    const ctx = new RecordingContext();
    const info = renderScene(ctx, scene(s, { viewport: { from: -0.5, to: 1999.5 } }));
    assert.equal(info.drawn, 0);
    assert.ok(ctx.count('lineTo') >= 2000);
  });

  test('time-axis labels fall on round period boundaries', () => {
    const ctx = new RecordingContext();
    renderScene(ctx, scene(seriesOf(300), { viewport: { from: 0.5, to: 300 } }));
    const labels = ctx.texts().filter((t) => /^\d\d:\d\d$/.test(t));
    assert.ok(labels.length >= 3);
    for (const l of labels) assert.equal(Number(l.slice(3)) % 5, 0, l);
  });

  test('restores every save (no leaked canvas state)', () => {
    const ctx = new RecordingContext();
    renderScene(ctx, scene(seriesOf(10), { watermark: 'X', crosshair: { x: 50, y: 50 } }));
    assert.equal(ctx.count('save'), ctx.count('restore'));
    assert.deepEqual(ctx.lineDash, []);
  });
});
