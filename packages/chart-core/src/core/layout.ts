import type { Extent } from './scale.ts';
import type { Viewport } from './viewport.ts';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  width: number;
  height: number;
  /** Price + volume plot area. */
  plot: Rect;
  /** Volume histogram band at the bottom of the plot (height 0 if no volume). */
  volume: Rect;
  priceAxis: Rect;
  timeAxis: Rect;
}

export interface LayoutOptions {
  priceAxisWidth?: number;
  timeAxisHeight?: number;
  /** Fraction of plot height used by the volume band. */
  volumeFraction?: number;
  showVolume?: boolean;
}

export function computeLayout(width: number, height: number, options: LayoutOptions = {}): Layout {
  const axisW = Math.min(options.priceAxisWidth ?? 68, Math.max(0, width));
  const axisH = Math.min(options.timeAxisHeight ?? 24, Math.max(0, height));
  const plot: Rect = { x: 0, y: 0, width: Math.max(0, width - axisW), height: Math.max(0, height - axisH) };
  const volH = options.showVolume === false ? 0 : Math.round(plot.height * (options.volumeFraction ?? 0.18));
  return {
    width,
    height,
    plot,
    volume: { x: plot.x, y: plot.y + plot.height - volH, width: plot.width, height: volH },
    priceAxis: { x: plot.width, y: 0, width: axisW, height: plot.height },
    timeAxis: { x: 0, y: plot.height, width: plot.width, height: axisH },
  };
}

export function barSpacing(vp: Viewport, plot: Rect): number {
  const w = vp.to - vp.from;
  return w > 0 ? plot.width / w : 0;
}

export function indexToX(index: number, vp: Viewport, plot: Rect): number {
  return plot.x + (index - vp.from) * barSpacing(vp, plot);
}

export function xToIndex(x: number, vp: Viewport, plot: Rect): number {
  const spacing = barSpacing(vp, plot);
  return spacing > 0 ? vp.from + (x - plot.x) / spacing : vp.from;
}

/** Price → y within `area` (top = max). The price area excludes the volume band. */
export function priceToY(price: number, extent: Extent, area: Rect): number {
  const span = extent.max - extent.min;
  return span > 0 ? area.y + ((extent.max - price) / span) * area.height : area.y + area.height / 2;
}

export function yToPrice(y: number, extent: Extent, area: Rect): number {
  return extent.max - ((y - area.y) / area.height) * (extent.max - extent.min);
}
