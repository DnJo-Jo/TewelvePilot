/**
 * Browser facade. Thin by design: it owns the DOM (two stacked canvases, a jump-to-live button and
 * an aria-live region), translates events into the core interaction reducer's abstract inputs, and
 * schedules drawing. What to draw is decided in core/scene.ts; viewport policy in core/interaction.ts.
 *
 * Layers: the DATA canvas (grid, candles, volume, axes, integrity marks) is redrawn only when data,
 * viewport, size or options change. The OVERLAY canvas (crosshair, legend, tooltip, selection,
 * countdown, status) is redrawn on pointer moves and once a second while a candle is forming, so
 * hovering never re-visits candles. Both are flagged dirty and drawn on the next animation frame;
 * there is no continuous loop.
 *
 * Every listener, observer, timer and animation frame is registered through ONE ResourceTracker,
 * so destroy() releases them in one place and getResourceCounts() proves it (all zero).
 */
import { buildIntegrityReport, type IntegrityReport } from '../core/integrity.ts';
import {
  indexOfTime,
  initialInteraction,
  reduceInteraction,
  selectionIndices,
  viewportTimeRange,
  type InteractionContext,
  type InteractionInput,
  type InteractionState,
} from '../core/interaction.ts';
import { computeLayout } from '../core/layout.ts';
import { inferPrecision } from '../core/scale.ts';
import { buildDataScene, buildOverlayScene, rangeStatsLines, type DataScene, type OverlayScene, type SeriesType, type StatusTone } from '../core/scene.ts';
import { CandleSeries, type MergeOptions, type SeriesOptions } from '../core/series.ts';
import { computeRangeStats, type RangeStats } from '../core/stats.ts';
import { darkTheme, type Theme } from '../core/theme.ts';
import { formatAxisTime } from '../core/format.ts';
import { parseTimeframe } from '../core/timeframe.ts';
import { buildTimeScale, timeToSlot, visibleIndices, type TimeScale, type TimeScaleOptions } from '../core/timescale.ts';
import type { Candle, HistoryCandle, SeriesChange, Tick, TickResult } from '../core/types.ts';
import type { Viewport } from '../core/viewport.ts';
import type { Ctx2D } from '../render-canvas/context.ts';
import { drawDataLayer, drawOverlayLayer, frameInfo, type FrameInfo } from '../render-canvas/renderer.ts';
import { ResourceTracker, type ResourceCounts } from './tracker.ts';

/** Everything the facade needs from the browser. Injectable for tests and non-window hosts. */
export interface ChartEnvironment {
  document: Document;
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  devicePixelRatio: () => number;
  /** Optional: without it, call chart.resize() yourself when the container changes size. */
  ResizeObserver: typeof ResizeObserver | undefined;
}

export type InteractionMode = 'navigate' | 'select';
export interface StatusBadge { text: string; tone: StatusTone }

export interface ChartOptions {
  /** A series you own. Omit to let the chart create one (use setHistory/update); null = none yet. */
  series?: CandleSeries | null;
  /** Timeframe of the chart-owned series (default '1m'). */
  timeframe?: number | string;
  /** Extra options for the chart-owned series (retention, tolerance, dedupe window...). */
  seriesOptions?: Omit<SeriesOptions, 'timeframe'>;
  theme?: Partial<Theme>;
  /** Decimal places for prices, or 'auto' (inferred from data). Default 'auto'. */
  precision?: number | 'auto';
  /** Faint label across the plot, e.g. "SIMULATION". */
  watermark?: string;
  showVolume?: boolean;
  /** 'candles' (default) or 'line'. */
  seriesType?: SeriesType;
  /** Draw integrity states (forming/confirmed/revised, gaps, backfill) and explain them on hover. Default true. */
  integrity?: boolean;
  /** Connection badge, e.g. { text: 'LIVE', tone: 'ok' }; update with setStatus(). */
  status?: StatusBadge | null;
  /** Server-aligned clock for the bar-close countdown. Default Date.now. */
  clock?: () => number;
  /** Empty bars kept right of the newest candle. Default 3. */
  rightPaddingBars?: number;
  /** Slots shown by fitContent(). Default 150. */
  initialBars?: number;
  /** Fixed price-axis width in CSS px (default 68), so labels never shift the plot. */
  priceAxisWidth?: number;
  /** Gap handling for time-slot positioning (DECISIONS.md D10). */
  timeScale?: TimeScaleOptions;
  environment?: Partial<ChartEnvironment>;
}

export type UpdatableOptions = Pick<ChartOptions, 'theme' | 'precision' | 'watermark' | 'showVolume' | 'timeScale' | 'seriesType' | 'integrity'>;

export interface CrosshairInfo {
  index: number;
  candle: Candle;
  /** CSS px relative to the canvas. */
  x: number;
  y: number;
}

export interface Selection {
  /** Inclusive candle open times. */
  fromTime: number;
  toTime: number;
  stats: RangeStats | null;
}

/** A time span in UTC epoch ms. */
export interface TimeRange { from: number; to: number }

export interface ChartEvents {
  crosshairMove: CrosshairInfo | null;
  visibleRangeChange: TimeRange | null;
  selectionChange: Selection | null;
  timeframeChange: { timeframe: number };
  /** true when the newest candle is in view and the chart follows it. */
  liveChange: boolean;
}
export type ChartEventName = keyof ChartEvents;

export interface Chart {
  /** Wrapper element holding both canvases (appended to the container). */
  readonly element: HTMLElement;
  /** Data layer (candles, grid, axes). */
  readonly canvas: HTMLCanvasElement;
  /** Overlay layer (crosshair, legend, selection); receives input events. */
  readonly overlayCanvas: HTMLCanvasElement;
  readonly destroyed: boolean;

  // ---- data (spec API)
  /** Load or correct history. With a different timeframe, switches to it first (visible time range kept). */
  setHistory(candles: readonly HistoryCandle[], timeframe?: number | string, options?: MergeOptions): { applied: number; rejected: number };
  /** Apply one live tick (see docs/UPDATE_RULES.md). */
  update(tick: Tick): TickResult;
  /** Raise the confirmation watermark with a server-aligned clock (see D6). */
  advanceTime(now: number): void;
  /** Switch timeframe, keeping the visible time range; resamples what it can and emits 'timeframeChange'. */
  setTimeframe(timeframe: number | string): void;
  getTimeframe(): number;
  setSeries(series: CandleSeries | null): void;
  getSeries(): CandleSeries | null;

  // ---- view
  resize(): void;
  getVisibleRange(): TimeRange | null;
  setVisibleRange(range: TimeRange): void;
  getViewport(): Viewport;
  setViewport(viewport: Viewport): void;
  fitContent(): void;
  /** Scroll so the newest candle is in view and keep following it. */
  jumpToLive(): void;
  setOptions(options: UpdatableOptions): void;
  setStatus(status: StatusBadge | null): void;
  /** 'select': plain drag selects a range (shift+drag always does; long-press+drag on touch). */
  setInteractionMode(mode: InteractionMode): void;

  // ---- analytics and integrity
  getIntegrityReport(): IntegrityReport;
  /** Range analytics for candles whose open time is within [from, to] (D11). */
  getRangeStats(range: TimeRange): RangeStats | null;
  getVisibleStats(): RangeStats | null;
  setSelection(range: { fromTime: number; toTime: number } | null): void;
  getSelection(): Selection | null;

  // ---- events
  on<E extends ChartEventName>(event: E, fn: (payload: ChartEvents[E]) => void): () => void;
  off<E extends ChartEventName>(event: E, fn: (payload: ChartEvents[E]) => void): void;
  onCrosshairMove(listener: (info: CrosshairInfo | null) => void): () => void;
  onViewportChange(listener: (viewport: Viewport) => void): () => void;
  onSelectionChange(listener: (selection: Selection | null) => void): () => void;

  // ---- lifecycle
  /** Schedule a full redraw on the next animation frame (coalesced). */
  redraw(): void;
  /** Draw synchronously and return frame info. Mainly for tests. */
  renderNow(): FrameInfo | null;
  /** Frames drawn so far: total animation frames, and how many repainted each layer (for an fps meter). */
  getRenderStats(): RenderStats;
  /** Live resource counts. After destroy() every count is 0. Like `destroyed`, callable after destroy. */
  getResourceCounts(): ResourceCounts;
  /**
   * Idempotent and never throws: removes the canvases, button and live region, every listener,
   * observer, frame and timer, and unsubscribes from the series. Every other method then throws
   * ChartDestroyedError (except `destroyed` and getResourceCounts()).
   */
  destroy(): void;
}

export interface RenderStats { frames: number; dataFrames: number; overlayFrames: number }

export class ChartDestroyedError extends Error {
  constructor(method?: string) {
    super(`This TwelvePilot chart has been destroyed${method ? `: ${method}() cannot be called after destroy()` : ''}`);
    this.name = 'ChartDestroyedError';
  }
}

/**
 * Callback for observers the host may retain even after disconnect(): it captures only a
 * small holder (cleared on destroy), never the chart's closure scope.
 */
function detachedCallback(holder: { fn: (() => void) | null }): () => void {
  return () => holder.fn?.();
}

function resolveEnvironment(container: HTMLElement, partial: Partial<ChartEnvironment> = {}): ChartEnvironment {
  // Globals are read lazily, at createChart() time. The container's own document and window are
  // preferred, so a chart created by a parent page inside an iframe uses the iframe's window.
  const ownerDoc = (container as { ownerDocument?: Document | null }).ownerDocument ?? undefined;
  const g = (ownerDoc?.defaultView ?? globalThis) as unknown as Partial<Window & typeof globalThis>;
  const env: ChartEnvironment = {
    document: partial.document ?? ownerDoc ?? (g.document as Document),
    requestAnimationFrame: partial.requestAnimationFrame ?? ((cb) => g.requestAnimationFrame!(cb)),
    cancelAnimationFrame: partial.cancelAnimationFrame ?? ((id) => g.cancelAnimationFrame!(id)),
    setTimeout: partial.setTimeout ?? ((cb, ms) => g.setTimeout!(cb, ms)),
    clearTimeout: partial.clearTimeout ?? ((h) => g.clearTimeout!(h as number)),
    devicePixelRatio: partial.devicePixelRatio ?? (() => g.devicePixelRatio ?? 1),
    ResizeObserver: 'ResizeObserver' in partial ? partial.ResizeObserver : g.ResizeObserver,
  };
  if (!env.document) throw new Error('createChart() needs a DOM: pass options.environment.document outside a browser');
  return env;
}

const KEY_PAN_FRACTION = 0.1;
const KEY_ZOOM = 1.25;
const LONG_PRESS_MS = 450;
const TOUCH_SLOP_PX = 8;

export function createChart(container: HTMLElement, options: ChartOptions = {}): Chart {
  const env = resolveEnvironment(container, options.environment);
  const tracker = new ResourceTracker(env);
  const rightPad = options.rightPaddingBars ?? 3;
  const initialBars = options.initialBars ?? 150;
  const priceAxisWidth = options.priceAxisWidth;
  const clock = options.clock ?? (() => Date.now());

  let theme: Theme = { ...darkTheme, ...options.theme };
  let precisionOption: number | 'auto' = options.precision ?? 'auto';
  let watermark = options.watermark;
  let showVolume = options.showVolume ?? true;
  let seriesType: SeriesType = options.seriesType ?? 'candles';
  let integrity = options.integrity ?? true;
  let status: StatusBadge | null = options.status ?? null;
  let mode: InteractionMode = 'navigate';
  let timeScaleOptions: TimeScaleOptions = { ...options.timeScale };
  let scaleCache: { series: CandleSeries | null; version: number; options: TimeScaleOptions; scale: TimeScale } | null = null;

  let series: CandleSeries | null = null;
  let ownsSeries = false;
  let unsubscribeSeries: (() => void) | null = null;
  let ui: InteractionState = initialInteraction();

  let cssWidth = 0;
  let cssHeight = 0;
  let frameId: number | null = null;
  let countdownTimer: number | null = null;
  let dataDirty = true;
  let overlayDirty = true;
  let selectionStale = false;
  let lastData: DataScene | null = null;
  let lastOverlay: OverlayScene | null = null;
  let lastHover: number | null | undefined;
  let lastLive = true;
  let destroyed = false;
  let finalCounts: ResourceCounts | null = null;
  const renderStats: RenderStats = { frames: 0, dataFrames: 0, overlayFrames: 0 };

  // Pointer state: every active pointer, the current one-finger/mouse gesture, a two-finger pinch.
  const pointers = new Map<number, { x: number; y: number; type: string }>();
  let gesture: {
    kind: 'pan' | 'select' | 'press';
    pointerId: number;
    type: string;
    lastX: number;
    startX: number;
    startY: number;
    moved: boolean;
    pressTimer: number | null;
  } | null = null;
  let pinch: { dist: number; mid: number } | null = null;

  const listeners: { [E in ChartEventName]: Set<(payload: ChartEvents[E]) => void> } = {
    crosshairMove: new Set(), visibleRangeChange: new Set(), selectionChange: new Set(), timeframeChange: new Set(), liveChange: new Set(),
  };
  const viewportListeners = new Set<(vp: Viewport) => void>();
  const emit = <E extends ChartEventName>(event: E, payload: ChartEvents[E]) => {
    for (const fn of listeners[event]) fn(payload);
  };

  // ---- DOM
  const doc = env.document;
  const root = doc.createElement('div');
  Object.assign(root.style, { position: 'relative', width: '100%', height: '100%', overflow: 'hidden' });
  const makeCanvas = () => {
    const c = doc.createElement('canvas');
    Object.assign(c.style, { position: 'absolute', left: '0', top: '0', display: 'block', width: '100%', height: '100%' });
    const ctx = c.getContext('2d') as unknown as Ctx2D | null;
    if (!ctx) throw new Error('Canvas 2D context is not available');
    return { c, ctx };
  };
  const { c: dataCanvas, ctx: dataCtx } = makeCanvas();
  const { c: overlayCanvas, ctx: overlayCtx } = makeCanvas();
  overlayCanvas.style.touchAction = 'none';
  overlayCanvas.style.cursor = 'crosshair';
  overlayCanvas.style.outline = 'none';
  overlayCanvas.tabIndex = 0; // focusable for keyboard navigation
  overlayCanvas.setAttribute?.('role', 'img');
  overlayCanvas.setAttribute?.('aria-label', 'Price chart. Arrow keys pan, plus and minus zoom, Home and End go to the start and to live, S toggles range selection, Escape clears it.');

  const liveButton = doc.createElement('button');
  liveButton.textContent = 'Live ⇥';
  liveButton.setAttribute?.('aria-label', 'Jump to live');
  liveButton.setAttribute?.('type', 'button');
  Object.assign(liveButton.style, {
    position: 'absolute', right: `${(priceAxisWidth ?? 68) + 8}px`, bottom: '32px', display: 'none', padding: '3px 8px',
    font: '12px system-ui, sans-serif', borderRadius: '4px', border: '0', cursor: 'pointer', background: theme.labelBackground, color: theme.text,
  });

  const live = doc.createElement('div');
  live.setAttribute?.('aria-live', 'polite');
  live.setAttribute?.('role', 'status');
  Object.assign(live.style, { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' });

  root.appendChild(dataCanvas);
  root.appendChild(overlayCanvas);
  root.appendChild(liveButton);
  root.appendChild(live);
  container.appendChild(root);

  const assertAlive = (method: string) => {
    if (destroyed) throw new ChartDestroyedError(method);
  };

  const candles = (): readonly Candle[] => series?.getCandles() ?? [];
  const timeframe = () => series?.timeframe ?? (options.timeframe === undefined ? 60_000 : typeof options.timeframe === 'string' ? parseTimeframe(options.timeframe) : options.timeframe);

  /** Slot positions, rebuilt only when the series structure (not a price) changes. */
  const getScale = (): TimeScale => {
    const version = series?.version ?? -1;
    if (!scaleCache || scaleCache.series !== series || scaleCache.version !== version || scaleCache.options !== timeScaleOptions) {
      scaleCache = { series, version, options: timeScaleOptions, scale: buildTimeScale(candles(), timeframe(), timeScaleOptions) };
    }
    return scaleCache.scale;
  };

  const plotRect = () => computeLayout(cssWidth, cssHeight, { priceAxisWidth }).plot;
  const plotWidth = () => plotRect().width;

  const context = (): InteractionContext => ({ candles: candles(), scale: getScale(), plot: plotRect(), rightPad, initialBars });

  const currentSelection = (): Selection | null => {
    const sel = ui.selection;
    if (!sel) return null;
    const idx = selectionIndices(ui, candles());
    return { fromTime: sel.fromTime, toTime: sel.toTime, stats: idx ? computeRangeStats(candles(), idx.first, idx.last) : null };
  };

  const shortTime = (t: number) => formatAxisTime(t, timeframe());
  const announce = (text: string) => {
    live.textContent = text;
  };
  const summary = (): string => {
    const r = viewportTimeRange(ui.viewport, getScale());
    const stats = (() => {
      const v = visibleIndices(getScale(), ui.viewport);
      return v ? computeRangeStats(candles(), v.first, v.last) : null;
    })();
    if (!r || !stats) return 'No data.';
    const ret = stats.changePercent === undefined ? '' : `, return ${stats.changePercent >= 0 ? '+' : ''}${stats.changePercent.toFixed(2)}%`;
    return `Showing ${shortTime(stats.firstTime)} to ${shortTime(stats.lastTime)}, ${stats.count} bars${ret}. ${ui.following ? 'Following live.' : 'Not live.'}`;
  };

  /** Run one input through the reducer and derive what became dirty / which events fire. */
  const dispatch = (input: InteractionInput, scheduleFrame = true) => {
    const prev = ui;
    ui = reduceInteraction(prev, input, context());
    if (ui === prev) return;
    const vpChanged = ui.viewport.from !== prev.viewport.from || ui.viewport.to !== prev.viewport.to;
    if (vpChanged) {
      dataDirty = true;
      for (const fn of viewportListeners) fn(ui.viewport);
      emit('visibleRangeChange', viewportTimeRange(ui.viewport, getScale()));
    }
    if (vpChanged || ui.pointer !== prev.pointer || ui.selection !== prev.selection) overlayDirty = true;
    if (ui.selection !== prev.selection) emit('selectionChange', currentSelection());
    if (ui.following !== lastLive) {
      lastLive = ui.following;
      liveButton.style.display = ui.following ? 'none' : 'block';
      emit('liveChange', ui.following);
    }
    if (scheduleFrame) schedule();
  };

  const markData = () => {
    dataDirty = true;
    overlayDirty = true;
    schedule();
  };

  const onSeriesChange = (change: SeriesChange) => {
    if (change.kind === 'reset') {
      // Keep the time span on screen across a timeframe switch (the last frame still holds the old scale).
      const g = lastData?.geometry;
      const range = g ? viewportTimeRange(g.viewport, g.timeScale) : null;
      dispatch({ type: 'dataReset' }, false);
      if (change.reason === 'timeframe' && range) dispatch({ type: 'keepTimeRange', fromTime: range.from, toTime: range.to, live: ui.following }, false);
    }
    if (ui.selection) selectionStale = true;
    markData();
  };

  /** 1 Hz overlay refresh while the newest candle is forming (countdown); stops otherwise. */
  const scheduleCountdown = () => {
    if (destroyed || countdownTimer !== null) return;
    const newest = candles()[candles().length - 1];
    if (!newest || newest.confirmed) return;
    const now = clock();
    countdownTimer = tracker.timeout(() => {
      countdownTimer = null;
      overlayDirty = true;
      schedule();
    }, 1000 - (((now % 1000) + 1000) % 1000) + 5);
  };

  const render = (): FrameInfo | null => {
    frameId = null;
    if (destroyed || cssWidth <= 0 || cssHeight <= 0) return null;
    dispatch({ type: 'sync' }, false);
    const list = candles();
    renderStats.frames++;
    if (dataDirty || !lastData) {
      renderStats.dataFrames++;
      lastData = buildDataScene({
        width: cssWidth,
        height: cssHeight,
        pixelRatio: env.devicePixelRatio(),
        candles: list,
        timeframeMs: timeframe(),
        viewport: ui.viewport,
        timeScale: getScale(),
        theme,
        precision: precisionOption === 'auto' ? inferPrecision(list) : precisionOption,
        watermark,
        showVolume,
        priceAxisWidth,
        seriesType,
        integrity,
      });
      drawDataLayer(dataCtx, lastData, theme.font);
      dataDirty = false;
      overlayDirty = true;
    }
    if (overlayDirty || !lastOverlay) {
      renderStats.overlayFrames++;
      lastOverlay = buildOverlayScene(lastData.geometry, list, theme, {
        pointer: ui.pointer, selection: selectionIndices(ui, list), now: clock(), status, explain: integrity,
      });
      drawOverlayLayer(overlayCtx, lastData, lastOverlay, theme.font);
      overlayDirty = false;
      const hover = lastOverlay.hoverIndex;
      if (hover !== lastHover || ui.pointer) {
        lastHover = hover;
        const candle = hover === null ? undefined : list[hover];
        emit('crosshairMove', ui.pointer && candle && hover !== null ? { index: hover, candle, x: ui.pointer.x, y: ui.pointer.y } : null);
      }
      scheduleCountdown();
    }
    if (selectionStale) {
      // Range analytics update live as data arrives.
      selectionStale = false;
      emit('selectionChange', currentSelection());
    }
    return frameInfo(lastData, lastOverlay);
  };

  const schedule = () => {
    if (destroyed || frameId !== null) return;
    frameId = tracker.frame(() => {
      render();
    });
  };

  const resize = () => {
    const rect = container.getBoundingClientRect();
    const dpr = env.devicePixelRatio();
    const fromWidth = plotWidth();
    cssWidth = Math.max(0, rect.width);
    cssHeight = Math.max(0, rect.height);
    for (const c of [dataCanvas, overlayCanvas]) {
      c.width = Math.round(cssWidth * dpr);
      c.height = Math.round(cssHeight * dpr);
    }
    dispatch({ type: 'resize', fromWidth, toWidth: plotWidth() }, false);
    markData();
  };

  const localPoint = (e: { clientX: number; clientY: number }) => {
    const rect = overlayCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  // ---- input → abstract reducer inputs
  const on = (target: EventTarget, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions) =>
    tracker.listen(target, type, fn as unknown as EventListener, opts);

  const cancelPress = () => {
    if (gesture?.pressTimer != null) tracker.clearTimeout(gesture.pressTimer);
    if (gesture) gesture.pressTimer = null;
  };

  const pinchState = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), mid: (a!.x + b!.x) / 2 };
  };

  on(overlayCanvas, 'pointerdown', (e: PointerEvent) => {
    if (e.button !== undefined && e.button !== 0) return;
    const p = localPoint(e);
    const type = e.pointerType || 'mouse';
    pointers.set(e.pointerId, { ...p, type });
    try {
      overlayCanvas.setPointerCapture?.(e.pointerId);
    } catch {
      // NotFoundError for a pointer that is no longer active (synthetic or already cancelled):
      // capture is an optimisation, the gesture still works without it.
    }
    (overlayCanvas as { focus?: (o?: { preventScroll?: boolean }) => void }).focus?.({ preventScroll: true });
    if (pointers.size === 2) {
      // Second finger: pinch replaces whatever the first finger was doing.
      cancelPress();
      gesture = null;
      pinch = pinchState();
      return;
    }
    if (pointers.size > 2) return;
    const selecting = e.shiftKey || mode === 'select';
    gesture = { kind: selecting ? 'select' : 'pan', pointerId: e.pointerId, type, lastX: e.clientX, startX: p.x, startY: p.y, moved: false, pressTimer: null };
    if (type === 'touch' && !selecting) {
      // Long-press: crosshair at the finger; dragging after it selects a range.
      gesture.pressTimer = tracker.timeout(() => {
        if (!gesture || gesture.moved) return;
        gesture.pressTimer = null;
        gesture.kind = 'press';
        dispatch({ type: 'pointerAt', x: gesture.startX, y: gesture.startY });
      }, LONG_PRESS_MS);
    }
    if (gesture.kind === 'pan') overlayCanvas.style.cursor = 'grabbing';
    else dispatch({ type: 'selectRange', fromX: p.x, toX: p.x });
  });

  on(overlayCanvas, 'pointermove', (e: PointerEvent) => {
    const p = localPoint(e);
    const type = e.pointerType || 'mouse';
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { ...p, type });
    if (pinch && pointers.size === 2) {
      const next = pinchState();
      if (next.dist > 0 && pinch.dist > 0) dispatch({ type: 'zoomAt', factor: pinch.dist / next.dist, x: next.mid });
      dispatch({ type: 'panBy', dx: next.mid - pinch.mid });
      pinch = next;
      return;
    }
    if (type !== 'touch' || gesture?.kind === 'press' || gesture?.kind === 'select') dispatch({ type: 'pointerAt', x: p.x, y: p.y });
    if (!gesture || gesture.pointerId !== e.pointerId) return;
    if (!gesture.moved && Math.hypot(p.x - gesture.startX, p.y - gesture.startY) > TOUCH_SLOP_PX) {
      gesture.moved = true;
      cancelPress();
      if (gesture.kind === 'press') gesture.kind = 'select';
    }
    if (gesture.kind === 'pan') {
      dispatch({ type: 'panBy', dx: e.clientX - gesture.lastX });
      gesture.lastX = e.clientX;
    } else if (gesture.kind === 'select' && (gesture.moved || gesture.type !== 'touch')) {
      dispatch({ type: 'selectRange', fromX: gesture.startX, toX: p.x });
    }
  });

  const endPointer = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    try {
      if (overlayCanvas.hasPointerCapture?.(e.pointerId)) overlayCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // Same as above: releasing an inactive pointer must not break cleanup.
    }
    if (pinch && pointers.size < 2) pinch = null;
    if (gesture && gesture.pointerId === e.pointerId) {
      cancelPress();
      // A touch crosshair disappears with the finger; a mouse crosshair stays until leave.
      if (gesture.type === 'touch' || e.type === 'pointercancel') dispatch({ type: 'pointerLeave' });
      gesture = null;
      overlayCanvas.style.cursor = 'crosshair';
    }
  };
  on(overlayCanvas, 'pointerup', endPointer);
  on(overlayCanvas, 'pointercancel', endPointer);
  on(overlayCanvas, 'pointerleave', (e: PointerEvent) => {
    if (!gesture && (e.pointerType || 'mouse') !== 'touch') dispatch({ type: 'pointerLeave' });
  });

  on(
    overlayCanvas,
    'wheel',
    (e: WheelEvent) => {
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) dispatch({ type: 'panBy', dx: -e.deltaX });
      else dispatch({ type: 'zoomAt', factor: Math.exp(e.deltaY * 0.0015), x: localPoint(e).x });
    },
    { passive: false },
  );

  on(overlayCanvas, 'dblclick', () => {
    dispatch({ type: 'fit' }, false);
    markData();
  });

  on(overlayCanvas, 'keydown', (e: KeyboardEvent) => {
    const width = ui.viewport.to - ui.viewport.from;
    const step = Math.max(1, Math.round(width * KEY_PAN_FRACTION));
    const centre = plotWidth() / 2;
    let input: InteractionInput | null = null;
    switch (e.key) {
      case 'ArrowLeft': input = { type: 'panBars', bars: -step }; break;
      case 'ArrowRight': input = { type: 'panBars', bars: step }; break;
      case '+': case '=': input = { type: 'zoomAt', factor: 1 / KEY_ZOOM, x: centre }; break;
      case '-': case '_': input = { type: 'zoomAt', factor: KEY_ZOOM, x: centre }; break;
      case 'End': input = { type: 'jumpToLive' }; break;
      case 'Home': input = { type: 'setViewport', viewport: { from: -0.5, to: -0.5 + width } }; break;
      case 'Escape': input = { type: 'clearSelection' }; break;
      case 's': case 'S':
        mode = mode === 'select' ? 'navigate' : 'select';
        e.preventDefault();
        announce(mode === 'select' ? 'Range selection on: drag to select.' : 'Range selection off.');
        return;
    }
    if (!input) return;
    e.preventDefault();
    dispatch(input);
    announce(summary());
  });

  on(liveButton, 'click', () => {
    dispatch({ type: 'jumpToLive' });
    announce(summary());
  });

  const resizeHolder: { fn: (() => void) | null } = { fn: resize };
  if (env.ResizeObserver) tracker.observe(new env.ResizeObserver(detachedCallback(resizeHolder))).observe(container);

  const setSeriesInternal = (next: CandleSeries | null, owned: boolean) => {
    unsubscribeSeries?.();
    unsubscribeSeries = null;
    series = next;
    ownsSeries = owned;
    if (series) unsubscribeSeries = series.subscribe(onSeriesChange);
    ui = { ...ui, selection: null };
    dispatch({ type: 'dataReset' }, false);
    markData();
  };

  const ensureSeries = (): CandleSeries => {
    if (!series) setSeriesInternal(new CandleSeries({ ...options.seriesOptions, timeframe: timeframe() }), true);
    return series!;
  };

  const switchTimeframe = (tf: number | string) => {
    const ms = typeof tf === 'string' ? parseTimeframe(tf) : tf;
    const s = ensureSeries();
    if (s.timeframe === ms) return;
    s.setTimeframe(ms, { resample: true });
    emit('timeframeChange', { timeframe: ms });
  };

  if (options.series === undefined) ensureSeries();
  else setSeriesInternal(options.series, false);
  resize();

  const chart: Chart = {
    element: root,
    canvas: dataCanvas,
    overlayCanvas,
    get destroyed() {
      return destroyed;
    },
    setHistory(bars, tf, opts) {
      assertAlive('setHistory');
      if (tf !== undefined) switchTimeframe(tf);
      return ensureSeries().mergeHistory(bars, opts);
    },
    update(tick) {
      assertAlive('update');
      return ensureSeries().addTick(tick);
    },
    advanceTime(now) {
      assertAlive('advanceTime');
      ensureSeries().advanceTime(now);
    },
    setTimeframe(tf) {
      assertAlive('setTimeframe');
      switchTimeframe(tf);
    },
    getTimeframe() {
      assertAlive('getTimeframe');
      return timeframe();
    },
    setSeries(next) {
      assertAlive('setSeries');
      setSeriesInternal(next, false);
    },
    getSeries() {
      assertAlive('getSeries');
      return series;
    },
    resize() {
      assertAlive('resize');
      resize();
    },
    getVisibleRange() {
      assertAlive('getVisibleRange');
      return viewportTimeRange(ui.viewport, getScale());
    },
    setVisibleRange(range) {
      assertAlive('setVisibleRange');
      const scale = getScale();
      if (!scale.times.length || !(range.to > range.from)) return;
      dispatch({ type: 'setViewport', viewport: { from: timeToSlot(scale, range.from), to: timeToSlot(scale, range.to) } });
    },
    getViewport() {
      assertAlive('getViewport');
      return { ...ui.viewport };
    },
    setViewport(vp) {
      assertAlive('setViewport');
      dispatch({ type: 'setViewport', viewport: vp });
    },
    fitContent() {
      assertAlive('fitContent');
      dispatch({ type: 'fit' }, false);
      markData();
    },
    jumpToLive() {
      assertAlive('jumpToLive');
      dispatch({ type: 'jumpToLive' });
    },
    setOptions(next) {
      assertAlive('setOptions');
      if (next.theme) theme = { ...theme, ...next.theme };
      if (next.precision !== undefined) precisionOption = next.precision;
      if ('watermark' in next) watermark = next.watermark;
      if (next.showVolume !== undefined) showVolume = next.showVolume;
      if (next.seriesType !== undefined) seriesType = next.seriesType;
      if (next.integrity !== undefined) integrity = next.integrity;
      if (next.timeScale) timeScaleOptions = { ...timeScaleOptions, ...next.timeScale };
      markData();
    },
    setStatus(next) {
      assertAlive('setStatus');
      status = next;
      overlayDirty = true;
      schedule();
    },
    setInteractionMode(next) {
      assertAlive('setInteractionMode');
      mode = next;
    },
    getIntegrityReport() {
      assertAlive('getIntegrityReport');
      const s = ensureSeries();
      return buildIntegrityReport(s.getCounters(), s.getCandles(), s.getBackfills());
    },
    getRangeStats(range) {
      assertAlive('getRangeStats');
      const list = candles();
      const first = indexOfTime(list, Math.min(range.from, range.to));
      const last = indexOfTime(list, Math.max(range.from, range.to) + 1) - 1;
      return last >= first ? computeRangeStats(list, first, last) : null;
    },
    getVisibleStats() {
      assertAlive('getVisibleStats');
      const range = visibleIndices(getScale(), ui.viewport);
      return range ? computeRangeStats(candles(), range.first, range.last) : null;
    },
    setSelection(range) {
      assertAlive('setSelection');
      dispatch(range ? { type: 'selectTimes', fromTime: range.fromTime, toTime: range.toTime } : { type: 'clearSelection' });
      const sel = currentSelection();
      if (sel?.stats) announce(`Selected: ${rangeStatsLines(sel.stats, precisionOption === 'auto' ? inferPrecision(candles()) : precisionOption, shortTime).join('. ')}`);
    },
    getSelection() {
      assertAlive('getSelection');
      return currentSelection();
    },
    on(event, fn) {
      assertAlive('on');
      listeners[event].add(fn);
      return () => {
        listeners[event].delete(fn);
      };
    },
    off(event, fn) {
      assertAlive('off');
      listeners[event].delete(fn);
    },
    onCrosshairMove(fn) {
      assertAlive('onCrosshairMove');
      return chart.on('crosshairMove', fn);
    },
    onViewportChange(fn) {
      assertAlive('onViewportChange');
      viewportListeners.add(fn);
      return () => viewportListeners.delete(fn);
    },
    onSelectionChange(fn) {
      assertAlive('onSelectionChange');
      return chart.on('selectionChange', fn);
    },
    redraw() {
      assertAlive('redraw');
      markData();
    },
    renderNow() {
      assertAlive('renderNow');
      if (frameId !== null) tracker.cancelFrame(frameId);
      frameId = null;
      dataDirty = true;
      overlayDirty = true;
      return render();
    },
    getRenderStats() {
      assertAlive('getRenderStats');
      return { ...renderStats };
    },
    getResourceCounts() {
      return finalCounts ?? tracker.counts();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        frameId = null;
        countdownTimer = null;
        finalCounts = tracker.dispose();
        resizeHolder.fn = null;
        unsubscribeSeries?.();
        unsubscribeSeries = null;
        if (ownsSeries) series?.clear();
        series = null;
        scaleCache = null;
        lastData = null;
        lastOverlay = null;
        for (const set of Object.values(listeners)) set.clear();
        viewportListeners.clear();
        pointers.clear();
        gesture = null;
        pinch = null;
      } catch (err) {
        // destroy() never throws. A misbehaving host object (e.g. a throwing removeEventListener)
        // is reported without interrupting cleanup.
        (globalThis as { reportError?: (e: unknown) => void }).reportError?.(err);
      }
      if (root.parentNode === container) container.removeChild(root);
    },
  };
  return chart;
}
