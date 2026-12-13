const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** Compact duration, e.g. 45m, 17h, 2d 3h. */
export function formatDuration(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${Math.max(m, 0)}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 && h < 10 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

export function formatPrice(value: number, precision: number): string {
  return value.toFixed(precision);
}

export function formatVolume(value: number | undefined): string {
  if (value === undefined) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(Math.round(value));
}

/** Axis label in UTC: dates for daily+ timeframes or day changes, otherwise HH:MM. */
export function formatAxisTime(time: number, timeframeMs: number, previousTime?: number): string {
  const d = new Date(time);
  const sameDay = previousTime !== undefined && Math.floor(previousTime / DAY_MS) === Math.floor(time / DAY_MS);
  if (timeframeMs >= DAY_MS) {
    return d.getUTCMonth() === 0 && d.getUTCDate() <= 7 && timeframeMs < 7 * DAY_MS
      ? String(d.getUTCFullYear())
      : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  }
  if (!sameDay && previousTime !== undefined) return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** Full UTC timestamp, e.g. "2026-12-13 14:05 UTC" (seconds shown for sub-minute timeframes). */
export function formatFullTime(time: number, timeframeMs = 60_000): string {
  const iso = new Date(time).toISOString();
  if (timeframeMs >= DAY_MS) return iso.slice(0, 10);
  return `${iso.slice(0, 10)} ${iso.slice(11, timeframeMs < 60_000 ? 19 : 16)} UTC`;
}
