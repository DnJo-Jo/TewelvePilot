/**
 * Relay protocol between apps/server and apps/harness.
 * Types only: import with `import type`. Times are UTC epoch milliseconds.
 */

/** live = Twelve Data; replay = recorded real Twelve Data messages; simulation = synthetic. */
export type DataMode = 'simulation' | 'live' | 'replay';

/** Provenance carried by every tick and every history response. */
export type FeedSource = 'twelvedata' | 'simulation' | 'replay';

export interface WireTick {
  /**
   * Upstream event identity, only when the provider supplies one (Twelve Data does not).
   * When absent, the chart core deduplicates on the content key time:price:volume.
   */
  id?: string;
  symbol: string;
  /** UTC epoch milliseconds. */
  time: number;
  price: number;
  /** Per-event traded quantity (delta), absent when unknown. Never cumulative. */
  volume?: number;
  source: FeedSource;
}

export interface WireCandle {
  /** Bucket start, UTC epoch milliseconds. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/** GET /api/history?symbol=&interval=&limit= */
export interface HistoryResponse {
  symbol: string;
  interval: string;
  source: FeedSource;
  candles: WireCandle[];
}

/** GET /api/config */
export interface ConfigResponse {
  dataMode: DataMode;
  /** Human-readable provenance to show in the UI (e.g. "REPLAY · real Twelve Data messages recorded …"). */
  sourceLabel: string;
  intervals: string[];
  symbols: string[];
}

export interface HealthResponse {
  status: 'ok';
  dataMode: DataMode;
  uptimeSeconds: number;
  clients: number;
  upstream: 'connected' | 'connecting' | 'disconnected' | 'not-used';
}

export interface ApiError {
  error: { code: string; message: string };
}

export type ClientMessage =
  | { type: 'subscribe'; symbol: string }
  | { type: 'unsubscribe'; symbol: string }
  | { type: 'ping'; t?: number };

export type ServerMessage =
  | { type: 'hello'; dataMode: DataMode; serverTime: number }
  | { type: 'subscribed'; symbol: string }
  | { type: 'unsubscribed'; symbol: string }
  | { type: 'tick'; tick: WireTick }
  | { type: 'pong'; t?: number; serverTime: number }
  | { type: 'status'; upstream: HealthResponse['upstream']; message?: string }
  | { type: 'error'; code: string; message: string };
