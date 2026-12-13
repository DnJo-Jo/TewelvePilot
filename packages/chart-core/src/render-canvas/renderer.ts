/**
 * Canvas executor. Knows nothing about candles: it runs the plain primitives produced by
 * core/scene.ts against a 2D context. This file is what a port (e.g. Flutter CustomPainter)
 * reimplements; everything that decides WHAT to draw lives in core.
 */
import type { Layout, Rect } from '../core/layout.ts';
import type { Extent } from '../core/scale.ts';
import {
  buildDataScene,
  buildOverlayScene,
  type DataScene,
  type OverlayInput,
  type OverlayScene,
  type Primitive,
  type SceneInput,
} from '../core/scene.ts';
import type { TimeScale } from '../core/timescale.ts';
import type { Ctx2D } from './context.ts';

/** Single-call scene: the data input plus an optional crosshair (legacy one-canvas API). */
export interface Scene extends SceneInput {
  /** Crosshair position in CSS pixels, or null. */
  crosshair?: { x: number; y: number } | null;
  /** Selected candle indices (inclusive), or null. */
  selection?: { first: number; last: number } | null;
}

export interface FrameInfo {
  layout: Layout;
  /** Price band (plot minus volume band). */
  priceArea: Rect;
  extent: Extent | null;
  timeScale: TimeScale;
  first: number;
  last: number;
  /** Number of candle bodies drawn. */
  drawn: number;
  /** Compressed-gap markers drawn. */
  gapMarkers: number;
  /** Candle under the crosshair (null over an empty slot or outside the plot). */
  hoverIndex: number | null;
}

export interface DrawOptions {
  pixelRatio: number;
  font: string;
  /** Clear the whole surface first (transparent overlay layers). */
  clear?: { width: number; height: number };
}

/** Execute primitives in order. Every clip is balanced by save/restore; line dash is reset. */
export function drawPrimitives(ctx: Ctx2D, primitives: readonly Primitive[], options: DrawOptions): void {
  const dpr = options.pixelRatio;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (options.clear) ctx.clearRect(0, 0, options.clear.width, options.clear.height);
  ctx.font = options.font;
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1 / dpr;
  let clips = 0;
  for (const p of primitives) {
    switch (p.op) {
      case 'rect':
        ctx.fillStyle = p.fill;
        ctx.fillRect(p.x, p.y, p.w, p.h);
        break;
      case 'strokeRect':
        ctx.strokeStyle = p.stroke;
        ctx.strokeRect(p.x, p.y, p.w, p.h);
        break;
      case 'lines': {
        if (!p.coords.length) break;
        ctx.strokeStyle = p.stroke;
        if (p.width !== undefined) ctx.lineWidth = p.width;
        if (p.dash.length) ctx.setLineDash(p.dash as number[]);
        ctx.beginPath();
        const c = p.coords;
        for (let i = 0; i + 3 < c.length; i += 4) {
          ctx.moveTo(c[i]!, c[i + 1]!);
          ctx.lineTo(c[i + 2]!, c[i + 3]!);
        }
        ctx.stroke();
        if (p.dash.length) ctx.setLineDash([]);
        if (p.width !== undefined) ctx.lineWidth = 1 / dpr;
        break;
      }
      case 'text':
        ctx.font = p.font ?? options.font;
        ctx.fillStyle = p.color;
        ctx.textAlign = p.align;
        ctx.fillText(p.text, p.x, p.y);
        if (p.font) ctx.font = options.font;
        break;
      case 'label': {
        const w = ctx.measureText(p.text).width + 8;
        const left = p.align === 'center' ? p.x - w / 2 : p.align === 'right' ? p.x - w : p.x;
        ctx.fillStyle = p.background;
        ctx.fillRect(left, p.y - 8, w, 16);
        ctx.fillStyle = p.color;
        ctx.textAlign = 'left';
        ctx.fillText(p.text, left + 4, p.y);
        break;
      }
      case 'clip':
        ctx.save();
        ctx.beginPath();
        ctx.rect(p.x, p.y, p.w, p.h);
        ctx.clip();
        clips++;
        break;
      case 'unclip':
        if (clips > 0) {
          ctx.restore();
          clips--;
        }
        break;
    }
  }
  while (clips-- > 0) ctx.restore();
}

/** Draw a data scene onto the data layer. */
export function drawDataLayer(ctx: Ctx2D, scene: DataScene, font: string): void {
  drawPrimitives(ctx, scene.primitives, { pixelRatio: scene.geometry.pixelRatio, font });
}

/** Clear and draw an overlay scene onto the (transparent) overlay layer. */
export function drawOverlayLayer(ctx: Ctx2D, data: DataScene, overlay: OverlayScene, font: string): void {
  const g = data.geometry;
  drawPrimitives(ctx, overlay.primitives, { pixelRatio: g.pixelRatio, font, clear: { width: g.width, height: g.height } });
}

export function frameInfo(data: DataScene, overlay: OverlayScene | null): FrameInfo {
  const g = data.geometry;
  return {
    layout: g.layout, priceArea: g.priceArea, extent: g.extent, timeScale: g.timeScale, first: g.first, last: g.last,
    drawn: data.drawn, gapMarkers: data.gapMarkers, hoverIndex: overlay?.hoverIndex ?? null,
  };
}

/**
 * Draw one complete frame (data + overlay) onto ONE context. Stateless. Kept for single-canvas
 * hosts and Node probes; the DOM facade uses two canvases so hovering redraws only the overlay.
 */
export function renderScene(ctx: Ctx2D, scene: Scene): FrameInfo {
  const data = buildDataScene(scene);
  const input: OverlayInput = { pointer: scene.crosshair ?? null, selection: scene.selection ?? null };
  const overlay = buildOverlayScene(data.geometry, scene.candles, scene.theme, input);
  drawPrimitives(ctx, [...data.primitives, ...overlay.primitives], { pixelRatio: scene.pixelRatio, font: scene.theme.font });
  return frameInfo(data, overlay);
}
