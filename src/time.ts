/**
 * Real time laid on the engine's year. The engine replays 2025, so a real moment stands a whole
 * number of weeks earlier (364 days, or 728 and so on): the same weekday, a day or two off the season.
 */
export const H = 3600;
export const DAY = 86400;
export const YEAR_START = Date.UTC(2025, 0, 1) / 1000;
const YEAR_END = Date.UTC(2026, 0, 1) / 1000;
const STEP = 364 * DAY;

export interface Laid {
  shift: number;
  /** the window's end, cut where 2025 ends before the next shift can start */
  to: number;
}

/** The shift for a window, so that all of it lies inside 2025. A few days a year it is cut short. */
export function layWindow(from: number, to: number): Laid {
  const n = Math.max(1, Math.ceil((to - YEAR_END) / STEP));
  if (from - n * STEP >= YEAR_START) return { shift: n * STEP, to };
  const shift = (n - 1) * STEP;
  return { shift, to: Math.min(to, YEAR_END + shift) };
}

export const hourOf2025 = (unix: number, shift: number) => (unix - shift - YEAR_START) / H;
export const iso = (unix: number) => new Date(unix * 1000).toISOString().replace('.000', '');
