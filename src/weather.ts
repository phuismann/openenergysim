/**
 * Weather: the German weather service's point forecasts (DWD MOSMIX_L) laid over the engine's
 * 2025 field, so the country runs under the real sky in the hours they cover.
 *
 * A station's wind is given at 10 m; the engine reads ERA5's wind at 100 m. Each station gets
 * a map from one to the other by quantiles (src/calibrate.ts, config/wind.json); one without a
 * record of its own takes the map of all of them together. By day the air mixes and the wind at 10 m
 * comes near the one at 100 m, by night it falls asleep under it: `daily` is what the map misses of that,
 * a third at a sheltered place in the south, next to nothing at sea.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import type { Engine } from './engine.ts';
import { CACHE, download, pool, readJson, writeWhole } from './net.ts';
import { DAY, H, hourOf2025 } from './time.ts';
import type { SkyFrames } from './types.ts';

const MOS = 'https://opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations';
const DIR = join(CACHE, 'mosmix');
/** Hours kept of each forecast run, and days the runs are kept. */
const HOURS = 90;
const KEEP_DAYS = 9;

export interface WindMap {
  obs: number[];
  era: number[];
}
export interface PlacedStation {
  id: string;
  lon: number;
  lat: number;
  /** m/s: its mean wind at 10 m in a usual year, which says how open the place is */
  mean: number;
  wind?: WindMap;
}
/** What the 100 m wind is of the mapped one, by how open the place is, month (12), every second hour UTC (12) and speed. */
export interface DailyWind {
  /** m/s of a place's mean wind at 10 m that the tables stand at, ascending */
  means: number[];
  /** m/s of the mapped wind that the factors stand at, ascending */
  speeds: number[];
  factor: number[][][][];
}
export interface WindConfig {
  stations: PlacedStation[];
  pooled: WindMap;
  daily: DailyWind;
}

const FIELDS = ['temp', 'ff', 'dd', 'cloud', 'sun', 'rain'] as const;
type Field = (typeof FIELDS)[number];
interface StationRun extends Record<Field, (number | null)[]> {
  id: string;
}
/** One forecast run at every station: hourly from `from`. */
export interface ForecastRun {
  issue: string;
  from: number;
  stations: StationRun[];
}

const issueTime = (issue: string) => Date.UTC(+issue.slice(0, 4), +issue.slice(4, 6) - 1, +issue.slice(6, 8), +issue.slice(8, 10)) / 1000;

function parseForecast(kmz: Uint8Array, id: string): { from: number; run: StationRun } | null {
  const z = unzipSync(kmz);
  const x = strFromU8(z[Object.keys(z)[0]]);
  const t = [...x.matchAll(/<dwd:TimeStep>([^<]*)/g)].map((m) => Date.parse(m[1]) / 1000);
  if (!t.length || t.slice(1, HOURS).some((v, i) => v - t[i] !== H)) return null;
  const el = (name: string, f: (v: number) => number): (number | null)[] => {
    const m = x.match(new RegExp(`elementName="${name}">\\s*<dwd:value>([^<]*)`));
    return (m ? m[1].trim().split(/\s+/) : []).slice(0, HOURS).map((v) => (v === '-' ? null : Math.round(f(Number(v)) * 100) / 100));
  };
  return {
    from: t[0],
    run: { id, temp: el('TTT', (k) => k - 273.15), ff: el('FF', (v) => v), dd: el('DD', (v) => v), cloud: el('N', (v) => v / 100), sun: el('Rad1h', (v) => v / 3.6), rain: el('RR1c', (v) => v) },
  };
}

/** The forecast runs on DWD's server, oldest first (it keeps about two days). */
async function issuesAt(station: string): Promise<string[]> {
  const page = await download(`${MOS}/${station}/kml/`);
  return [...new Set([...strFromU8(page ?? new Uint8Array()).matchAll(/MOSMIX_L_(\d{10})_/g)].map((m) => m[1]))].sort();
}

async function fetchRun(cfg: Pick<WindConfig, 'stations'>, issue: string): Promise<void> {
  const file = join(DIR, `${issue}.json`);
  if (existsSync(file)) return;
  const got: { from: number; run: StationRun }[] = [];
  let failed = 0;
  await pool(
    cfg.stations.map((s) => async () => {
      try {
        const body = await download(`${MOS}/${s.id}/kml/MOSMIX_L_${issue}_${s.id}.kmz`);
        const one = body && parseForecast(body, s.id);
        if (one) got.push(one);
      } catch {
        failed++;
      }
    }),
    8
  );
  // A run still being written to the server has few stations: left for the next time.
  if (got.length < cfg.stations.length * 0.8) {
    console.log(`forecast ${issue}: only ${got.length} of ${cfg.stations.length} stations (${failed} failed), left for the next run`);
    return;
  }
  const from = got[0].from;
  const stations = got.filter((g) => g.from === from).map((g) => g.run).sort((a, b) => (a.id < b.id ? -1 : 1));
  writeWhole(file, JSON.stringify({ issue, from, stations } satisfies ForecastRun));
  console.log(`forecast ${issue}: ${stations.length} stations`);
}

/**
 * Fetch what is new (the runs of 03 and 15 UTC, the oldest there and the newest) and return every
 * run that covers an hour from `from` on, oldest first. With `offline`, what is kept.
 */
export async function forecastRuns(cfg: Pick<WindConfig, 'stations'>, from: number, offline = false): Promise<ForecastRun[]> {
  if (!offline) {
    try {
      const issues = await issuesAt(cfg.stations[0].id);
      for (const [i, s] of issues.entries()) if (s.endsWith('03') || s.endsWith('15') || i === 0 || i === issues.length - 1) await fetchRun(cfg, s);
    } catch (e) {
      console.log(`forecast: the kept runs are used (${String(e).slice(0, 120)})`);
    }
  }
  if (!existsSync(DIR)) return [];
  const out: ForecastRun[] = [];
  for (const f of readdirSync(DIR).filter((n) => /^\d{10}\.json$/.test(n)).sort()) {
    const t = issueTime(f);
    if (t < Date.now() / 1000 - KEEP_DAYS * DAY) rmSync(join(DIR, f));
    else if (t + HOURS * H > from) out.push(readJson<ForecastRun>(join(DIR, f))!);
  }
  return out;
}

export function mapWind({ obs, era }: WindMap, ff: number): number {
  if (ff <= obs[0]) return obs[0] > 0 ? (era[0] * ff) / obs[0] : era[0];
  const n = obs.length - 1;
  if (ff >= obs[n]) return era[n] + (ff - obs[n]) * ((era[n] - era[n - 4]) / Math.max(0.1, obs[n] - obs[n - 4]));
  let i = 0;
  while (obs[i + 1] < ff) i++;
  const k = obs[i + 1] > obs[i] ? (ff - obs[i]) / (obs[i + 1] - obs[i]) : 0;
  return era[i] + (era[i + 1] - era[i]) * k;
}

/** The mapped wind of a real hour, brought to what blows at 100 m at that time of the day and the year. */
export function byDay({ means, speeds, factor }: DailyWind, at: number, wind: number, mean: number): number {
  const time = new Date(at * 1000);
  const month = time.getUTCMonth();
  const step = time.getUTCHours() / 2;
  const [hour, next] = [Math.floor(step), Math.ceil(step) % 12];
  const [m, km] = between(means, mean);
  const [s, ks] = between(speeds, wind);
  const mix = (a: number, b: number, k: number) => a + (b - a) * k;
  const of = (place: number, h: number) => mix(factor[place][month][h][s], factor[place][month][h][s + 1], ks);
  const now = (h: number) => mix(of(m, h), of(m + 1, h), km);
  return wind * mix(now(hour), now(next), step % 1);
}

/** The knot under a value, and how far it is on the way to the next: from 0 to 1, also past both ends. */
function between(knots: number[], x: number): [knot: number, share: number] {
  let i = 0;
  while (i < knots.length - 2 && knots[i + 1] < x) i++;
  return [i, Math.min(1, Math.max(0, (x - knots[i]) / (knots[i + 1] - knots[i])))];
}

const km = (a: PlacedStation, lon: number, lat: number) => Math.hypot((a.lon - lon) * 111.32 * Math.cos(((a.lat + lat) / 2) * (Math.PI / 180)), (a.lat - lat) * 110.57);
const clamp = (x: number, a: number, b: number) => Math.round(Math.min(b, Math.max(a, x)));
const ARRAYS = ['u', 'v', 'temp', 'cloud', 'sun', 'rain'] as const;

/** The engine's weather field, with a way back to 2025's own. */
export class Sky {
  private readonly era: Engine;
  private readonly base: Record<string, Int8Array | Uint8Array>;
  private readonly cfg: WindConfig;
  /** each cell's nearest stations, by the stations a run holds */
  private readonly nearBy = new Map<string, { k: number; w: number }[][]>();

  constructor(era: Engine, cfg: WindConfig) {
    this.era = era;
    this.cfg = cfg;
    this.base = Object.fromEntries(ARRAYS.map((f) => [f, era[f].slice()]));
  }

  /** 2025's field again, then each run over the last, in order, its wind times `windFactor`. */
  lay(runs: ForecastRun[], shift: number, windFactor: number): void {
    for (const f of ARRAYS) this.era[f].set(this.base[f]);
    for (const r of runs) this.layOne(r, shift, windFactor);
  }

  /** What lies in the field from a real hour on, as the published file holds it. */
  frames(from: number, hours: number, shift: number): SkyFrames {
    const { era } = this;
    const first = hourOf2025(from, shift);
    const cut = (arr: Int8Array | Uint8Array, every: number) => {
      const a = first / every;
      if (!Number.isInteger(a)) throw new Error(`the run's first hour is not on a ${every} hour frame`);
      // One frame past the end, where there is one, so the last hours have something to move towards.
      const b = Math.min(arr.length / era.cells, a + Math.ceil(hours / every) + 1);
      return { everyHours: every, frames: b - a, bytes: Buffer.from(arr.slice(a * era.cells, b * era.cells).buffer).toString('base64') };
    };
    const { bytes: u, ...wind } = cut(era.u, era.windStep);
    const { bytes: cover, ...cloud } = cut(era.cloud, era.slowStep);
    const { bytes: fall, ...rain } = cut(era.rain, era.slowStep);
    const { bytes: light, ...sun } = cut(era.sun, 1);
    return { north: era.north, west: era.west, step: era.step, rows: era.rows, cols: era.cols, wind: { ...wind, u, v: cut(era.v, era.windStep).bytes }, cloud: { ...cloud, cover }, rain: { ...rain, fall }, sun: { ...sun, light } };
  }

  /** The nearest four stations, weighed by inverse distance squared. */
  private near(at: PlacedStation[]): { k: number; w: number }[][] {
    const key = at.map((p) => p.id).join();
    let near = this.nearBy.get(key);
    if (!near) {
      const { era } = this;
      near = Array.from({ length: era.cells }, (_, cell) => {
        const lat = era.north - Math.floor(cell / era.cols) * era.step;
        const lon = era.west + (cell % era.cols) * era.step;
        return at.map((p, k) => ({ k, d: km(p, lon, lat) })).sort((a, b) => a.d - b.d).slice(0, 4).map(({ k, d }) => ({ k, w: 1 / Math.max(1, d) ** 2 }));
      });
      this.nearBy.set(key, near);
    }
    return near;
  }

  private layOne(run: ForecastRun, shift: number, windFactor: number): void {
    const era = this.era;
    const { cells } = era;
    const placed = new Map(this.cfg.stations.map((s) => [s.id, s]));
    const st = run.stations.filter((s) => placed.has(s.id));
    const at = st.map((s) => placed.get(s.id)!);
    const near = this.near(at);
    const hours = Math.max(...st.map((s) => s.temp.length));
    const wind100 = st.map((s, k) => s.ff.map((v, i) => (v === null ? null : windFactor * byDay(this.cfg.daily, run.from + i * H, mapWind(at[k].wind ?? this.cfg.pooled, v), at[k].mean))));
    const mix = (cell: number, value: (k: number) => number | null | undefined): number => {
      let sum = 0;
      let ws = 0;
      for (const { k, w } of near[cell]) {
        const v = value(k);
        if (v === null || v === undefined || !Number.isFinite(v)) continue;
        sum += v * w;
        ws += w;
      }
      return ws ? sum / ws : NaN;
    };
    const field = (f: Field, i: number) => (k: number) => st[k][f][i];
    for (let i = 0; i < hours; i++) {
      const h = Math.round(hourOf2025(run.from + i * H, shift));
      if (h < 0) continue;
      if (h % era.windStep === 0 && (h / era.windStep) * cells < era.u.length)
        for (let c = 0, o = (h / era.windStep) * cells; c < cells; c++) {
          const speed = mix(c, (k) => wind100[k][i]);
          // The direction is a mean of unit vectors, the speed set after.
          const part = (f: (a: number) => number) =>
            mix(c, (k) => {
              const d = st[k].dd[i];
              return d === null || d === undefined ? null : -f((d * Math.PI) / 180);
            });
          const ux = part(Math.sin);
          const vy = part(Math.cos);
          const norm = Math.hypot(ux, vy) || 1;
          if (!Number.isFinite(speed) || !Number.isFinite(norm)) continue;
          era.u[o + c] = clamp((speed * ux) / norm / 0.5, -127, 127);
          era.v[o + c] = clamp((speed * vy) / norm / 0.5, -127, 127);
        }
      if (h % era.slowStep === 0 && (h / era.slowStep) * cells < era.temp.length)
        for (let c = 0, o = (h / era.slowStep) * cells; c < cells; c++) {
          const t = mix(c, field('temp', i));
          const cl = mix(c, field('cloud', i));
          const rain = Array.from({ length: era.slowStep }, (_, j) => mix(c, field('rain', i + j + 1))).filter(Number.isFinite);
          if (Number.isFinite(t)) era.temp[o + c] = clamp(t / 0.5, -127, 127);
          if (Number.isFinite(cl)) era.cloud[o + c] = clamp(cl * 200, 0, 200);
          if (rain.length) era.rain[o + c] = clamp(rain.reduce((a, b) => a + b, 0) / rain.length / 0.1, 0, 255);
        }
      // The sun's frame of an hour is its mean, which the step at the hour's end reports.
      if ((h + 1) * cells <= era.sun.length)
        for (let c = 0; c < cells; c++) {
          const s = mix(c, field('sun', i + 1));
          if (Number.isFinite(s)) era.sun[h * cells + c] = clamp(s / 4, 0, 255);
        }
    }
  }
}
