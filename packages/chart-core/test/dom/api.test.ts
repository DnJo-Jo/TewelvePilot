import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import { ChartDestroyedError, createChart, type Chart } from '../../src/dom/chart.ts';
import { FakeElement, FakeResizeObserver, fakeEnvironment } from '../helpers/fake-dom.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function setup(n = 300, clock = () => T0 + (n - 1) * MIN + 20_000) {
  const fx = fakeEnvironment(2);
  const container = new FakeElement(800, 400);
  const chart = createChart(container as unknown as HTMLElement, { environment: fx.environment, timeframe: '1m', clock });
  for (let i = 0; i < n; i++) chart.update(tick(T0 + i * MIN, 100 + (i % 10), { volume: 1 }));
  fx.frames.flush();
  const root = container.children[0]!;
  const [data, overlay] = [fx.canvases[0]!, fx.canvases[1]!];
  const button = root.children[2]!;
  const live = root.children[3]!;
  return { ...fx, container, chart, data, overlay, button, live };
}

const width = (c: Chart) => c.getViewport().to - c.getViewport().from;

beforeEach(() => {
  FakeResizeObserver.instances = [];
});

describe('public API (spec §7)', () => {
  test('setHistory + update + getIntegrityReport + getRangeStats on a chart-owned series', () => {
    const fx = fakeEnvironment();
    const chart = createChart(new FakeElement() as unknown as HTMLElement, { environment: fx.environment });
    const bars = Array.from({ length: 20 }, (_, i) => ({ time: T0 + i * 5 * MIN, open: 1, high: 2, low: 0.5, close: 1.5 + i / 100 }));
    assert.deepEqual(chart.setHistory(bars, '5m'), { applied: 20, rejected: 0 });
    assert.equal(chart.getTimeframe(), 5 * MIN);
    assert.equal(chart.update(tick(T0 + 100 * MIN, 1.7)), 'accepted');
    assert.equal(chart.update(tick(T0 + 100 * MIN, 1.7)), 'duplicate');
    const report = chart.getIntegrityReport();
    assert.equal(report.duplicatesDropped, 1);
    assert.equal(report.candles, 21);
    assert.equal(report.balanced, true);
    const stats = chart.getRangeStats({ from: T0, to: T0 + 45 * MIN })!;
    assert.equal(stats.count, 10);
    assert.equal(stats.highTime, T0);
    chart.destroy();
  });

  test('getVisibleRange / setVisibleRange round-trip in time', () => {
    const { chart, frames } = setup();
    chart.setVisibleRange({ from: T0 + 100 * MIN, to: T0 + 160 * MIN });
    frames.flush();
    const r = chart.getVisibleRange()!;
    assert.ok(Math.abs(r.from - (T0 + 100 * MIN)) < 1e-3 && Math.abs(r.to - (T0 + 160 * MIN)) < 1e-3);
  });

  test('on/off: events fire until removed', () => {
    const { chart, overlay, frames } = setup();
    const seen: string[] = [];
    const fn = () => seen.push('range');
    chart.on('visibleRangeChange', fn);
    overlay.dispatch('wheel', { deltaX: 0, deltaY: 100, clientX: 300, clientY: 100 });
    chart.off('visibleRangeChange', fn);
    overlay.dispatch('wheel', { deltaX: 0, deltaY: 100, clientX: 300, clientY: 100 });
    frames.flush();
    assert.deepEqual(seen, ['range']);
  });

  test('destroy() is idempotent and never throws; other methods throw a clear error naming the method', () => {
    const { chart, container } = setup();
    chart.destroy();
    assert.doesNotThrow(() => chart.destroy());
    assert.doesNotThrow(() => chart.destroy());
    assert.equal(container.children.length, 0);
    assert.throws(() => chart.update(tick(T0, 1)), (e: unknown) => e instanceof ChartDestroyedError && /update\(\) cannot be called after destroy\(\)/.test(e.message));
    for (const call of [() => chart.setHistory([]), () => chart.setTimeframe('5m'), () => chart.getVisibleRange(), () => chart.getIntegrityReport(), () => chart.getRangeStats({ from: 0, to: 1 }), () => chart.on('liveChange', () => {})]) {
      assert.throws(call, ChartDestroyedError);
    }
    assert.deepEqual(chart.getResourceCounts(), { listeners: 0, observers: 0, frames: 0, timers: 0 });
  });

  test('destroy() completes and removes the DOM even if a host listener removal throws', () => {
    const { chart, container, overlay } = setup();
    overlay.removeEventListener = () => {
      throw new Error('host bug');
    };
    assert.doesNotThrow(() => chart.destroy());
    assert.equal(container.children.length, 0);
  });

  test('uses the container\'s own document (iframe embedding) when none is injected', () => {
    const fx = fakeEnvironment();
    const container = new FakeElement() as FakeElement & { ownerDocument?: unknown };
    container.ownerDocument = fx.environment.document;
    const { document: _omit, ...rest } = fx.environment;
    const chart = createChart(container as unknown as HTMLElement, { environment: rest });
    assert.equal(fx.canvases.length, 2, 'canvases created through the container\'s document');
    chart.destroy();
  });
});

describe('touch: pinch, long-press crosshair, long-press selection', () => {
  test('two-finger pinch zooms around the midpoint', () => {
    const { chart, overlay } = setup();
    const w0 = width(chart);
    overlay.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 300, clientY: 100 });
    overlay.dispatch('pointerdown', { pointerId: 2, pointerType: 'touch', button: 0, clientX: 400, clientY: 100 });
    overlay.dispatch('pointermove', { pointerId: 2, pointerType: 'touch', clientX: 500, clientY: 100 }); // spread: zoom in
    assert.ok(width(chart) < w0 * 0.8, `width ${width(chart)} vs ${w0}`);
    overlay.dispatch('pointerup', { pointerId: 2, pointerType: 'touch' });
    overlay.dispatch('pointerup', { pointerId: 1, pointerType: 'touch' });
  });

  test('a touch drag pans and shows no crosshair', () => {
    const { chart, overlay, frames } = setup();
    let crosshair = 0;
    chart.on('crosshairMove', (c) => c && crosshair++);
    const from0 = chart.getViewport().from;
    overlay.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 300, clientY: 100 });
    overlay.dispatch('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 400, clientY: 100 });
    frames.flush();
    assert.ok(chart.getViewport().from < from0);
    assert.equal(crosshair, 0);
  });

  test('long-press shows the crosshair; dragging after it selects a range; lifting hides the crosshair', () => {
    const { chart, overlay, frames, timers } = setup();
    const seen: Array<number | null> = [];
    chart.on('crosshairMove', (c) => seen.push(c ? c.index : null));
    const vp0 = chart.getViewport();
    overlay.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 300, clientY: 100 });
    timers.flush(); // the long-press timer fires
    frames.flush();
    assert.equal(typeof seen.at(-1), 'number');
    overlay.dispatch('pointermove', { pointerId: 1, pointerType: 'touch', clientX: 450, clientY: 100 });
    overlay.dispatch('pointerup', { pointerId: 1, pointerType: 'touch' });
    frames.flush();
    assert.ok(chart.getSelection()!.stats!.count > 5);
    assert.deepEqual(chart.getViewport(), vp0, 'selecting does not pan');
    assert.equal(seen.at(-1), null);
  });
});

describe('desktop navigation extras', () => {
  test('regression: setPointerCapture throwing NotFoundError (inactive pointer) does not break the gesture', () => {
    const { chart, overlay } = setup();
    overlay.setPointerCapture = () => {
      throw new Error('NotFoundError: No active pointer with the given id is found.');
    };
    const from0 = chart.getViewport().from;
    assert.doesNotThrow(() => overlay.dispatch('pointerdown', { pointerId: 9, button: 0, clientX: 300, clientY: 100 }));
    overlay.dispatch('pointermove', { pointerId: 9, clientX: 400, clientY: 100 });
    assert.ok(chart.getViewport().from < from0, 'drag still pans');
  });

  test('select mode: S toggles, plain drag then selects instead of panning', () => {
    const { chart, overlay, live } = setup();
    overlay.dispatch('keydown', { key: 's' });
    assert.match(live.textContent, /selection on/);
    const vp0 = chart.getViewport();
    overlay.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 200, clientY: 100 });
    overlay.dispatch('pointermove', { pointerId: 1, clientX: 300, clientY: 100 });
    overlay.dispatch('pointerup', { pointerId: 1 });
    assert.deepEqual(chart.getViewport(), vp0);
    assert.ok(chart.getSelection());
  });

  test('jump-to-live button appears when scrolled away and brings the view back', () => {
    const { chart, overlay, button, frames } = setup();
    const live: boolean[] = [];
    chart.on('liveChange', (v) => live.push(v));
    assert.equal(button.style.display, 'none');
    overlay.dispatch('keydown', { key: 'Home' });
    assert.equal(button.style.display, 'block');
    button.dispatch('click');
    frames.flush();
    assert.equal(button.style.display, 'none');
    assert.deepEqual(live, [false, true]);
  });

  test('keyboard navigation announces a summary in the aria-live region', () => {
    const { overlay, live } = setup();
    overlay.dispatch('keydown', { key: 'ArrowLeft' });
    assert.match(live.textContent, /^Showing .* bars, return [+-]\d+\.\d\d%\. Not live\.$/);
    assert.equal(live.attributes['aria-live'], 'polite');
  });

  test('countdown: a 1 Hz overlay refresh runs through the tracker only while a candle is forming', () => {
    const { chart, timers, frames, data, overlay } = setup();
    assert.equal(timers.pending.size, 1, 'one countdown timer');
    const dataCalls = data.ctx.calls.length;
    const overlayCalls = overlay.ctx.calls.length;
    timers.flush();
    frames.flush();
    assert.equal(data.ctx.calls.length, dataCalls, 'countdown never redraws candles');
    assert.ok(overlay.ctx.calls.length > overlayCalls);
    chart.advanceTime(T0 + 400 * MIN); // newest candle confirmed → countdown stops
    frames.flush();
    timers.flush();
    frames.flush();
    assert.equal(timers.pending.size, 0);
  });

  test('status badge and integrity toggle', () => {
    const { chart, overlay, data, frames } = setup();
    chart.setStatus({ text: 'RECONNECTING', tone: 'warn' });
    frames.flush();
    assert.ok(overlay.ctx.texts().includes('RECONNECTING'));
    chart.setOptions({ integrity: false });
    frames.flush();
    const before = data.ctx.calls.length;
    chart.setOptions({ integrity: true });
    frames.flush();
    assert.ok(data.ctx.texts().slice(-40).includes('backfilled') || data.ctx.calls.length > before);
  });

  test('a chart-owned series works with a user-supplied series too (setSeries)', () => {
    const { chart, frames } = setup(10);
    const s = new CandleSeries({ timeframe: '1m' });
    s.addTick(tick(T0, 5));
    chart.setSeries(s);
    frames.flush();
    assert.equal(chart.getSeries(), s);
    assert.equal(chart.getIntegrityReport().candles, 1);
  });
});
