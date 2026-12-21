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
  /** the window's end */
  to: number;
}

/** Days of the engine's year left free at its two ends: a country runs in before its window, and the prices are read a day past it. */
const BEFORE = 7 * DAY;
const AFTER = DAY;

/**
 * The shift for a window, so that all of it lies inside 2025. Round New Year no 364 days do that: the window then stands
 * some weeks earlier in the engine's year. The weekday stays right, the holidays go by the real date (calendar.ts), and
 * the weather is the forecast's.
 */
export function layWindow(from: number, to: number): Laid {
  const n = Math.max(1, Math.ceil((to + AFTER - YEAR_END) / STEP));
  if (from - n * STEP >= YEAR_START + BEFORE) return { shift: n * STEP, to };
  let shift = (n - 1) * STEP;
  while (to + AFTER - shift > YEAR_END) shift += 7 * DAY;
  return { shift, to };
}

export const hourOf2025 = (unix: number, shift: number) => (unix - shift - YEAR_START) / H;
export const iso = (unix: number) => new Date(unix * 1000).toISOString().replace('.000', '');
