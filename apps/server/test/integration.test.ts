import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { ApiError, HealthResponse, HistoryResponse, ServerMessage } from '@twelvepilot/protocol';
import { createApp, type App } from '../src/app.ts';
import { parseConfig } from '../src/config.ts';
import { createLogger } from '../src/log.ts';
import { SimulationSource } from '../src/sources.ts';

let app: App;
let base: string;
const staticDir = mkdtempSync(join(tmpdir(), 'tp-static-'));
writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>harness</title>');

before(async () => {
  const { config } = parseConfig({ DATA_MODE: 'simulation', LOG_LEVEL: 'error' });
  app = createApp(config!, createLogger('error', true, () => {}), {
    staticDir,
    source: new SimulationSource({ seed: 7, intervalMs: [5, 10] }),
  });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

after(async () => {
  await app.close();
});

function open(path = '/ws', origin?: string): Promise<{ ws: WebSocket; next: (type: ServerMessage['type']) => Promise<ServerMessage> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}${path}`, origin ? { origin } : {});
    const queue: ServerMessage[] = [];
    const waiters: Array<() => void> = [];
    ws.on('message', (d) => {
      queue.push(JSON.parse(d.toString()));
      waiters.splice(0).forEach((w) => w());
    });
    const next = async (type: ServerMessage['type']): Promise<ServerMessage> => {
      for (;;) {
        const i = queue.findIndex((m) => m.type === type);
        if (i >= 0) return queue.splice(i, 1)[0]!;
        await new Promise<void>((r, j) => {
          waiters.push(r);
          setTimeout(() => j(new Error(`timeout waiting for ${type}`)), 3000);
        });
      }
    };
    ws.on('open', () => resolve({ ws, next }));
    ws.on('unexpected-response', (_q, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on('error', reject);
  });
}

describe('HTTP API', () => {
  test('GET /api/health', async () => {
    const res = await fetch(`http://${base}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as HealthResponse;
    assert.equal(body.status, 'ok');
    assert.equal(body.dataMode, 'simulation');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });
  test('GET /api/config never exposes the API key', async () => {
    const text = await (await fetch(`http://${base}/api/config`)).text();
    assert.ok(text.includes('"dataMode":"simulation"'));
    assert.ok(!/apikey|api_key|TWELVE/i.test(text));
  });
  test('GET /api/history returns labelled, ascending simulation candles', async () => {
    const body = (await (await fetch(`http://${base}/api/history?symbol=aapl&interval=5min&limit=50`)).json()) as HistoryResponse;
    assert.equal(body.source, 'simulation');
    assert.equal(body.symbol, 'AAPL');
    assert.equal(body.candles.length, 50);
    assert.ok(body.candles.every((c, i, a) => i === 0 || c.time > a[i - 1]!.time));
  });
  test('history validation errors use the uniform envelope', async () => {
    for (const q of ['symbol=&interval=1min', 'symbol=AAPL&interval=2min', 'symbol=AAPL&interval=1min&limit=0']) {
      const res = await fetch(`http://${base}/api/history?${q}`);
      assert.equal(res.status, 400);
      assert.ok(((await res.json()) as ApiError).error.code);
    }
  });
  test('unknown API route → 404, non-GET → 405, static harness served', async () => {
    assert.equal((await fetch(`http://${base}/api/nope`)).status, 404);
    assert.equal((await fetch(`http://${base}/api/health`, { method: 'POST' })).status, 405);
    const page = await fetch(`http://${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type')!, /text\/html/);
    assert.equal((await fetch(`http://${base}/..%2f..%2fpackage.json`)).status, 400);
  });
});

describe('WebSocket relay', () => {
  test('hello → subscribe → labelled ticks, no synthetic ids, time-ordered', async () => {
    const { ws, next } = await open();
    const hello = await next('hello');
    assert.equal(hello.type === 'hello' && hello.dataMode, 'simulation');
    ws.send(JSON.stringify({ type: 'subscribe', symbol: 'msft' }));
    await next('subscribed');
    let lastTime = -Infinity;
    for (let i = 0; i < 5; i++) {
      const m = await next('tick');
      assert.ok(m.type === 'tick');
      assert.equal(m.tick.symbol, 'MSFT');
      assert.equal(m.tick.source, 'simulation');
      assert.equal(m.tick.id, undefined, 'relay must not invent ids');
      assert.ok(m.tick.time >= lastTime);
      lastTime = m.tick.time;
    }
    ws.close();
  });
  test('invalid messages get error replies; ping → pong', async () => {
    const { ws, next } = await open();
    ws.send('garbage');
    assert.equal((await next('error')).type, 'error');
    ws.send(JSON.stringify({ type: 'ping', t: 42 }));
    const pong = await next('pong');
    assert.equal(pong.type === 'pong' && pong.t, 42);
    ws.close();
  });
  test('cross-origin browsers are rejected; same-origin allowed', async () => {
    await assert.rejects(open('/ws', 'https://evil.example'), /HTTP 401/);
    const { ws } = await open('/ws', `http://${base}`);
    ws.close();
  });
  test('upstream subscriptions are ref-counted across clients', async () => {
    const source = app.source as unknown as { timers: Map<string, unknown> };
    const a = await open();
    const b = await open();
    a.ws.send(JSON.stringify({ type: 'subscribe', symbol: 'NVDA' }));
    b.ws.send(JSON.stringify({ type: 'subscribe', symbol: 'NVDA' }));
    await a.next('subscribed');
    await b.next('subscribed');
    assert.equal(source.timers.has('NVDA'), true);
    a.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(source.timers.has('NVDA'), true);
    b.ws.send(JSON.stringify({ type: 'unsubscribe', symbol: 'NVDA' }));
    await b.next('unsubscribed');
    assert.equal(source.timers.has('NVDA'), false);
    b.ws.close();
  });
});
