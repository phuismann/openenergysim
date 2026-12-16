/**
 * The finished days: what was measured, what the model had made of it, and a few figures more, one
 * record a day. The newest of them go out as days.json.
 *
 * A day runs from midnight to midnight in Germany, but a run begins at midnight UTC. So every run writes
 * down its first day hour by hour (`keepDay`, the model's last word on it), and a finished day is put
 * together from those. A record is made again while its hours are still fetched, about a week, because the
 * operators correct their figures for some days. After that it stays as it is.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { score, type Hourly, type Measured } from './measured.ts';
import { CACHE, download, readJson, sleep, writeWhole } from './net.ts';
import { DAY, H, iso } from './time.ts';
import { SERIES, type DayRecord, type DaysFile, type RunFile, type SeriesKey, type UnitsFile } from './types.ts';

const HISTORY = join(CACHE, 'history');
const RECORDS = join(CACHE, 'days');
/** Days of the model's own past that are kept hour by hour, and finished days that go out. */
const KEEP_DAYS = 21;
const SHOWN = 31;
/** With fewer hours of a day than this the model has no result for it. */
const ENOUGH = 20;
/** Hours that may be missing from what was measured, once half a day has gone by and nobody sent them. */
const GAPS = 3;
const LATE = 12 * H;

// ------------------------------------------------------------------ the model's own past, by day UTC

/** What a run made of its first day, hour by hour. */
export interface Kept {
  gridVersion: string;
  series: Record<SeriesKey, (number | null)[]>;
  /** MW into Germany, by neighbour */
  borders: Record<string, (number | null)[]>;
  /** MW of wind and sun held back, by the place's name */
  held: Record<string, number[]>;
}

const dayFile = (day: number) => join(HISTORY, `${iso(day).slice(0, 10)}.json`);

/** Keep what the model made on the day a run begins with. */
export function keepDay(run: RunFile): void {
  const day = Date.parse(run.from) / 1000;
  const first = <T>(list: T[]) => list.slice(0, 24);
  const held: Kept['held'] = {};
  first(run.relief.held).forEach((list, h) => {
    for (let i = 0; i < list.length; i += 3) (held[run.relief.places[list[i]][1]] ??= new Array(24).fill(0))[h] += list[i + 1];
  });
  const sides = <K extends string>(all: Record<K, { model: (number | null)[] }>) => Object.fromEntries(Object.entries<{ model: (number | null)[] }>(all).map(([k, p]) => [k, first(p.model)])) as Record<K, (number | null)[]>;
  const kept: Kept = { gridVersion: run.gridVersion, series: sides(run.series), borders: sides(run.borders), held };
  writeWhole(dayFile(day), JSON.stringify(kept));
  for (const f of readdirSync(HISTORY)) if (Date.parse(f.slice(0, 10)) / 1000 < day - KEEP_DAYS * DAY) rmSync(join(HISTORY, f));
}

const keptDay = (day: number): Kept | null => readJson<Kept>(dayFile(day));

/** What the model made from `from` to `to`, by source, for units.json. A day it did not run is null. */
export function past(from: number, to: number): UnitsFile['model'] {
  const days = Math.max(0, Math.round((to - from) / DAY));
  const series: UnitsFile['model']['series'] = {};
  for (let d = 0; d < days; d++) {
    const kept = keptDay(from + d * DAY);
    if (kept) for (const k of SERIES) (series[k] ??= new Array(days * 24).fill(null)).splice(d * 24, 24, ...kept.series[k]);
  }
  return { from: iso(from), hours: days * 24, series };
}

// ------------------------------------------------------------------ the days of the calendar

const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The date in Germany at a time: 2026-12-15. */
export const dateOf = (unix: number): string => calendar.format(unix * 1000);

/** The midnight a date begins with in Germany: an hour before the one in UTC, in summer two. */
export function midnight(date: string): number {
  const utc = Date.parse(date) / 1000;
  return dateOf(utc - 2 * H) === date ? utc - 2 * H : utc - H;
}

export interface Day {
  date: string;
  from: number;
  /** 23 or 25 when the clocks change */
  hours: number;
}

/** The days in Germany that lie whole in [since, until), oldest first. */
export function daysIn(since: number, until: number): Day[] {
  const out: Day[] = [];
  for (let from = midnight(dateOf(since)); ; ) {
    const next = midnight(dateOf(from + 36 * H));
    if (next > until) return out;
    if (from >= since) out.push({ date: dateOf(from), from, hours: (next - from) / H });
    from = next;
  }
}

// ------------------------------------------------------------------ a day's record

/**
 * g of CO2 with each kWh of electricity from these, by the Federal Environment Agency: Umweltbundesamt,
 * Climate Change 16/2026, table 4 (2025, preliminary). What other plants burn is not in it.
 */
export const CO2 = { lignite: 1119, coal: 860, gas: 394 } as const;

/** g of CO2 from lignite, hard coal and gas for each kWh made in Germany, from what each made, the load and the net imports. */
export const co2Of = (x: Record<SeriesKey, number>): number => (Object.entries(CO2) as [SeriesKey, number][]).reduce((a, [k, g]) => a + g * x[k], 0) / (x.load - x.net);

/** The same over the hours that are known. */
function co2(s: Record<SeriesKey, Hourly>, hours: number[]): number | null {
  const known = hours.filter((h) => ([...Object.keys(CO2), 'load', 'net'] as SeriesKey[]).every((k) => s[k].has(h)));
  const x = Object.fromEntries(SERIES.map((k) => [k, known.reduce((a, h) => a + (s[k].get(h) ?? 0), 0)])) as Record<SeriesKey, number>;
  return x.load - x.net > 0 ? Math.round(co2Of(x)) : null;
}

/** A day's record without its frequency, or null while too little of it is measured. `now`: unix time. */
export function recordOf(d: Day, m: Pick<Measured, 'series' | 'borders'>, kept: (day: number) => Kept | null, now: number): Omit<DayRecord, 'frequency'> | null {
  const hours = Array.from({ length: d.hours }, (_, i) => d.from + i * H);
  const known = Math.min(...SERIES.map((k) => hours.filter((h) => m.series[k].has(h)).length));
  if (known < d.hours && (known < d.hours - GAPS || now < d.from + d.hours * H + LATE)) return null;

  const days = new Map<number, Kept | null>();
  const at = (h: number): [Kept | null, number] => {
    const day = Math.floor(h / DAY) * DAY;
    if (!days.has(day)) days.set(day, kept(day));
    return [days.get(day)!, (h - day) / H];
  };
  const made = (pick: (k: Kept) => (number | null)[] | undefined): Hourly =>
    new Map(
      hours.flatMap((h) => {
        const [k, i] = at(h);
        const v = k && pick(k)?.[i];
        return typeof v === 'number' ? [[h, v] as const] : [];
      })
    );
  const ran = made((k) => k.series.load).size >= ENOUGH;
  const none: Hourly = new Map();
  const model = Object.fromEntries(SERIES.map((k) => [k, ran ? made((x) => x.series[k]) : none])) as Record<SeriesKey, Hourly>;

  const line = (s: Hourly, digits = 0) => hours.map((h) => (s.has(h) ? Math.round(s.get(h)! * 10 ** digits) / 10 ** digits : null));
  const sum = (s: Hourly) => (s.size ? Math.round(hours.reduce((a, h) => a + (s.get(h) ?? 0), 0)) : null);
  const held = new Map<string, number>();
  if (ran) for (const h of hours) for (const [name, mw] of Object.entries(at(h)[0]?.held ?? {})) held.set(name, (held.get(name) ?? 0) + mw[at(h)[1]]);
  return {
    date: d.date,
    from: iso(d.from),
    hours: d.hours,
    gridVersion: ran ? at(hours.at(-1)!)[0]?.gridVersion ?? null : null,
    series: Object.fromEntries(SERIES.map((k) => [k, { model: line(model[k], k === 'price' ? 1 : 0), measured: line(m.series[k], k === 'price' ? 1 : 0), score: score(model[k], m.series[k], d.from, d.from + d.hours * H) }])) as DayRecord['series'],
    borders: Object.fromEntries(Object.entries(m.borders).map(([id, s]) => [id, [sum(new Map(hours.flatMap((h) => (s.has(h) ? [[h, s.get(h)!] as const] : [])))), ran ? sum(made((k) => k.borders[id])) : null]])),
    held: hours.map((h) => {
      const [k, i] = at(h);
      return ran && k ? Object.values(k.held).reduce((a, mw) => a + mw[i], 0) : null;
    }),
    heldMost: [...held].map(([name, mwh]): [string, number] => [name, Math.round(mwh)]).filter(([, mwh]) => mwh > 0).sort((a, b) => b[1] - a[1]).slice(0, 3),
    co2: { measured: co2(m.series, hours), model: ran ? co2(model, hours) : null, hourly: hours.map((h) => co2(m.series, [h])) },
  };
}

/** The lowest and the highest second of the grid's frequency in a day, measured in Freiburg; null where it cannot be had. */
async function frequencyOf(d: Day): Promise<DayRecord['frequency']> {
  try {
    const body = await download(`https://api.energy-charts.info/frequency?region=DE-Freiburg&start=${iso(d.from)}&end=${iso(d.from + d.hours * H - 1)}`, 1);
    if (!body) return null;
    const { unix_seconds: at, data } = JSON.parse(Buffer.from(body).toString('utf8')) as { unix_seconds: number[]; data: (number | null)[] };
    // Most of the day must be there, or its lowest second may be one of those missing.
    if (data.filter((v) => v !== null).length < 0.9 * d.hours * H) return null;
    const end = (sign: 1 | -1): [number, string] => {
      const i = data.reduce<number>((a, v, j) => (v !== null && (a < 0 || v * sign > data[a]! * sign) ? j : a), -1);
      return [Math.round(data[i]! * 1000) / 1000, iso(at[i])];
    };
    return { low: end(-1), high: end(1) };
  } catch (e) {
    console.log(`days: no frequency for ${d.date} (${String(e).slice(0, 120)})`);
    return null;
  }
}

/** The API allows two calls a minute to one endpoint. */
const FREQUENCY_GAP_MS = 31_000;

/**
 * Bring the records of the days in [since, until) up to date and return the file with the newest ones, or
 * null before the first day is finished. A day's frequency is asked for while it is new; with `all`, every
 * day's that has none.
 */
export async function daysFile(m: Measured, since: number, until: number, credits: string[], offline: boolean, all = false): Promise<DaysFile | null> {
  const now = Date.now() / 1000;
  const file = (date: string) => join(RECORDS, `${date}.json`);
  let asked = 0;
  for (const d of daysIn(since, until)) {
    const r = recordOf(d, m, keptDay, now);
    if (!r) continue;
    let frequency = readJson<DayRecord>(file(d.date))?.frequency ?? null;
    if (!frequency && !offline && (all || now < d.from + d.hours * H + 2 * DAY)) {
      if (asked++) await sleep(FREQUENCY_GAP_MS);
      frequency = await frequencyOf(d);
    }
    writeWhole(file(d.date), JSON.stringify({ ...r, frequency } satisfies DayRecord));
  }
  const dates = existsSync(RECORDS) ? readdirSync(RECORDS).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(-SHOWN) : [];
  if (!dates.length) return null;
  return { contract: 1, kind: 'days', generatedAt: new Date().toISOString(), credits, days: dates.map((f) => readJson<DayRecord>(join(RECORDS, f))!) };
}
