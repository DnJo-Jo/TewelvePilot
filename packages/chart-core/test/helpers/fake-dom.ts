import type { ChartEnvironment } from '../../src/dom/chart.ts';
import { RecordingContext } from './recording-context.ts';

type Listener = { fn: (e: unknown) => void; opts: unknown };

/** Minimal EventTarget/Element stand-in that tracks listeners so tests can assert cleanup. */
export class FakeElement {
  readonly style: Record<string, string> = {};
  textContent = '';
  readonly attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
  width: number;
  height: number;
  constructor(width = 800, height = 400) {
    this.width = width;
    this.height = height;
  }

  addEventListener(type: string, fn: (e: unknown) => void, opts?: unknown): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add({ fn, opts });
  }
  removeEventListener(type: string, fn: (e: unknown) => void): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const l of set) if (l.fn === fn) set.delete(l);
  }
  listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
  dispatch(type: string, event: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    const e = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
    for (const l of [...(this.listeners.get(type) ?? [])]) l.fn(e);
    return e;
  }
  appendChild(child: FakeElement): void {
    child.parentNode = this;
    this.children.push(child);
  }
  removeChild(child: FakeElement): void {
    const i = this.children.indexOf(child);
    if (i < 0) throw new Error('not a child');
    this.children.splice(i, 1);
    child.parentNode = null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.width, height: this.height };
  }
}

export class FakeCanvas extends FakeElement {
  readonly ctx = new RecordingContext();
  private captured = new Set<number>();
  getContext(kind: string) {
    return kind === '2d' ? this.ctx : null;
  }
  setPointerCapture(id: number) { this.captured.add(id); }
  hasPointerCapture(id: number) { return this.captured.has(id); }
  releasePointerCapture(id: number) { this.captured.delete(id); }
}

export class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed = new Set<unknown>();
  private readonly cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
    FakeResizeObserver.instances.push(this);
  }
  observe(el: unknown) { this.observed.add(el); }
  disconnect() { this.observed.clear(); }
  trigger() { if (this.observed.size) this.cb(); }
}

/** Deterministic animation-frame queue. */
export class FrameQueue {
  private next = 1;
  readonly pending = new Map<number, () => void>();
  requested = 0;
  request = (cb: () => void): number => {
    this.requested++;
    const id = this.next++;
    this.pending.set(id, cb);
    return id;
  };
  cancel = (id: number): void => {
    this.pending.delete(id);
  };
  flush(): number {
    const cbs = [...this.pending.values()];
    this.pending.clear();
    for (const cb of cbs) cb();
    return cbs.length;
  }
}

/** Deterministic timer queue (setTimeout stand-in). */
export class TimerQueue {
  private next = 1;
  readonly pending = new Map<number, () => void>();
  set = (cb: () => void, _ms: number): number => {
    const id = this.next++;
    this.pending.set(id, cb);
    return id;
  };
  clear = (id: number): void => {
    this.pending.delete(id);
  };
  flush(): number {
    const cbs = [...this.pending.values()];
    this.pending.clear();
    for (const cb of cbs) cb();
    return cbs.length;
  }
}

export function fakeEnvironment(dpr = 2) {
  const frames = new FrameQueue();
  const canvases: FakeCanvas[] = [];
  const timers = new TimerQueue();
  const elements: FakeElement[] = [];
  const document = {
    createElement: (tag: string) => {
      if (tag === 'div' || tag === 'button') {
        const d = new FakeElement();
        elements.push(d);
        return d;
      }
      if (tag !== 'canvas') throw new Error(`unexpected element ${tag}`);
      const c = new FakeCanvas();
      canvases.push(c);
      return c;
    },
  };
  const environment: ChartEnvironment = {
    document: document as unknown as Document,
    requestAnimationFrame: frames.request as unknown as ChartEnvironment['requestAnimationFrame'],
    cancelAnimationFrame: frames.cancel,
    setTimeout: timers.set,
    clearTimeout: timers.clear as ChartEnvironment['clearTimeout'],
    devicePixelRatio: () => dpr,
    ResizeObserver: FakeResizeObserver as unknown as typeof ResizeObserver,
  };
  return { environment, frames, timers, canvases, elements };
}
