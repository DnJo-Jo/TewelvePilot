// Consumer test: npm pack the library, install the tarball into a throwaway project (no network:
// the package has zero dependencies), type-check an ES-module consumer against the shipped .d.ts
// (NodeNext and Bundler, skipLibCheck false), run it in Node, and load the single-file bundle with
// a plain <script> tag in a bare HTML page in headless Chrome.
// Usage: npm run build first, then: node scripts/consumer-test.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checker, launch, sleep } from './lib/cdp.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' && cmd === npm, stdio: ['ignore', 'pipe', 'pipe'] });
const { check, failures } = checker();
const dir = mkdtempSync(join(tmpdir(), 'tp-consumer-'));

try {
  // 1. Pack exactly what would be published.
  const packed = JSON.parse(run(npm, ['pack', '-w', '@twelvepilot/chart-core', '--pack-destination', dir, '--json'], root));
  const pkg = packed[0];
  const files = pkg.files.map((f) => f.path);
  console.log(`packed ${pkg.filename}: ${files.length} files, ${(pkg.size / 1024).toFixed(1)} kB`);
  check(files.includes('dist/index.js') && files.includes('dist/dom.js') && files.includes('dist/twelvepilot-chart.min.js') && files.includes('dist/types/index.d.ts'), 'tarball has the ES modules, the single-file bundle and .d.ts files');
  check(!files.some((f) => f.startsWith('test/')), 'tarball contains no tests');

  // 2. Throwaway project; install the tarball only.
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
  run(npm, ['install', '--no-audit', '--no-fund', '--offline', join(dir, pkg.filename)], dir);
  const installed = readdirSync(join(dir, 'node_modules')).filter((n) => !n.startsWith('.'));
  check(installed.length === 1 && installed[0] === '@twelvepilot', `installed with zero transitive dependencies (node_modules: ${installed.join(', ')})`);

  // 3. TypeScript consumer, checked against the shipped declarations.
  writeFileSync(join(dir, 'consumer.ts'), `
import { CandleSeries, buildIntegrityReport, computeRangeStats, type Candle, type TickResult } from '@twelvepilot/chart-core';
import { createChart, ChartDestroyedError, type Chart, type RangeStats, type IntegrityReport } from '@twelvepilot/chart-core/dom';

const s = new CandleSeries({ timeframe: '1m' });
const r: TickResult = s.addTick({ time: 0, price: 1 });
// @ts-expect-error time must be a number
s.addTick({ time: '0', price: 1 });
const c: readonly Candle[] = s.getCandles();
const stats: RangeStats | null = computeRangeStats(c);
const report: IntegrityReport = buildIntegrityReport(s.getCounters(), c, s.getBackfills());
export function useChart(el: HTMLElement): Chart {
  const chart = createChart(el, { timeframe: '1m' });
  chart.on('selectionChange', (sel) => sel?.stats?.maxDrawdown?.fraction);
  // @ts-expect-error unknown event name
  chart.on('nope', () => {});
  return chart;
}
export { r, stats, report, ChartDestroyedError };
`);
  const tsc = join(root, 'node_modules/typescript/bin/tsc');
  for (const resolution of ['NodeNext', 'Bundler']) {
    const module = resolution === 'NodeNext' ? 'NodeNext' : 'ESNext';
    try {
      writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, strict: true, skipLibCheck: false, module, moduleResolution: resolution, target: 'ES2022', lib: ['ES2023', 'DOM'], types: [] }, files: ['consumer.ts'] }));
      run(process.execPath, [tsc, '-p', 'tsconfig.json'], dir);
      check(true, `TypeScript consumer type-checks against the .d.ts (${resolution}, skipLibCheck false, @ts-expect-error guards hold)`);
    } catch (err) {
      check(false, `TypeScript consumer (${resolution}): ${err.stdout || err.message}`);
    }
  }

  // 4. Plain ES-module import in Node (no DOM).
  writeFileSync(join(dir, 'run.mjs'), `
import { CandleSeries, computeRangeStats, renderScene, darkTheme } from '@twelvepilot/chart-core';
const s = new CandleSeries({ timeframe: '1m' });
for (let i = 0; i < 120; i++) s.addTick({ time: i * 30_000, price: 100 + Math.sin(i / 5) });
const calls = [];
const ctx = new Proxy({ measureText: (t) => ({ width: t.length * 6 }) }, { get: (t, k) => (k in t ? t[k] : () => calls.push(k)), set: () => true });
const info = renderScene(ctx, { width: 600, height: 300, pixelRatio: 1, candles: s.getCandles(), timeframeMs: 60_000, viewport: { from: -0.5, to: 63 }, theme: darkTheme, precision: 2 });
console.log(JSON.stringify({ candles: s.length, drawn: info.drawn, calls: calls.length, count: computeRangeStats(s.getCandles()).count }));
`);
  const out = JSON.parse(run(process.execPath, ['run.mjs'], dir));
  check(out.candles === 60 && out.drawn > 0 && out.count === 60, `ES module runs in plain Node: ${JSON.stringify(out)}`);

  // 5. Bare HTML page + plain <script src> of the single-file bundle, in headless Chrome.
  writeFileSync(join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><title>bare</title>
<div id="c" style="width:640px;height:320px"></div>
<script src="node_modules/@twelvepilot/chart-core/dist/twelvepilot-chart.min.js"></script>
<script>
  var chart = TwelvePilotChart.createChart(document.getElementById('c'), { timeframe: '1m' });
  for (var i = 0; i < 90; i++) chart.update({ time: i * 20000, price: 100 + Math.sin(i / 4) * 3 });
  window.result = { global: typeof TwelvePilotChart.createChart, report: chart.getIntegrityReport() };
</script>`);
  const b = await launch();
  await b.navigate(pathToFileURL(join(dir, 'index.html')).href);
  await sleep(500);
  const res = await b.evaluate(`(() => {
    const canvases = document.querySelectorAll('#c canvas');
    const c = canvases[0];
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let up = 0, down = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i] === 38 && d[i+1] === 166 && d[i+2] === 154) up++; if (d[i] === 239 && d[i+1] === 83 && d[i+2] === 80) down++; }
    return { canvases: canvases.length, up, down, global: window.result.global, accepted: window.result.report.accepted };
  })()`);
  check(res.canvases === 2 && res.up > 50 && res.down > 50 && res.global === 'function' && res.accepted === 90, `<script src> bundle in a bare page paints candles: ${JSON.stringify(res)}`);
  check(b.errors.length === 0, `no console errors${b.errors.length ? ': ' + b.errors.join(' | ') : ''}`);
  await b.close();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
console.log(failures() ? `\n${failures()} check(s) failed` : '\nall consumer checks passed');
process.exit(failures() ? 1 : 0);
