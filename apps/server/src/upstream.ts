import { WebSocket } from 'ws';
import type { WireCandle } from '@twelvepilot/protocol';
import type { Logger } from './log.ts';
import type { MarketDataProvider, SourceTick, UpstreamStatus } from './sources.ts';
import { VolumeDeltaTracker, fetchTimeSeries, parsePriceEvent, refineTimestamp, type HistoryInterval } from './twelvedata.ts';

export const TWELVE_DATA_WS_URL = 'wss://ws.twelvedata.com/v1/quotes/price';
export const TWELVE_DATA_REST_URL = 'https://api.twelvedata.com';

export interface TwelveDataOptions {
  apiKey: string;
  log: Logger;
  /** Override for a hackathon/proxy endpoint with the same protocol. */
  wsUrl?: string;
  restUrl?: string;
  /** Twelve Data recommends a heartbeat every 10 s. */
  heartbeatMs?: number;
  /** No inbound message for this long → the socket is treated as dead and reconnected. Default 3 heartbeats. */
  staleAfterMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  random?: () => number;
  fetchImpl?: typeof fetch;
  /** History cache TTL for intraday intervals (daily bars use 10 min). Default 30 s. */
  cacheTtlMs?: number;
  now?: () => number;
}

/**
 * Exponential backoff with "equal jitter": half the capped exponential delay is fixed, the other
 * half random. Spreads reconnects of many servers after an outage, but never reconnects instantly.
 */
export function backoffDelay(attempt: number, baseMs: number, maxMs: number, random: () => number): number {
  const cap = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  return Math.round(cap / 2 + random() * (cap / 2));
}

/**
 * Twelve Data adapter. One upstream WebSocket for the whole server (the API key never leaves it),
 * `subscribe` action, heartbeat every ~10 s with a watchdog, exponential backoff with jitter, and a
 * re-subscribe of EVERY symbol after EVERY reconnect (Twelve Data drops subscriptions with the
 * socket). History comes from REST /time_series, cached and coalesced to protect the API quota.
 */
export class TwelveDataProvider implements MarketDataProvider {
  readonly kind = 'twelvedata' as const;
  readonly label = 'LIVE · Twelve Data';
  private socket: WebSocket | null = null;
  private readonly symbols = new Set<string>();
  private readonly tickListeners: Array<(t: SourceTick) => void> = [];
  private readonly statusListeners: Array<(s: UpstreamStatus) => void> = [];
  private readonly volumes = new VolumeDeltaTracker();
  private readonly cache = new Map<string, { at: number; bars: WireCandle[] }>();
  private readonly inflight = new Map<string, Promise<WireCandle[]>>();
  private heartbeat: NodeJS.Timeout | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private attempt = 0;
  private lastMessageAt = 0;
  private closed = false;
  private state: UpstreamStatus = 'disconnected';
  private readonly o: Required<Omit<TwelveDataOptions, 'fetchImpl'>> & { fetchImpl: typeof fetch };
  /** Counters for /api/health and tests. */
  readonly stats = { connects: 0, reconnects: 0, subscribesSent: 0, heartbeatsSent: 0, staleTerminations: 0, restCalls: 0, cacheHits: 0, coalesced: 0 };

  constructor(options: TwelveDataOptions) {
    const heartbeatMs = options.heartbeatMs ?? 10_000;
    this.o = {
      apiKey: options.apiKey,
      log: options.log,
      wsUrl: options.wsUrl ?? TWELVE_DATA_WS_URL,
      restUrl: options.restUrl ?? TWELVE_DATA_REST_URL,
      heartbeatMs,
      staleAfterMs: options.staleAfterMs ?? heartbeatMs * 3,
      backoffBaseMs: options.backoffBaseMs ?? 1_000,
      backoffMaxMs: options.backoffMaxMs ?? 30_000,
      random: options.random ?? Math.random,
      fetchImpl: options.fetchImpl ?? fetch,
      cacheTtlMs: options.cacheTtlMs ?? 30_000,
      now: options.now ?? Date.now,
    };
  }

  private setState(next: UpstreamStatus): void {
    if (next === this.state) return;
    this.state = next;
    for (const l of this.statusListeners) l(next);
  }

  private subscribeAll(): void {
    if (!this.symbols.size) return;
    this.send({ action: 'subscribe', params: { symbols: [...this.symbols].join(',') } });
    this.stats.subscribesSent++;
  }

  private connect(): void {
    if (this.closed || this.socket) return;
    this.setState('connecting');
    const socket = new WebSocket(`${this.o.wsUrl}?apikey=${encodeURIComponent(this.o.apiKey)}`);
    this.socket = socket;

    socket.on('open', () => {
      if (this.stats.connects++ > 0) this.stats.reconnects++;
      this.attempt = 0;
      this.lastMessageAt = this.o.now();
      this.setState('connected');
      // Volume baselines from before a disconnect are stale: the first value after (re)connect gives no delta.
      this.volumes.reset();
      this.o.log.info('Twelve Data stream connected', { symbols: [...this.symbols] });
      // Subscriptions do not survive a disconnect: always re-send all of them.
      this.subscribeAll();
      this.heartbeat = setInterval(() => {
        if (this.o.now() - this.lastMessageAt > this.o.staleAfterMs) {
          // Twelve Data answers every heartbeat; silence means a dead (half-open) socket.
          this.stats.staleTerminations++;
          this.o.log.warn('Twelve Data stream silent; reconnecting', { silentMs: this.o.now() - this.lastMessageAt });
          socket.terminate();
          return;
        }
        this.send({ action: 'heartbeat' });
        this.stats.heartbeatsSent++;
      }, this.o.heartbeatMs);
    });

    socket.on('message', (data) => {
      this.lastMessageAt = this.o.now();
      const text = data.toString();
      const event = parsePriceEvent(text);
      if (event) {
        if (!this.symbols.has(event.symbol)) return;
        const tick: SourceTick = { symbol: event.symbol, time: refineTimestamp(event.timeMs, this.o.now()), price: event.price };
        const volume = this.volumes.delta(event.symbol, event.dayVolume, event.timeMs);
        if (volume !== undefined) tick.volume = volume;
        for (const l of this.tickListeners) l(tick);
        return;
      }
      if (text.includes('"subscribe-status"')) {
        try {
          // Observed live (2026-12-13): `fails` is null, not [], when nothing failed.
          const status = JSON.parse(text) as { fails?: Array<{ symbol: string }> | null };
          if (status.fails?.length) this.o.log.warn('Twelve Data rejected symbols', { fails: status.fails.map((f) => f.symbol) });
        } catch { /* ignore */ }
      }
    });

    socket.on('close', (code) => {
      clearInterval(this.heartbeat);
      this.socket = null;
      this.setState('disconnected');
      if (this.closed) return;
      const delay = backoffDelay(this.attempt++, this.o.backoffBaseMs, this.o.backoffMaxMs, this.o.random);
      this.o.log.warn('Twelve Data stream closed; reconnecting', { code, delayMs: delay });
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    });

    socket.on('error', (err) => this.o.log.warn('Twelve Data stream error', { err }));
  }

  private send(payload: unknown): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(payload));
  }

  subscribe(symbol: string): void {
    if (this.symbols.has(symbol)) return;
    this.symbols.add(symbol);
    if (!this.socket) this.connect();
    else {
      this.send({ action: 'subscribe', params: { symbols: symbol } });
      this.stats.subscribesSent++;
    }
  }

  unsubscribe(symbol: string): void {
    if (!this.symbols.delete(symbol)) return;
    this.volumes.forget(symbol);
    this.send({ action: 'unsubscribe', params: { symbols: symbol } });
  }

  onTick(listener: (tick: SourceTick) => void): void {
    this.tickListeners.push(listener);
  }

  onStatus(listener: (status: UpstreamStatus) => void): void {
    this.statusListeners.push(listener);
  }

  status(): UpstreamStatus {
    return this.state;
  }

  /**
   * REST /time_series with a TTL cache (30 s intraday, 10 min daily) and in-flight coalescing:
   * many browsers asking for the same bars at once cost ONE API credit.
   */
  history(symbol: string, interval: HistoryInterval, limit: number): Promise<WireCandle[]> {
    const key = `${symbol}|${interval}|${limit}`;
    const ttl = interval === '1day' ? 600_000 : this.o.cacheTtlMs;
    const hit = this.cache.get(key);
    if (hit && this.o.now() - hit.at < ttl) {
      this.stats.cacheHits++;
      return Promise.resolve(hit.bars);
    }
    const pending = this.inflight.get(key);
    if (pending) {
      this.stats.coalesced++;
      return pending;
    }
    this.stats.restCalls++;
    const request = fetchTimeSeries(this.o.apiKey, symbol, interval, limit, this.o.fetchImpl, this.o.restUrl)
      .then((bars) => {
        this.cache.set(key, { at: this.o.now(), bars });
        if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
        return bars;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, request);
    return request;
  }

  close(): void {
    this.closed = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.reconnectTimer);
    this.socket?.close(1000);
    this.socket = null;
  }
}

/** @deprecated Old name. */
export const TwelveDataSource = TwelveDataProvider;
