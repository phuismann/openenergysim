/**
 * What each power plant really made, unit by unit. SMARD.de (Bundesnetzagentur, CC BY 4.0) shows it
 * for units of 100 MW and more. The operators have five days to publish it, so it is never of today.
 *
 * SMARD's units are set beside this project's plants by place, source and name, and go out with
 * what the model made in the days before the run file begins, so a page can lay one over the other.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE, download, pool, readJson, writeWhole } from './net.ts';
import { DAY, H, iso } from './time.ts';
import type { Dataset, Plant, PlantUnit, SeriesKey, UnitsFile } from './types.ts';

const SMARD = 'https://www.smard.de/app';
const DIR = join(CACHE, 'units');
const HISTORY = join(CACHE, 'history');
/** New values come once a day: asked for twice. */
const ASK_EVERY = 12 * H;
/** Days of real output that go out, back from the newest. */
const DAYS = 8;
/** A unit further than this from a plant is not part of it, km. */
const SITE_KM = 1.5;
/** Days of the model's own past that are kept. */
const KEEP_DAYS = 21;

interface Block {
  id: string;
  name: string;
  productionId: number | null;
  commissioning: number | null;
  status: string;
  power: number;
  resource: string;
  chp: string;
}
interface Site {
  name: string;
  company: string;
  city: string;
  regionId: string;
  /** latitude, longitude */
  coordinates: [number, number];
  blocks: Block[];
}
interface Kept {
  at: number;
  sites: Site[];
  /** unix hour by unix hour from `from`, by SMARD's number of the series */
  from: number;
  hours: number;
  out: Record<string, (number | null)[]>;
}

const json = async <T>(url: string): Promise<T | null> => {
  const body = await download(url, 2);
  return body && (JSON.parse(Buffer.from(body).toString('utf8')) as T);
};
const gone = (b: Block) => /endgültig stillgelegt/i.test(b.status);

/** Ask SMARD for its plants and for the last two weeks of every unit still there. */
async function ask(now: number): Promise<Kept> {
  const [found, words, weeks] = await Promise.all([
    json<{ plants: Site[] }>(`${SMARD}/power_plant_data/power_plant_metadata.json`),
    json<Record<string, string>>(`${SMARD}/assets/translations/lang-de.json`),
    // Every series is cut into the same weeks: this one, gas in Germany, says where they begin.
    json<{ timestamps: number[] }>(`${SMARD}/chart_data/4071/DE/index_hour.json`),
  ]);
  if (!found?.plants?.length || !weeks?.timestamps?.length) throw new Error('SMARD gave no plants');
  const say = (key: string) => words?.[key] ?? key.replace(/^KW-[^.]*\./, '');
  const sites = found.plants
    .filter((p) => Array.isArray(p.coordinates))
    .map((p): Site => ({
      name: say(p.name),
      company: p.company,
      city: say(p.city),
      regionId: p.regionId,
      coordinates: p.coordinates,
      blocks: p.blocks.map((b): Block => ({ id: b.id, name: say(b.name), productionId: b.productionId, commissioning: b.commissioning, status: say(b.status), power: b.power, resource: say(b.resource), chp: say(b.chp) })).filter((b) => !gone(b)),
    }))
    .filter((p) => p.blocks.length);
  const files = weeks.timestamps.filter((t) => t / 1000 > now - 16 * DAY);
  const values = new Map<string, Map<number, number>>();
  await pool(
    sites.flatMap((p) =>
      p.blocks
        .filter((b) => b.productionId)
        .flatMap((b) =>
          files.map((week) => async () => {
            const s = await json<{ series: [number, number | null][] }>(`${SMARD}/chart_data/${b.productionId}/${p.regionId}/${b.productionId}_${p.regionId}_hour_${week}.json`);
            const id = String(b.productionId);
            for (const [ms, v] of s?.series ?? []) if (v !== null) (values.get(id) ?? values.set(id, new Map()).get(id)!).set(ms / 1000, v);
          })
        )
    ),
    5
  );
  const last = Math.max(...[...values.values()].flatMap((v) => [...v.keys()]));
  if (!Number.isFinite(last)) throw new Error('SMARD gave no output');
  const hours = DAYS * 24;
  const from = last + H - hours * H;
  const out: Kept['out'] = {};
  for (const [id, v] of values) {
    const line = Array.from({ length: hours }, (_, i) => v.get(from + i * H) ?? null).map((x) => (x === null ? null : Math.round(x)));
    if (line.some((x) => x !== null)) out[id] = line;
  }
  return { at: now, sites, from, hours, out };
}

/** SMARD's units as kept, asked for anew when they are half a day old. Null when there never were any. */
async function keptUnits(offline: boolean): Promise<Kept | null> {
  const file = join(DIR, 'smard.json');
  const kept = readJson<Kept>(file);
  const now = Date.now() / 1000;
  if (offline || (kept && now - kept.at < ASK_EVERY)) return kept;
  try {
    const next = await ask(now);
    writeWhole(file, JSON.stringify(next));
    return next;
  } catch (e) {
    console.log(`units: kept from before (${String(e).slice(0, 120)})`);
    return kept;
  }
}

// ------------------------------------------------------------------ which plant a unit is part of

/** The register's word for a source, and what this project may call the same plant. */
const FUELS: Record<string, string[]> = {
  Braunkohle: ['lignite'],
  Steinkohle: ['coal'],
  Erdgas: ['gas', 'other'],
  Pumpspeicher: ['pumped'],
  Wasserkraft: ['hydro'],
  Biomasse: ['biomass'],
  Mineralölprodukte: ['oil'],
  Abfall: ['waste'],
  Batteriespeicher: ['battery'],
  // Steel works' gases and steam turbines: the two lists sort these differently.
  Wärme: ['gas', 'other', 'waste', 'biomass'],
  'Sonstige konventionelle Energieträger': ['other', 'gas'],
};
const km = (a: Plant, [lat, lon]: [number, number]) => Math.hypot((a.lon - lon) * 111.32 * Math.cos((lat * Math.PI) / 180), (a.lat - lat) * 110.57);
/** The words of a name, letters and numbers apart: "GuD2" is a "gud" and a "2". */
const words = (s: string) =>
  new Set((s.toLowerCase().replaceAll('ß', 'ss').normalize('NFD').replace(/\p{M}/gu, '').match(/[a-z]+|\d+/g) ?? []).filter((w) => !/^(kraftwerk|heizkraftwerk|kw|hkw|block|maschine|gmbh|turbine)$/.test(w)));
/** A letter or a number, such as the C of "Block C": it tells a site's plants apart. */
const isMark = (w: string) => /^(\d+|[a-z])$/.test(w);
/** A plant takes units up to this much of its power: the two lists do not round alike. */
const ROOM = 1.2;

/**
 * The plant a unit belongs to, or null. Of the plants at its place that run on its source and still
 * have room for it, the one whose name shares the most with the unit's. Where there are several and
 * none shares a word or its power, the unit is of a plant the dataset does not hold.
 */
export function plantOf(site: Pick<Site, 'name' | 'city' | 'coordinates'>, unit: Pick<Block, 'name' | 'power' | 'resource'>, plants: Plant[], taken: Map<string, number>): Plant | null {
  const fuels = FUELS[unit.resource] ?? [];
  const here = plants.filter((p) => fuels.includes(p.fuel) && km(p, site.coordinates) <= SITE_KM);
  const own = words(unit.name);
  const around = new Set([...words(site.name), ...words(site.city)]);
  let best: Plant | null = null;
  let top = -Infinity;
  for (const p of here) {
    if ((taken.get(p.id) ?? 0) + unit.power > ROOM * p.mw) continue;
    let shared = 0;
    for (const w of words(p.name)) shared += own.has(w) ? (isMark(w) ? 3 : 1) : around.has(w) ? (isMark(w) ? 2 : 1) : 0;
    const alike = 1 - Math.abs(p.mw - unit.power) / Math.max(p.mw, unit.power);
    if (!shared && alike < 0.95 && here.length > 1) continue;
    const score = shared + 2 * alike - km(p, site.coordinates) - fuels.indexOf(p.fuel);
    if (score > top) [best, top] = [p, score];
  }
  return best;
}

const statusOf = (b: Block): PlantUnit['status'] => (/vorläufig stillgelegt/i.test(b.status) ? 'paused' : /reserve|Betriebsmittel/i.test(b.status) ? 'reserve' : 'running');

/** The units of every plant that has any in SMARD, the largest first. */
export function unitsOf(sites: Site[], plants: Plant[], out: Kept['out']): UnitsFile['plants'] {
  const taken = new Map<string, number>();
  const found: UnitsFile['plants'] = {};
  const all = sites.flatMap((site) => site.blocks.map((b) => ({ site, b }))).sort((x, y) => y.b.power - x.b.power);
  for (const { site, b } of all) {
    const p = plantOf(site, b, plants, taken);
    if (!p) continue;
    taken.set(p.id, (taken.get(p.id) ?? 0) + b.power);
    const line = b.productionId ? out[b.productionId] : undefined;
    (found[p.id] ??= { company: site.company, units: [] }).units.push({
      name: b.name,
      mw: Math.round(b.power * 10) / 10,
      since: b.commissioning ?? 0,
      status: statusOf(b),
      heat: b.chp === 'Ja',
      ...(line ? { out: line } : {}),
    });
  }
  return found;
}

// ------------------------------------------------------------------ the model's own past

/** Keep what the model made on the day a run begins with: its last word on that day. */
export function keepDay(day: number, series: Partial<Record<SeriesKey, (number | null)[]>>): void {
  writeWhole(join(HISTORY, `${iso(day).slice(0, 10)}.json`), JSON.stringify(Object.fromEntries(Object.entries(series).map(([k, v]) => [k, v!.slice(0, 24)]))));
  for (const f of readdirSync(HISTORY)) if (Date.parse(f.slice(0, 10)) / 1000 < day - KEEP_DAYS * DAY) rmSync(join(HISTORY, f));
}

/** What the model made from `from` to `to`, by source. A day it did not run is null. */
function past(from: number, to: number): UnitsFile['model'] {
  const days = Math.max(0, Math.round((to - from) / DAY));
  const series: UnitsFile['model']['series'] = {};
  for (let d = 0; d < days; d++) {
    const file = join(HISTORY, `${iso(from + d * DAY).slice(0, 10)}.json`);
    const kept = existsSync(file) ? readJson<Partial<Record<SeriesKey, (number | null)[]>>>(file) : null;
    for (const [k, v] of Object.entries(kept ?? {}) as [SeriesKey, (number | null)[]][]) (series[k] ??= new Array(days * 24).fill(null)).splice(d * 24, 24, ...v);
  }
  return { from: iso(from), hours: days * 24, series };
}

/** The file for a page, or null when SMARD never answered. `runFrom`: the first hour of the run file. */
export async function unitsFile(d: Dataset, runFrom: number, offline: boolean, credits: string[]): Promise<UnitsFile | null> {
  const kept = await keptUnits(offline);
  if (!kept) return null;
  return {
    contract: 1,
    kind: 'units',
    generatedAt: new Date().toISOString(),
    credits,
    gridVersion: d.version,
    from: iso(kept.from),
    hours: kept.hours,
    plants: unitsOf(kept.sites, d.plants, kept.out),
    model: past(Math.floor(kept.from / DAY) * DAY, runFrom),
  };
}
