import type { IncomingMessage, Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientMessage, DataMode, ServerMessage, WireTick } from '@twelvepilot/protocol';
import { isValidSymbol } from './config.ts';
import type { Logger } from './log.ts';
import type { MarketDataProvider, SourceTick } from './sources.ts';

const MAX_SYMBOLS_PER_CLIENT = 10;
const MAX_BUFFERED_BYTES = 1 << 20;
const PING_MS = 30_000;

interface Client {
  socket: WebSocket;
  symbols: Set<string>;
  alive: boolean;
}

export interface RelayOptions {
  server: Server;
  source: MarketDataProvider;
  dataMode: DataMode;
  allowedOrigins: string[];
  log: Logger;
}

export interface Relay {
  clientCount(): number;
  /** Ticks skipped for clients whose send buffer was full (slow consumers). */
  droppedForBackpressure(): number;
  close(): Promise<void>;
}

/** Same-origin browsers, listed origins and non-browser clients (no Origin header) are allowed. */
export function originAllowed(origin: string | undefined, host: string | undefined, allowed: string[]): boolean {
  if (!origin) return true;
  const normalized = origin.replace(/\/$/, '');
  if (allowed.includes(normalized)) return true;
  try {
    return host !== undefined && new URL(normalized).host === host;
  } catch {
    return false;
  }
}

export function parseClientMessage(raw: string): ClientMessage | { error: string } {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return { error: 'Message is not valid JSON' };
  }
  const m = msg as { type?: unknown; symbol?: unknown; t?: unknown };
  if (m?.type === 'ping') return typeof m.t === 'number' ? { type: 'ping', t: m.t } : { type: 'ping' };
  if (m?.type === 'subscribe' || m?.type === 'unsubscribe') {
    if (typeof m.symbol !== 'string') return { error: 'symbol must be a string' };
    const symbol = m.symbol.trim().toUpperCase();
    if (!isValidSymbol(symbol)) return { error: `Invalid symbol "${m.symbol}"` };
    return { type: m.type, symbol };
  }
  return { error: 'Unknown message type' };
}

/**
 * Browser-facing WebSocket relay. One upstream subscription per symbol, ref-counted across
 * clients. The relay does NOT invent tick ids: a per-message id would make upstream re-sends
 * undetectable. Ticks are forwarded with the source's identity (if any); the core falls back
 * to a content key (DECISIONS.md D2).
 */
export function createRelay({ server, source, dataMode, allowedOrigins, log }: RelayOptions): Relay {
  let dropped = 0;
  const clients = new Set<Client>();
  const refCounts = new Map<string, number>();

  const send = (socket: WebSocket, message: ServerMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  const retain = (symbol: string) => {
    const n = refCounts.get(symbol) ?? 0;
    refCounts.set(symbol, n + 1);
    if (n === 0) source.subscribe(symbol);
  };
  const release = (symbol: string) => {
    const n = (refCounts.get(symbol) ?? 0) - 1;
    if (n > 0) refCounts.set(symbol, n);
    else {
      refCounts.delete(symbol);
      source.unsubscribe(symbol);
    }
  };

  source.onTick((t: SourceTick) => {
    const tick: WireTick = { symbol: t.symbol, time: t.time, price: t.price, source: source.kind };
    if (t.volume !== undefined) tick.volume = t.volume;
    const payload = JSON.stringify({ type: 'tick', tick } satisfies ServerMessage);
    for (const c of clients) {
      if (!c.symbols.has(t.symbol) || c.socket.readyState !== c.socket.OPEN) continue;
      if (c.socket.bufferedAmount > MAX_BUFFERED_BYTES) {
        dropped++;
        continue;
      }
      c.socket.send(payload);
    }
  });

  // Upstream connection changes reach every browser, so the UI can say "reconnecting" honestly.
  source.onStatus?.((upstream) => {
    const payload = JSON.stringify({ type: 'status', upstream } satisfies ServerMessage);
    for (const c of clients) if (c.socket.readyState === c.socket.OPEN) c.socket.send(payload);
  });

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 16 * 1024,
    verifyClient: ({ origin, req }: { origin: string | undefined; req: IncomingMessage }) => {
      const ok = originAllowed(origin, req.headers.host, allowedOrigins);
      if (!ok) log.warn('Rejected WebSocket origin', { origin });
      return ok;
    },
  });

  wss.on('connection', (socket) => {
    const client: Client = { socket, symbols: new Set(), alive: true };
    clients.add(client);
    log.debug('client connected', { clients: clients.size });
    send(socket, { type: 'hello', dataMode, serverTime: Date.now() });

    socket.on('pong', () => {
      client.alive = true;
    });
    socket.on('message', (data, isBinary) => {
      if (isBinary) return send(socket, { type: 'error', code: 'binary_unsupported', message: 'Send JSON text frames' });
      const msg = parseClientMessage(data.toString());
      if ('error' in msg) return send(socket, { type: 'error', code: 'invalid_message', message: msg.error });
      switch (msg.type) {
        case 'ping':
          return send(socket, msg.t === undefined ? { type: 'pong', serverTime: Date.now() } : { type: 'pong', t: msg.t, serverTime: Date.now() });
        case 'subscribe':
          if (client.symbols.has(msg.symbol)) return send(socket, { type: 'subscribed', symbol: msg.symbol });
          if (client.symbols.size >= MAX_SYMBOLS_PER_CLIENT) {
            return send(socket, { type: 'error', code: 'too_many_symbols', message: `Max ${MAX_SYMBOLS_PER_CLIENT} symbols per connection` });
          }
          client.symbols.add(msg.symbol);
          retain(msg.symbol);
          return send(socket, { type: 'subscribed', symbol: msg.symbol });
        case 'unsubscribe':
          if (client.symbols.delete(msg.symbol)) release(msg.symbol);
          return send(socket, { type: 'unsubscribed', symbol: msg.symbol });
      }
    });
    socket.on('close', () => {
      clients.delete(client);
      for (const s of client.symbols) release(s);
      client.symbols.clear();
      log.debug('client disconnected', { clients: clients.size });
    });
    socket.on('error', (err) => log.debug('client socket error', { err }));
  });

  const pinger = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.socket.terminate();
        continue;
      }
      c.alive = false;
      c.socket.ping();
    }
  }, PING_MS);
  pinger.unref();

  return {
    clientCount: () => clients.size,
    droppedForBackpressure: () => dropped,
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(pinger);
        for (const c of clients) c.socket.close(1001, 'Server shutting down');
        const force = setTimeout(() => {
          for (const c of clients) c.socket.terminate();
        }, 2_000);
        force.unref();
        wss.close(() => {
          clearTimeout(force);
          resolve();
        });
      }),
  };
}
