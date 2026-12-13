/**
 * Scene builder: turns (candles, viewport, size, theme) into a flat list of plain drawing
 * primitives. No canvas, no DOM, no clock: the output is data, so it is unit-testable in Node and a
 * port (e.g. Flutter CustomPainter) only has to execute ~7 primitive kinds.
 *
 * COORDINATE SYSTEM (all values are CSS pixels, origin top-left, y grows downwards):
 *
 *   slot space   candle i sits at logical slot `scale.positions[i]` (core/timescale.ts). Slots are
 *                contiguous buckets; short gaps keep empty slots, long gaps are compressed.
 *   viewport     {from, to} in slot space; the plot shows slots from..to across `plot.width`.
 *   x            x = plot.x + (slot - from) * spacing,  spacing = plot.width / (to - from)
 *   y (price)    y = priceArea.y + (extent.max - price) / (extent.max - extent.min) * priceArea.height
 *   y (volume)   bars grow up from volume.y + volume.height, scaled to the visible max volume.
 *   pixel grid   1px lines are snapped with crisp(v) = (round(v * dpr) + 0.5) / dpr so they stay sharp
 *                on any devicePixelRatio. The executor applies setTransform(dpr) once per layer.
 *
 * Two independent layers (render-canvas draws them on separate canvases):
 *   data     grid, axes, gaps, volume, candles, last-price line. Rebuilt when data/viewport/size change.
 *   overlay  crosshair, hover labels, legend, selection band + stats. Rebuilt on pointer moves only,
 *            reusing the data layer's geometry, so hovering never re-visits candles.
 */
import { formatAxisTime, formatDuration, formatFullTime, formatPrice, formatVolume } from './format.ts';
import { barSpacing, computeLayout, indexToX, priceToY, yToPrice, type Layout, type Rect } from './layout.ts';
import { niceTicks, priceExtent, volumeMax, type Extent } from './scale.ts';
import { explainCandle, formatCountdown } from './integrity.ts';
import { computeRangeStats, type RangeStats } from './stats.ts';
import type { Theme } from './theme.ts';
import { buildTimeScale, candleAtPosition, slotToTime, timeToSlot, visibleIndices, type TimeScale, type TimeScaleOptions } from './timescale.ts';
import type { Candle } from './types.ts';
import type { Viewport } from './viewport.ts';

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------

export type TextAlign = 'left' | 'center' | 'right';

/** A filled axis-aligned rectangle. */
export interface RectPrimitive { op: 'rect'; x: number; y: number; w: number; h: number; fill: string }
/** A stroked (1 device px) rectangle outline. */
export interface StrokeRectPrimitive { op: 'strokeRect'; x: number; y: number; w: number; h: number; stroke: string }
/** Independent segments (1 device px unless `width`, in CSS px): coords = [x1, y1, x2, y2, ...]. One stroke call. */
export interface LinesPrimitive { op: 'lines'; stroke: string; dash: readonly number[]; coords: number[]; width?: number }
/** Text whose vertical centre is at y. `font` overrides the theme font. */
export interface TextPrimitive { op: 'text'; x: number; y: number; text: string; color: string; align: TextAlign; font?: string }
/**
 * Text on a background box sized by the executor (only it can measure text): box = text width + 8,
 * 16 px high, centred on y; anchored at x by `align` ('left' = box starts at x, 'right' = ends at x).
 */
export interface LabelPrimitive { op: 'label'; x: number; y: number; text: string; color: string; background: string; align: TextAlign }
/** Restrict later primitives to a rectangle until the matching 'unclip'. Clips nest. */
export interface ClipPrimitive { op: 'clip'; x: number; y: number; w: number; h: number }
export interface UnclipPrimitive { op: 'unclip' }

export type Primitive =
  | RectPrimitive
  | StrokeRectPrimitive
  | LinesPrimitive
  | TextPrimitive
  | LabelPrimitive
  | ClipPrimitive
  | UnclipPrimitive;

// ---------------------------------------------------------------------------------------------
// Inputs and outputs
// ---------------------------------------------------------------------------------------------

export interface SceneInput {
  /** CSS pixel size of the drawing surface. */
  width: number;
  height: number;
  /** Device pixel ratio, used only to snap 1px lines to the device grid. */
  pixelRatio: number;
  candles: readonly Candle[];
  timeframeMs: number;
  /** Viewport in SLOT space (see core/timescale.ts). */
  viewport: Viewport;
  theme: Theme;
  precision: number;
  /** Precomputed slot positions; pass it to keep frames O(visible). Built here (O(n)) if omitted. */
  timeScale?: TimeScale;
  timeScaleOptions?: TimeScaleOptions;
  /** Large faint label, e.g. "SIMULATION", so synthetic data is never mistaken for live. */
  watermark?: string;
  showVolume?: boolean;
  /** Fixed price-axis width in CSS px (default 68). Fixed so long labels never shift the plot. */
  priceAxisWidth?: number;
  /** 'candles' (default) or 'line' (closes; the line breaks at gaps instead of bridging them). */
  seriesType?: SeriesType;
  /** Draw integrity states: revised markers, backfill bands, short-gap ticks, legend. Default true. */
  integrity?: boolean;
}

export type SeriesType = 'candles' | 'line';

/** Everything the overlay (and hit testing) needs, computed once per data frame. */
export interface FrameGeometry {
  width: number;
  height: number;
  pixelRatio: number;
  layout: Layout;
  /** Price band (plot minus volume band). */
  priceArea: Rect;
  extent: Extent | null;
  timeScale: TimeScale;
  viewport: Viewport;
  /** Visible candle indices (first..last inclusive); last = -1 when nothing is visible. */
  first: number;
  last: number;
  timeframeMs: number;
  precision: number;
  integrity: boolean;
}

export interface DataScene {
  geometry: FrameGeometry;
  primitives: Primitive[];
  /** Candle bodies emitted. */
  drawn: number;
  /** Compressed-gap markers emitted. */
  gapMarkers: number;
  /** Integrity marks emitted: revised candles, backfill bands, short-gap ticks. */
  revisedMarkers: number;
  backfillBands: number;
  gapTicks: number;
}

export interface OverlayInput {
  /** Pointer in CSS px, or null. */
  pointer: { x: number; y: number } | null;
  /** Selected candle indices (inclusive), or null. */
  selection: { first: number; last: number } | null;
  /** Server-aligned now (ms) for the bar-close countdown; omitted = no countdown. */
  now?: number;
  /** Connection badge, e.g. { text: 'LIVE', tone: 'ok' }. */
  status?: { text: string; tone: StatusTone } | null;
  /** Explain the hovered candle's integrity state in a tooltip. Default true. */
  explain?: boolean;
}

export type StatusTone = 'ok' | 'warn' | 'error' | 'muted';

export interface OverlayScene {
  primitives: Primitive[];
  /** Candle under the pointer (null over an empty slot or outside the plot). */
  hoverIndex: number | null;
  selectionStats: RangeStats | null;
}

/** Label spacing candidates, in slots. */
const NICE_STEPS = [1, 2, 3, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 720, 1440, 2880, 10080];

/** Snap a coordinate to the device pixel grid so 1px lines stay crisp. */
export function crisp(v: number, dpr: number): number {
  return (Math.round(v * dpr) + 0.5) / dpr;
}

// ---------------------------------------------------------------------------------------------
// Data layer
// ---------------------------------------------------------------------------------------------

/** Build the data layer. Visits only candles inside the viewport (binary search on slot positions). */
export function buildDataScene(input: SceneInput): DataScene {
  const { width, height, pixelRatio: dpr, candles, viewport: vp, theme } = input;
  const scale = input.timeScale ?? buildTimeScale(candles, input.timeframeMs, input.timeScaleOptions);
  const pos = scale.positions;
  const range = visibleIndices(scale, vp);
  const first = range?.first ?? 0;
  const last = range?.last ?? -1;
  let hasVolume = false;
  if (input.showVolume !== false) {
    for (let i = first; i <= last && !hasVolume; i++) hasVolume = candles[i]!.volume !== undefined;
  }
  const layout = computeLayout(width, height, { showVolume: hasVolume, priceAxisWidth: input.priceAxisWidth });
  const { plot } = layout;
  const priceArea: Rect = { ...plot, height: Math.max(0, plot.height - layout.volume.height - (hasVolume ? 4 : 0)) };
  const xOf = (i: number) => indexToX(pos[i]!, vp, plot);
  const extent = range ? priceExtent(candles, first, last) : null;
  const spacing = barSpacing(vp, plot);
  const out: Primitive[] = [];
  let drawn = 0;
  let gapMarkers = 0;
  let revisedMarkers = 0;
  let backfillBands = 0;
  let gapTicks = 0;
  const integrity = input.integrity !== false;

  out.push({ op: 'rect', x: 0, y: 0, w: width, h: height, fill: theme.background });

  if (input.watermark) {
    out.push({
      op: 'text', x: plot.x + plot.width / 2, y: priceArea.y + priceArea.height / 2, text: input.watermark,
      color: theme.watermark, align: 'center', font: `bold ${Math.max(16, Math.min(64, plot.width / 10))}px sans-serif`,
    });
  }

  // ---- grid (price rows + time columns) and the labels that go with them
  const priceTicks = extent ? niceTicks(extent.min, extent.max, Math.max(2, Math.floor(priceArea.height / 48))) : [];
  const grid: number[] = [];
  for (const p of priceTicks) {
    const y = crisp(priceToY(p, extent!, priceArea), dpr);
    grid.push(plot.x, y, plot.x + plot.width, y);
  }
  // Time labels sit on round period boundaries (e.g. :00/:15) so they stay put while panning.
  const timeLabels: Array<{ x: number; text: string }> = [];
  if (range) {
    const minSlots = 90 / Math.max(spacing, 1e-6);
    const stepSlots = NICE_STEPS.find((n) => n >= minSlots) ?? Math.ceil(minSlots);
    const period = input.timeframeMs * stepSlots;
    let lastX = -Infinity;
    let lastTime: number | undefined;
    for (let i = Math.max(first, 1); i <= last; i++) {
      const c = candles[i]!;
      if (Math.floor(c.time / period) === Math.floor(candles[i - 1]!.time / period)) continue;
      const x = crisp(xOf(i), dpr);
      if (x - lastX < 60) continue;
      grid.push(x, plot.y, x, plot.y + plot.height);
      timeLabels.push({ x, text: formatAxisTime(c.time, input.timeframeMs, lastTime) });
      lastX = x;
      lastTime = c.time;
    }
  }
  out.push({ op: 'lines', stroke: theme.grid, dash: [], coords: grid });

  // ---- plot content (clipped to the plot)
  out.push({ op: 'clip', x: plot.x, y: plot.y, w: plot.width, h: plot.height });
  if (range && extent) {
    // Compressed gaps: a dashed break with the hidden duration. Short gaps are real empty slots.
    const visibleGaps = scale.gaps.filter((g) => g.compressed && g.index >= first && g.index <= last + 1);
    if (visibleGaps.length) {
      const coords: number[] = [];
      for (const g of visibleGaps) {
        const x = crisp(indexToX(g.position, vp, plot), dpr);
        coords.push(x, priceArea.y, x, plot.y + plot.height);
      }
      out.push({ op: 'lines', stroke: theme.gap, dash: [3, 3], coords });
      for (const g of visibleGaps) {
        out.push({
          op: 'text', x: indexToX(g.position, vp, plot), y: priceArea.y + priceArea.height - 10,
          text: `gap ${formatDuration(g.toTime - g.fromTime)}`, color: theme.mutedText, align: 'center',
        });
        gapMarkers++;
      }
    }

    if (integrity) {
      // Backfill regions: a faint band behind each run of candles refetched after a reconnect.
      for (let i = first; i <= last; i++) {
        if (!candles[i]!.backfilled) continue;
        let j = i;
        while (j + 1 <= last && candles[j + 1]!.backfilled) j++;
        const left = xOf(i) - spacing / 2;
        const right = xOf(j) + spacing / 2;
        out.push({ op: 'rect', x: left, y: plot.y, w: right - left, h: plot.height, fill: theme.backfill });
        backfillBands++;
        i = j;
      }
      // Short gaps stay as empty slots; a small tick on the bottom edge marks each one.
      const ticks: number[] = [];
      for (const g of scale.gaps) {
        if (g.compressed || g.index < first || g.index > last + 1) continue;
        const x = crisp(indexToX(g.position, vp, plot), dpr);
        ticks.push(x, plot.y + plot.height - 6, x, plot.y + plot.height);
        gapTicks++;
      }
      if (ticks.length) out.push({ op: 'lines', stroke: theme.gap, dash: [], coords: ticks });
    }

    // Volume histogram; candles without volume draw nothing (unknown is never 0).
    if (hasVolume) {
      const vMax = volumeMax(candles, first, last);
      if (vMax > 0) {
        const barW = Math.max(1 / dpr, spacing * 0.7);
        for (let i = first; i <= last; i++) {
          const c = candles[i]!;
          if (c.volume === undefined) continue;
          const h = (c.volume / vMax) * layout.volume.height;
          out.push({
            op: 'rect', x: xOf(i) - barW / 2, y: layout.volume.y + layout.volume.height - h, w: barW, h,
            fill: c.close >= c.open ? theme.upVolume : theme.downVolume,
          });
        }
      }
    }

    const bodyW = spacing * 0.7;
    if (input.seriesType === 'line') {
      // Closes joined only between ADJACENT buckets: a gap breaks the line instead of bridging it.
      const coords: number[] = [];
      for (let i = Math.max(first, 1); i <= last; i++) {
        if (candles[i]!.gapBefore > 0) continue;
        coords.push(xOf(i - 1), priceToY(candles[i - 1]!.close, extent, priceArea), xOf(i), priceToY(candles[i]!.close, extent, priceArea));
      }
      out.push({ op: 'lines', stroke: theme.line, dash: [], coords, width: 1.5 });
      const c = candles[last]!;
      if (!c.confirmed) out.push({ op: 'strokeRect', x: xOf(last) - 2, y: priceToY(c.close, extent, priceArea) - 2, w: 4, h: 4, stroke: theme.pending });
    }
    // Candles: wicks first (one primitive per colour), then bodies.
    for (const up of input.seriesType === 'line' ? [] : [true, false]) {
      const coords: number[] = [];
      for (let i = first; i <= last; i++) {
        const c = candles[i]!;
        if (c.close >= c.open !== up) continue;
        const x = crisp(xOf(i), dpr);
        coords.push(x, priceToY(c.high, extent, priceArea), x, priceToY(c.low, extent, priceArea));
      }
      out.push({ op: 'lines', stroke: up ? theme.up : theme.down, dash: [], coords });
    }
    if (bodyW >= 2 && input.seriesType !== 'line') {
      for (let i = first; i <= last; i++) {
        const c = candles[i]!;
        const x = xOf(i) - bodyW / 2;
        const yOpen = priceToY(c.open, extent, priceArea);
        const yClose = priceToY(c.close, extent, priceArea);
        const top = Math.min(yOpen, yClose);
        const h = Math.max(1 / dpr, Math.abs(yClose - yOpen));
        out.push({ op: 'rect', x, y: top, w: bodyW, h, fill: c.close >= c.open ? theme.up : theme.down });
        if (!c.confirmed) out.push({ op: 'strokeRect', x, y: top, w: bodyW, h, stroke: theme.pending });
        else if (integrity && c.revised) out.push({ op: 'strokeRect', x, y: top, w: bodyW, h, stroke: theme.revised });
        drawn++;
      }
    }
    if (integrity) {
      // Revised: a dot above the high (visible at any zoom and for line series too).
      for (let i = first; i <= last; i++) {
        const c = candles[i]!;
        if (!c.confirmed || !c.revised) continue;
        const y = priceToY(input.seriesType === 'line' ? c.close : c.high, extent, priceArea) - 7;
        out.push({ op: 'rect', x: xOf(i) - 2, y: y - 2, w: 4, h: 4, fill: theme.revised });
        revisedMarkers++;
      }
    }
  }
  out.push({ op: 'unclip' });

  // ---- axes
  const ax = crisp(layout.priceAxis.x, dpr);
  const ay = crisp(plot.height, dpr);
  out.push({ op: 'lines', stroke: theme.axisLine, dash: [], coords: [ax, 0, ax, plot.height, 0, ay, width, ay] });
  if (extent) {
    for (const p of priceTicks) {
      out.push({ op: 'text', x: layout.priceAxis.x + 6, y: priceToY(p, extent, priceArea), text: formatPrice(p, input.precision), color: theme.mutedText, align: 'left' });
    }
  }
  for (const t of timeLabels) {
    out.push({ op: 'text', x: t.x, y: layout.timeAxis.y + layout.timeAxis.height / 2, text: t.text, color: theme.mutedText, align: 'center' });
  }

  // ---- last price line
  const newest = candles[candles.length - 1];
  if (newest && extent) {
    const y = priceToY(newest.close, extent, priceArea);
    if (y >= priceArea.y && y <= priceArea.y + priceArea.height) {
      const color = newest.close >= newest.open ? theme.up : theme.down;
      out.push({ op: 'lines', stroke: color, dash: [2, 2], coords: [plot.x, crisp(y, dpr), plot.x + plot.width, crisp(y, dpr)] });
      out.push({ op: 'label', x: layout.priceAxis.x + 1, y, text: formatPrice(newest.close, input.precision), color: theme.text, background: color, align: 'left' });
    }
  }

  const geometry: FrameGeometry = {
    width, height, pixelRatio: dpr, layout, priceArea, extent, timeScale: scale, viewport: vp,
    first, last: range ? last : -1, timeframeMs: input.timeframeMs, precision: input.precision, integrity,
  };
  if (integrity) {
    // Compact legend for the integrity marks (bottom-left of the price area).
    const y = plot.y + 28;
    let x = plot.x + 8;
    for (const [color, text, kind] of [[theme.pending, 'forming', 'outline'], [theme.revised, 'revised', 'dot'], [theme.backfill, 'backfilled', 'band'], [theme.gap, 'gap', 'tick']] as const) {
      if (kind === 'outline') out.push({ op: 'strokeRect', x, y: y - 4, w: 8, h: 8, stroke: color });
      else if (kind === 'dot') out.push({ op: 'rect', x: x + 2, y: y - 2, w: 4, h: 4, fill: color });
      else if (kind === 'band') out.push({ op: 'rect', x, y: y - 5, w: 8, h: 10, fill: color });
      else out.push({ op: 'lines', stroke: color, dash: [], coords: [x + 4, y - 5, x + 4, y + 5] });
      out.push({ op: 'text', x: x + 12, y, text, color: theme.mutedText, align: 'left' });
      x += 12 + text.length * 7 + 12;
    }
  }
  return { geometry, primitives: out, drawn, gapMarkers, revisedMarkers, backfillBands, gapTicks };
}

// ---------------------------------------------------------------------------------------------
// Hit testing and the overlay layer
// ---------------------------------------------------------------------------------------------

/** Logical slot under CSS x. */
export function slotAtX(g: FrameGeometry, x: number): number {
  const spacing = barSpacing(g.viewport, g.layout.plot);
  return g.viewport.from + (x - g.layout.plot.x) / Math.max(spacing, 1e-9);
}

/** Time (ms) → CSS x for this frame. Inverse of xToTime. */
export function timeToX(g: FrameGeometry, time: number): number {
  return indexToX(timeToSlot(g.timeScale, time), g.viewport, g.layout.plot);
}

/** CSS x → time (ms) for this frame. Inverse of timeToX. */
export function xToTime(g: FrameGeometry, x: number): number {
  return slotToTime(g.timeScale, slotAtX(g, x));
}

/** Candle index under the point, or null outside the plot / over an empty slot. */
export function hitTest(g: FrameGeometry, x: number, y: number): number | null {
  const { plot } = g.layout;
  if (!g.extent || x < plot.x || x > plot.x + plot.width || y < plot.y || y > plot.y + plot.height) return null;
  return candleAtPosition(g.timeScale, slotAtX(g, x));
}

/**
 * Build the overlay from a data frame's geometry. Touches only the hovered candle, the legend
 * candle, the newest candle (countdown) and (if any) the selected range, never the full visible
 * slice.
 */
export function buildOverlayScene(g: FrameGeometry, candles: readonly Candle[], theme: Theme, input: OverlayInput): OverlayScene {
  const out: Primitive[] = [];
  const { plot } = g.layout;
  const { priceArea, extent, pixelRatio: dpr } = g;
  const xOfIndex = (i: number) => indexToX(g.timeScale.positions[i]!, g.viewport, plot);
  const short = (t: number) => formatAxisTime(t, g.timeframeMs);
  const pr = g.precision;

  // ---- selection band + range analytics box
  let selectionStats: RangeStats | null = null;
  const sel = input.selection;
  if (sel && candles.length) {
    const a = Math.max(0, Math.min(sel.first, sel.last));
    const b = Math.min(candles.length - 1, Math.max(sel.first, sel.last));
    selectionStats = computeRangeStats(candles, a, b);
    if (selectionStats) {
      const spacing = barSpacing(g.viewport, plot);
      const left = Math.max(plot.x, xOfIndex(a) - spacing / 2);
      const right = Math.min(plot.x + plot.width, xOfIndex(b) + spacing / 2);
      if (right > left) out.push({ op: 'rect', x: left, y: plot.y, w: right - left, h: plot.height, fill: theme.selection });
      const lines = rangeStatsLines(selectionStats, pr, short);
      const boxX = Math.max(plot.x + 4, Math.min(left + 4, plot.x + plot.width - 4));
      lines.forEach((text, i) => out.push({ op: 'label', x: boxX, y: plot.y + 50 + i * 18, text, color: theme.text, background: theme.tooltipBackground, align: 'left' }));
    }
  }

  // ---- countdown to the forming candle's close, under the last-price label
  const newest = candles[candles.length - 1];
  if (newest && extent && !newest.confirmed && input.now !== undefined) {
    const y = priceToY(newest.close, extent, priceArea);
    if (y >= priceArea.y && y <= priceArea.y + priceArea.height) {
      const left = newest.time + g.timeframeMs - input.now;
      out.push({ op: 'label', x: g.layout.priceAxis.x + 1, y: y + 17, text: left > 0 ? formatCountdown(left) : 'closing', color: theme.text, background: theme.labelBackground, align: 'left' });
    }
  }

  // ---- connection status badge (top-right of the plot)
  if (input.status) {
    const bg = { ok: theme.statusOk, warn: theme.statusWarn, error: theme.statusError, muted: theme.labelBackground }[input.status.tone];
    out.push({ op: 'label', x: plot.x + plot.width - 6, y: plot.y + 12, text: input.status.text, color: '#ffffff', background: bg, align: 'right' });
  }

  // ---- crosshair
  let hoverIndex: number | null = null;
  const p = input.pointer;
  if (p && extent && p.x >= plot.x && p.x <= plot.x + plot.width && p.y >= plot.y && p.y <= plot.y + plot.height) {
    hoverIndex = candleAtPosition(g.timeScale, slotAtX(g, p.x));
    const x = crisp(hoverIndex === null ? p.x : xOfIndex(hoverIndex), dpr);
    const y = crisp(p.y, dpr);
    out.push({ op: 'lines', stroke: theme.crosshair, dash: [4, 4], coords: [x, plot.y, x, plot.y + plot.height, plot.x, y, plot.x + plot.width, y] });
    if (p.y <= priceArea.y + priceArea.height) {
      out.push({ op: 'label', x: g.layout.priceAxis.x + 1, y: p.y, text: formatPrice(yToPrice(p.y, extent, priceArea), pr), color: theme.text, background: theme.labelBackground, align: 'left' });
    }
    if (hoverIndex !== null) {
      out.push({ op: 'label', x, y: g.layout.timeAxis.y + g.layout.timeAxis.height / 2, text: formatFullTime(candles[hoverIndex]!.time, g.timeframeMs), color: theme.text, background: theme.labelBackground, align: 'center' });
      // Integrity explanation: what state this candle is in, and why.
      if (input.explain !== false && g.integrity) {
        const lines = explainCandle(candles[hoverIndex]!, g.timeframeMs, input.now);
        const onLeft = p.x > plot.x + plot.width / 2;
        const top = Math.min(p.y + 22, plot.y + plot.height - lines.length * 18);
        lines.forEach((text, i) => out.push({
          op: 'label', x: onLeft ? p.x - 14 : p.x + 14, y: top + i * 18, text, color: theme.text, background: theme.tooltipBackground, align: onLeft ? 'right' : 'left',
        }));
      }
    } else if (g.integrity && input.explain !== false) {
      // Over an empty slot: say so rather than showing nothing.
      out.push({ op: 'label', x: p.x + 14, y: Math.min(p.y + 22, plot.y + plot.height - 10), text: 'No data for this bucket (gap), nothing invented.', color: theme.text, background: theme.tooltipBackground, align: 'left' });
    }
  }

  // ---- OHLC legend (hovered candle, else the newest)
  const c = candles[hoverIndex ?? candles.length - 1];
  if (c) {
    const state = !c.confirmed ? '  (forming)' : c.revised ? `  (revised ×${c.revisions})` : '';
    const text =
      `O ${formatPrice(c.open, pr)}  H ${formatPrice(c.high, pr)}  L ${formatPrice(c.low, pr)}  ` +
      `C ${formatPrice(c.close, pr)}  V ${formatVolume(c.volume)}${state}`;
    out.push({ op: 'text', x: plot.x + 8, y: plot.y + 12, text, color: c.close >= c.open ? theme.up : theme.down, align: 'left' });
  }

  return { primitives: out, hoverIndex, selectionStats };
}

/** Range analytics as short display lines (shared by the overlay and hosts that render text). */
export function rangeStatsLines(s: RangeStats, precision: number, time: (t: number) => string): string[] {
  const pct = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
  const lines = [
    `${s.count} bars · return ${s.changePercent === undefined ? 'n/a' : pct(s.changePercent)} (${formatPrice(s.change, precision)})`,
    `High ${formatPrice(s.high, precision)} @ ${time(s.highTime)} · Low ${formatPrice(s.low, precision)} @ ${time(s.lowTime)}`,
    `Max drawdown ${s.maxDrawdown ? `${(s.maxDrawdown.fraction * 100).toFixed(2)}% (${time(s.maxDrawdown.peakTime)}→${time(s.maxDrawdown.troughTime)})` : 'n/a'} · ` +
      `vol ${s.volatility === undefined ? 'n/a' : `${(s.volatility * 100).toFixed(3)}%/bar (${s.volatilityReturns} returns)`}`,
    `Gaps ${s.gaps}${s.gaps ? ` (${s.missingBars} bars missing)` : ''} · V ${formatVolume(s.volume)}${s.volume !== undefined && s.volumeCoverage < 1 ? ` (${Math.round(s.volumeCoverage * 100)}% known)` : ''}`,
  ];
  const flags = [s.provisional && `${s.provisional} forming`, s.revised && `${s.revised} revised`, s.backfilled && `${s.backfilled} backfilled`].filter(Boolean);
  if (flags.length) lines.push(`Includes ${flags.join(', ')}`);
  return lines;
}
