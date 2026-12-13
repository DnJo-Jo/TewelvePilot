import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildIntegrityReport, explainCandle, formatCountdown, integrityState } from '../../src/core/integrity.ts';
import { buildDataScene, buildOverlayScene, type SceneInput } from '../../src/core/scene.ts';
import { CandleSeries } from '../../src/core/series.ts';
import { computeRangeStats } from '../../src/core/stats.ts';
import { darkTheme } from '../../src/core/theme.ts';
import type { Candle } from '../../src/core/types.ts';
import { MIN, T0, tick } from '../helpers/fixtures.ts';

function bar(i: number, close: number, extra: Partial<Candle> = {}): Candle {
  return {
    time: T0 + i * MIN, open: close, high: close + 1, low: close - 1, close, volume: 10, tickCount: 1,
    firstTickTime: undefined, lastTickTime: undefined, confirmed: true, origin: 'history', revised: false, revisions: 0,
    backfilled: false, gapBefore: 0, ...extra,
  } as Candle;
}

describe('range analytics (WOW 2), pure', () => {
  test('high/low carry the time of the first candle that reached them', () => {
    const c = [bar(0, 100), bar(1, 105), bar(2, 95), bar(3, 105)];
    const s = computeRangeStats(c)!;
    assert.deepEqual([s.high, s.highTime, s.low, s.lowTime], [106, T0 + MIN, 94, T0 + 2 * MIN]);
  });

  test('max drawdown is peak-to-trough on CLOSES, as a fraction of the peak', () => {
    // closes 100 → 120 → 90 → 110 → 80 → 130: worst is 120 → 80 = 33.33 %
    const c = [100, 120, 90, 110, 80, 130].map((v, i) => bar(i, v, { low: 1 })); // wicks far below are ignored
    const dd = computeRangeStats(c)!.maxDrawdown!;
    assert.ok(Math.abs(dd.fraction - 40 / 120) < 1e-12);
    assert.deepEqual([dd.peak, dd.peakTime, dd.trough, dd.troughTime], [120, T0 + MIN, 80, T0 + 4 * MIN]);
  });

  test('drawdown is 0 for rising closes and undefined for a single candle', () => {
    assert.equal(computeRangeStats([bar(0, 1), bar(1, 2), bar(2, 3)])!.maxDrawdown!.fraction, 0);
    assert.equal(computeRangeStats([bar(0, 1)])!.maxDrawdown, undefined);
  });

  test('volatility = sample stdev of log returns between adjacent buckets (per bar, not annualized)', () => {
    const closes = [100, 101, 99.5, 102, 101];
    const s = computeRangeStats(closes.map((v, i) => bar(i, v)))!;
    const r = closes.slice(1).map((v, i) => Math.log(v / closes[i]!));
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    const expected = Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1));
    assert.ok(Math.abs(s.volatility! - expected) < 1e-15);
    assert.equal(s.volatilityReturns, 4);
  });

  test('gaps inside the range are counted and returns across them are skipped', () => {
    const c = [bar(0, 100), bar(1, 101), bar(5, 150, { gapBefore: 3 }), bar(6, 151), bar(7, 152)];
    const s = computeRangeStats(c)!;
    assert.deepEqual([s.gaps, s.missingBars, s.returnsSkippedForGaps, s.volatilityReturns], [1, 3, 1, 3]);
    // The 101 → 150 jump across the gap is not in the volatility.
    assert.ok(s.volatility! < 0.01);
    // A gap BEFORE the first candle of the range is outside the range.
    assert.equal(computeRangeStats(c, 2, 4)!.gaps, 0);
  });

  test('unknown volume stays unknown; partial volume reports coverage', () => {
    const none = computeRangeStats([bar(0, 1, { volume: undefined }), bar(1, 2, { volume: undefined })])!;
    assert.deepEqual([none.volume, none.volumeCoverage, none.vwap], [undefined, 0, undefined]);
    const part = computeRangeStats([bar(0, 1, { volume: undefined }), bar(1, 2, { volume: 5 })])!;
    assert.deepEqual([part.volume, part.volumeCoverage], [5, 0.5]);
  });

  test('integrity counts inside the range', () => {
    const s = computeRangeStats([bar(0, 1, { revised: true, revisions: 2 }), bar(1, 2, { backfilled: true }), bar(2, 3, { confirmed: false })])!;
    assert.deepEqual([s.revised, s.backfilled, s.provisional, s.includesUnconfirmed], [1, 1, 1, true]);
  });

  test('fewer than two usable returns: volatility undefined', () => {
    assert.equal(computeRangeStats([bar(0, 1), bar(1, 2)])!.volatility, undefined);
  });
});

describe('integrity report and explanations (WOW 1), pure', () => {
  test('report counts every drop, revision, gap and backfill and stays balanced', () => {
    const s = new CandleSeries({ timeframe: '1m', maxCandles: 50, revisionWindowMs: 60 * MIN });
    for (let i = 0; i < 60; i++) if (i !== 20 && i !== 21) s.addTick(tick(T0 + i * MIN, 100 + i, { volume: 1 }));
    s.addTick(tick(T0 + 59 * MIN, 159, { volume: 1 })); // duplicate
    s.addTick(tick(T0 + 1 * MIN, 1)); // evicted bucket → late + retention drop
    s.addTick(tick(T0 + 40 * MIN + 1, 999)); // late tick for a confirmed live candle → revised
    s.addTick({ time: Number.NaN, price: 1 }); // invalid
    s.mergeHistory([{ time: T0 + 58 * MIN, open: 1, high: 200, low: 1, close: 158 }], { reason: 'reconnect' });
    const r = buildIntegrityReport(s.getCounters(), s.getCandles(), s.getBackfills());
    assert.equal(r.duplicatesDropped, 1);
    assert.equal(r.retentionDrops, 1);
    assert.ok(r.lateTicks >= 1);
    assert.equal(r.invalidTicks, 1);
    assert.ok(r.revised >= 1 && r.corrections >= 1);
    assert.equal(r.backfills, 1);
    assert.equal(r.backfilledCandles, 1);
    assert.equal(r.gaps, 1);
    assert.equal(r.missingBars, 2);
    assert.equal(r.evicted, 8);
    assert.equal(r.balanced, true);
    assert.equal(r.provisional + r.confirmed, r.candles);
  });

  test('explanations say what the state is and why', () => {
    const forming = explainCandle(bar(0, 1, { confirmed: false }), MIN, T0 + 15_000);
    assert.match(forming[0]!, /^Forming: .*closes in 0:45/);
    assert.match(explainCandle(bar(0, 1, { revised: true, revisions: 2 }), MIN)[0]!, /^Revised ×2: changed after it was confirmed/);
    const both = explainCandle(bar(0, 1, { backfilled: true, gapBefore: 3, volume: undefined }), MIN).join('\n');
    assert.match(both, /Backfilled: refetched/);
    assert.match(both, /Gap before: 3 missing bars \(3m\), no data, nothing invented/);
    assert.match(both, /Volume unknown .*not zero/);
    assert.equal(integrityState(bar(0, 1, { revised: true })), 'revised');
  });

  test('countdown format', () => {
    assert.deepEqual([formatCountdown(45_000), formatCountdown(61_001), formatCountdown(3_725_000), formatCountdown(-5)], ['0:45', '1:02', '1:02:05', '0:00']);
  });
});

describe('integrity layer rendering (scene)', () => {
  function scene(s: CandleSeries, extra: Partial<SceneInput> = {}) {
    return buildDataScene({
      width: 800, height: 400, pixelRatio: 1, candles: s.getCandles(), timeframeMs: s.timeframe,
      viewport: { from: -0.5, to: s.length + 8 }, theme: darkTheme, precision: 2, ...extra,
    });
  }
  function messy(): CandleSeries {
    const s = new CandleSeries({ timeframe: '1m', revisionWindowMs: 60 * MIN });
    for (let i = 0; i < 30; i++) if (i < 10 || i > 13) s.addTick(tick(T0 + i * MIN, 100 + (i % 5)));
    s.addTick(tick(T0 + 5 * MIN + 1, 200)); // revises a confirmed candle
    s.mergeHistory([20, 21, 22].map((i) => ({ time: T0 + i * MIN, open: 100, high: 105, low: 95, close: 101 })), { reason: 'reconnect' });
    return s;
  }

  test('revised marker, backfill band, short-gap tick and the legend are drawn', () => {
    const d = scene(messy());
    // 1 late tick + 3 confirmed live candles corrected by the reconnect history (D8).
    assert.equal(d.revisedMarkers, 4);
    assert.equal(d.backfillBands, 1);
    assert.equal(d.gapTicks, 1);
    const texts = d.primitives.flatMap((p) => (p.op === 'text' ? [p.text] : []));
    for (const t of ['forming', 'revised', 'backfilled', 'gap']) assert.ok(texts.includes(t), t);
  });

  test('integrity: false hides the marks and the legend (toggle)', () => {
    const d = scene(messy(), { integrity: false });
    assert.deepEqual([d.revisedMarkers, d.backfillBands, d.gapTicks], [0, 0, 0]);
    assert.ok(!d.primitives.some((p) => p.op === 'text' && p.text === 'backfilled'));
  });

  test('line series joins only adjacent buckets (the line breaks at gaps)', () => {
    const s = messy();
    const d = scene(s, { seriesType: 'line' });
    const line = d.primitives.find((p) => p.op === 'lines' && p.stroke === darkTheme.line)!;
    assert.ok(line.op === 'lines');
    const segments = line.coords.length / 4;
    const adjacent = s.getCandles().filter((c, i) => i > 0 && c.gapBefore === 0).length;
    assert.equal(segments, adjacent);
    assert.equal(d.drawn, 0, 'no candle bodies in line mode');
  });

  test('overlay: countdown under the last price, status badge, hover explanation', () => {
    const s = new CandleSeries({ timeframe: '1m' });
    for (let i = 0; i < 10; i++) s.addTick(tick(T0 + i * MIN, 100 + i));
    const d = scene(s);
    const labels = (input: Parameters<typeof buildOverlayScene>[3]) =>
      buildOverlayScene(d.geometry, s.getCandles(), darkTheme, input).primitives.flatMap((p) => (p.op === 'label' ? [p.text] : []));
    assert.ok(labels({ pointer: null, selection: null, now: T0 + 9 * MIN + 20_000 }).includes('0:40'));
    assert.ok(labels({ pointer: null, selection: null, status: { text: 'LIVE', tone: 'ok' } }).includes('LIVE'));
    const x = d.geometry.layout.plot.width * (9.5 / (s.length + 8.5));
    const hover = labels({ pointer: { x, y: 100 }, selection: null, now: T0 + 9 * MIN + 20_000 });
    assert.ok(hover.some((t) => t.startsWith('Forming:')), hover.join('|'));
  });

  test('selection box shows return, high/low with times, drawdown, volatility, gaps', () => {
    const s = messy();
    const d = scene(s);
    const o = buildOverlayScene(d.geometry, s.getCandles(), darkTheme, { pointer: null, selection: { first: 0, last: 15 } });
    const text = o.primitives.flatMap((p) => (p.op === 'label' ? [p.text] : [])).join('\n');
    for (const re of [/return [+-]\d+\.\d\d%/, /High \d+\.\d\d @ /, /Low \d+\.\d\d @ /, /Max drawdown \d+\.\d\d%/, /vol \d+\.\d{3}%\/bar/, /Gaps 1 \(4 bars missing\)/]) {
      assert.match(text, re);
    }
  });
});
