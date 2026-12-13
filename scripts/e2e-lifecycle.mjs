// Real-browser lifecycle + touch test on a bare page (file://, no server):
//  - 100 create/destroy cycles, counting EVERY listener, timer, animation frame, ResizeObserver
//    and canvas through instrumented browser APIs: all must return to the baseline;
//  - resize through a real ResizeObserver;
//  - touch emulation via CDP (Input.dispatchTouchEvent): pinch zoom, long-press crosshair + drag-select;
//  - no console errors.
// Usage: npm run build first, then: node scripts/e2e-lifecycle.mjs
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checker, launch, sleep } from './lib/cdp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = pathToFileURL(join(root, 'packages/chart-core/dist/twelvepilot-chart.min.js')).href;
const dir = mkdtempSync(join(tmpdir(), 'tp-lab-'));
writeFileSync(join(dir, 'lab.html'), `<!doctype html><meta charset="utf-8"><title>lab</title>
<style>body{margin:0} #c{width:900px;height:420px}</style>
<div id="c"></div>
<script>
// Instrument browser resource APIs BEFORE the library loads.
(function () {
  const reg = { listeners: 0, timers: new Set(), frames: new Set(), observed: 0 };
  const byTarget = new WeakMap();
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  const keyOf = (type, opts) => type + '|' + (typeof opts === 'boolean' ? opts : !!(opts && opts.capture));
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    let m = byTarget.get(this); if (!m) byTarget.set(this, (m = new Map()));
    const k = keyOf(type, opts); let s = m.get(k); if (!s) m.set(k, (s = new Set()));
    if (fn && !s.has(fn)) { s.add(fn); reg.listeners++; }
    return add.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    const s = byTarget.get(this)?.get(keyOf(type, opts));
    if (s && s.delete(fn)) reg.listeners--;
    return remove.call(this, type, fn, opts);
  };
  const st = window.setTimeout, ct = window.clearTimeout, raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
  window.setTimeout = function (fn, ms) { const id = st(function () { reg.timers.delete(id); fn(); }, ms); reg.timers.add(id); return id; };
  window.clearTimeout = function (id) { reg.timers.delete(id); return ct(id); };
  window.requestAnimationFrame = function (fn) { const id = raf(function (t) { reg.frames.delete(id); fn(t); }); reg.frames.add(id); return id; };
  window.cancelAnimationFrame = function (id) { reg.frames.delete(id); return caf(id); };
  const RO = window.ResizeObserver;
  window.ResizeObserver = class extends RO {
    constructor(cb) { super(cb); this.n = 0; }
    observe(t) { this.n++; reg.observed++; return super.observe(t); }
    unobserve(t) { if (this.n > 0) { this.n--; reg.observed--; } return super.unobserve(t); }
    disconnect() { reg.observed -= this.n; this.n = 0; return super.disconnect(); }
  };
  window.__counts = () => ({ listeners: reg.listeners, timers: reg.timers.size, frames: reg.frames.size, observed: reg.observed, canvases: document.querySelectorAll('canvas').length });
})();
</script>
<script src="${bundle}"></script>`);

const { check, failures } = checker();
const b = await launch({ width: 1000, height: 600 });
try {
  await b.navigate(pathToFileURL(join(dir, 'lab.html')).href);
  const raf = `new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`;
  const MIN = 60_000;

  // ---- 100 create/destroy cycles with real data, interaction and a forming candle (countdown timer).
  const cycles = await b.evaluate(`(async () => {
    const el = document.getElementById('c');
    await ${raf};
    const before = __counts();
    const now = Date.now();
    const bars = Array.from({ length: 300 }, (_, i) => ({ time: Math.floor(now / ${MIN}) * ${MIN} - (300 - i) * ${MIN}, open: 100 + i % 7, high: 104 + i % 7, low: 98 + i % 7, close: 101 + i % 5 }));
    let peak = { listeners: 0, timers: 0, frames: 0, observed: 0, canvases: 0 };
    for (let i = 0; i < 100; i++) {
      const chart = TwelvePilotChart.createChart(el, { timeframe: '1m' });
      chart.setHistory(bars);
      chart.update({ time: now, price: 101 });
      chart.on('crosshairMove', () => {});
      const overlay = chart.overlayCanvas;
      overlay.dispatchEvent(new PointerEvent('pointermove', { clientX: 300 + i, clientY: 200, bubbles: true }));
      overlay.dispatchEvent(new WheelEvent('wheel', { deltaY: -50, clientX: 300, clientY: 200, bubbles: true, cancelable: true }));
      await ${raf};
      const c = __counts();
      for (const k in peak) peak[k] = Math.max(peak[k], c[k]);
      chart.destroy();
      chart.destroy(); // idempotent
    }
    await ${raf};
    return { before, after: __counts(), peak };
  })()`);
  const d = Object.fromEntries(Object.keys(cycles.before).map((k) => [k, cycles.after[k] - cycles.before[k]]));
  console.log(`  before ${JSON.stringify(cycles.before)} peak ${JSON.stringify(cycles.peak)} after ${JSON.stringify(cycles.after)}`);
  check(cycles.peak.listeners > cycles.before.listeners && cycles.peak.observed > 0 && cycles.peak.canvases === 2, 'instrumentation sees the chart\'s resources while it is alive');
  check(Object.values(d).every((v) => v === 0), `100 create/destroy cycles leak nothing: Δ ${JSON.stringify(d)}`);

  // ---- A long-lived chart for resize and touch.
  await b.evaluate(`(() => {
    const now = Date.now();
    const bars = Array.from({ length: 400 }, (_, i) => ({ time: Math.floor(now / ${MIN}) * ${MIN} - (400 - i) * ${MIN}, open: 100 + Math.sin(i / 9) * 5, high: 103 + Math.sin(i / 9) * 5, low: 97 + Math.sin(i / 9) * 5, close: 100.5 + Math.sin(i / 9) * 5 }));
    window.chart = TwelvePilotChart.createChart(document.getElementById('c'), { timeframe: '1m' });
    chart.setHistory(bars);
    window.seen = [];
    chart.on('crosshairMove', (c) => seen.push(c ? c.index : null));
    return true;
  })()`);
  await b.evaluate(raf);

  // Resize: real ResizeObserver → backing store resized, bar width (px per slot) and right edge kept.
  const resized = await b.evaluate(`(async () => {
    const plotW = (w) => w - 68;
    const vp0 = chart.getViewport();
    const s0 = plotW(900) / (vp0.to - vp0.from);
    document.getElementById('c').style.width = '600px';
    await new Promise((r) => setTimeout(r, 100));
    await ${raf};
    const vp1 = chart.getViewport();
    return { canvas: chart.canvas.width, dpr: devicePixelRatio, s0, s1: plotW(600) / (vp1.to - vp1.from), rightKept: vp1.to === vp0.to };
  })()`);
  check(resized.canvas === Math.round(600 * resized.dpr) && Math.abs(resized.s0 - resized.s1) < 1e-6 && resized.rightKept, `resize via ResizeObserver keeps bar width and right edge: ${JSON.stringify(resized)}`);
  await b.evaluate(`document.getElementById('c').style.width = '900px'; true`);
  await sleep(150);

  // ---- Touch emulation (pointerType "touch" generated by Chrome from CDP touch events).
  await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const touch = (type, points) => b.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });

  const w0 = await b.evaluate(`chart.getViewport().to - chart.getViewport().from`);
  await touch('touchStart', [[400, 200], [480, 200]]);
  for (let i = 1; i <= 10; i++) await touch('touchMove', [[400 - i * 10, 200], [480 + i * 10, 200]]);
  await touch('touchEnd', []);
  await b.evaluate(raf);
  const w1 = await b.evaluate(`chart.getViewport().to - chart.getViewport().from`);
  check(w1 < w0 * 0.6, `pinch (two touch points spreading 80→280 px) zooms in: ${w0.toFixed(1)} → ${w1.toFixed(1)} slots`);

  const vpBefore = await b.evaluate(`JSON.stringify(chart.getViewport())`);
  await b.evaluate(`seen.length = 0; chart.setSelection(null); true`);
  await touch('touchStart', [[350, 180]]);
  await sleep(700); // long-press (450 ms) without moving
  await b.evaluate(raf);
  const crosshair = await b.evaluate(`seen.filter((v) => typeof v === 'number').length`);
  check(crosshair > 0, `long-press shows the crosshair (${crosshair} crosshair events)`);
  for (let i = 1; i <= 8; i++) await touch('touchMove', [[350 + i * 20, 180]]);
  await touch('touchEnd', []);
  await b.evaluate(raf);
  const sel = await b.evaluate(`(() => { const s = chart.getSelection(); return s && s.stats && { count: s.stats.count, dd: s.stats.maxDrawdown && s.stats.maxDrawdown.fraction }; })()`);
  const vpAfter = await b.evaluate(`JSON.stringify(chart.getViewport())`);
  check(sel && sel.count > 3 && vpAfter === vpBefore, `long-press + drag selects a range without panning: ${JSON.stringify(sel)}`);
  check(await b.evaluate(`seen.at(-1) === null`), 'lifting the finger hides the crosshair');

  const w2 = await b.evaluate(`chart.getViewport().from`);
  await touch('touchStart', [[500, 250]]);
  for (let i = 1; i <= 6; i++) await touch('touchMove', [[500 + i * 25, 250]]);
  await touch('touchEnd', []);
  check((await b.evaluate(`chart.getViewport().from`)) < w2, 'one-finger drag pans');

  await b.evaluate(`chart.destroy(); true`);
  check(b.errors.length === 0, `no console errors${b.errors.length ? ': ' + b.errors.join(' | ') : ''}`);
} finally {
  await b.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures() ? `\n${failures()} check(s) failed` : '\nall lifecycle/touch checks passed');
process.exit(failures() ? 1 : 0);
