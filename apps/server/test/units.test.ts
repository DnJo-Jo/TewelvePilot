import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseConfig } from '../src/config.ts';
import { safeStaticPath } from '../src/http.ts';
import { createLogger, redact } from '../src/log.ts';
import { originAllowed, parseClientMessage } from '../src/relay.ts';
import { SimulationSource } from '../src/sources.ts';
import { VolumeDeltaTracker, parsePriceEvent, parseTdDatetime, parseTimeSeries, refineTimestamp } from '../src/twelvedata.ts';

describe('config', () => {
  test('defaults to replay (the repo ships a recording) and needs no key', () => {
    const { config, errors } = parseConfig({});
    assert.deepEqual(errors, []);
    assert.equal(config!.dataMode, 'replay');
    assert.equal(config!.port, 3001);
  });
  test('falls back to simulation when no recording is present', () => {
    const { config, errors } = parseConfig({ REPLAY_DIR: fileURLToPath(new URL('../src/', import.meta.url)) });
    assert.deepEqual(errors, []);
    assert.equal(config!.dataMode, 'simulation');
  });
  test('live mode requires a key; bad values are all reported', () => {
    const { config, errors } = parseConfig({ DATA_MODE: 'live', PORT: 'abc', ALLOWED_ORIGINS: 'not a url', LOG_LEVEL: 'loud' });
    assert.equal(config, undefined);
    assert.equal(errors.length, 4);
    assert.ok(errors.some((e) => e.includes('TWELVE_DATA_API_KEY')));
  });
});

describe('Twelve Data adapters', () => {
  test('datetime parsing is UTC for intraday and daily formats', () => {
    assert.equal(parseTdDatetime('2026-12-11 15:59:00'), Date.UTC(2026, 11, 11, 15, 59));
    assert.equal(parseTdDatetime('2026-12-11'), Date.UTC(2026, 11, 11));
    assert.ok(Number.isNaN(parseTdDatetime('11/12/2026')));
  });
  test('time_series → ascending candles; missing volume stays absent; bad rows skipped', () => {
    const out = parseTimeSeries({
      status: 'ok',
      values: [
        { datetime: '2026-12-11 15:59:00', open: '2', high: '3', low: '1', close: '2.5', volume: '100' },
        { datetime: '2026-12-11 15:58:00', open: '1', high: '2', low: '0.5', close: '2' },
        { datetime: 'garbage', open: '1', high: '1', low: '1', close: '1' },
      ],
    });
    assert.deepEqual(out, [
      { time: Date.UTC(2026, 11, 11, 15, 58), open: 1, high: 2, low: 0.5, close: 2 },
      { time: Date.UTC(2026, 11, 11, 15, 59), open: 2, high: 3, low: 1, close: 2.5, volume: 100 },
    ]);
  });
  test('time_series error bodies become upstream errors', () => {
    assert.throws(() => parseTimeSeries({ status: 'error', code: 429, message: 'credits' }), /credits/);
    assert.throws(() => parseTimeSeries({}), /Unexpected/);
  });
  test('price events: seconds → ms, symbol upper-cased, non-price events ignored', () => {
    assert.deepEqual(parsePriceEvent('{"event":"price","symbol":"aapl","timestamp":1765584000,"price":230.5,"day_volume":1200}'), {
      symbol: 'AAPL', timeMs: 1765584000000, price: 230.5, dayVolume: 1200,
    });
    assert.equal(parsePriceEvent('{"event":"heartbeat","status":"ok"}'), null);
    assert.equal(parsePriceEvent('not json'), null);
    assert.equal(parsePriceEvent('{"event":"price","symbol":"X","timestamp":1,"price":"NaN"}'), null);
  });
  test('minute-truncated stamps are refined with clamped arrival time (bucket never changes)', () => {
    const m = Date.UTC(2026, 11, 13, 10, 28); // as observed live: stamp on the exact minute
    assert.equal(refineTimestamp(m, m + 12_345), m + 12_345);
    assert.equal(refineTimestamp(m, m + 61_250), m + 59_999); // delivered after the minute → end of its minute
    assert.equal(refineTimestamp(m, m - 500), m); // receiver clock behind → stamp
    const s = m + 7_000; // second-resolution stamp
    assert.equal(refineTimestamp(s, s + 300), s + 300);
    assert.equal(refineTimestamp(s, s + 5_000), s + 999);
  });
  test('real captured price event (2026-12-13) parses; no day_volume on crypto/forex', () => {
    const raw = '{"event":"price","symbol":"BTC/USD","currency_base":"Bitcoin","currency_quote":"US Dollar","exchange":"Binance","type":"Digital Currency","timestamp":1797157620,"price":47855.36}';
    assert.deepEqual(parsePriceEvent(raw), { symbol: 'BTC/USD', timeMs: 1797157620000, price: 47855.36, dayVolume: undefined });
  });
  test('day_volume deltas: a UTC day rollover resets the baseline (no fake delta even if the new value is larger)', () => {
    const v = new VolumeDeltaTracker();
    const d1 = Date.UTC(2026, 11, 11, 20, 59);
    const d2 = Date.UTC(2026, 11, 12, 13, 30);
    assert.deepEqual([v.delta('A', 1_000, d1), v.delta('A', 1_200, d1 + 1000), v.delta('A', 5_000, d2), v.delta('A', 5_010, d2 + 1000)], [undefined, 200, undefined, 10]);
  });
  test('day_volume deltas: negative deltas never occur (decrease → undefined, then resumes)', () => {
    const v = new VolumeDeltaTracker();
    const t = Date.UTC(2026, 11, 11, 15);
    const out = [v.delta('A', 500, t), v.delta('A', 400, t + 1), v.delta('A', 450, t + 2)];
    assert.deepEqual(out, [undefined, undefined, 50]);
    assert.ok(out.every((d) => d === undefined || d >= 0));
  });
  test('day_volume deltas: the first tick after a reconnect does not produce a huge fake delta', () => {
    const v = new VolumeDeltaTracker();
    const t = Date.UTC(2026, 11, 11, 15);
    v.delta('A', 1_000, t);
    v.delta('A', 1_010, t + 1);
    v.reset(); // upstream 'open' after a reconnect
    assert.equal(v.delta('A', 90_000, t + 600_000), undefined, 'gap volume is unknown, not 88 990');
    assert.equal(v.delta('A', 90_004, t + 600_001), 4);
  });
  test('cumulative day_volume → per-event deltas; first/decrease/missing → undefined', () => {
    const v = new VolumeDeltaTracker();
    assert.deepEqual(
      [v.delta('A', 100), v.delta('A', 130), v.delta('A', 130), v.delta('A', 20), v.delta('A', 25), v.delta('A', undefined), v.delta('B', 5)],
      [undefined, 30, 0, undefined, 5, undefined, undefined],
    );
  });
});

describe('relay helpers', () => {
  test('origin policy: none, same host, allow-list', () => {
    assert.equal(originAllowed(undefined, 'a.com', []), true);
    assert.equal(originAllowed('https://a.com', 'a.com', []), true);
    assert.equal(originAllowed('https://evil.com', 'a.com', []), false);
    assert.equal(originAllowed('http://localhost:5173/', 'a.com', ['http://localhost:5173']), true);
    assert.equal(originAllowed('nonsense', 'a.com', []), false);
  });
  test('client message validation', () => {
    assert.deepEqual(parseClientMessage('{"type":"subscribe","symbol":" eur/usd "}'), { type: 'subscribe', symbol: 'EUR/USD' });
    assert.deepEqual(parseClientMessage('{"type":"ping","t":5}'), { type: 'ping', t: 5 });
    assert.ok('error' in parseClientMessage('{"type":"subscribe","symbol":"<script>"}'));
    assert.ok('error' in parseClientMessage('{"type":"nope"}'));
    assert.ok('error' in parseClientMessage('{'));
  });
});

describe('security', () => {
  test('static paths cannot escape the root', () => {
    const root = process.platform === 'win32' ? 'C:\\site' : '/site';
    assert.ok(safeStaticPath(root, '/index.html')?.endsWith('index.html'));
    for (const p of ['/../secret', '/%2e%2e/secret', '/..%5c..%5csecret', '/a/../../b', '/%00', '/%E0%A4%A']) {
      const r = safeStaticPath(root, p);
      assert.ok(r === null || r.startsWith(root), `${p} → ${r}`);
    }
  });
  test('logger redacts API keys', () => {
    assert.equal(redact('wss://x/v1?apikey=SECRET123&y=1'), 'wss://x/v1?apikey=***&y=1');
    const lines: string[] = [];
    createLogger('info', true, (l) => lines.push(l)).info('connect wss://h?apikey=abc', { url: 'https://h?apikey=abc' });
    assert.ok(!lines.join('').includes('abc'));
  });
});

describe('simulation source', () => {
  test('history is valid OHLC, ascending, aligned and ends at the live price', () => {
    const sim = new SimulationSource({ seed: 1, now: () => Date.UTC(2026, 11, 13, 10, 0, 30) });
    const bars = sim.syntheticHistory('AAPL', 60_000, 100);
    assert.equal(bars.length, 100);
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i]!;
      assert.equal(b.time % 60_000, 0);
      assert.ok(b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close));
      if (i) assert.equal(b.time - bars[i - 1]!.time, 60_000);
    }
    assert.equal(bars.at(-1)!.time, Date.UTC(2026, 11, 13, 9, 59));
    assert.ok(Math.abs(bars.at(-1)!.close - sim.priceOf('AAPL')) < 0.01);
    assert.ok(sim.syntheticHistory('EUR/USD', 60_000, 5).every((b) => b.volume === undefined));
  });
});
