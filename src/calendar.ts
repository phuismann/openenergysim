/**
 * The country's days off by their real date. The engine replays 2025, and a real day stands in it on the same weekday
 * but one or more days off the date: its own calendar would put Christmas on the wrong day, and Easter weeks away.
 *
 * On a holiday the load is a Sunday's. On the days round one, and between the years, many works stand still: `away` is
 * how far a working day's load comes down towards a Saturday's, 1 for all of the way and more where it falls further.
 */
import type { Engine } from './engine.ts';
import { DAY, YEAR_START } from './time.ts';

/** Days from Easter Sunday, and dates, that a state has off beside the whole country. */
const EVERYWHERE = [-2, 1, 39, 50, '01-01', '05-01', '10-03', '12-25', '12-26'] as const;
const REFORMATION = '10-31';
const ALL_SAINTS = '11-01';
const CORPUS_CHRISTI = 60;
const REPENTANCE = 'repentance';
const BY_STATE: Record<string, readonly (number | string)[]> = {
  'DE-BW': ['01-06', CORPUS_CHRISTI, ALL_SAINTS],
  'DE-BY': ['01-06', CORPUS_CHRISTI, '08-15', ALL_SAINTS],
  'DE-BE': ['03-08'],
  'DE-BB': [REFORMATION],
  'DE-HB': [REFORMATION],
  'DE-HH': [REFORMATION],
  'DE-HE': [CORPUS_CHRISTI],
  'DE-MV': ['03-08', REFORMATION],
  'DE-NI': [REFORMATION],
  'DE-NW': [CORPUS_CHRISTI, ALL_SAINTS],
  'DE-RP': [CORPUS_CHRISTI, ALL_SAINTS],
  'DE-SL': [CORPUS_CHRISTI, '08-15', ALL_SAINTS],
  'DE-SN': [REFORMATION, REPENTANCE],
  'DE-ST': ['01-06', REFORMATION],
  'DE-SH': [REFORMATION],
  'DE-TH': ['09-20', REFORMATION],
};

/**
 * Between the years, by date: the mean of the winters from 2022/23 to 2025/26 (Energy-Charts), each beside the working
 * days of its own December and January, with the temperature's part taken out as the engine reckons it. The 20th and 21st
 * come from the eleven winters since 2015/16, on the measure of the 22nd: in the last four they were working days five times.
 */
export const WINTER: Record<string, number> = {
  '12-20': 0.25, '12-21': 0.4, '12-22': 0.5, '12-23': 0.85, '12-24': 1.6, '12-27': 1.3, '12-28': 0.9, '12-29': 0.95, '12-30': 1.1, '12-31': 1.5,
  '01-02': 0.7, '01-03': 0.5, '01-04': 0.1, '01-05': 0.3, '01-06': 0.4,
};
/** The load of a day off from Christmas Eve to New Year's Day, of a usual one: the works that run through a Sunday stand still too. */
export const QUIET = 0.94;
const isQuiet = (date: string) => date >= '12-24' || date === '01-01';
/** A single working day between a holiday and a weekend. */
export const BRIDGE = 0.6;

/** Easter Sunday, in seconds (Gauss, as Lichtenberg put it). */
export function easter(year: number): number {
  const k = Math.floor(year / 100);
  const m = 15 + Math.floor((3 * k + 3) / 4) - Math.floor((8 * k + 13) / 25);
  const s = 2 - Math.floor((3 * k + 3) / 4);
  const a = year % 19;
  const d = (19 * a + m) % 30;
  const r = Math.floor((d + Math.floor(a / 11)) / 29);
  const og = 21 + d - r;
  const sz = 7 - ((year + Math.floor(year / 4) + s) % 7);
  const oe = 7 - ((og - sz) % 7);
  // Counted from the first of March.
  return Date.UTC(year, 2, og + oe) / 1000;
}

const dateOf = (at: number) => new Date(at * 1000).toISOString().slice(5, 10);
const weekdayOf = (at: number) => new Date(at * 1000).getUTCDay();

/** Is the day that begins at `at` (UTC) one that the state has off? */
export function isHoliday(state: string, at: number): boolean {
  const year = new Date(at * 1000).getUTCFullYear();
  const fromEaster = Math.round((at - easter(year)) / DAY);
  return [...EVERYWHERE, ...(BY_STATE[state] ?? [])].some((x) =>
    typeof x === 'number' ? x === fromEaster
    // The Wednesday before 23 November.
    : x === REPENTANCE ? weekdayOf(at) === 3 && dateOf(at) >= '11-16' && dateOf(at) <= '11-22'
    : x === dateOf(at));
}

/** How far the load of a working day comes down towards a Saturday's, or null on a day like any other. */
export function awayOn(state: string, at: number): number | null {
  const winter = WINTER[dateOf(at)];
  if (winter !== undefined) return winter;
  const day = weekdayOf(at);
  return (day === 5 && isHoliday(state, at - DAY)) || (day === 1 && isHoliday(state, at + DAY)) ? BRIDGE : null;
}

/** Give every state of an opened country the days off of the real year that `shift` lays on the engine's. */
export function keepCalendar(co: Engine, shift: number): void {
  for (const r of co.regions) {
    const own = r.engine.calendar;
    if (!own) throw new Error('the engine keeps no calendar: rebuild it with npm run engine');
    const holidays: number[] = [];
    const away: number[] = [...own.away];
    for (let d = 0; d < away.length; d++) {
      const at = YEAR_START + d * DAY + shift;
      if (isHoliday(r.def.id, at)) holidays.push(d);
      // The engine's own days between the years go: they stand by 2025's dates.
      if (WINTER[dateOf(YEAR_START + d * DAY)] !== undefined) away[d] = 0;
      away[d] = awayOn(r.def.id, at) ?? away[d];
    }
    r.engine.calendar = { ...own, holidays: [holidays], away };
    const loadAt = r.engine.loadAt?.bind(r.engine);
    if (!loadAt) continue;
    const off = away.map((_, d) => {
      const at = YEAR_START + d * DAY + shift;
      return isQuiet(dateOf(at)) && (holidays.includes(d) || weekdayOf(at) % 6 === 0);
    });
    r.engine.loadAt = (clock: number) => loadAt(clock) * (off[Math.floor(clock / 1440) % 365] ? QUIET : 1);
  }
}
