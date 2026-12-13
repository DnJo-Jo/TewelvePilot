// Real-browser smoke test over the Chrome DevTools Protocol (no Playwright/Puppeteer).
// Usage: start the server (npm start), then: node scripts/e2e-smoke.mjs [url]
// Needs a local Chrome/Chromium/Edge; set CHROME_PATH if it is not auto-detected.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(new URL('../apps/server/package.json', import.meta.url));
const { WebSocket } = require('ws');
const url = process.argv[2] ?? 'http://localhost:3001/';
const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const chromePath = candidates.find((p) => existsSync(p));
if (!chromePath) throw new Error('No Chrome found; set CHROME_PATH');

const profile = mkdtempSync(join(tmpdir(), 'tp-e2e-'));
const chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1400,820', ...(process.env.E2E_CHROME_FLAGS ? process.env.E2E_CHROME_FLAGS.split(' ') : []), 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? '✔' : '✖'} ${label}`);
  if (!ok) failures++;
};

try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    await sleep(100);
    try { port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
  }
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text + ' ' + (m.params.exceptionDetails.exception?.description ?? ''));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.result.exceptionDetails) throw new Error(res.result.exceptionDetails.text);
    return res.result.result.value;
  };
  const waitFor = async (expression, label, ms = 8000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await evaluate(expression)) return true;
      await sleep(100);
    }
    check(false, `timeout: ${label}`);
    return false;
  };
  const text = (id) => `document.getElementById('${id}').textContent`;
  const counter = (name) => `Number([...document.querySelectorAll('#counters dt')].find(d => d.textContent === '${name}')?.nextElementSibling.textContent)`;

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', { url });

  await waitFor(`${text('message')}.startsWith('History:')`, 'history loaded');
  await waitFor(`${counter('Accepted')} > 0`, 'live tick accepted');
  if (url.startsWith('https:')) {
    // Served over TLS: the harness must have used wss:// (a ws:// socket from an https page is blocked as mixed content).
    check(await evaluate(`location.protocol === 'https:' && ${counter('Accepted')} > 0`), 'served over https: live ticks arrive over wss://');
  }
  check(await evaluate(`document.querySelectorAll('#chart canvas').length === 2`), 'exactly two canvases (data + overlay layer)');
  check(await evaluate(`${text('mode')}.includes('Simulation') || ${text('mode')}.includes('Live') || ${text('mode')}.includes('Replay')`), `data-source badge: ${await evaluate(text('mode'))}`);

  const painted = `(() => { const c = document.querySelector('#chart canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let up = 0, down = 0; for (let i = 0; i < d.length; i += 16) { if (d[i] === 38 && d[i+1] === 166 && d[i+2] === 154) up++; if (d[i] === 239 && d[i+1] === 83 && d[i+2] === 80) down++; } return up > 50 && down > 50; })()`;
  check(await evaluate(painted), 'canvas shows up- and down-coloured candle pixels');

  // Hover must redraw only the overlay layer. Count frames drawn per layer (setTransform starts each).
  const hover = `(async () => {
    const [data, overlay] = document.querySelectorAll('#chart canvas');
    const count = { data: 0, overlay: 0 };
    for (const [name, c] of [['data', data], ['overlay', overlay]]) {
      const ctx = c.getContext('2d'); const orig = ctx.setTransform.bind(ctx);
      ctx.setTransform = (...a) => { count[name]++; return orig(...a); };
    }
    const r = overlay.getBoundingClientRect();
    for (let i = 0; i < 30; i++) {
      overlay.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + 100 + i * 15, clientY: r.top + 150, bubbles: true }));
      await new Promise((res) => requestAnimationFrame(() => res()));
    }
    return count;
  })()`;
  const drawn = await evaluate(hover);
  check(drawn.overlay >= 25 && drawn.data <= 5, `hover redraws the overlay (${drawn.overlay}×) not the candles (${drawn.data}×, live ticks only)`);

  await evaluate(`for (let i = 0; i < 50; i++) document.getElementById('recreate').click(); true`);
  await sleep(300);
  check(await evaluate(`document.querySelectorAll('#chart canvas').length === 2`), '50× destroy/recreate leaves exactly one chart (two canvases)');
  check(await evaluate(painted), 'recreated chart paints candles');

  // Range analytics (WOW 2): select mode + drag on the overlay fills the Selection panel.
  const selected = await evaluate(`(async () => {
    document.getElementById('select-mode').click();
    const overlay = document.querySelectorAll('#chart canvas')[1];
    const r = overlay.getBoundingClientRect();
    const ev = (type, x) => overlay.dispatchEvent(new PointerEvent(type, { pointerId: 9, pointerType: 'mouse', button: 0, clientX: r.left + x, clientY: r.top + 150, bubbles: true }));
    ev('pointerdown', 200); ev('pointermove', 260); ev('pointermove', 420); ev('pointerup', 420);
    document.getElementById('select-mode').click();
    await new Promise((res) => setTimeout(res, 100));
    const dts = [...document.querySelectorAll('#selection dt')].map((d) => d.textContent);
    return ['Return', 'High', 'Max DD', 'Volatility', 'Gaps'].every((k) => dts.includes(k));
  })()`);
  check(selected, 'drag-select shows return, high/low, max drawdown, volatility and gaps');

  // Keyboard + jump-to-live + aria-live summary.
  const nav = await evaluate(`(async () => {
    const overlay = document.querySelectorAll('#chart canvas')[1];
    const button = document.querySelector('#chart button[aria-label="Jump to live"]');
    overlay.focus();
    overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    const shown = button.style.display === 'block';
    const said = document.querySelector('#chart [aria-live]').textContent;
    button.click();
    await new Promise((res) => requestAnimationFrame(() => res()));
    return { shown, hidden: button.style.display === 'none', said };
  })()`);
  check(nav.shown && nav.hidden, 'jump-to-live button appears when scrolled away and returns to live');
  check(/^Showing .* bars/.test(nav.said), `aria-live summary: "${nav.said}"`);
  check(await evaluate(`[...document.querySelectorAll('#counters dt')].find(d => d.textContent === 'Balanced')?.nextElementSibling.textContent === 'yes'`), 'integrity report is balanced (received = accepted + dropped)');

  // Line series toggle still paints.
  await evaluate(`document.getElementById('series-type').click(); true`);
  await sleep(150);
  check(await evaluate(`(() => { const c = document.querySelector('#chart canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 0; i < d.length; i += 16) if (d[i+2] > 200 && d[i] < 140 && d[i+1] > 120 && d[i+1] < 200) n++; return n > 20; })()`), 'line series paints the close line');
  await evaluate(`document.getElementById('series-type').click(); true`);

  // Plain-JS single-file bundle inside an iframe.
  const framed = await evaluate(`(async () => {
    const f = document.createElement('iframe');
    f.src = '/embed.html'; f.style.width = '600px'; f.style.height = '300px';
    document.body.appendChild(f);
    for (let i = 0; i < 50 && f.contentDocument?.documentElement.dataset.ready !== 'true'; i++) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 200));
    const d = f.contentDocument;
    const canvases = d.querySelectorAll('#chart canvas');
    const c = canvases[0];
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let up = 0; for (let i = 0; i < px.length; i += 16) if (px[i] === 38 && px[i+1] === 166 && px[i+2] === 154) up++;
    const out = { canvases: canvases.length, up, global: typeof f.contentWindow.TwelvePilotChart.createChart };
    f.remove();
    return out;
  })()`);
  check(framed.canvases === 2 && framed.up > 20 && framed.global === 'function', `iframe embed with the single-file bundle paints (${JSON.stringify(framed)})`);

  // Edge-case controls (section 8): each one logs its outcome.
  const logText = `document.getElementById('log').textContent`;
  await evaluate(`document.getElementById('dup').click(); true`);
  check(await evaluate(`${logText}.includes('duplicate of the last tick → duplicate')`), 'Send duplicate → rejected as duplicate');
  await waitFor(`(() => { document.getElementById('ooo').click(); return ${logText}.includes('close unchanged ✓'); })()`, 'out-of-order tick: high extended, close unchanged', 15000);
  check(await evaluate(`${logText}.includes('close unchanged ✓')`), 'Out-of-order tick extends the high and leaves the close');
  // Needs a live-built candle to close first (up to one 1m bucket + tolerance).
  await waitFor(`(() => { if (!/→ revised ×/.test(${logText})) document.getElementById('revise').click(); return /→ revised ×/.test(${logText}); })()`, 'inject revision', 75000);
  check(await evaluate(`/late tick for the confirmed .* candle → revised ×\\d/.test(${logText})`), 'Inject revision → candle revised');
  await evaluate(`document.getElementById('disconnect').click(); true`);
  await waitFor(`document.getElementById('conn').textContent.includes('closed')`, 'disconnect');
  await evaluate(`document.getElementById('disconnect').click(); true`);
  await waitFor(`${text('message')}.startsWith('Reconnected: backfilled')`, 'reconnect backfill', 10000);
  check(await evaluate(`${text('message')}.startsWith('Reconnected: backfilled')`), `reconnect backfills: ${await evaluate(text('message'))}`);
  await evaluate(`document.getElementById('resize').click(); true`);
  await sleep(1300);
  const diag = await evaluate(`Object.fromEntries([...document.querySelectorAll('#diag dt')].map(d => [d.textContent, d.nextElementSibling.textContent]))`);
  check(Number(diag.FPS) >= 0 && /^\d+ · obs 1/.test(diag.Listeners) && Number(diag['Events total']) > 0, `diagnostics panel live: ${JSON.stringify(diag)}`);
  await evaluate(`document.getElementById('resize').click(); true`);

  if (process.env.E2E_SLOW === '1') {
    // Inject gap: real ticks are withheld for 2 buckets; afterwards the integrity report shows a gap (takes ≤ 3 min on 1m).
    const gapsBefore = await evaluate(`Number([...document.querySelectorAll('#diag dt')].find(d => d.textContent === 'Gaps').nextElementSibling.textContent)`);
    await evaluate(`document.getElementById('gap').click(); true`);
    await waitFor(`Number([...document.querySelectorAll('#diag dt')].find(d => d.textContent === 'Gaps').nextElementSibling.textContent) > ${gapsBefore}`, 'injected gap appears', 200_000);
    const withheld = await evaluate(`[...document.querySelectorAll('#diag dt')].find(d => d.textContent === 'Gap-withheld').nextElementSibling.textContent`);
    check(Number(withheld) > 0, `Inject gap → a real gap (${withheld} ticks withheld, none fabricated)`);
  }

  await evaluate(`document.getElementById('selftest').click(); true`);
  check(await evaluate(`${text('message')}.includes('duplicate→duplicate') && ${text('message')}.includes('stale→late')`), `self-test rejects duplicate and late: ${await evaluate(text('message'))}`);

  await evaluate(`[...document.querySelectorAll('#timeframes button')].find(b => b.textContent === '1h').click(); true`);
  await waitFor(`${text('message')}.includes('History:') && document.querySelector('#timeframes [aria-selected=true]').textContent === '1h'`, 'switch to 1h');
  check(await evaluate(`${text('candle')}.includes('UTC')`), 'panel updates after timeframe switch');

  await evaluate(`const s = document.getElementById('symbol'); s.value = 'EUR/USD'; s.dispatchEvent(new Event('change')); true`);
  await waitFor(`${text('message')}.includes('History:')`, 'switch symbol');
  await sleep(1500);
  check(await evaluate(`[...document.querySelectorAll('#candle dt')].find(d => d.textContent === 'Volume').nextElementSibling.textContent === '—'`), 'forex candle shows no volume (undefined, not 0)');

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
  ws.close();
} finally {
  chrome.kill();
  await sleep(300);
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall browser checks passed');
process.exit(failures ? 1 : 0);
