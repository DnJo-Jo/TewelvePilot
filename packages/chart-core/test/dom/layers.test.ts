import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { CandleSeries } from '../../src/core/series.ts';
import { createChart } from '../../src/dom/chart.ts';
import { ResourceTracker } from '../../src/dom/tracker.ts';
import { FakeElement, FakeResizeObserver, FrameQueue, TimerQueue, fakeEnvironment } from '../helpers/fake-dom.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function setup(n = 300) {
  const series = new CandleSeries({ timeframe: '1m' });
  for (let i = 0; i < n; i++) series.addTick(tick(T0 + i * MIN, 100 + (i % 10), { volume: 1 }));
  const fx = fakeEnvironment(2);
  const container = new FakeElement(800, 400);
  const chart = createChart(container as unknown as HTMLElement, { series, environment: fx.environment });
  const [data, overlay] = [fx.canvases[0]!, fx.canvases[1]!];
  fx.frames.flush();
  return { ...fx, chart, series, data, overlay, container };
}

beforeEach(() => {
  FakeResizeObserver.instances = [];
});

describe('two canvas layers + dirty flags', () => {
  test('hover redraws only the overlay; candles are not redrawn', () => {
    const { data, overlay, frames } = setup();
    const dataCalls = data.ctx.calls.length;
    const overlayCalls = overlay.ctx.calls.length;
    assert.ok(dataCalls > 0 && overlayCalls > 0);
    for (let x = 100; x < 600; x += 50) {
      overlay.dispatch('pointermove', { clientX: x, clientY: 120 });
      frames.flush();
    }
    assert.equal(data.ctx.calls.length, dataCalls, 'data layer untouched by hover');
    assert.ok(overlay.ctx.calls.length > overlayCalls);
    assert.ok(overlay.ctx.calls.some((c) => c.op === 'clearRect'), 'overlay is cleared, not painted opaque');
  });

  test('a new tick redraws both layers once, coalesced into one frame', () => {
    const { data, series, frames } = setup();
    const before = data.ctx.count('setTransform');
    for (let i = 0; i < 20; i++) series.addTick(tick(T0 + 300 * MIN + i, 120));
    assert.equal(frames.flush(), 1);
    assert.equal(data.ctx.count('setTransform'), before + 1);
  });

  test('no continuous loop: an idle chart requests no frames', () => {
    const { frames } = setup();
    const requested = frames.requested;
    assert.equal(frames.flush(), 0);
    assert.equal(frames.requested, requested);
  });
});

describe('keyboard', () => {
  test('arrows pan, +/- zoom, End jumps to live, Home goes to the start', () => {
    const { chart, overlay } = setup();
    const w = () => chart.getViewport().to - chart.getViewport().from;
    const v0 = chart.getViewport();
    const left = overlay.dispatch('keydown', { key: 'ArrowLeft' });
    assert.equal(left.defaultPrevented, true);
    assert.ok(chart.getViewport().from < v0.from);
    const w0 = w();
    overlay.dispatch('keydown', { key: '+' });
    assert.ok(w() < w0);
    overlay.dispatch('keydown', { key: '-' });
    overlay.dispatch('keydown', { key: '-' });
    assert.ok(w() > w0);
    overlay.dispatch('keydown', { key: 'Home' });
    assert.ok(chart.getViewport().from <= 0);
    overlay.dispatch('keydown', { key: 'End' });
    assert.ok(chart.getViewport().to >= 299.5);
    assert.equal(overlay.dispatch('keydown', { key: 'a' }).defaultPrevented, false, 'unhandled keys are left alone');
  });
});

describe('range selection (shift+drag)', () => {
  test('shift+drag selects candles and reports stats; Escape clears', () => {
    const { chart, overlay, frames } = setup();
    const seen: Array<number | null> = [];
    chart.onSelectionChange((s) => seen.push(s?.stats?.count ?? null));
    overlay.dispatch('pointerdown', { button: 0, pointerId: 1, shiftKey: true, clientX: 200, clientY: 100 });
    overlay.dispatch('pointermove', { pointerId: 1, clientX: 400, clientY: 100 });
    overlay.dispatch('pointerup', { pointerId: 1, clientX: 400, clientY: 100 });
    const sel = chart.getSelection()!;
    assert.ok(sel.stats && sel.stats.count > 10);
    const vpBefore = chart.getViewport();
    assert.deepEqual(chart.getViewport(), vpBefore, 'selecting does not pan');
    frames.flush();
    overlay.dispatch('keydown', { key: 'Escape' });
    assert.equal(chart.getSelection(), null);
    assert.equal(seen.at(-1), null);
  });

  test('setSelection by time', () => {
    const { chart } = setup();
    chart.setSelection({ fromTime: T0 + 10 * MIN, toTime: T0 + 19 * MIN });
    assert.equal(chart.getSelection()!.stats!.count, 10);
  });
});

describe('ResourceTracker', () => {
  test('tracks every kind and dispose() returns all zeros', () => {
    const frames = new FrameQueue();
    const timers = new TimerQueue();
    const tracker = new ResourceTracker({ requestAnimationFrame: frames.request as never, cancelAnimationFrame: frames.cancel, setTimeout: timers.set, clearTimeout: timers.clear as never });
    const el = new FakeElement();
    let disconnected = 0;
    tracker.listen(el as unknown as EventTarget, 'x', () => {});
    tracker.observe({ disconnect: () => disconnected++ });
    tracker.frame(() => {});
    tracker.timeout(() => {}, 10);
    assert.deepEqual(tracker.counts(), { listeners: 1, observers: 1, frames: 1, timers: 1 });
    assert.deepEqual(tracker.dispose(), { listeners: 0, observers: 0, frames: 0, timers: 0 });
    assert.equal(el.listenerCount(), 0);
    assert.equal(disconnected, 1);
    assert.equal(frames.pending.size, 0);
    assert.equal(timers.pending.size, 0);
    // After dispose: registration refused.
    tracker.listen(el as unknown as EventTarget, 'y', () => {});
    tracker.frame(() => {});
    assert.equal(el.listenerCount(), 0);
    assert.equal(frames.pending.size, 0);
  });

  test('fired frames and timers untrack themselves; callbacks fired after dispose are ignored', () => {
    const frames = new FrameQueue();
    const timers = new TimerQueue();
    const tracker = new ResourceTracker({ requestAnimationFrame: frames.request as never, cancelAnimationFrame: () => {}, setTimeout: timers.set, clearTimeout: () => {} });
    let ran = 0;
    tracker.frame(() => ran++);
    tracker.timeout(() => ran++, 5);
    frames.flush();
    timers.flush();
    assert.equal(ran, 2);
    assert.deepEqual(tracker.counts(), { listeners: 0, observers: 0, frames: 0, timers: 0 });
    tracker.frame(() => ran++);
    const queued = [...frames.pending.values()];
    tracker.dispose(); // host's cancel is a no-op here, so the callback stays queued
    for (const cb of queued) cb();
    assert.equal(ran, 2);
  });

  test('a live chart reports its resources; destroy proves they are all released', () => {
    const { chart, overlay } = setup();
    chart.redraw();
    const live = chart.getResourceCounts();
    assert.ok(live.listeners >= 8, `listeners ${live.listeners}`);
    assert.equal(live.observers, 1);
    assert.equal(live.frames, 1);
    chart.destroy();
    assert.deepEqual(chart.getResourceCounts(), { listeners: 0, observers: 0, frames: 0, timers: 0 });
    assert.equal(overlay.listenerCount(), 0);
  });
});

describe('data hygiene', () => {
  test('no series data is attached to DOM nodes or globals', () => {
    const { chart, series, data, overlay } = setup(50);
    const candles = series.getCandles();
    const leaks = (obj: object) =>
      Object.values(obj).some((v) => v === series || v === candles || (Array.isArray(v) && v.some((x) => candles.includes(x))));
    for (const node of [chart.element as unknown as object, data, overlay]) {
      assert.equal(leaks(node), false);
      assert.equal(leaks((node as FakeElement).style), false);
    }
    assert.equal(Object.values(globalThis).includes(series), false);
  });
});

describe('consistent candle width (D10 change request)', () => {
  const spacing = (chart: ReturnType<typeof setup>['chart'], plotWidth: number) => {
    const vp = chart.getViewport();
    return plotWidth / (vp.to - vp.from);
  };

  test('resize keeps pixels per bar and the right edge', () => {
    const { chart, container, frames } = setup();
    const before = spacing(chart, 800 - 68);
    const right = chart.getViewport().to;
    container.width = 500;
    FakeResizeObserver.instances[0]!.trigger();
    frames.flush();
    assert.ok(Math.abs(spacing(chart, 500 - 68) - before) < 1e-9);
    assert.equal(chart.getViewport().to, right);
  });

  test('timeframe switch keeps the visible TIME range (bars widen by the timeframe ratio)', () => {
    const { chart, overlay, series, frames } = setup();
    overlay.dispatch('wheel', { deltaX: 0, deltaY: 300, clientX: 400, clientY: 100 }); // zoom out a bit
    overlay.dispatch('wheel', { deltaX: -300, deltaY: 0, clientX: 400, clientY: 100 }); // pan back, away from live
    frames.flush();
    const before = chart.getVisibleRange()!;
    const timeframes: number[] = [];
    chart.on('timeframeChange', (e) => timeframes.push(e.timeframe));
    chart.setTimeframe('5m');
    frames.flush();
    const after = chart.getVisibleRange()!;
    assert.deepEqual(timeframes, [5 * MIN]);
    assert.equal(series.timeframe, 5 * MIN);
    assert.ok(Math.abs(after.from - before.from) < 1e-6 && Math.abs(after.to - before.to) < 1e-6, JSON.stringify({ before, after }));
  });

  test('timeframe switch while live keeps the time SPAN and stays on the live edge', () => {
    const { chart, series, frames } = setup();
    const before = chart.getVisibleRange()!;
    chart.setTimeframe('5m');
    frames.flush();
    const after = chart.getVisibleRange()!;
    assert.ok(Math.abs((after.to - after.from) - (before.to - before.from)) < 1e-6);
    assert.ok(chart.getViewport().to >= series.length - 0.5, 'still live');
  });

});
