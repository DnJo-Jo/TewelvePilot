// Record REAL Twelve Data messages to fixtures and check our parsers against them.
// Usage: node scripts/record-twelvedata.mjs [seconds=180]
// Reads TWELVE_DATA_API_KEY from .env / the environment. The key is never printed or written:
// every fixture is scanned for it before it is saved, and the script aborts if it is found.
// Cost: 3 REST credits (time_series) + one WebSocket connection for the recording window.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
const key = process.env.TWELVE_DATA_API_KEY?.trim();
if (!key) {
  console.error('TWELVE_DATA_API_KEY is not set (in .env or the environment); nothing recorded.');
  process.exit(1);
}
const require = createRequire(join(root, 'apps/server/package.json'));
const { WebSocket } = require('ws');
const { parsePriceEvent, parseTimeSeries } = await import(new URL('../apps/server/src/twelvedata.ts', import.meta.url).href);

const seconds = Number(process.argv[2] ?? 180);
const day = new Date().toISOString().slice(0, 10);
const outDir = join(root, 'apps/server/fixtures/twelvedata');
mkdirSync(outDir, { recursive: true });
const redact = (text) => text.split(key).join('<redacted>');
const save = (name, text) => {
  if (text.includes(key)) throw new Error(`refusing to write ${name}: it contains the API key`);
  writeFileSync(join(outDir, name), text);
  return name;
};

// ---- REST: time_series (UTC), the same request the server makes.
const rest = [
  { symbol: 'BTC/USD', interval: '1min', outputsize: 2000 },
  { symbol: 'ETH/USD', interval: '1min', outputsize: 2000 },
  { symbol: 'BTC/USD', interval: '1day', outputsize: 400 },
];
const report = { recordedAt: new Date().toISOString(), rest: [], ws: {} };
for (const r of rest) {
  const url = new URL('https://api.twelvedata.com/time_series');
  url.search = new URLSearchParams({ symbol: r.symbol, interval: r.interval, outputsize: String(r.outputsize), timezone: 'UTC', format: 'JSON', apikey: key }).toString();
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = redact(await res.text());
  const name = `rest-${r.symbol.replace('/', '')}-${r.interval}-${day}.json`;
  save(name, text);
  const body = JSON.parse(text);
  const entry = { file: name, http: res.status, status: body.status, meta: body.meta, values: body.values?.length ?? 0 };
  try {
    const candles = parseTimeSeries(body);
    entry.parsed = candles.length;
    entry.dropped = entry.values - candles.length;
    entry.withVolume = candles.filter((c) => c.volume !== undefined).length;
    entry.valueKeys = [...new Set((body.values ?? []).flatMap((v) => Object.keys(v)))];
    entry.first = candles[0] && new Date(candles[0].time).toISOString();
    entry.last = candles.at(-1) && new Date(candles.at(-1).time).toISOString();
  } catch (err) {
    entry.parseError = String(err.message ?? err);
  }
  report.rest.push(entry);
}

// ---- WebSocket: record every raw message with its arrival time.
const symbols = ['BTC/USD', 'ETH/USD', 'EUR/USD', 'AAPL'];
const lines = [];
await new Promise((resolve) => {
  const ws = new WebSocket(`wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(key)}`);
  let hb;
  ws.on('open', () => {
    lines.push({ receivedAt: Date.now(), direction: 'out', raw: JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }) });
    ws.send(JSON.stringify({ action: 'subscribe', params: { symbols: symbols.join(',') } }));
    hb = setInterval(() => {
      lines.push({ receivedAt: Date.now(), direction: 'out', raw: '{"action":"heartbeat"}' });
      ws.send('{"action":"heartbeat"}');
    }, 10_000);
    setTimeout(() => ws.close(1000), seconds * 1000);
  });
  ws.on('message', (d) => lines.push({ receivedAt: Date.now(), direction: 'in', raw: redact(d.toString()) }));
  ws.on('error', (e) => lines.push({ receivedAt: Date.now(), direction: 'error', raw: String(e.message) }));
  ws.on('close', (code) => {
    clearInterval(hb);
    lines.push({ receivedAt: Date.now(), direction: 'close', raw: String(code) });
    resolve();
  });
});
const wsName = save(`ws-${day}.jsonl`, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

// ---- Compare the real messages with the parser.
const inbound = lines.filter((l) => l.direction === 'in');
const byEvent = {};
const mismatches = [];
for (const l of inbound) {
  let msg;
  try {
    msg = JSON.parse(l.raw);
  } catch {
    mismatches.push({ kind: 'not-json', raw: l.raw.slice(0, 200) });
    continue;
  }
  const ev = msg.event ?? '(none)';
  byEvent[ev] ??= { count: 0, keys: new Set(), types: {} };
  byEvent[ev].count++;
  for (const [k, v] of Object.entries(msg)) {
    byEvent[ev].keys.add(k);
    (byEvent[ev].types[k] ??= new Set()).add(typeof v);
  }
  if (ev === 'price') {
    const parsed = parsePriceEvent(l.raw);
    if (!parsed) mismatches.push({ kind: 'price-not-parsed', raw: l.raw.slice(0, 300) });
    else {
      if (parsed.price !== Number(msg.price)) mismatches.push({ kind: 'price-value', raw: l.raw });
      if (parsed.timeMs !== msg.timestamp * 1000) mismatches.push({ kind: 'timestamp', raw: l.raw });
      if (msg.day_volume !== undefined && parsed.dayVolume === undefined) mismatches.push({ kind: 'day_volume-dropped', raw: l.raw });
      if (msg.timestamp * 1000 > l.receivedAt + 5_000) mismatches.push({ kind: 'timestamp-in-future', raw: l.raw });
    }
  }
}
const prices = inbound.map((l) => parsePriceEvent(l.raw)).filter(Boolean);
const perSymbol = {};
for (const p of prices) {
  const s = (perSymbol[p.symbol] ??= { events: 0, stamps: new Set(), minuteAligned: 0, withDayVolume: 0 });
  s.events++;
  s.stamps.add(p.timeMs);
  if (p.timeMs % 60_000 === 0) s.minuteAligned++;
  if (p.dayVolume !== undefined) s.withDayVolume++;
}
report.ws = {
  file: wsName,
  seconds,
  subscribed: symbols,
  inbound: inbound.length,
  events: Object.fromEntries(Object.entries(byEvent).map(([k, v]) => [k, { count: v.count, keys: [...v.keys].sort(), types: Object.fromEntries(Object.entries(v.types).map(([f, t]) => [f, [...t]])) }])),
  perSymbol: Object.fromEntries(Object.entries(perSymbol).map(([k, v]) => [k, { events: v.events, distinctStamps: v.stamps.size, minuteAligned: v.minuteAligned, withDayVolume: v.withDayVolume }])),
  subscribeStatus: inbound.map((l) => l.raw).filter((r) => r.includes('subscribe-status')),
  mismatches,
};
save(`report-${day}.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
