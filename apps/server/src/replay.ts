import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WireCandle } from '@twelvepilot/protocol';
import type { Logger } from './log.ts';
import type { MarketDataProvider, SourceTick, UpstreamStatus } from './sources.ts';
import { INTERVAL_MS, VolumeDeltaTracker, parsePriceEvent, parseTimeSeries, refineTimestamp, type HistoryInterval } from './twelvedata.ts';

const MIN = 60_000;
const DAY = 86_400_000;

export interface ReplayFixture {
  /** Date the messages were recorded (YYYY-MM-DD, from the file name). */
  recordedOn: string;
  /** Inbound price messages, raw as received, with arrival time. Ascending by arrival. */
  events: Array<{ receivedAt: number; raw: string; symbol: string }>;
  bars1m: Map<string, WireCandle[]>;
  bars1d: Map<string, WireCandle[]>;
}

/**
 * Load fixtures written by scripts/record-twelvedata.mjs (`ws-<date>.jsonl`, `rest-<SYM>-<interval>-<date>.json`).
 * Throws a readable error when the directory or the recording is missing, so the server fails fast.
 */
export function loadReplayFixture(dir: string): ReplayFixture {
  if (!existsSync(dir)) throw new Error(`REPLAY_DIR does not exist: ${dir}`);
  const files = readdirSync(dir);
  const ws = files.filter((f) => /^ws-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().at(-1);
  if (!ws) throw new Error(`No recorded WebSocket messages (ws-YYYY-MM-DD.jsonl) in ${dir}; run: node scripts/record-twelvedata.mjs`);
  const recordedOn = ws.slice(3, 13);
  const events: ReplayFixture['events'] = [];
  for (const line of readFileSync(join(dir, ws), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const l = JSON.parse(line) as { receivedAt: number; direction: string; raw: string };
    if (l.direction !== 'in') continue;
    const ev = parsePriceEvent(l.raw);
    if (ev) events.push({ receivedAt: l.receivedAt, raw: l.raw, symbol: ev.symbol });
  }
  if (!events.length) throw new Error(`${ws} contains no price events`);
  events.sort((a, b) => a.receivedAt - b.receivedAt);
  const bars1m = new Map<string, WireCandle[]>();
  const bars1d = new Map<string, WireCandle[]>();
  for (const f of files) {
    const m = /^rest-([A-Z0-9]+)-(1min|1day)-(\d{4}-\d{2}-\d{2})\.json$/.exec(f);
    if (!m) continue;
    const bars = parseTimeSeries(JSON.parse(readFileSync(join(dir, f), 'utf8')));
    const symbol = toSymbol(m[1]!, events);
    (m[2] === '1min' ? bars1m : bars1d).set(symbol, bars);
  }
  return { recordedOn, events, bars1m, bars1d };
}

/** File names drop the slash ("BTCUSD"); recover "BTC/USD" from the recorded events when possible. */
function toSymbol(compact: string, events: ReplayFixture['events']): string {
  return events.find((e) => e.symbol.replace('/', '') === compact)?.symbol ?? compact;
}

/** Aggregate 1-minute bars into `intervalMs` buckets (UTC-aligned). Volume summed only if every bar has it. */
export function aggregateBars(bars: readonly WireCandle[], intervalMs: number): WireCandle[] {
  const out: WireCandle[] = [];
  let cur: WireCandle | null = null;
  let allVolume = true;
  for (const b of bars) {
    const t = Math.floor(b.time / intervalMs) * intervalMs;
    if (!cur || cur.time !== t) {
      if (cur) out.push(finish(cur, allVolume));
      cur = { time: t, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 };
      allVolume = b.volume !== undefined;
      continue;
    }
    cur.high = Math.max(cur.high, b.high);
    cur.low = Math.min(cur.low, b.low);
    cur.close = b.close;
    if (b.volume === undefined) allVolume = false;
    else cur.volume = (cur.volume ?? 0) + b.volume;
  }
  if (cur) out.push(finish(cur, allVolume));
  return out;
}

function finish(c: WireCandle, allVolume: boolean): WireCandle {
  if (!allVolume) delete c.volume;
  return c;
}

export interface ReplayOptions {
  log: Logger;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => NodeJS.Timeout;
  clearTimeout?: (t: NodeJS.Timeout) => void;
}

/**
 * REPLAY provider: REAL Twelve Data messages recorded by scripts/record-twelvedata.mjs, replayed
 * through the same parser (parsePriceEvent → refineTimestamp → volume deltas) with their original
 * spacing, for when markets are closed. Times are shifted by WHOLE MINUTES (so the provider's
 * minute stamps stay on bucket boundaries) to end near "now", and the recording loops; every
 * loop is shifted further so time only moves forward. Labelled REPLAY everywhere; never "live".
 */
export class ReplayProvider implements MarketDataProvider {
  readonly kind = 'replay' as const;
  readonly label: string;
  private readonly fixture: ReplayFixture;
  private readonly o: Required<Omit<ReplayOptions, 'log'>> & { log: Logger };
  private readonly symbols = new Set<string>();
  private readonly listeners: Array<(t: SourceTick) => void> = [];
  private readonly volumes = new VolumeDeltaTracker();
  /** Recording start (first event arrival), loop length and the first loop's shift. */
  private readonly r0: number;
  private readonly loopMs: number;
  private readonly baseShift: number;
  private loop = 0;
  private index = 0;
  private timer: NodeJS.Timeout | null = null;
  readonly stats = { emitted: 0, loops: 0 };

  constructor(fixture: ReplayFixture, options: ReplayOptions) {
    this.fixture = fixture;
    this.o = {
      log: options.log,
      now: options.now ?? Date.now,
      setTimeout: options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimeout: options.clearTimeout ?? ((t) => clearTimeout(t)),
    };
    const events = fixture.events;
    this.r0 = events[0]!.receivedAt;
    const span = events.at(-1)!.receivedAt - this.r0 + 1;
    this.loopMs = Math.max(MIN, Math.ceil(span / MIN) * MIN);
    this.baseShift = Math.max(0, Math.floor((this.o.now() - this.r0) / MIN) * MIN);
    this.label = `REPLAY · real Twelve Data messages recorded ${fixture.recordedOn}, time-shifted and looped`;
  }

  private shift(loop: number): number {
    return this.baseShift + loop * this.loopMs;
  }

  /** Position the cursor at the first event due at or after `now`. */
  private seek(now: number): void {
    const events = this.fixture.events;
    let loop = Math.max(0, Math.floor((now - this.r0 - this.baseShift) / this.loopMs));
    let i = events.findIndex((e) => e.receivedAt + this.shift(loop) >= now);
    if (i < 0) {
      loop++;
      i = 0;
    }
    this.loop = loop;
    this.index = i;
  }

  private schedule(): void {
    if (this.timer || !this.symbols.size) return;
    const e = this.fixture.events[this.index]!;
    const due = e.receivedAt + this.shift(this.loop);
    this.timer = this.o.setTimeout(() => {
      this.timer = null;
      this.emitDue();
      this.schedule();
    }, Math.max(0, due - this.o.now()));
  }

  private emitDue(): void {
    const events = this.fixture.events;
    const now = this.o.now();
    for (let guard = 0; guard < 10_000; guard++) {
      const e = events[this.index]!;
      const shift = this.shift(this.loop);
      if (e.receivedAt + shift > now) return;
      if (this.symbols.has(e.symbol)) {
        const ev = parsePriceEvent(e.raw)!;
        const tick: SourceTick = { symbol: ev.symbol, time: refineTimestamp(ev.timeMs + shift, e.receivedAt + shift), price: ev.price };
        const volume = this.volumes.delta(ev.symbol, ev.dayVolume, ev.timeMs + shift);
        if (volume !== undefined) tick.volume = volume;
        this.stats.emitted++;
        for (const l of this.listeners) l(tick);
      }
      if (++this.index >= events.length) {
        this.index = 0;
        this.loop++;
        this.stats.loops++;
        this.volumes.reset(); // a loop boundary is a discontinuity, like a reconnect
      }
    }
  }

  subscribe(symbol: string): void {
    if (this.symbols.has(symbol)) return;
    const wasIdle = this.symbols.size === 0;
    this.symbols.add(symbol);
    if (wasIdle) this.seek(this.o.now());
    this.schedule();
  }

  unsubscribe(symbol: string): void {
    this.symbols.delete(symbol);
    if (!this.symbols.size && this.timer) {
      this.o.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  onTick(listener: (tick: SourceTick) => void): void {
    this.listeners.push(listener);
  }

  status(): UpstreamStatus {
    return 'not-used';
  }

  availableSymbols(): string[] {
    return [...new Set([...this.fixture.events.map((e) => e.symbol), ...this.fixture.bars1m.keys()])].sort();
  }

  /**
   * Recorded REST bars, shifted by the CURRENT loop's offset so history ends where the replayed ticks
   * begin. Intraday intervals above 1 min are aggregated from the recorded 1-minute bars; daily bars
   * are shifted by whole days. Unknown symbols return no bars.
   */
  async history(symbol: string, interval: HistoryInterval, limit: number): Promise<WireCandle[]> {
    const now = this.o.now();
    const loop = Math.max(0, Math.floor((now - this.r0 - this.baseShift) / this.loopMs));
    if (interval === '1day') {
      const days = this.fixture.bars1d.get(symbol) ?? [];
      const shift = Math.max(0, Math.floor((now - this.r0) / DAY) * DAY);
      return days.map((b) => ({ ...b, time: b.time + shift })).filter((b) => b.time <= now).slice(-limit);
    }
    const shift = this.shift(loop);
    const minute = (this.fixture.bars1m.get(symbol) ?? []).map((b) => ({ ...b, time: b.time + shift })).filter((b) => b.time + MIN <= now);
    const bars = interval === '1min' ? minute : aggregateBars(minute, INTERVAL_MS[interval]);
    return bars.slice(-limit);
  }

  close(): void {
    if (this.timer) this.o.clearTimeout(this.timer);
    this.timer = null;
    this.symbols.clear();
  }
}
