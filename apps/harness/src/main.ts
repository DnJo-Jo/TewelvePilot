import {
  CandleSeries,
  aggregateHistory,
  createChart,
  formatFullTime,
  formatPrice,
  formatVolume,
  darkTheme,
  inferPrecision,
  lightTheme,
  parseTimeframe,
  type Candle,
  type Chart,
  type CrosshairInfo,
  type Tick,
  type StatusBadge,
} from '@twelvepilot/chart-core/dom';
import type { ApiError, ConfigResponse, DataMode, HistoryResponse, WireTick } from '@twelvepilot/protocol';
import { connectFeed, type FeedStatus } from './feed.ts';

/** Chart timeframe → history interval to fetch (aligned to the UTC grid) and how many bars. */
const TIMEFRAMES: Record<string, { interval: string; limit: number }> = {
  '1m': { interval: '1min', limit: 600 },
  '5m': { interval: '5min', limit: 600 },
  '15m': { interval: '15min', limit: 600 },
  '1h': { interval: '30min', limit: 1200 }, // provider 1h bars may be offset (:30); aggregate aligned 30min
  '4h': { interval: '30min', limit: 2000 },
  '1d': { interval: '1day', limit: 500 },
};
/** Absorbs network delay and second-resolution upstream timestamps before a bucket is confirmed. */
const LATE_TOLERANCE_MS = 2_000;
/** Late ticks may revise confirmed candles for this long after a bucket ends; older ones are dropped (DECISIONS.md D7). */
const REVISION_WINDOW_MS = 5 * 60_000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const state = {
  symbol: '',
  timeframe: '1m',
  dataMode: null as DataMode | null,
  historyToken: 0,
  recreated: 0,
  hover: null as CrosshairInfo | null,
  sourceLabel: '',
  lastTick: null as WireTick | null,
  feedStatus: 'connecting' as FeedStatus,
  selectMode: false,
  seriesType: 'candles' as 'candles' | 'line',
  integrity: true,
  light: false,
  gapUntil: 0,
  gapDropped: 0,
  narrow: false,
};
/** Server-aligned clock; replaced once the feed is connected. */
let serverNow = () => Date.now();

let series = new CandleSeries({ timeframe: state.timeframe, maxCandles: 5_000, lateToleranceMs: LATE_TOLERANCE_MS, revisionWindowMs: REVISION_WINDOW_MS });
let chart: Chart;
let detachChart: Array<() => void> = [];

function message(text: string, isError = false): void {
  const el = $('message');
  el.textContent = text;
  el.className = isError ? 'warn' : 'muted';
}

function rows(el: HTMLElement, entries: Array<[string, string, string?]>): void {
  el.replaceChildren(
    ...entries.flatMap(([k, v, cls]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      if (cls) dd.className = cls;
      return [dt, dd];
    }),
  );
}

// ---------------------------------------------------------------- panel

let panelQueued = false;
function updatePanel(): void {
  if (panelQueued) return;
  panelQueued = true;
  requestAnimationFrame(() => {
    panelQueued = false;
    if (chart.destroyed) return;
    const list = series.getCandles();
    const p = inferPrecision(list);
    const c: Candle | undefined = state.hover?.candle ?? series.last();
    $('candle-label').textContent = state.hover ? 'hovered' : 'latest';
    rows($('candle'), c
      ? [
          ['Time', formatFullTime(c.time, series.timeframe)],
          ['Open', formatPrice(c.open, p)],
          ['High', formatPrice(c.high, p)],
          ['Low', formatPrice(c.low, p)],
          ['Close', formatPrice(c.close, p), c.close >= c.open ? 'up' : 'down'],
          ['Volume', formatVolume(c.volume)],
          ['Ticks', String(c.tickCount)],
          ['State', c.revised ? `revised ×${c.revisions}` : c.confirmed ? 'confirmed' : 'provisional', c.confirmed && !c.revised ? undefined : 'warn'],
          ['Origin', `${c.origin}${c.backfilled ? ' · backfilled' : ''}`],
          ['Gap before', c.gapBefore ? `${c.gapBefore} bars` : '—'],
        ]
      : [['—', 'no data yet']]);

    const s = chart.getVisibleStats();
    rows($('range'), s
      ? [
          ['Bars', String(s.count)],
          ['Change', `${formatPrice(s.change, p)} (${s.changePercent === undefined ? '—' : s.changePercent.toFixed(2) + '%'})`, s.change >= 0 ? 'up' : 'down'],
          ['High', formatPrice(s.high, p)],
          ['Low', formatPrice(s.low, p)],
          ['Range', formatPrice(s.range, p)],
          ['Volume', `${formatVolume(s.volume)}${s.volume !== undefined && s.volumeCoverage < 1 ? ` (${Math.round(s.volumeCoverage * 100)}%)` : ''}`],
          ['VWAP≈', s.vwap === undefined ? '—' : formatPrice(s.vwap, p)],
          ['Incl. open', s.includesUnconfirmed ? 'yes' : 'no'],
        ]
      : [['—', 'empty']]);

    const sel = chart.getSelection()?.stats;
    const t = (ms: number) => formatFullTime(ms, series.timeframe);
    rows($('selection'), sel
      ? [
          ['Bars', String(sel.count)],
          ['Return', sel.changePercent === undefined ? '—' : `${sel.changePercent >= 0 ? '+' : ''}${sel.changePercent.toFixed(2)}%`, sel.change >= 0 ? 'up' : 'down'],
          ['High', `${formatPrice(sel.high, p)} @ ${t(sel.highTime)}`],
          ['Low', `${formatPrice(sel.low, p)} @ ${t(sel.lowTime)}`],
          ['Max DD', sel.maxDrawdown ? `${(sel.maxDrawdown.fraction * 100).toFixed(2)}%` : '—'],
          ['Volatility', sel.volatility === undefined ? '—' : `${(sel.volatility * 100).toFixed(3)}% per bar`],
          ['Gaps', sel.gaps ? `${sel.gaps} (${sel.missingBars} bars)` : '0', sel.gaps ? 'warn' : undefined],
          ['Integrity', `${sel.provisional} forming · ${sel.revised} revised · ${sel.backfilled} backfilled`],
        ]
      : [['—', 'Shift+drag (or Select range) on the chart']]);

    const k = chart.getIntegrityReport();
    rows($('counters'), [
      ['Received', String(k.received)],
      ['Accepted', String(k.accepted)],
      ['Duplicates', String(k.duplicatesDropped), k.duplicatesDropped ? 'warn' : undefined],
      ['Late', String(k.lateTicks), k.lateTicks ? 'warn' : undefined],
      ['Retention drops', String(k.retentionDrops), k.retentionDrops ? 'warn' : undefined],
      ['Invalid', String(k.invalidTicks), k.invalidTicks ? 'warn' : undefined],
      ['Revised', `${k.revised} (${k.corrections} corrections)`, k.revised ? 'warn' : undefined],
      ['Forming', String(k.provisional)],
      ['Gaps', `${k.gaps} (${k.missingBars} bars)`, k.gaps ? 'warn' : undefined],
      ['Backfills', `${k.backfills} (${k.backfilledCandles} bars)`],
      ['Evicted', String(k.evicted)],
      ['History ✗', String(k.historyRejected), k.historyRejected ? 'warn' : undefined],
      ['Candles', String(k.candles)],
      ['Balanced', k.balanced ? 'yes' : 'NO', k.balanced ? undefined : 'warn'],
    ]);
  });
}

// ---------------------------------------------------------------- chart lifecycle

function mountChart(): void {
  chart = createChart($('chart'), {
    series,
    clock: () => serverNow(),
    status: statusBadge(state.feedStatus),
    seriesType: state.seriesType,
    integrity: state.integrity,
    theme: state.light ? lightTheme : darkTheme,
    ...(state.dataMode && WATERMARK[state.dataMode] ? { watermark: WATERMARK[state.dataMode]! } : {}),
  });
  chart.setInteractionMode(state.selectMode ? 'select' : 'navigate');
  detachChart = [
    chart.on('crosshairMove', (info) => {
      state.hover = info;
      updatePanel();
    }),
    chart.on('visibleRangeChange', () => updatePanel()),
    chart.on('selectionChange', () => updatePanel()),
  ];
}

function recreateChart(): void {
  for (const off of detachChart) off();
  chart.destroy();
  mountChart();
  state.recreated++;
  $('lifecycle').textContent = `Chart destroyed and recreated ${state.recreated}× (canvas count: ${$('chart').querySelectorAll('canvas').length})`;
}

// ---------------------------------------------------------------- data

async function loadHistory(): Promise<void> {
  const token = ++state.historyToken;
  const { interval, limit } = TIMEFRAMES[state.timeframe]!;
  const url = `/api/history?symbol=${encodeURIComponent(state.symbol)}&interval=${interval}&limit=${limit}`;
  message(`Loading ${state.symbol} ${state.timeframe} history…`);
  try {
    const res = await fetch(url);
    const body = (await res.json()) as HistoryResponse | ApiError;
    if (token !== state.historyToken) return; // a newer symbol/timeframe request superseded this one
    if ('error' in body) throw new Error(body.error.message);
    const tfMs = parseTimeframe(state.timeframe);
    const bars = aggregateHistory(body.candles, tfMs);
    const r = series.mergeHistory(bars);
    message(`History: ${r.applied} bars from ${body.source === 'simulation' ? 'SIMULATION' : body.source === 'replay' ? 'REPLAY (recorded Twelve Data)' : 'Twelve Data'}${r.rejected ? `, ${r.rejected} rejected` : ''}`);
  } catch (err) {
    if (token === state.historyToken) message(`History failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function statusBadge(status: FeedStatus): StatusBadge {
  if (status === 'open') return state.dataMode === 'simulation' ? { text: 'SIMULATED FEED', tone: 'muted' } : state.dataMode === 'replay' ? { text: 'REPLAY', tone: 'muted' } : { text: 'LIVE', tone: 'ok' };
  if (status === 'closed') return { text: 'OFFLINE · reconnecting', tone: 'error' };
  return { text: 'CONNECTING', tone: 'warn' };
}

function setStatus(status: FeedStatus, detail?: string): void {
  state.feedStatus = status;
  chart.setStatus(statusBadge(status));
  const el = $('conn');
  el.className = `conn ${status === 'open' ? 'open' : status === 'closed' ? 'closed' : ''}`;
  el.querySelector('b')!.textContent = status;
  if (detail) message(detail, true);
}

/** Every non-live source is labelled on the badge AND as a chart watermark. */
const WATERMARK: Record<DataMode, string | undefined> = { simulation: 'SIMULATION', replay: 'REPLAY', live: undefined };
function setMode(mode: DataMode): void {
  state.dataMode = mode;
  const badge = $('mode');
  badge.textContent = mode === 'simulation' ? 'Simulation · synthetic data' : mode === 'replay' ? 'Replay · recorded real ticks' : 'Live · Twelve Data';
  if (state.sourceLabel) badge.title = state.sourceLabel;
  badge.className = `badge ${mode === 'simulation' ? 'sim' : mode === 'replay' ? 'replay' : 'live'}`;
  chart.setOptions({ watermark: WATERMARK[mode] });
  chart.setStatus(statusBadge(state.feedStatus));
}

function toTick(t: WireTick): Tick {
  const tick: Tick = { time: t.time, price: t.price, symbol: t.symbol };
  if (t.id !== undefined) tick.id = t.id;
  if (t.volume !== undefined) tick.volume = t.volume;
  return tick;
}

/** After a reconnect, backfill from the last known candle to now and mark that region (DECISIONS.md D8). */
async function backfillAfterReconnect(serverNow: number): Promise<void> {
  const last = series.last();
  if (!last) return void loadHistory();
  const token = state.historyToken;
  const tfMs = parseTimeframe(state.timeframe);
  const { interval, limit } = TIMEFRAMES[state.timeframe]!;
  const sourceMs = interval === '30min' ? 30 * 60_000 : tfMs;
  const needed = Math.min(limit, Math.max(2, Math.ceil((serverNow - last.time) / sourceMs) + 2));
  try {
    const res = await fetch(`/api/history?symbol=${encodeURIComponent(state.symbol)}&interval=${interval}&limit=${needed}`);
    const body = (await res.json()) as HistoryResponse | ApiError;
    if (token !== state.historyToken || 'error' in body) return;
    const r = series.mergeHistory(aggregateHistory(body.candles, tfMs), { reason: 'reconnect' });
    message(`Reconnected: backfilled ${r.applied} bars from ${formatFullTime(last.time, tfMs)}`);
  } catch (err) {
    message(`Reconnect backfill failed: ${err instanceof Error ? err.message : String(err)}`, true);
  }
}

// ---------------------------------------------------------------- edge-case controls (judges)

function logEvent(text: string, ok = true): void {
  const li = document.createElement('li');
  li.textContent = `${new Date().toISOString().slice(11, 19)} ${text}`;
  li.className = ok ? 'ok' : 'bad';
  const log = $('log');
  log.prepend(li);
  while (log.children.length > 30) log.lastElementChild!.remove();
}

function wireEdgeCases(feed: ReturnType<typeof connectFeed>): void {
  const tf = () => series.timeframe;
  $('disconnect').addEventListener('click', () => {
    if (feed.connected) {
      feed.disconnect();
      $('disconnect').textContent = 'Reconnect';
      logEvent('Disconnected (test). Ticks stop; Reconnect will backfill and mark the region.', false);
    } else {
      feed.reconnect();
      $('disconnect').textContent = 'Disconnect';
      logEvent('Reconnecting: history from the last candle is merged with reason "reconnect".');
    }
  });
  $('dup').addEventListener('click', () => {
    const last = state.lastTick;
    if (!last) return logEvent('No tick received yet.', false);
    const r = series.addTick(toTick(last));
    logEvent(`TEST duplicate of the last tick → ${r}`, r === 'duplicate');
  });
  $('ooo').addEventListener('click', () => {
    const c = series.last();
    if (!c || c.confirmed || c.firstTickTime === undefined || c.lastTickTime === undefined || c.lastTickTime <= c.firstTickTime) {
      return logEvent('Needs a forming candle with at least two ticks; try again in a moment.', false);
    }
    const t = Math.floor((c.firstTickTime + c.lastTickTime) / 2);
    const price = c.high + Math.max(c.high - c.low, c.high * 1e-4);
    const before = c.close;
    const r = series.addTick({ time: t, price, symbol: state.symbol, id: `test-ooo-${t}` });
    const after = series.last()!;
    logEvent(`TEST out-of-order tick (older than the last tick, above the high) → ${r}; high ${after.high === price ? 'extended' : 'unchanged'}, close ${after.close === before ? 'unchanged ✓' : 'CHANGED ✗'}`, r === 'accepted' && after.close === before);
  });
  $('gap').addEventListener('click', () => {
    const now = feed.serverNow();
    state.gapUntil = Math.floor(now / tf()) * tf() + 3 * tf();
    state.gapDropped = 0;
    logEvent(`TEST gap: withholding real ticks until ${new Date(state.gapUntil).toISOString().slice(11, 16)} UTC (2 empty buckets; none fabricated). Reconnect would backfill it.`);
  });
  $('revise').addEventListener('click', () => {
    const list = series.getCandles();
    // History bars are authoritative (a late tick for one is dropped, D7): target a live-built candle.
    const c = [...list].reverse().find((x) => x.confirmed && x.origin !== 'history');
    if (!c) return logEvent('Needs a confirmed candle built from live ticks: wait for the current candle to close.', false);
    const price = c.high + Math.max(c.high - c.low, c.high * 1e-4);
    const r = series.addTick({ time: c.time + Math.floor(tf() / 2), price, symbol: state.symbol, id: `test-rev-${Date.now()}` });
    const after = series.getCandles().find((x) => x.time === c.time);
    logEvent(r === 'accepted'
      ? `TEST late tick for the confirmed ${new Date(c.time).toISOString().slice(11, 16)} candle → revised ×${after?.revisions ?? '?'} (purple outline + dot)`
      : `TEST late tick → ${r}: the candle is older than the 5-minute revision window or came from history (D7)`, r === 'accepted');
  });
  $('resize').addEventListener('click', () => {
    state.narrow = !state.narrow;
    $('chart').classList.toggle('narrow', state.narrow);
    logEvent(`Resized the container (${state.narrow ? 'narrow' : 'full'}); bar width and right edge are kept.`);
  });
}

function startDiagnostics(feed: ReturnType<typeof connectFeed>): void {
  let prev = { at: performance.now(), msgs: feed.messages, ticks: series.getCounters().received, frames: 0, data: 0, overlay: 0 };
  setInterval(() => {
    if (chart.destroyed) return;
    const now = performance.now();
    const k = series.getCounters();
    const rs = chart.getRenderStats();
    if (rs.frames < prev.frames) prev = { ...prev, frames: 0, data: 0, overlay: 0 }; // chart was recreated
    const res = chart.getResourceCounts();
    const dt = (now - prev.at) / 1000;
    const report = chart.getIntegrityReport();
    rows($('diag'), [
      ['WS msgs/s', (( feed.messages - prev.msgs) / dt).toFixed(1)],
      ['Ticks/s', ((k.received - prev.ticks) / dt).toFixed(1)],
      ['Events total', String(k.received)],
      ['Drops', String(k.duplicates + k.late + k.invalid), k.duplicates + k.late + k.invalid ? 'warn' : undefined],
      ['Gap-withheld', String(state.gapDropped)],
      ['Revisions', String(report.revised)],
      ['Gaps', String(report.gaps)],
      ['Listeners', `${res.listeners} · obs ${res.observers} · timers ${res.timers} · rAF ${res.frames}`],
      ['FPS', ((rs.frames - prev.frames) / dt).toFixed(1)],
      ['Repaints/s', `data ${((rs.dataFrames - prev.data) / dt).toFixed(1)} · overlay ${((rs.overlayFrames - prev.overlay) / dt).toFixed(1)}`],
      ['Connection', feed.connected ? 'open' : 'closed', feed.connected ? undefined : 'warn'],
    ]);
    prev = { at: now, msgs: feed.messages, ticks: k.received, frames: rs.frames, data: rs.dataFrames, overlay: rs.overlayFrames };
  }, 1000);
}

// ---------------------------------------------------------------- boot

async function boot(): Promise<void> {
  const config = (await (await fetch('/api/config')).json()) as ConfigResponse;
  state.symbol = config.symbols[0] ?? 'AAPL';
  state.sourceLabel = config.sourceLabel;
  mountChart();
  setMode(config.dataMode);
  series.subscribe(() => updatePanel());

  const select = $<HTMLSelectElement>('symbol');
  for (const s of config.symbols) select.add(new Option(s, s));
  select.value = state.symbol;

  const tfBar = $('timeframes');
  for (const tf of Object.keys(TIMEFRAMES)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = tf;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(tf === state.timeframe));
    b.addEventListener('click', () => {
      if (tf === state.timeframe) return;
      state.timeframe = tf;
      for (const other of tfBar.children) other.setAttribute('aria-selected', String(other === b));
      chart.setTimeframe(tf); // keeps the visible time range; interim aggregate, then authoritative backfill
      void loadHistory();
    });
    tfBar.append(b);
  }

  const feed: ReturnType<typeof connectFeed> = connectFeed({
    onTick: (t) => {
      if (t.symbol !== state.symbol) return;
      if (feed.serverNow() < state.gapUntil) {
        state.gapDropped++; // "Inject gap": real ticks withheld, nothing fabricated
        return;
      }
      state.lastTick = t;
      series.addTick(toTick(t));
    },
    onUpstream: (status) => {
      if (status !== 'connected') chart.setStatus({ text: `UPSTREAM ${status.toUpperCase()}`, tone: 'warn' });
      else setStatus(state.feedStatus);
      logEvent(`Server ⇄ provider: ${status}`, status === 'connected');
    },
    onStatus: setStatus,
    onHello: setMode,
    onReconnect: () => void backfillAfterReconnect(feed.serverNow()),
  });
  feed.subscribe(state.symbol);
  serverNow = () => feed.serverNow();

  const toggle = (id: string, on: boolean, labels?: [string, string]) => {
    const b = $(id);
    b.setAttribute('aria-pressed', String(on));
    if (labels) b.textContent = on ? labels[0] : labels[1];
  };
  $('select-mode').addEventListener('click', () => {
    state.selectMode = !state.selectMode;
    chart.setInteractionMode(state.selectMode ? 'select' : 'navigate');
    toggle('select-mode', state.selectMode);
    $('selection-hint').textContent = state.selectMode ? 'drag' : 'shift+drag';
  });
  $('series-type').addEventListener('click', () => {
    state.seriesType = state.seriesType === 'candles' ? 'line' : 'candles';
    chart.setOptions({ seriesType: state.seriesType });
    $('series-type').textContent = state.seriesType === 'candles' ? 'Line' : 'Candles';
  });
  $('integrity').addEventListener('click', () => {
    state.integrity = !state.integrity;
    chart.setOptions({ integrity: state.integrity });
    toggle('integrity', state.integrity);
  });
  $('theme').addEventListener('click', () => {
    state.light = !state.light;
    chart.setOptions({ theme: state.light ? lightTheme : darkTheme });
    $('theme').textContent = state.light ? 'Dark theme' : 'Light theme';
  });
  for (const b of $('ranges').querySelectorAll<HTMLButtonElement>('button')) {
    b.addEventListener('click', () => {
      const last = series.last();
      if (b.dataset.range === 'all' || !last) return chart.fitContent();
      const to = last.time + series.timeframe * 3;
      chart.setVisibleRange({ from: to - Number(b.dataset.range), to });
    });
  }

  select.addEventListener('change', () => {
    feed.unsubscribe(state.symbol);
    state.symbol = select.value;
    state.lastTick = null;
    series.clear();
    feed.subscribe(state.symbol);
    void loadHistory();
  });

  $('fit').addEventListener('click', () => chart.fitContent());
  wireEdgeCases(feed);
  startDiagnostics(feed);
  $('recreate').addEventListener('click', recreateChart);
  $('selftest').addEventListener('click', () => {
    const last = state.lastTick;
    if (!last) return message('Self-test needs at least one live tick.', true);
    const before = series.getCounters();
    // Replay the exact last wire event (same identity, as after a reconnect) and one older than the revision window.
    const dup = series.addTick(toTick(last));
    const late = series.addTick({ time: feed.serverNow() - REVISION_WINDOW_MS - 2 * series.timeframe, price: last.price, id: `selftest-${Date.now()}` });
    const after = series.getCounters();
    message(`Self-test: duplicate→${dup}, stale→${late} (duplicates +${after.duplicates - before.duplicates}, late +${after.late - before.late})`);
  });

  // Confirm buckets by the server clock even when no ticks arrive (quiet markets).
  setInterval(() => series.advanceTime(feed.serverNow()), 1_000); // the series applies the tolerance
  await loadHistory();
}

boot().catch((err) => message(`Startup failed: ${err instanceof Error ? err.message : String(err)}`, true));
