import type { Tick } from '../../src/core/types.ts';

export const SEC = 1_000;
export const MIN = 60_000;
/** 2026-01-05 14:00:00 UTC, aligned to every timeframe up to 1h. */
export const T0 = Date.UTC(2026, 0, 5, 14, 0, 0);

export function tick(time: number, price: number, extra: Partial<Tick> = {}): Tick {
  return { time, price, ...extra };
}

/** Deterministic PRNG (mulberry32) for fuzz/property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: T[], random: () => number): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
