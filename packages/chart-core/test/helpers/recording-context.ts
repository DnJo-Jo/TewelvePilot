import type { Ctx2D } from '../../src/render-canvas/context.ts';

export interface Call {
  op: string;
  args: unknown[];
  fillStyle?: unknown;
  strokeStyle?: unknown;
}

/** A fake 2D context that records every call. Lets the renderer run and be asserted in Node. */
export class RecordingContext implements Ctx2D {
  fillStyle: unknown = '#000';
  strokeStyle: unknown = '#000';
  lineWidth = 1;
  font = '10px sans-serif';
  textAlign = 'start';
  textBaseline = 'alphabetic';
  globalAlpha = 1;
  readonly calls: Call[] = [];
  private dash: number[] = [];

  private record(op: string, args: unknown[]): void {
    this.calls.push({ op, args, fillStyle: this.fillStyle, strokeStyle: this.strokeStyle });
  }
  count(op: string): number {
    return this.calls.filter((c) => c.op === op).length;
  }
  texts(): string[] {
    return this.calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
  }
  get lineDash(): number[] {
    return this.dash;
  }

  save() { this.record('save', []); }
  restore() { this.record('restore', []); }
  setTransform(...a: number[]) { this.record('setTransform', a); }
  clearRect(...a: number[]) { this.record('clearRect', a); }
  fillRect(...a: number[]) { this.record('fillRect', a); }
  strokeRect(...a: number[]) { this.record('strokeRect', a); }
  beginPath() { this.record('beginPath', []); }
  moveTo(...a: number[]) { this.record('moveTo', a); }
  lineTo(...a: number[]) { this.record('lineTo', a); }
  rect(...a: number[]) { this.record('rect', a); }
  stroke() { this.record('stroke', []); }
  fill() { this.record('fill', []); }
  clip() { this.record('clip', []); }
  setLineDash(segments: number[]) { this.dash = segments; this.record('setLineDash', [segments]); }
  fillText(text: string, x: number, y: number) { this.record('fillText', [text, x, y]); }
  measureText(text: string) { return { width: text.length * 6 }; }
}
