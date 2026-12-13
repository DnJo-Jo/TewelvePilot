import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import { ChartDestroyedError, createChart, type Chart } from '../../src/dom/chart.ts';
import { FakeCanvas, FakeElement, FakeResizeObserver, fakeEnvironment } from '../helpers/fake-dom.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function filledSeries(n: number, opts: { maxCandles?: number } = {}): CandleSeries {
  const s = new CandleSeries({ timeframe: '1m', ...opts });
  for (let i = 0; i < n; i++) s.addTick(tick(T0 + i * MIN, 100 + (i % 10), { volume: 1 }));
  return s;
}

function setup(series: CandleSeries | null = filledSeries(300)) {
  const fx = fakeEnvironment(2);
  const container = new FakeElement(800, 400);
  const chart = createChart(container as unknown as HTMLElement, { series, environment: fx.environment });
  const dataCanvas = fx.canvases[0]!;
  // Input events go to the overlay (top) canvas.
  const canvas = fx.canvases[1]!;
  return { ...fx, container, chart, canvas, dataCanvas, series };
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
});

describe('createChart', () => {
  test('appends one wrapper with a data and an overlay canvas, both sized to container × devicePixelRatio', () => {
    const { container, canvas, dataCanvas, chart } = setup();
    assert.equal(container.children.length, 1);
    const root = container.children[0]!;
    assert.equal(root, chart.element as unknown);
    assert.deepEqual(root.children.slice(0, 2), [dataCanvas, canvas]);
    assert.equal(root.children.length, 4, 'canvases + jump-to-live button + aria-live region');
    for (const c of [dataCanvas, canvas]) assert.deepEqual([c.width, c.height], [1600, 800]);
    assert.equal(canvas.style.touchAction, 'none');
    assert.equal(chart.overlayCanvas, canvas as unknown);
  });

  test('redraws are coalesced into one animation frame', () => {
    const { frames, series } = setup();
    frames.flush();
    const before = frames.requested;
    for (let i = 0; i < 50; i++) series!.addTick(tick(T0 + 300 * MIN + i, 120));
    assert.equal(frames.requested - before, 1);
    assert.equal(frames.flush(), 1);
  });

  test('fits the latest bars on first render and follows new candles', () => {
    const { chart, frames, series } = setup();
    frames.flush();
    const vp = chart.getViewport();
    assert.ok(vp.to > 299 && vp.from < 299);
    series!.addTick(tick(T0 + 300 * MIN, 101));
    frames.flush();
    assert.ok(Math.abs(chart.getViewport().to - (vp.to + 1)) < 1e-9);
  });

  test('after panning back, new candles and evictions do not move the view', () => {
    const { chart, frames, canvas } = setup(filledSeries(300, { maxCandles: 300 }));
    frames.flush();
    canvas.dispatch('wheel', { deltaX: -300, deltaY: 0, clientX: 400, clientY: 200 });
    frames.flush();
    const series = chart.getSeries()!;
    const leftTime = series.at(Math.round(chart.getViewport().from))!.time;
    for (let i = 0; i < 20; i++) series.addTick(tick(T0 + (300 + i) * MIN, 100)); // each evicts one
    frames.flush();
    assert.equal(series.at(Math.round(chart.getViewport().from))!.time, leftTime);
  });

  test('live tick before backfill: the view still fits the backfill (auto-fit until user interaction)', () => {
    const { chart, frames, series } = setup(new CandleSeries({ timeframe: '1m' }));
    frames.flush();
    series!.addTick(tick(T0 + 600 * MIN + 5, 100));
    frames.flush();
    series!.mergeHistory(Array.from({ length: 600 }, (_, i) => ({ time: T0 + i * MIN, open: 1, high: 2, low: 0.5, close: 1.5 })));
    frames.flush();
    const vp = chart.getViewport();
    assert.ok(vp.to - vp.from >= 100, `expected a full fit, got width ${vp.to - vp.from}`);
    assert.ok(vp.to >= 600);
  });

  test('after the user zooms, auto-fit stops; fitContent() re-enables it', () => {
    const { chart, frames, canvas, series } = setup(filledSeries(50));
    frames.flush();
    canvas.dispatch('wheel', { deltaX: 0, deltaY: -300, clientX: 300, clientY: 100 });
    frames.flush();
    const zoomed = chart.getViewport().to - chart.getViewport().from;
    series!.mergeHistory(Array.from({ length: 200 }, (_, i) => ({ time: T0 - (i + 1) * MIN, open: 1, high: 2, low: 0.5, close: 1.5 })));
    frames.flush();
    assert.ok(Math.abs(chart.getViewport().to - chart.getViewport().from - zoomed) < 1e-9, 'user zoom preserved');
    chart.fitContent();
    frames.flush();
    assert.ok(chart.getViewport().to - chart.getViewport().from > zoomed);
  });

  test('time-slot view: a compressed overnight gap keeps the view compact and stats exact', () => {
    const series = new CandleSeries({ timeframe: '1m' });
    for (let i = 0; i < 60; i++) series.addTick(tick(T0 + i * MIN, 100));
    for (let i = 0; i < 60; i++) series.addTick(tick(T0 + (1000 + i) * MIN, 101));
    const { chart, frames } = setup(series);
    frames.flush();
    const vp = chart.getViewport();
    assert.ok(vp.to - vp.from < 130, 'gap compressed, not 1000+ slots wide');
    const stats = chart.getVisibleStats()!;
    assert.equal(stats.count, 120);
    assert.equal(stats.toIndex, 119);
  });

  test('wheel zooms around the cursor and prevents page scroll', () => {
    const { chart, frames, canvas } = setup();
    frames.flush();
    const w0 = chart.getViewport().to - chart.getViewport().from;
    const e = canvas.dispatch('wheel', { deltaX: 0, deltaY: 200, clientX: 300, clientY: 100 });
    assert.equal(e.defaultPrevented, true);
    assert.ok(chart.getViewport().to - chart.getViewport().from > w0);
    const wheel = [...canvas.listeners.get('wheel')!][0]!;
    assert.deepEqual(wheel.opts, { passive: false });
  });

  test('drag pans with pointer capture', () => {
    const { chart, frames, canvas } = setup();
    frames.flush();
    const from0 = chart.getViewport().from;
    canvas.dispatch('pointerdown', { button: 0, pointerId: 7, clientX: 400, clientY: 100 });
    assert.equal(canvas.hasPointerCapture(7), true);
    canvas.dispatch('pointermove', { pointerId: 7, clientX: 500, clientY: 100 });
    assert.ok(chart.getViewport().from < from0);
    canvas.dispatch('pointerup', { pointerId: 7, clientX: 500, clientY: 100 });
    assert.equal(canvas.hasPointerCapture(7), false);
  });

  test('crosshair listener gets the hovered candle, then null on leave', () => {
    const { chart, frames, canvas } = setup();
    frames.flush();
    const seen: Array<number | null> = [];
    chart.onCrosshairMove((info) => seen.push(info ? info.index : null));
    canvas.dispatch('pointermove', { clientX: 400, clientY: 100 });
    frames.flush();
    canvas.dispatch('pointerleave', {});
    frames.flush();
    assert.equal(typeof seen[0], 'number');
    assert.equal(seen.at(-1), null);
  });

  test('visible stats cover exactly the visible candles', () => {
    const { chart, frames } = setup();
    frames.flush();
    const stats = chart.getVisibleStats()!;
    const vp = chart.getViewport();
    assert.equal(stats.toIndex, 299);
    assert.ok(stats.fromIndex >= Math.floor(vp.from));
  });

  test('ResizeObserver updates the backing store', () => {
    const { container, canvas, frames } = setup();
    container.width = 400;
    FakeResizeObserver.instances[0]!.trigger();
    frames.flush();
    assert.equal(canvas.width, 800);
  });

  test('timeframe switch (reset) refits the view', () => {
    const { chart, frames, series } = setup();
    frames.flush();
    chart.setViewport({ from: 0, to: 50 });
    series!.setTimeframe('5m', { resample: true });
    frames.flush();
    assert.ok(chart.getViewport().to >= series!.length - 1);
  });

  test('works without ResizeObserver (manual resize)', () => {
    const fx = fakeEnvironment(1);
    const container = new FakeElement(300, 200);
    const chart = createChart(container as unknown as HTMLElement, { environment: { ...fx.environment, ResizeObserver: undefined } });
    container.width = 600;
    chart.resize();
    assert.equal(fx.canvases[0]!.width, 600);
    chart.destroy();
  });
});

describe('destroy() lifecycle guarantees', () => {
  test('removes canvas, listeners, observer, pending frame and series subscription', () => {
    const { chart, container, canvas, frames, series } = setup();
    let crosshairCalls = 0;
    chart.onCrosshairMove(() => crosshairCalls++);
    chart.redraw();
    assert.ok(frames.pending.size > 0);
    assert.ok(canvas.listenerCount() > 0);

    chart.destroy();

    assert.equal(chart.destroyed, true);
    assert.equal(container.children.length, 0);
    assert.equal((chart.element as unknown as FakeElement).parentNode, null);
    assert.equal(canvas.listenerCount(), 0);
    assert.deepEqual(chart.getResourceCounts(), { listeners: 0, observers: 0, frames: 0, timers: 0 });
    assert.equal(FakeResizeObserver.instances[0]!.observed.size, 0);
    assert.equal(frames.pending.size, 0);

    const requested = frames.requested;
    series!.addTick(tick(T0 + 1000 * MIN, 1)); // series keeps working, chart no longer listens
    canvas.dispatch('pointermove', { clientX: 1, clientY: 1 });
    FakeResizeObserver.instances[0]!.trigger();
    assert.equal(frames.requested, requested);
    assert.equal(crosshairCalls, 0);
  });

  test('destroy is idempotent; every other method throws ChartDestroyedError', () => {
    const { chart } = setup();
    chart.destroy();
    assert.doesNotThrow(() => chart.destroy());
    const calls: Array<(c: Chart) => unknown> = [
      (c) => c.setSeries(null), (c) => c.getSeries(), (c) => c.setOptions({}), (c) => c.getViewport(),
      (c) => c.setViewport({ from: 0, to: 1 }), (c) => c.fitContent(), (c) => c.getVisibleStats(),
      (c) => c.onCrosshairMove(() => {}), (c) => c.onViewportChange(() => {}), (c) => c.resize(),
      (c) => c.redraw(), (c) => c.renderNow(),
    ];
    for (const call of calls) assert.throws(() => call(chart), ChartDestroyedError);
  });

  test('a frame already queued before destroy does not draw', () => {
    const { chart, canvas, frames } = setup();
    chart.redraw();
    const queued = [...frames.pending.values()];
    chart.destroy();
    const before = canvas.ctx.calls.length;
    for (const cb of queued) cb(); // simulate a host that fires it anyway
    assert.equal(canvas.ctx.calls.length, before);
  });

  test('destroy → recreate on the same container works and leaves exactly one canvas', () => {
    const fx = fakeEnvironment();
    const container = new FakeElement();
    const series = filledSeries(50);
    for (let i = 0; i < 25; i++) {
      const chart = createChart(container as unknown as HTMLElement, { series, environment: fx.environment });
      fx.frames.flush();
      assert.equal(container.children.length, 1);
      chart.destroy();
      assert.equal(container.children.length, 0);
    }
    assert.ok(fx.canvases.every((c: FakeCanvas) => c.listenerCount() === 0));
    assert.ok(FakeResizeObserver.instances.every((o) => o.observed.size === 0));
  });
});
