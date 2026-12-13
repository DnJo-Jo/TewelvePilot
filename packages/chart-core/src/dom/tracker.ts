/**
 * ONE registry for every browser resource a chart holds: DOM listeners, observers, timers and
 * animation frames. The chart never calls addEventListener / requestAnimationFrame / setTimeout /
 * new ResizeObserver directly; it goes through this tracker, so destroy() can dispose everything
 * in one place and PROVE it by returning the counts (all zero) afterwards.
 *
 * After dispose(), registration is refused (returns a no-op handle) and frame/timer callbacks
 * that a host fires anyway are ignored.
 */

export interface TrackerHost {
  requestAnimationFrame: (cb: FrameRequestCallback) => number;
  cancelAnimationFrame: (id: number) => void;
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export interface ResourceCounts {
  listeners: number;
  observers: number;
  frames: number;
  timers: number;
}

interface ListenerEntry {
  target: EventTarget;
  type: string;
  fn: EventListener;
  opts?: AddEventListenerOptions;
}

export class ResourceTracker {
  private readonly host: TrackerHost;
  private readonly listeners = new Set<ListenerEntry>();
  private readonly observers = new Set<{ disconnect(): void }>();
  private readonly frames = new Set<number>();
  private readonly timers = new Map<number, unknown>();
  private nextTimer = 1;
  private isDisposed = false;

  constructor(host: TrackerHost) {
    this.host = host;
  }

  get disposed(): boolean {
    return this.isDisposed;
  }

  /** addEventListener, tracked. Returns an unlisten function. */
  listen(target: EventTarget, type: string, fn: EventListener, opts?: AddEventListenerOptions): () => void {
    if (this.isDisposed) return () => {};
    const entry: ListenerEntry = { target, type, fn, opts };
    target.addEventListener(type, fn, opts);
    this.listeners.add(entry);
    return () => {
      if (this.listeners.delete(entry)) target.removeEventListener(type, fn, opts);
    };
  }

  /** Track an observer (ResizeObserver, MutationObserver, ...) created by the caller. */
  observe<T extends { disconnect(): void }>(observer: T): T {
    if (this.isDisposed) {
      observer.disconnect();
      return observer;
    }
    this.observers.add(observer);
    return observer;
  }

  /** requestAnimationFrame, tracked; the id is untracked once the frame runs. */
  frame(cb: () => void): number {
    if (this.isDisposed) return -1;
    let id = -1;
    id = this.host.requestAnimationFrame(() => {
      if (!this.frames.delete(id) || this.isDisposed) return;
      cb();
    });
    this.frames.add(id);
    return id;
  }

  cancelFrame(id: number): void {
    if (this.frames.delete(id)) this.host.cancelAnimationFrame(id);
  }

  /** setTimeout, tracked; returns a tracker-local id. */
  timeout(cb: () => void, ms: number): number {
    if (this.isDisposed) return -1;
    const id = this.nextTimer++;
    const handle = this.host.setTimeout(() => {
      if (!this.timers.delete(id) || this.isDisposed) return;
      cb();
    }, ms);
    this.timers.set(id, handle);
    return id;
  }

  clearTimeout(id: number): void {
    const handle = this.timers.get(id);
    if (handle === undefined) return;
    this.timers.delete(id);
    this.host.clearTimeout(handle);
  }

  counts(): ResourceCounts {
    return { listeners: this.listeners.size, observers: this.observers.size, frames: this.frames.size, timers: this.timers.size };
  }

  /** Release everything. Idempotent. Returns the counts afterwards (all zero). */
  dispose(): ResourceCounts {
    this.isDisposed = true;
    for (const { target, type, fn, opts } of this.listeners) target.removeEventListener(type, fn, opts);
    this.listeners.clear();
    for (const o of this.observers) o.disconnect();
    this.observers.clear();
    for (const id of this.frames) this.host.cancelAnimationFrame(id);
    this.frames.clear();
    for (const handle of this.timers.values()) this.host.clearTimeout(handle);
    this.timers.clear();
    return this.counts();
  }
}
