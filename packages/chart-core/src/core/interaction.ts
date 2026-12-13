/**
 * Interaction reducer: (state, abstract input, context) → new state. Pure, no DOM, no clock.
 *
 * The DOM facade (dom/chart.ts) translates pointer/wheel/keyboard/touch events into these
 * abstract inputs; any other host (tests, Flutter gestures, a replay tool) can drive it the same way.
 *
 * Inputs (all coordinates in CSS px relative to the chart surface; see core/scene.ts):
 *   panBy(dx)            drag by dx px; dx > 0 moves content right (reveals earlier candles)
 *   panBars(bars)        shift by whole slots (keyboard); bars > 0 moves towards newer data
 *   zoomAt(factor, x)    factor > 1 zooms out, keeping the slot under x fixed on screen
 *   pointerAt(x, y)      crosshair position; pointerLeave clears it
 *   selectRange(x0, x1)  select the candles between two x positions (range analytics);
 *                        stored by candle TIME so it survives inserts, evictions and backfills
 *   keepTimeRange(from, to, live)  next data load shows the same TIME span (timeframe switch)
 *   resize(fromWidth, toWidth)  plot width changed: keep the bar width and the right edge
 *   clearSelection, fit, jumpToLive, setViewport, dataReset
 *   sync                 reconcile with the series after data changed (follow / anchor / auto-fit)
 *
 * Viewport policy (unchanged from earlier versions, now testable on its own):
 *   - autoFit: until the user pans/zooms, every length change refits the latest bars.
 *   - following: when the newest candle is in view, new candles scroll the view.
 *   - anchor: otherwise the left-edge candle's time + offset is kept, so evictions and
 *     inserts do not move what the user is looking at.
 *   - bar width: once the user zooms (or the chart is resized), the number of visible slots per
 *     pixel is kept across resizes, data reloads and timeframe switches (`preferredSlots`), so
 *     candles never jump in width. fit() forgets it and fits the content again.
 */
import { barSpacing, type Rect } from './layout.ts';
import { indexAtOrAfter, slotToTime, timeToSlot, type TimeScale } from './timescale.ts';
import { clampViewport, fitViewport, isAtRightEdge, panViewport, viewportWidth, zoomViewport, type Viewport } from './viewport.ts';

export interface InteractionState {
  readonly viewport: Viewport;
  readonly following: boolean;
  readonly autoFit: boolean;
  /** A fit is owed on the next sync (series reset, fit()). */
  readonly needsFit: boolean;
  /** Time of the left-edge candle + fractional slot offset. */
  readonly anchor: { readonly time: number; readonly offset: number } | null;
  /** Series length seen by the last sync. */
  readonly lastLength: number;
  /** Viewport width (slots) chosen by the user / kept across resize; null = fit to content. */
  readonly preferredSlots: number | null;
  /** Time span to restore once data exists (set before a timeframe switch). */
  readonly pendingRange: { readonly fromTime: number; readonly toTime: number; readonly live: boolean } | null;
  readonly pointer: { readonly x: number; readonly y: number } | null;
  /** Selected range as inclusive candle open times. */
  readonly selection: { readonly fromTime: number; readonly toTime: number } | null;
}

export interface InteractionContext {
  /** Candle open times, ascending (only `.time` is read). */
  candles: ArrayLike<{ readonly time: number }>;
  scale: TimeScale;
  /** Plot rectangle in CSS px (layout.plot). */
  plot: Rect;
  rightPad: number;
  initialBars: number;
}

export type InteractionInput =
  | { type: 'panBy'; dx: number }
  | { type: 'panBars'; bars: number }
  | { type: 'zoomAt'; factor: number; x: number }
  | { type: 'pointerAt'; x: number; y: number }
  | { type: 'pointerLeave' }
  | { type: 'selectRange'; fromX: number; toX: number }
  | { type: 'selectTimes'; fromTime: number; toTime: number }
  | { type: 'clearSelection' }
  | { type: 'setViewport'; viewport: Viewport }
  | { type: 'resize'; fromWidth: number; toWidth: number }
  | { type: 'keepTimeRange'; fromTime: number; toTime: number; live: boolean }
  | { type: 'fit' }
  | { type: 'jumpToLive' }
  | { type: 'dataReset' }
  | { type: 'sync' };

export function initialInteraction(): InteractionState {
  return { viewport: { from: -0.5, to: 10 }, following: true, autoFit: true, needsFit: true, anchor: null, lastLength: 0, preferredSlots: null, pendingRange: null, pointer: null, selection: null };
}

/** First index whose time is >= t (binary search). */
export function indexOfTime(candles: ArrayLike<{ readonly time: number }>, t: number): number {
  let lo = 0;
  let hi = candles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candles[mid]!.time < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Selected candle indices (inclusive) for the stored time range, or null if it covers none. */
export function selectionIndices(state: InteractionState, candles: ArrayLike<{ readonly time: number }>): { first: number; last: number } | null {
  const sel = state.selection;
  if (!sel) return null;
  const first = indexOfTime(candles, sel.fromTime);
  const last = indexOfTime(candles, sel.toTime + 1) - 1;
  return last >= first ? { first, last } : null;
}

function clampTo(vp: Viewport, ctx: InteractionContext): Viewport {
  const extent = ctx.scale.extent;
  return clampViewport(vp, extent, { minBars: 5, maxBars: Math.max(50, extent * 2 + ctx.rightPad) });
}

function anchorFor(vp: Viewport, ctx: InteractionContext): InteractionState['anchor'] {
  const n = ctx.candles.length;
  if (!n) return null;
  const idx = Math.min(Math.max(indexAtOrAfter(ctx.scale, vp.from - 0.5), 0), n - 1);
  return { time: ctx.candles[idx]!.time, offset: vp.from - ctx.scale.positions[idx]! };
}

/** Apply a viewport chosen by the user: stops auto-fit; following iff the newest candle is in view. */
function userViewport(state: InteractionState, next: Viewport, ctx: InteractionContext): InteractionState {
  const viewport = clampTo(next, ctx);
  return {
    ...state, viewport, autoFit: false, following: isAtRightEdge(viewport, ctx.scale.extent),
    anchor: anchorFor(viewport, ctx), preferredSlots: viewportWidth(viewport),
  };
}

function slotAt(vp: Viewport, plot: Rect, x: number): number {
  const spacing = barSpacing(vp, plot);
  return spacing > 0 ? vp.from + (x - plot.x) / spacing : vp.from;
}

/** Nearest candle index to a slot position (clamped), or -1 with no candles. */
function nearestIndex(ctx: InteractionContext, slot: number): number {
  const n = ctx.candles.length;
  if (!n) return -1;
  const i = indexAtOrAfter(ctx.scale, slot);
  if (i <= 0) return 0;
  if (i >= n) return n - 1;
  const p = ctx.scale.positions;
  return slot - p[i - 1]! <= p[i]! - slot ? i - 1 : i;
}

export function reduceInteraction(state: InteractionState, input: InteractionInput, ctx: InteractionContext): InteractionState {
  const vp = state.viewport;
  switch (input.type) {
    case 'panBy': {
      const spacing = barSpacing(vp, ctx.plot);
      return spacing > 0 && input.dx !== 0 ? userViewport(state, panViewport(vp, -input.dx / spacing), ctx) : state;
    }
    case 'panBars':
      return input.bars !== 0 ? userViewport(state, panViewport(vp, input.bars), ctx) : state;
    case 'zoomAt': {
      if (!(input.factor > 0) || input.factor === 1) return state;
      const x = Math.min(Math.max(input.x, ctx.plot.x), ctx.plot.x + ctx.plot.width);
      return userViewport(state, zoomViewport(vp, input.factor, slotAt(vp, ctx.plot, x)), ctx);
    }
    case 'pointerAt':
      return state.pointer && state.pointer.x === input.x && state.pointer.y === input.y ? state : { ...state, pointer: { x: input.x, y: input.y } };
    case 'pointerLeave':
      return state.pointer ? { ...state, pointer: null } : state;
    case 'selectRange': {
      const a = nearestIndex(ctx, slotAt(vp, ctx.plot, input.fromX));
      const b = nearestIndex(ctx, slotAt(vp, ctx.plot, input.toX));
      if (a < 0) return state;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return { ...state, selection: { fromTime: ctx.candles[lo]!.time, toTime: ctx.candles[hi]!.time } };
    }
    case 'selectTimes':
      return { ...state, selection: { fromTime: Math.min(input.fromTime, input.toTime), toTime: Math.max(input.fromTime, input.toTime) } };
    case 'clearSelection':
      return state.selection ? { ...state, selection: null } : state;
    case 'setViewport':
      return userViewport(state, input.viewport, ctx);
    case 'fit':
      return { ...state, needsFit: true, autoFit: true, preferredSlots: null, pendingRange: null };
    case 'keepTimeRange':
      return input.toTime > input.fromTime ? { ...state, needsFit: true, pendingRange: { fromTime: input.fromTime, toTime: input.toTime, live: input.live } } : state;
    case 'dataReset':
      return { ...state, needsFit: true, autoFit: true, anchor: null, lastLength: 0 };
    case 'resize': {
      const { fromWidth, toWidth } = input;
      if (!(fromWidth > 0) || !(toWidth > 0) || fromWidth === toWidth || state.lastLength === 0) return state;
      // Same pixels per slot: more width shows more bars; the right edge stays put.
      const width = viewportWidth(vp) * (toWidth / fromWidth);
      const viewport = clampTo({ from: vp.to - width, to: vp.to }, ctx);
      return { ...state, viewport, preferredSlots: viewportWidth(viewport), anchor: anchorFor(viewport, ctx) };
    }
    case 'jumpToLive': {
      const width = viewportWidth(vp);
      const to = ctx.scale.extent - 0.5 + ctx.rightPad;
      const viewport = clampTo({ from: to - width, to }, ctx);
      return { ...state, viewport, following: true, anchor: anchorFor(viewport, ctx) };
    }
    case 'sync':
      return sync(state, ctx);
  }
}

function sync(state: InteractionState, ctx: InteractionContext): InteractionState {
  const len = ctx.candles.length;
  const scale = ctx.scale;
  if (state.pendingRange && len > 0) {
    // Same time span as before the switch. Following the live edge stays live (right-aligned);
    // otherwise the same from..to times are shown. Bar width changes by the timeframe ratio.
    const r = state.pendingRange;
    let next: Viewport;
    if (r.live) {
      const width = (r.toTime - r.fromTime) / scale.timeframeMs;
      const to = scale.extent - 0.5 + ctx.rightPad;
      next = { from: to - width, to };
    } else {
      next = { from: timeToSlot(scale, r.fromTime), to: timeToSlot(scale, r.toTime) };
    }
    const viewport = clampTo(next, ctx);
    return {
      ...state, viewport, needsFit: false, autoFit: false, pendingRange: null, lastLength: len,
      following: r.live || isAtRightEdge(viewport, scale.extent), preferredSlots: viewportWidth(viewport), anchor: anchorFor(viewport, ctx),
    };
  }
  if (state.pendingRange) return state.lastLength === len ? state : { ...state, lastLength: len };
  if (state.needsFit || (state.autoFit && len !== state.lastLength)) {
    const to = scale.extent - 0.5 + ctx.rightPad;
    const fitted = state.preferredSlots === null
      ? fitViewport(scale.extent, ctx.rightPad, ctx.initialBars)
      : { from: to - state.preferredSlots, to };
    const viewport = clampTo(fitted, ctx);
    return { ...state, viewport, needsFit: false, following: true, lastLength: len, anchor: anchorFor(viewport, ctx) };
  }
  if (len === state.lastLength && !state.anchor) return state;
  const width = viewportWidth(state.viewport);
  let viewport: Viewport;
  if (state.following) {
    const to = scale.extent - 0.5 + ctx.rightPad;
    viewport = clampTo({ from: to - width, to }, ctx);
  } else if (state.anchor) {
    // Re-find the anchored candle (handles evictions, inserts and backfill).
    const i = indexOfTime(ctx.candles, state.anchor.time);
    const from = (i < len ? scale.positions[i]! : scale.extent) + state.anchor.offset;
    viewport = clampTo({ from, to: from + width }, ctx);
  } else {
    viewport = state.viewport;
  }
  const same = viewport.from === state.viewport.from && viewport.to === state.viewport.to;
  return {
    ...state,
    viewport: same ? state.viewport : viewport,
    lastLength: len,
    anchor: state.following ? anchorFor(viewport, ctx) : state.anchor,
  };
}

/** Visible time span (ms) of a viewport: the times at its left and right edges. */
export function viewportTimeRange(vp: Viewport, scale: TimeScale): { from: number; to: number } | null {
  if (!scale.times.length) return null;
  return { from: slotToTime(scale, vp.from), to: slotToTime(scale, vp.to) };
}
