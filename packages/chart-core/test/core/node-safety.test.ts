import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Runs in a fresh Node process: proves the main entry has no DOM dependency at import or use.
const probe = (entry: string) => `
  if (typeof window !== 'undefined' || typeof document !== 'undefined') throw new Error('unexpected DOM');
  const m = await import(${JSON.stringify(entry)});
  const s = new m.CandleSeries({ timeframe: '1m' });
  s.addTick({ time: 0, price: 1 }); s.addTick({ time: 60000, price: 2 });
  const calls = [];
  const ctx = new Proxy({ measureText: (t) => ({ width: t.length }) }, {
    get: (t, k) => (k in t ? t[k] : (...a) => calls.push(k)),
    set: () => true,
  });
  m.renderScene(ctx, { width: 300, height: 200, pixelRatio: 1, candles: s.getCandles(), timeframeMs: 60000,
    viewport: { from: -0.5, to: 4 }, theme: m.darkTheme, precision: 2 });
  if (!calls.length) throw new Error('nothing rendered');
  console.log('ok', s.length);
`;

test('src/index.ts imports and runs in plain Node without a DOM', () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe(new URL('../../src/index.ts', import.meta.url).href)], { cwd: root, encoding: 'utf8' });
  assert.equal(out.trim(), 'ok 2');
});

test('built dist/index.js (if built) imports and runs without a DOM', { skip: !existsSync(`${root}dist/index.js`) && 'run npm run build first' }, () => {
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe(new URL('../../dist/index.js', import.meta.url).href)], { cwd: root, encoding: 'utf8' });
  assert.equal(out.trim(), 'ok 2');
});

test('DOM facade entry can be imported in Node (no DOM access at import time)', async () => {
  const m = await import('../../src/dom/index.ts');
  assert.equal(typeof m.createChart, 'function');
  assert.throws(() => m.createChart({} as HTMLElement), /needs a DOM/);
});
