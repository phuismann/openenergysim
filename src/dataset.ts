/** Read data/: the grid and the plants as GeoJSON, and the corrections laid over them. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './engine.ts';
import { EDITABLE, kindOf, VOLTAGE, type Correction, type Dataset, type Line, type LngLat, type Plant, type Station } from './types.ts';

const DATA = join(ROOT, 'data');
type Feature = { type: 'Feature'; id: string; geometry: { type: string; coordinates: unknown }; properties: Record<string, unknown> };

/** A FeatureCollection with one feature a line, so a change shows as one line in a diff. */
export function writeGeojson(file: string, features: Feature[], extra: Record<string, unknown>): void {
  const head = JSON.stringify({ type: 'FeatureCollection', ...extra }).slice(0, -1);
  writeFileSync(join(DATA, file), `${head},"features":[\n${features.map((f) => JSON.stringify(f)).join(',\n')}\n]}\n`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = (file: string): any => JSON.parse(readFileSync(join(DATA, file), 'utf8'));

export function readCorrection(path: string): Correction {
  const id = path.replace(/\\/g, '/').split('/').pop()!.replace(/\.json$/, '');
  return { by: '', source: '', ...JSON.parse(readFileSync(path, 'utf8')), id };
}

export function readCorrections(): Correction[] {
  const dir = join(DATA, 'corrections');
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => readCorrection(join(dir, f)));
}

/**
 * Built each year since the middle of 2025, whose fleet the engine has, as a share of that: installed power by Energy-Charts
 * (CC BY 4.0), December 2026 against the mean of 2025. Panels 122.9 GW (100.6), wind on land 72.9 GW (65.7), at sea 11.8 GW (9.2).
 */
const BUILT = { solar: 0.151, wind_onshore: 0.075, wind_offshore: 0.192 };
const FLEET_OF = Date.UTC(2025, 6, 1) / 1000;
/** MW of that fleet. */
export const FLEET = { solar: 100_600, wind_onshore: 65_700, wind_offshore: 9_200 };

/** A farm of data/plants/sea.json. */
export interface SeaFarm {
  name: string;
  mw: number;
  station: string;
  district?: string;
  from?: string;
  full?: string;
}

/** The farms at sea that feed in on a day, by substation. One that is being built grows evenly from its first power on until it stands whole. */
export function seaOf(farms: SeaFarm[], stations: Station[], unix: number): Dataset['sea'] {
  const out: Dataset['sea'] = [];
  const day = (s: string): number => Date.parse(`${s}T00:00Z`) / 1000;
  for (const f of farms) {
    const part = f.from && f.full ? Math.min(1, Math.max(0, (unix - day(f.from)) / (day(f.full) - day(f.from)))) : 1;
    const at = stations.find((s) => s.id === f.station);
    if (!at) throw new Error(`the substation ${f.station}, where the power of ${f.name} lands, is not in the data`);
    const district = f.district ?? at.district;
    const there = out.find((x) => x.station === f.station && x.district === district);
    if (there) there.mw += f.mw * part;
    else if (part > 0) out.push({ district, station: f.station, mw: f.mw * part });
  }
  return out.map((x) => ({ ...x, mw: Math.round(x.mw) }));
}

/** The dataset before any correction, as it stands in the month of `at`. */
export function readBase(at = Date.now() / 1000): Dataset {
  const day = new Date(at * 1000);
  const middle = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 15) / 1000;
  const years = (middle - FLEET_OF) / (365.25 * 86400);
  const built = Object.fromEntries(Object.entries(BUILT).map(([k, share]) => [k, Math.round((1 + share * years) * 1000) / 1000])) as Dataset['built'];
  const stations: Station[] = read('grid/stations.geojson').features.map((f: Feature) => {
    const [lon, lat] = f.geometry.coordinates as LngLat;
    return { ...f.properties, id: f.id, lon, lat } as Station;
  });
  const lines: Line[] = read('grid/lines.geojson').features.map((f: Feature) => ({ ...f.properties, id: f.id, path: f.geometry.coordinates }) as Line);
  const p = read('plants/plants.geojson');
  const plants: Plant[] = p.features.map((f: Feature) => {
    const [lon, lat] = f.geometry.coordinates as LngLat;
    return { ...f.properties, id: f.id, lon, lat } as Plant;
  });
  return stamp({ stations, lines, plants, installed: p.installedMW, biomassMW: read('plants/biomass-months.json').monthsMW[day.getUTCMonth()], built, sea: seaOf(read('plants/sea.json').farms, stations, middle), windPlaces: read('plants/wind-places.json').places, corrections: [], version: '' });
}

export function stamp(d: Dataset): Dataset {
  const { version: _, ...rest } = d;
  return { ...d, version: createHash('sha256').update(JSON.stringify(rest)).digest('hex').slice(0, 10) };
}

/** What is wrong with a correction, or an empty list. */
export function problemsOf(c: Correction, d: Dataset): string[] {
  const out: string[] = [];
  const kind = typeof c.target === 'string' ? kindOf(c.target) : null;
  const list = kind === 'line' ? d.lines : kind === 'station' ? d.stations : kind === 'plant' ? d.plants : [];
  if (!kind) out.push(`target "${c.target}" is not a line (L0001), station (S0001) or plant (P0001)`);
  else if (!(list as { id: string }[]).some((x) => x.id === c.target)) out.push(`${c.target} does not exist`);
  if (!c.reason?.trim()) out.push('reason is missing');
  if (!c.source?.trim()) out.push('source is missing: a public page or register entry that says so');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date ?? '')) out.push('date must be YYYY-MM-DD');
  const set = Object.entries(c.set ?? {});
  if (!set.length) out.push('set is empty');
  const voltage = kind === 'line' ? VOLTAGE.filter((k) => Object.hasOwn(c.set ?? {}, k)) : [];
  if (voltage.length) {
    const ends = [c.set.from, c.set.to].map((id) => d.stations.find((s) => s.id === id));
    if (voltage.length < VOLTAGE.length || c.set.from === c.set.to || ends.some((s) => s?.kv !== c.set.kv)) out.push('a line at another voltage needs kv, from and to, and both stations must have that voltage');
  }
  for (const [key, value] of set) {
    if ((voltage as string[]).includes(key)) continue;
    const rule = kind && Object.hasOwn(EDITABLE[kind], key) ? EDITABLE[kind][key] : undefined;
    if (!rule) out.push(`"${key}" cannot be corrected${kind ? ` on a ${kind}` : ''}`);
    else if (rule === 'text') {
      if (typeof value !== 'string' || !value.trim() || value.length > 80) out.push(`${key} must be a text of 1 to 80 letters`);
    } else if (typeof value !== 'number' || !(value >= rule[0] && value <= rule[1])) out.push(`${key} must be a number from ${rule[0]} to ${rule[1]}`);
    if (key === 'circuits' && !Number.isInteger(value)) out.push('circuits must be a whole number');
  }
  return out;
}

/** The base with corrections laid over it, in order. A wrong one stops everything. */
export function correct(base: Dataset, corrections: Correction[]): Dataset {
  const d: Dataset = { ...base, stations: base.stations.map((s) => ({ ...s })), lines: base.lines.map((l) => ({ ...l })), plants: base.plants.map((p) => ({ ...p })), corrections };
  const all = new Map<string, object>([...d.stations, ...d.lines, ...d.plants].map((x) => [x.id, x]));
  for (const c of corrections) {
    const wrong = problemsOf(c, base);
    if (wrong.length) throw new Error(`correction ${c.id}: ${wrong.join('; ')}`);
    Object.assign(all.get(c.target)!, c.set);
  }
  return stamp(d);
}
