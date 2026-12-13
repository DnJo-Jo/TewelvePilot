import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseConfig } from '../src/config.ts';
import { createLogger } from '../src/log.ts';
import { ReplayProvider, aggregateBars, loadReplayFixture } from '../src/replay.ts';
import type { SourceTick, UpstreamStatus } from '../src/sources.ts';
import { parsePriceEvent, parseTimeSeries } from '../src/twelvedata.ts';
import { TwelveDataProvider, backoffDelay } from '../src/upstream.ts';

const log = createLogger('error', true, () => {});
const FIXTURES = fileURLToPath(new URL('../fixtures/twelvedata/', import.meta.url));
const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};

/** A local stand-in for wss://ws.twelvedata.com speaking the same protocol. */
async function fakeTwelveData() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const received: Array<{ conn: number; msg: { action: string; params?: { symbols: string } } }> = [];
  const sockets: WebSocket[] = [];
  let silent = false;
  let urls: string[] = [];
  wss.on('connection', (socket, req) => {
    const conn = sockets.push(socket);
    urls.push(req.url ?? '');
    socket.on('message', (d) => {
      const msg = JSON.parse(d.toString());
      received.push({ conn, msg });
      if (msg.action === 'heartbeat' && !silent) socket.send('{"event":"heartbeat","status":"ok"}');
      if (msg.action === 'subscribe') socket.send('{"event":"subscribe-status","status":"ok","success":[],"fails":null}');
    });
  });
  const port = (wss.address() as AddressInfo).port;
  return {
    url: `ws://127.0.0.1:${port}/v1/quotes/price`,
    received,
    sockets,
    get urls() { return urls; },
    setSilent(v: boolean) { silent = v; },
    send(raw: string) { for (const s of sockets) if (s.readyState === s.OPEN) s.send(raw); },
    close: () => new Promise<void>((r) => { for (const s of sockets) s.terminate(); wss.close(() => r()); }),
  };
}

describe('Twelve Data provider (against a local fake of the protocol)', () => {
  test('backoff: exponential with equal jitter, capped', () => {
    assert.equal(backoffDelay(0, 1000, 30_000, () => 0), 500);
    assert.equal(backoffDelay(0, 1000, 30_000, () => 1), 1000);
    assert.equal(backoffDelay(3, 1000, 30_000, () => 0.5), 6000);
    assert.equal(backoffDelay(20, 1000, 30_000, () => 1), 30_000);
    for (let a = 0; a < 10; a++) {
      const d = backoffDelay(a, 1000, 30_000, Math.random);
      const cap = Math.min(30_000, 1000 * 2 ** a);
      assert.ok(d >= cap / 2 && d <= cap, `attempt ${a}: ${d}`);
    }
  });

  test('subscribe action, heartbeat, ticks, and RE-SUBSCRIBE OF EVERY SYMBOL after a dropped socket', async () => {
    const td = await fakeTwelveData();
    const statuses: UpstreamStatus[] = [];
    const ticks: SourceTick[] = [];
    const p = new TwelveDataProvider({ apiKey: 'test-key', log, wsUrl: td.url, heartbeatMs: 40, backoffBaseMs: 10, backoffMaxMs: 20 });
    p.onStatus((s) => statuses.push(s));
    p.onTick((t) => ticks.push(t));
    p.subscribe('BTC/USD');
    p.subscribe('ETH/USD');
    await until(() => td.received.some((r) => r.msg.action === 'heartbeat'));
    assert.ok(td.urls[0]!.includes('apikey=test-key'));
    const subs1 = td.received.filter((r) => r.conn === 1 && r.msg.action === 'subscribe').map((r) => r.msg.params!.symbols).join(',');
    assert.deepEqual(subs1.split(',').sort(), ['BTC/USD', 'ETH/USD']);

    td.send('{"event":"price","symbol":"BTC/USD","currency_base":"Bitcoin","currency_quote":"US Dollar","exchange":"Binance","type":"Digital Currency","timestamp":1797168480,"price":47763.51}');
    await until(() => ticks.length === 1);
    assert.equal(ticks[0]!.price, 47763.51);
    assert.ok(ticks[0]!.time >= 1797168480_000 && ticks[0]!.time < 1797168540_000, 'refined within the stamped minute');
    assert.equal(ticks[0]!.volume, undefined);

    td.sockets[0]!.terminate(); // upstream drops us: subscriptions are lost with the socket
    await until(() => td.received.some((r) => r.conn === 2 && r.msg.action === 'subscribe'));
    const subs2 = td.received.find((r) => r.conn === 2 && r.msg.action === 'subscribe')!.msg.params!.symbols;
    assert.deepEqual(subs2.split(',').sort(), ['BTC/USD', 'ETH/USD']);
    assert.deepEqual(statuses.slice(0, 4), ['connecting', 'connected', 'disconnected', 'connecting']);
    assert.equal(p.stats.reconnects, 1);
    p.close();
    await td.close();
  });

  test('watchdog: a silent (half-open) socket is terminated and reconnected', async () => {
    const td = await fakeTwelveData();
    const p = new TwelveDataProvider({ apiKey: 'k', log, wsUrl: td.url, heartbeatMs: 20, staleAfterMs: 60, backoffBaseMs: 5, backoffMaxMs: 10 });
    p.subscribe('BTC/USD');
    await until(() => td.sockets.length === 1);
    td.setSilent(true);
    await until(() => p.stats.staleTerminations >= 1 && td.sockets.length >= 2);
    p.close();
    await td.close();
  });

  test('REST history: cached and coalesced (one credit for concurrent and repeated requests); base URL path kept', async () => {
    let calls = 0;
    let lastUrl = '';
    const fetchImpl = (async (url: URL) => {
      calls++;
      lastUrl = String(url);
      await new Promise((r) => setTimeout(r, 20));
      return new Response(JSON.stringify({ status: 'ok', values: [{ datetime: '2026-12-13 10:00:00', open: '1', high: '2', low: '0.5', close: '1.5' }] }));
    }) as unknown as typeof fetch;
    let now = 1_000_000;
    const p = new TwelveDataProvider({ apiKey: 'k', log, fetchImpl, restUrl: 'https://proxy.example/td/', now: () => now });
    const [a, b] = await Promise.all([p.history('BTC/USD', '1min', 10), p.history('BTC/USD', '1min', 10)]);
    assert.equal(calls, 1);
    assert.equal(a, b);
    await p.history('BTC/USD', '1min', 10);
    assert.equal(calls, 1, 'served from cache');
    now += 31_000;
    await p.history('BTC/USD', '1min', 10);
    assert.equal(calls, 2, 'expired after 30 s');
    assert.ok(lastUrl.startsWith('https://proxy.example/td/time_series?'), lastUrl);
    assert.deepEqual(p.stats, { ...p.stats, restCalls: 2, coalesced: 1, cacheHits: 1 });
    p.close();
  });
});

describe('recorded REAL Twelve Data messages (fixtures) vs our parsers', () => {
  const files = readdirSync(FIXTURES);
  const ws = files.filter((f) => f.startsWith('ws-')).sort().at(-1)!;
  const lines = readFileSync(join(FIXTURES, ws), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { direction: string; raw: string; receivedAt: number });
  const inbound = lines.filter((l) => l.direction === 'in');

  test('every recorded price event parses, with exact price and timestamp', () => {
    const prices = inbound.filter((l) => JSON.parse(l.raw).event === 'price');
    assert.ok(prices.length > 50, `only ${prices.length} price events recorded`);
    for (const l of prices) {
      const raw = JSON.parse(l.raw);
      const p = parsePriceEvent(l.raw)!;
      assert.ok(p, l.raw);
      assert.equal(p.price, raw.price);
      assert.equal(p.timeMs, raw.timestamp * 1000);
      assert.equal(p.symbol, raw.symbol);
    }
  });

  test('observed shape: only price / heartbeat / subscribe-status events; fails is null; no day_volume on crypto/forex', () => {
    const events = new Set(inbound.map((l) => JSON.parse(l.raw).event));
    assert.deepEqual([...events].sort(), ['heartbeat', 'price', 'subscribe-status']);
    const status = JSON.parse(inbound.find((l) => l.raw.includes('subscribe-status'))!.raw);
    assert.equal(status.fails, null);
    assert.ok(inbound.every((l) => !l.raw.includes('day_volume')));
    for (const l of inbound) assert.equal(parsePriceEvent(l.raw) === null, JSON.parse(l.raw).event !== 'price');
  });

  test('recorded timestamps are minute-truncated (why the relay refines them, D2)', () => {
    const stamps = inbound.map((l) => parsePriceEvent(l.raw)).filter((p) => p !== null);
    assert.ok(stamps.every((p) => p.timeMs % 60_000 === 0));
  });

  test('every recorded REST time_series body parses without drops; no volume field for crypto', () => {
    for (const f of files.filter((n) => n.startsWith('rest-'))) {
      const body = JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'));
      const bars = parseTimeSeries(body);
      assert.equal(bars.length, body.values.length, f);
      assert.ok(bars.every((b, i) => i === 0 || b.time > bars[i - 1]!.time), `${f} ascending`);
      assert.ok(bars.every((b) => b.volume === undefined), `${f}: crypto bars carry no volume`);
    }
  });
});

describe('replay provider (recorded real messages)', () => {
  const fixture = loadReplayFixture(FIXTURES);

  function replayAt(start: number) {
    let now = start;
    const timers: Array<{ at: number; fn: () => void }> = [];
    const p = new ReplayProvider(fixture, {
      log,
      now: () => now,
      setTimeout: ((fn: () => void, ms: number) => {
        const t = { at: now + ms, fn };
        timers.push(t);
        return t as unknown as NodeJS.Timeout;
      }) as never,
      clearTimeout: ((t: { at: number }) => {
        const i = timers.indexOf(t as never);
        if (i >= 0) timers.splice(i, 1);
      }) as never,
    });
    const advance = (ms: number) => {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = Math.max(now, t.at);
        t.fn();
      }
      now = end;
    };
    return { p, advance, get now() { return now; } };
  }

  test('is labelled REPLAY with the recording date, never live', () => {
    const { p } = replayAt(Date.UTC(2027, 0, 5, 12));
    assert.match(p.label, /^REPLAY · real Twelve Data messages recorded \d{4}-\d{2}-\d{2}/);
    assert.equal(p.kind, 'replay');
  });

  test('ticks: real recorded prices, minute-aligned shift, time only moves forward across loops', () => {
    const r = replayAt(Date.UTC(2027, 0, 5, 12, 0, 30));
    const ticks: SourceTick[] = [];
    r.p.onTick((t) => ticks.push(t));
    const symbol = fixture.events[0]!.symbol;
    r.p.subscribe(symbol);
    const recordedPrices = new Set(fixture.events.filter((e) => e.symbol === symbol).map((e) => parsePriceEvent(e.raw)!.price));
    r.advance(45 * 60_000); // several loops of a short recording
    assert.ok(ticks.length > 20);
    assert.ok(ticks.every((t) => recordedPrices.has(t.price)), 'prices are the recorded ones');
    assert.ok(ticks.every((t, i) => i === 0 || t.time >= ticks[i - 1]!.time), 'monotonic');
    assert.ok(ticks.every((t) => t.time <= r.now));
    assert.ok(r.p.stats.loops >= 1);
    r.p.close();
  });

  test('history ends before the first replayed tick; 5min bars are aggregated and aligned', async () => {
    const r = replayAt(Date.UTC(2027, 0, 5, 12, 0, 30));
    const symbol = [...fixture.bars1m.keys()][0]!;
    const bars = await r.p.history(symbol, '1min', 500);
    const five = await r.p.history(symbol, '5min', 100);
    assert.ok(bars.length > 100);
    assert.ok(bars.at(-1)!.time + 60_000 <= r.now);
    assert.ok(five.every((b) => b.time % 300_000 === 0));
    assert.ok(five.every((b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close)));
    assert.deepEqual(aggregateBars([{ time: 0, open: 1, high: 2, low: 0, close: 1.5, volume: 1 }, { time: 60_000, open: 1.5, high: 3, low: 1, close: 2 }], 300_000), [{ time: 0, open: 1, high: 3, low: 0, close: 2 }]);
  });

  test('a missing fixture directory fails with a clear message', () => {
    assert.throws(() => loadReplayFixture('/definitely/not/here'), /REPLAY_DIR does not exist/);
  });
});

describe('config fails fast with clear messages', () => {
  test('bad endpoint URLs, key in a URL, whitespace in the key, unknown mode, missing replay dir', () => {
    const { errors } = parseConfig({
      DATA_MODE: 'replay', REPLAY_DIR: '/nope/nope', TWELVE_DATA_API_KEY: 'abc def',
      TWELVE_DATA_WS_URL: 'https://x', TWELVE_DATA_REST_URL: 'https://x/?apikey=1',
    });
    assert.ok(errors.some((e) => /REPLAY_DIR does not exist/.test(e)));
    assert.ok(errors.some((e) => /contains whitespace/.test(e)));
    assert.ok(errors.some((e) => /TWELVE_DATA_WS_URL must use wss: or ws:/.test(e)));
    assert.ok(errors.some((e) => /must not contain the API key/.test(e)));
    assert.match(parseConfig({ DATA_MODE: 'paper' }).errors[0]!, /"simulation", "live" or "replay"/);
    assert.equal(parseConfig({ DATA_MODE: 'replay' }).errors.length, 0, 'default replay dir ships with the repo');
  });
});
