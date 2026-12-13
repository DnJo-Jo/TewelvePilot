// Soak test in headless Chrome: an ACCELERATED hour of 1 event/sec/symbol for 3 symbols (3 charts),
// with a simulated disconnect every 10 minutes (30 s of ticks lost, then a reconnect backfill marked
// as such), occasional duplicates and late ticks, retention forcing evictions. Reports frame time
// (full data+overlay frame via renderNow), checks that the layout never moves, and samples the JS
// heap after forced GC to show memory stays bounded.
// Default 180 virtual minutes: the per-series dedupe window (4096 identities) fills after ~68 min at
// 1 event/s, so the steady state is only visible after that.
// Usage: npm run build first, then: node scripts/soak.mjs [virtualMinutes=180]
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checker, launch } from './lib/cdp.mjs';

const minutes = Number(process.argv[2] ?? 180);
const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = pathToFileURL(join(root, 'packages/chart-core/dist/twelvepilot-chart.min.js')).href;
const dir = mkdtempSync(join(tmpdir(), 'tp-soak-'));
writeFileSync(join(dir, 'soak.html'), `<!doctype html><meta charset="utf-8"><title>soak</title>
<style>body{margin:0;display:grid;grid-template-columns:repeat(3,400px);gap:4px} .c{height:300px}</style>
<div class="c" id="c0"></div><div class="c" id="c1"></div><div class="c" id="c2"></div>
<script src="${bundle}"></script>
<script>
  const MIN = 60000;
  const start = Math.floor((Date.now() - ${minutes} * MIN) / MIN) * MIN;
  const symbols = ['BTC/USD', 'ETH/USD', 'EUR/USD'];
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  window.soak = {
    t: start, // virtual clock (ms)
    frameMs: [], layout: null, layoutChanges: 0, rectChanges: 0, outageUntil: 0, reconnects: 0, outages: 0,
    truth: symbols.map(() => new Map()), // what really traded, per minute (for the backfill)
    price: [100, 50, 1.08],
    charts: symbols.map((s, i) => TwelvePilotChart.createChart(document.getElementById('c' + i), {
      timeframe: '1m', clock: () => window.soak.t,
      seriesOptions: { maxCandles: 40, lateToleranceMs: 2000, revisionWindowMs: 5 * MIN },
    })),
  };
  soak.rects = soak.charts.map((c) => JSON.stringify(c.canvas.getBoundingClientRect()));
  /** Advance virtual time by n seconds (1 event/sec/symbol). */
  soak.run = function (seconds) {
    for (let k = 0; k < seconds; k++) {
      soak.t += 1000;
      const offline = soak.t < soak.outageUntil;
      soak.charts.forEach((chart, i) => {
        soak.price[i] *= 1 + (rnd() - 0.5) * 0.002;
        const price = Number(soak.price[i].toFixed(i === 2 ? 5 : 2));
        const bucket = Math.floor(soak.t / MIN) * MIN;
        const b = soak.truth[i].get(bucket);
        if (!b) soak.truth[i].set(bucket, { time: bucket, open: price, high: price, low: price, close: price });
        else { b.high = Math.max(b.high, price); b.low = Math.min(b.low, price); b.close = price; }
        if (offline) return; // ticks lost during the outage
        const tick = { time: soak.t, price, symbol: symbols[i] };
        chart.update(tick);
        if (rnd() < 0.01) chart.update(tick); // duplicate
        if (rnd() < 0.005) chart.update({ time: soak.t - 8 * MIN, price, symbol: symbols[i], id: 'late-' + soak.t }); // late
      });
      if (soak.t % 10000 === 0) soak.charts.forEach((c) => c.advanceTime(soak.t));
      // Every 10 minutes: drop the connection for 30 s, then reconnect and backfill what was missed.
      if (soak.t % (10 * MIN) === 0) { soak.outageUntil = soak.t + 30000; soak.outages++; }
      if (soak.t === soak.outageUntil) {
        soak.reconnects++;
        soak.charts.forEach((c, i) => {
          const bars = [...soak.truth[i].values()].filter((b) => b.time >= soak.t - 3 * MIN && b.time + MIN <= soak.t);
          c.setHistory(bars, undefined, { reason: 'reconnect' });
        });
      }
      // Every 10 virtual seconds: one full frame per chart, timed; layout must not move.
      if (soak.t % 10000 === 0) {
        soak.charts.forEach((c, i) => {
          const t0 = performance.now();
          const info = c.renderNow();
          soak.frameMs.push(performance.now() - t0);
          const layout = JSON.stringify({ plot: info.layout.plot, axis: info.layout.priceAxis.x });
          if (soak.layout === null) soak.layout = layout;
          else if (layout !== soak.layout) soak.layoutChanges++;
          if (JSON.stringify(c.canvas.getBoundingClientRect()) !== soak.rects[i]) soak.rectChanges++;
        });
      }
      for (const m of soak.truth) for (const key of m.keys()) { if (key < soak.t - 20 * MIN) m.delete(key); else break; }
    }
    return true;
  };
</script>`);

const { check, failures } = checker();
const b = await launch({ width: 1300, height: 400, flags: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
try {
  await b.navigate(pathToFileURL(join(dir, 'soak.html')).href);
  const heap = async () => {
    await b.send('HeapProfiler.collectGarbage');
    return b.evaluate('performance.memory.usedJSHeapSize');
  };
  const samples = [];
  const wall0 = Date.now();
  for (let m = 10; m <= minutes; m += 10) {
    await b.evaluate('soak.run(600)');
    samples.push({ minute: m, heapMB: Number(((await heap()) / 1048576).toFixed(2)) });
  }
  const wallS = ((Date.now() - wall0) / 1000).toFixed(1);
  const r = await b.evaluate(`(() => {
    const f = soak.frameMs.slice().sort((a, b) => a - b);
    const q = (p) => f[Math.min(f.length - 1, Math.floor(p * f.length))];
    return {
      frames: f.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: f.at(-1),
      layoutChanges: soak.layoutChanges, rectChanges: soak.rectChanges, reconnects: soak.reconnects,
      completedOutages: soak.outages - (soak.t < soak.outageUntil ? 1 : 0),
      reports: soak.charts.map((c) => c.getIntegrityReport()),
      resources: soak.charts.map((c) => c.getResourceCounts()),
    };
  })()`);
  console.log(`virtual ${minutes} min × 3 symbols in ${wallS} s wall time`);
  console.log(`heap after forced GC (MB): ${samples.map((s) => `${s.minute}m=${s.heapMB}`).join('  ')}`);
  console.log(`full frame (data + overlay, renderNow) over ${r.frames} frames: p50 ${r.p50.toFixed(2)} ms · p95 ${r.p95.toFixed(2)} ms · p99 ${r.p99.toFixed(2)} ms · max ${r.max.toFixed(2)} ms`);
  for (const [i, rep] of r.reports.entries()) {
    console.log(`chart ${i}: received ${rep.received} accepted ${rep.accepted} dup ${rep.duplicatesDropped} late ${rep.lateTicks} (retention ${rep.retentionDrops}) candles ${rep.candles} evicted ${rep.evicted} backfills ${rep.backfills} revised ${rep.revised} gaps ${rep.gaps} balanced ${rep.balanced}`);
  }
  const mid = samples[Math.floor((samples.length - 1) / 2)];
  const steady = samples.at(-1).heapMB - mid.heapMB;
  check(steady < 0.2, `memory bounded: plateau after warm-up (dedupe window, retention fill): ${mid.heapMB} MB at ${mid.minute} min → ${samples.at(-1).heapMB} MB at ${minutes} min (Δ ${steady.toFixed(2)} MB)`);
  check(r.reports.every((rep) => rep.candles <= 40 && rep.evicted > 0), 'retention holds: ≤ 40 candles per series, older ones evicted and counted');
  check(r.reports.every((rep) => rep.balanced && rep.duplicatesDropped > 0 && rep.lateTicks > 0), 'every tick accounted for (received = accepted + dropped), duplicates and late ticks dropped');
  check(r.reconnects === r.completedOutages && r.reconnects >= Math.floor(minutes / 10) - 1 && r.reports.every((rep) => rep.backfills === r.reconnects), `${r.reconnects} reconnects for ${r.completedOutages} completed outages, each backfilled and marked`);
  check(r.layoutChanges === 0 && r.rectChanges === 0, `no layout jumps: plot and price axis fixed across ${r.frames} frames, canvases never moved`);
  check(r.p95 < 16, `p95 full-frame time ${r.p95.toFixed(2)} ms < 16 ms`);
  check(b.errors.length === 0, `no console errors${b.errors.length ? ': ' + b.errors.join(' | ') : ''}`);
} finally {
  await b.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures() ? `\n${failures()} check(s) failed` : '\nsoak passed');
process.exit(failures() ? 1 : 0);
