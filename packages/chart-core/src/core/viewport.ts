/**
 * The viewport is expressed in LOGICAL INDEX space: candle i is centred at x = i.
 * The axis is index-based, so gaps (weekends, halts) are compressed and marked
 * rather than drawn as empty space (DECISIONS.md D10).
 */
export interface Viewport {
  /** Left edge (fractional index). */
  from: number;
  /** Right edge (fractional index). */
  to: number;
}

export interface ViewportLimits {
  minBars: number;
  maxBars: number;
}

export const DEFAULT_LIMITS: ViewportLimits = { minBars: 5, maxBars: 5_000 };

export function viewportWidth(vp: Viewport): number {
  return vp.to - vp.from;
}

/** Show the most recent `bars` candles (all if fewer), with `rightPad` empty bars on the right. */
export function fitViewport(length: number, rightPad = 3, bars = 150): Viewport {
  const visible = Math.max(1, Math.min(length, bars));
  return { from: length - visible - 0.5, to: length - 0.5 + rightPad };
}

/** Keep the width within limits and at least one candle on screen. */
export function clampViewport(vp: Viewport, length: number, limits: ViewportLimits = DEFAULT_LIMITS): Viewport {
  let width = Math.min(Math.max(viewportWidth(vp), limits.minBars), limits.maxBars);
  if (!Number.isFinite(width) || width <= 0) width = limits.minBars;
  let from = Number.isFinite(vp.from) ? vp.from : 0;
  if (length > 0) {
    const minFrom = -width + 1.5; // last visible candle index >= 0
    const maxFrom = length - 1.5; // first visible candle index <= length - 1
    from = Math.min(Math.max(from, minFrom), Math.max(minFrom, maxFrom));
  }
  return { from, to: from + width };
}

/** Zoom by `factor` (> 1 zooms out), keeping `anchor` (logical index) fixed on screen. */
export function zoomViewport(vp: Viewport, factor: number, anchor: number): Viewport {
  const ratio = (anchor - vp.from) / viewportWidth(vp);
  const width = viewportWidth(vp) * factor;
  const from = anchor - ratio * width;
  return { from, to: from + width };
}

export function panViewport(vp: Viewport, deltaBars: number): Viewport {
  return { from: vp.from + deltaBars, to: vp.to + deltaBars };
}

export function shiftViewport(vp: Viewport, bars: number): Viewport {
  return panViewport(vp, bars);
}

/** Integer candle indices intersecting the viewport, clamped to [0, length - 1]; null if none. */
export function visibleRange(vp: Viewport, length: number): { first: number; last: number } | null {
  const first = Math.max(0, Math.ceil(vp.from - 0.5));
  const last = Math.min(length - 1, Math.floor(vp.to + 0.5));
  return last >= first ? { first, last } : null;
}

/** True if the newest candle is within the viewport (used for auto-follow). */
export function isAtRightEdge(vp: Viewport, length: number): boolean {
  return length === 0 || vp.to >= length - 1 + 0.5;
}
