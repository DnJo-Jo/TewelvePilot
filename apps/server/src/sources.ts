import type { FeedSource, HealthResponse, WireCandle } from '@twelvepilot/protocol';
import { INTERVAL_MS, type HistoryInterval } from './twelvedata.ts';

export type UpstreamStatus = HealthResponse['upstream'];

export interface SourceTick {
  symbol: string;
  time: number;
  price: number;
  volume?: number;
}

/**
 * Provider adapter: everything the server needs from a market-data vendor. The relay and the HTTP
 * layer only talk to this interface, so a different feed (e.g. a hackathon-specific endpoint) is
 * one new class. Implementations: TwelveDataProvider (live), SimulationSource (synthetic),
 * ReplayProvider (recorded real messages). See docs/PROVIDERS.md.
 *
 * Contract:
 * - subscribe/unsubscribe are idempotent; the relay ref-counts across clients and calls them once.
 * - Subscriptions survive reconnects: the provider re-subscribes everything after every reconnect.
 * - Ticks: UTC epoch ms, per-event volume (delta) or none; never cumulative, never 0 for unknown.
 * - history(): ascending, bucket-aligned UTC bars; volume omitted when unknown. Implementations
 *   cache and coalesce requests when the vendor meters calls.
 */
export interface MarketDataProvider {
  readonly kind: FeedSource;
  /** Human-readable provenance shown in the UI, e.g. "SIMULATION · synthetic data". */
  readonly label: string;
  subscribe(symbol: string): void;
  unsubscribe(symbol: string): void;
  onTick(listener: (tick: SourceTick) => void): void;
  /** Optional: upstream connection state changes (the relay forwards them to browsers). */
  onStatus?(listener: (status: UpstreamStatus) => void): void;
  status(): UpstreamStatus;
  history(symbol: string, interval: HistoryInterval, limit: number): Promise<WireCandle[]>;
  /** Optional: the symbols this provider can serve (replay); otherwise the configured list. */
  availableSymbols?(): string[];
  close(): void;
}

/** @deprecated Old name of MarketDataProvider. */
export type TickSource = MarketDataProvider;

// ---------------------------------------------------------------- simulation

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE: Record<string, number> = { AAPL: 230, MSFT: 430, NVDA: 140, 'EUR/USD': 1.08, 'BTC/USD': 95_000 };
const isFx = (s: string) => /^[A-Z]{3}\/[A-Z]{3}$/.test(s) && !s.startsWith('BTC') && !s.startsWith('ETH');
const decimals = (s: string) => (isFx(s) ? 5 : 2);
const round = (v: number, d: number) => Number(v.toFixed(d));

/**
 * SYNTHETIC data. Every tick and bar it produces is tagged `source: "simulation"` by the
 * relay/history layer and the harness labels it on screen. It never pretends to be real.
 */
export class SimulationSource implements MarketDataProvider {
  readonly kind = 'simulation' as const;
  readonly label = 'SIMULATION · synthetic data';
  private readonly prices = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly listeners: Array<(t: SourceTick) => void> = [];
  private readonly random: () => number;
  private readonly now: () => number;
  private readonly intervalMs: [number, number];

  constructor(options: { seed?: number; now?: () => number; intervalMs?: [number, number] } = {}) {
    this.random = seeded(options.seed ?? Date.now());
    this.now = options.now ?? Date.now;
    this.intervalMs = options.intervalMs ?? [250, 900];
  }

  private volatility(symbol: string): number {
    return isFx(symbol) ? 0.00004 : symbol.startsWith('BTC') ? 0.0004 : 0.00015;
  }

  priceOf(symbol: string): number {
    if (!this.prices.has(symbol)) this.prices.set(symbol, BASE[symbol] ?? 50 + (hash(symbol) % 400));
    return this.prices.get(symbol)!;
  }

  private step(symbol: string): void {
    const price = this.priceOf(symbol) * (1 + (this.random() - 0.5) * 2 * this.volatility(symbol));
    this.prices.set(symbol, price);
    const tick: SourceTick = { symbol, time: this.now(), price: round(price, decimals(symbol)) };
    if (!isFx(symbol)) tick.volume = 1 + Math.floor(this.random() * 300);
    for (const l of this.listeners) l(tick);
  }

  subscribe(symbol: string): void {
    if (this.timers.has(symbol)) return;
    const loop = () => {
      this.step(symbol);
      const [lo, hi] = this.intervalMs;
      this.timers.set(symbol, setTimeout(loop, lo + this.random() * (hi - lo)));
    };
    this.timers.set(symbol, setTimeout(loop, 0));
  }

  unsubscribe(symbol: string): void {
    clearTimeout(this.timers.get(symbol));
    this.timers.delete(symbol);
  }

  onTick(listener: (tick: SourceTick) => void): void {
    this.listeners.push(listener);
  }

  status(): UpstreamStatus {
    return 'not-used';
  }

  async history(symbol: string, interval: HistoryInterval, limit: number): Promise<WireCandle[]> {
    return this.syntheticHistory(symbol, INTERVAL_MS[interval], limit);
  }

  close(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  /**
   * Synthetic history ending at the simulator's current price, so live ticks continue it.
   * Walks backwards from "now"; deterministic per (symbol, interval) shape, anchored at the live price.
   */
  syntheticHistory(symbol: string, intervalMs: number, limit: number): WireCandle[] {
    const r = seeded(hash(`${symbol}:${intervalMs}`));
    const d = decimals(symbol);
    const vol = this.volatility(symbol) * Math.sqrt(intervalMs / 1000) * 3;
    const end = Math.floor(this.now() / intervalMs) * intervalMs;
    let close = this.priceOf(symbol);
    const out: WireCandle[] = [];
    // The newest bar (current bucket) is left to live ticks; history ends one bucket earlier.
    for (let i = 1; i <= limit; i++) {
      const open = close * (1 - (r() - 0.5) * 2 * vol);
      const high = Math.max(open, close) * (1 + r() * vol * 0.6);
      const low = Math.min(open, close) * (1 - r() * vol * 0.6);
      const bar: WireCandle = { time: end - i * intervalMs, open: round(open, d), high: round(high, d), low: round(low, d), close: round(close, d) };
      bar.high = Math.max(bar.high, bar.open, bar.close);
      bar.low = Math.min(bar.low, bar.open, bar.close);
      if (!isFx(symbol)) bar.volume = Math.round((0.5 + r()) * 400 * (intervalMs / 60_000));
      out.push(bar);
      close = open;
    }
    return out.reverse();
  }
}
