import type { WireCandle } from '@twelvepilot/protocol';

/** Intervals the history proxy accepts (Twelve Data vocabulary). All are UTC-grid aligned. */
export const HISTORY_INTERVALS = ['1min', '5min', '15min', '30min', '1day'] as const;
export type HistoryInterval = (typeof HISTORY_INTERVALS)[number];

export const INTERVAL_MS: Record<HistoryInterval, number> = {
  '1min': 60_000,
  '5min': 300_000,
  '15min': 900_000,
  '30min': 1_800_000,
  '1day': 86_400_000,
};

export function isHistoryInterval(v: string): v is HistoryInterval {
  return (HISTORY_INTERVALS as readonly string[]).includes(v);
}

/** Parse Twelve Data datetime ("YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS"), requested with timezone=UTC. */
export function parseTdDatetime(value: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value.trim());
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
}

interface TdValue {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume?: string;
}

export class UpstreamError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * Convert a /time_series JSON body into ascending wire candles.
 * Bars with unparseable fields are skipped; volume is omitted when absent (forex) rather than 0.
 */
export function parseTimeSeries(body: unknown): WireCandle[] {
  const b = body as { status?: string; code?: number; message?: string; values?: TdValue[] };
  if (b?.status === 'error') throw new UpstreamError(502, `twelvedata_${b.code ?? 'error'}`, b.message ?? 'Twelve Data error');
  if (!Array.isArray(b?.values)) throw new UpstreamError(502, 'twelvedata_bad_response', 'Unexpected Twelve Data response');
  const out: WireCandle[] = [];
  for (const v of b.values) {
    const candle: WireCandle = {
      time: parseTdDatetime(v.datetime),
      open: Number(v.open),
      high: Number(v.high),
      low: Number(v.low),
      close: Number(v.close),
    };
    if (![candle.time, candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) continue;
    if (v.volume !== undefined && v.volume !== '') {
      const vol = Number(v.volume);
      if (Number.isFinite(vol) && vol >= 0) candle.volume = vol;
    }
    out.push(candle);
  }
  return out.sort((a, c) => a.time - c.time);
}

export async function fetchTimeSeries(
  apiKey: string,
  symbol: string,
  interval: HistoryInterval,
  limit: number,
  fetchImpl: typeof fetch = fetch,
  baseUrl = 'https://api.twelvedata.com',
): Promise<WireCandle[]> {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/time_series`);
  url.search = new URLSearchParams({ symbol, interval, outputsize: String(limit), timezone: 'UTC', format: 'JSON', apikey: apiKey }).toString();
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new UpstreamError(502, 'twelvedata_http', `Twelve Data HTTP ${res.status}`);
  return parseTimeSeries(await res.json());
}

/**
 * Twelve Data WebSocket price events carry `day_volume` (cumulative for the day).
 * The core expects per-event volume, so convert to deltas. A decrease (new session or
 * correction) or the first event yields `undefined`: unknown, never a negative or fake number.
 */
/**
 * Turns a cumulative `day_volume` into per-event deltas (DECISIONS.md D5). Unknown stays unknown and is
 * never 0. A delta is `undefined`, not a guess, in four cases:
 * - the first value for a symbol;
 * - a decrease (session reset or correction), so there are no negative deltas;
 * - a new UTC day (rollover); UTC is an approximation of the exchange day;
 * - the first value after reset(), which the upstream calls on every (re)connect, so a gap in the
 *   stream never shows up as one huge fake delta.
 */
export class VolumeDeltaTracker {
  private readonly last = new Map<string, { volume: number; day: number }>();

  delta(symbol: string, dayVolume: number | undefined, eventTimeMs?: number): number | undefined {
    if (dayVolume === undefined || !Number.isFinite(dayVolume) || dayVolume < 0) return undefined;
    const day = eventTimeMs === undefined ? Number.NaN : Math.floor(eventTimeMs / 86_400_000);
    const prev = this.last.get(symbol);
    this.last.set(symbol, { volume: dayVolume, day });
    if (prev === undefined || dayVolume < prev.volume) return undefined;
    if (!Number.isNaN(day) && !Number.isNaN(prev.day) && day !== prev.day) return undefined;
    return dayVolume - prev.volume;
  }

  forget(symbol: string): void {
    this.last.delete(symbol);
  }

  /** Forget every baseline, e.g. after a reconnect: the next value per symbol yields no delta. */
  reset(): void {
    this.last.clear();
  }
}

/**
 * Twelve Data WS timestamps are whole seconds, and on the feeds observed live (2026-12-13:
 * BTC/USD, ETH/USD, EUR/USD) they are truncated to the MINUTE: 71 events in 75 s carried only
 * 2 distinct timestamps. Ordering within the minute, and content-key dedupe, would be
 * meaningless on raw stamps (an A-B-A price sequence would lose its final A, corrupting close).
 * Refine with the arrival time, clamped into the interval the stamp denotes, so the bucket
 * never changes but ticks get real millisecond ordering.
 */
export function refineTimestamp(stampMs: number, receivedAt: number): number {
  const resolution = stampMs % 60_000 === 0 ? 60_000 : 1_000;
  return Math.min(Math.max(receivedAt, stampMs), stampMs + resolution - 1);
}

export interface TdPriceEvent {
  symbol: string;
  timeMs: number;
  price: number;
  dayVolume: number | undefined;
}

/** Parse one Twelve Data WS message. Returns null for non-price or malformed events. */
export function parsePriceEvent(raw: string): TdPriceEvent | null {
  let msg: { event?: string; symbol?: string; timestamp?: number; price?: number | string; day_volume?: number | string };
  try {
    msg = JSON.parse(raw);
  } catch {
    return null;
  }
  if (msg?.event !== 'price' || typeof msg.symbol !== 'string') return null;
  const price = Number(msg.price);
  const ts = Number(msg.timestamp);
  if (!Number.isFinite(price) || !Number.isFinite(ts)) return null;
  const dv = msg.day_volume === undefined ? undefined : Number(msg.day_volume);
  return { symbol: msg.symbol.toUpperCase(), timeMs: Math.round(ts * 1000), price, dayVolume: Number.isFinite(dv) ? dv : undefined };
}
