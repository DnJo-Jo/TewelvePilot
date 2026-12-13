import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  initialInteraction,
  reduceInteraction,
  selectionIndices,
  type InteractionContext,
  type InteractionInput,
  type InteractionState,
} from '../../src/core/interaction.ts';
import { computeLayout } from '../../src/core/layout.ts';
import { CandleSeries } from '../../src/core/series.ts';
import { buildTimeScale } from '../../src/core/timescale.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function seriesOf(n: number, opts: { maxCandles?: number } = {}): CandleSeries {
  const s = new CandleSeries({ timeframe: '1m', ...opts });
  for (let i = 0; i < n; i++) s.addTick(tick(T0 + i * MIN, 100 + (i % 10)));
  return s;
}

function ctxOf(s: CandleSeries): InteractionContext {
  return { candles: s.getCandles(), scale: buildTimeScale(s.getCandles(), s.timeframe), plot: computeLayout(800, 400).plot, rightPad: 3, initialBars: 150 };
}

function run(s: CandleSeries, inputs: InteractionInput[], state: InteractionState = initialInteraction()): InteractionState {
  for (const input of inputs) state = reduceInteraction(state, input, ctxOf(s));
  return state;
}

const width = (st: InteractionState) => st.viewport.to - st.viewport.from;

describe('interaction reducer (pure, abstract inputs)', () => {
  test('first sync fits the latest bars and follows', () => {
    const s = seriesOf(300);
    const st = run(s, [{ type: 'sync' }]);
    assert.equal(st.following, true);
    assert.equal(st.needsFit, false);
    assert.ok(st.viewport.to > 299 && Math.abs(width(st) - 153) < 1e-9);
  });

  test('panBy(+dx) reveals earlier candles and stops following/auto-fit', () => {
    const s = seriesOf(300);
    const a = run(s, [{ type: 'sync' }]);
    const b = reduceInteraction(a, { type: 'panBy', dx: 200 }, ctxOf(s));
    assert.ok(b.viewport.from < a.viewport.from);
    assert.equal(width(b), width(a));
    assert.deepEqual([b.following, b.autoFit], [false, false]);
  });

  test('zoomAt keeps the slot under x fixed', () => {
    const s = seriesOf(300);
    const ctx = ctxOf(s);
    const a = run(s, [{ type: 'sync' }]);
    const x = 300;
    const slotBefore = a.viewport.from + (x / ctx.plot.width) * width(a);
    const b = reduceInteraction(a, { type: 'zoomAt', factor: 0.5, x }, ctx);
    const slotAfter = b.viewport.from + (x / ctx.plot.width) * width(b);
    assert.ok(Math.abs(width(b) - width(a) / 2) < 1e-9);
    assert.ok(Math.abs(slotAfter - slotBefore) < 1e-9);
  });

  test('zoom is clamped to at least 5 bars', () => {
    const s = seriesOf(300);
    const st = run(s, [{ type: 'sync' }, ...Array.from({ length: 30 }, () => ({ type: 'zoomAt', factor: 0.5, x: 400 }) as InteractionInput)]);
    assert.equal(width(st), 5);
  });

  test('following: a new candle keeps the right edge pinned to newest + rightPad, width unchanged', () => {
    const s = seriesOf(300);
    const a = run(s, [{ type: 'sync' }, { type: 'zoomAt', factor: 0.5, x: 731 }]);
    assert.equal(a.following, true);
    s.addTick(tick(T0 + 300 * MIN, 1));
    const b = run(s, [{ type: 'sync' }], a);
    assert.ok(Math.abs(b.viewport.to - (301 - 0.5 + 3)) < 1e-9);
    assert.ok(Math.abs(width(b) - width(a)) < 1e-9);
  });

  test('anchored: evictions do not move the left-edge candle', () => {
    const s = seriesOf(300, { maxCandles: 300 });
    const a = run(s, [{ type: 'sync' }, { type: 'panBy', dx: 400 }]);
    const leftTime = s.at(Math.round(a.viewport.from))!.time;
    for (let i = 0; i < 20; i++) s.addTick(tick(T0 + (300 + i) * MIN, 100));
    const b = run(s, [{ type: 'sync' }], a);
    assert.equal(s.at(Math.round(b.viewport.from))!.time, leftTime);
  });

  test('jumpToLive returns to the newest candle and resumes following', () => {
    const s = seriesOf(300);
    const st = run(s, [{ type: 'sync' }, { type: 'panBy', dx: 600 }, { type: 'jumpToLive' }]);
    assert.equal(st.following, true);
    assert.ok(st.viewport.to >= 299.5);
  });

  test('pointerAt with the same point returns the same state object (no redraw)', () => {
    const s = seriesOf(10);
    const a = run(s, [{ type: 'sync' }, { type: 'pointerAt', x: 10, y: 10 }]);
    assert.equal(reduceInteraction(a, { type: 'pointerAt', x: 10, y: 10 }, ctxOf(s)), a);
    assert.equal(reduceInteraction(a, { type: 'pointerLeave' }, ctxOf(s)).pointer, null);
  });

  test('selectRange stores candle times, so it survives evictions and inserts', () => {
    const s = seriesOf(300, { maxCandles: 300 });
    const ctx = ctxOf(s);
    const a = run(s, [{ type: 'sync' }]);
    const xOf = (slot: number) => ((slot - a.viewport.from) / width(a)) * ctx.plot.width;
    const st = reduceInteraction(a, { type: 'selectRange', fromX: xOf(260), toX: xOf(250) }, ctx);
    assert.deepEqual(st.selection, { fromTime: T0 + 250 * MIN, toTime: T0 + 260 * MIN });
    assert.deepEqual(selectionIndices(st, s.getCandles()), { first: 250, last: 260 });
    for (let i = 0; i < 20; i++) s.addTick(tick(T0 + (300 + i) * MIN, 100)); // evicts 20
    assert.deepEqual(selectionIndices(st, s.getCandles()), { first: 230, last: 240 });
    assert.equal(reduceInteraction(st, { type: 'clearSelection' }, ctxOf(s)).selection, null);
  });

  test('dataReset (e.g. timeframe switch) refits to the right edge but keeps the user bar width', () => {
    const s = seriesOf(300);
    const a = run(s, [{ type: 'sync' }, { type: 'zoomAt', factor: 0.2, x: 100 }]);
    const b = run(s, [{ type: 'dataReset' }, { type: 'sync' }], a);
    assert.ok(Math.abs(width(b) - width(a)) < 1e-9);
    assert.ok(Math.abs(b.viewport.to - (300 - 0.5 + 3)) < 1e-9);
    assert.equal(b.autoFit, true);
  });

  test('fit forgets the user width and fits the content again', () => {
    const s = seriesOf(300);
    const st = run(s, [{ type: 'sync' }, { type: 'zoomAt', factor: 0.2, x: 100 }, { type: 'fit' }, { type: 'sync' }]);
    assert.ok(Math.abs(width(st) - 153) < 1e-9);
  });

  test('resize keeps pixels per slot and the right edge (candles keep their width)', () => {
    const s = seriesOf(300);
    const a = run(s, [{ type: 'sync' }]);
    const spacingA = 732 / width(a);
    const b = run(s, [{ type: 'resize', fromWidth: 732, toWidth: 366 }], a);
    assert.ok(Math.abs(366 / width(b) - spacingA) < 1e-9);
    assert.equal(b.viewport.to, a.viewport.to);
    s.addTick(tick(T0 + 300 * MIN, 1)); // auto-fit refit must not undo the resize width
    const c = run(s, [{ type: 'sync' }], b);
    assert.ok(Math.abs(width(c) - width(b)) < 1e-9);
  });

  test('pan never changes bar width', () => {
    const s = seriesOf(300);
    const a = run(s, [{ type: 'sync' }, { type: 'zoomAt', factor: 0.5, x: 300 }]);
    const b = run(s, [{ type: 'panBy', dx: 120 }, { type: 'panBars', bars: -7 }, { type: 'panBy', dx: -40 }], a);
    assert.ok(Math.abs(width(b) - width(a)) < 1e-9);
  });

  test('the reducer never mutates its input state', () => {
    const s = seriesOf(100);
    const a = Object.freeze(run(s, [{ type: 'sync' }]));
    assert.doesNotThrow(() => run(s, [{ type: 'panBy', dx: 50 }, { type: 'zoomAt', factor: 2, x: 0 }, { type: 'selectRange', fromX: 0, toX: 100 }], a));
  });
});
