/**
 * Other versions of the country: what if Germany had other lines, more wind or no coal? The same days, the same
 * weather and the same load, and one thing changed. Each version is a small file in data/versions that anyone can
 * write (CONTRIBUTING.md).
 *
 * A version runs beside the country as it is, in the same minute and from the same inputs, so that what differs comes
 * from the change alone. Nobody agreed any trade with a Germany that does not exist: its neighbours answer to its price
 * (`settle` in trade.ts). All of it is simulated, and nothing can be measured beside it.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Bench, Conditions, Simulated } from './bench.ts';
import { FLEET, stamp } from './dataset.ts';
import { co2Of } from './days.ts';
import { installedByState } from './districts.ts';
import { ROOT } from './engine.ts';
import { lineEnds, packLoads, SECURE, shownLines } from './lines.ts';
import type { Hourly, Measured } from './measured.ts';
import { readJson } from './net.ts';
import type { Ready } from './ready.ts';
import { H, iso } from './time.ts';
import { SERIES, SOURCES, type Dataset, type District, type Line, type LngLat, type RunFile, type VersionNote, type VersionRun, type VersionsFile, type Words } from './types.ts';

/** What a version may set, MW in the whole country in place of what stands there today, and the range of each. */
export const SETTABLE = { solar: [0, 600_000], wind_onshore: [0, 400_000], wind_offshore: [0, 120_000], lignite: [0, 60_000], coal: [0, 60_000], gas: [0, 120_000], battery: [0, 400_000] } as const;
type Settable = keyof typeof SETTABLE;
const SKY = ['solar', 'wind_onshore', 'wind_offshore'] as const;
const OTHERS = ['lignite', 'coal', 'gas', 'battery'] as const;

export interface Version {
  /** the file's name without .json */
  id: string;
  name: Words;
  about: Words;
  /** public pages that say so; none for a thought of one's own */
  sources: string[];
  by: string;
  date: string;
  set?: Partial<Record<Settable, number>>;
  /** direct current lines that are added. `from` and `to` are substations of data/grid, the path is for the map */
  lines?: { name: string; from: string; to: string; mw: number; kv: number; cable: boolean; km: number; path: LngLat[] }[];
}

/** Made anew after this long, and at once when the days, the dataset or the versions change. */
const GOOD_FOR = 55 * 60_000;
/** What this file keeps of each plan for the lines: the largest swaps from this many MW on, the fullest lines, and who helps each. */
const SWAP_MW = 40;
const SWAPS = 24;
const FULLEST = 14;
const HELPERS = 4;

export function readVersions(root = ROOT): Version[] {
  const dir = join(root, 'data', 'versions');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .sort()
    .map((id) => ({ ...JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')), id }));
}

/** What is wrong with a version, or an empty list. */
export function problemsOfVersion(v: Version, d: Dataset): string[] {
  const out: string[] = [];
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.id)) out.push('the file name may hold small letters, numbers and hyphens');
  for (const [k, most] of [['name', 40], ['about', 300]] as const) for (const lang of ['en', 'de'] as const) if (!v[k]?.[lang]?.trim() || v[k][lang].length > most) out.push(`${k}.${lang} must be a text of 1 to ${most} letters`);
  if (!Array.isArray(v.sources) || v.sources.some((s) => !/^https:\/\//.test(s))) out.push('sources must be a list of https addresses, or empty');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date ?? '')) out.push('date must be YYYY-MM-DD');
  const set = Object.entries(v.set ?? {});
  if (!set.length && !v.lines?.length) out.push('nothing is changed: give "set" or "lines"');
  for (const [k, mw] of set) {
    const range = Object.hasOwn(SETTABLE, k) ? SETTABLE[k as Settable] : null;
    if (!range) out.push(`"${k}" cannot be set, only ${Object.keys(SETTABLE).join(', ')}`);
    else if (typeof mw !== 'number' || !(mw >= range[0] && mw <= range[1])) out.push(`${k} must be a number from ${range[0]} to ${range[1]} MW`);
  }
  const at = new Map(d.stations.map((s) => [s.id, s]));
  for (const l of v.lines ?? []) {
    const ends = [at.get(l.from), at.get(l.to)];
    if (!l.name?.trim()) out.push('a line has no name');
    if (l.from === l.to || ends.some((s) => !s || s.abroad || s.kv < 380)) out.push(`${l.name}: "from" and "to" must be two substations of 380 kV in Germany`);
    if (!(l.mw >= 100 && l.mw <= 8000) || !(l.km > 0)) out.push(`${l.name}: "mw" must be 100 to 8000, and "km" more than 0`);
    const path = Array.isArray(l.path) ? l.path : [];
    const near = (p: LngLat | undefined, s: (typeof ends)[0]) => !!p && !!s && Math.hypot((p[0] - s.lon) * 70, (p[1] - s.lat) * 111) < 15;
    if (path.length < 2 || path.some((p) => !(p[0] > 5 && p[0] < 16 && p[1] > 47 && p[1] < 56))) out.push(`${l.name}: "path" must hold two points or more, [lon, lat] in Germany`);
    else if (!near(path[0], ends[0]) || !near(path.at(-1), ends[1])) out.push(`${l.name}: "path" must begin at "from" and end at "to"`);
  }
  return out;
}

/** The dataset of a version. New lines come after all others, so that the rest keep their place. */
export function versionOf(d: Dataset, v: Version): Dataset {
  const set = v.set ?? {};
  const built = { ...d.built };
  for (const k of SKY) if (set[k] !== undefined) built[k] = set[k]! / FLEET[k];
  const scale = Object.fromEntries(OTHERS.filter((k) => set[k] !== undefined).map((k) => [k, set[k]! / d.installed[k]]));
  const more = (v.lines ?? []).map((l, i): Line => ({ id: `N${String(i + 1).padStart(4, '0')}`, from: l.from, to: l.to, kv: l.kv, circuits: 1, mva: l.mw, xpu: 0, km: l.km, cable: l.cable, hvdc: true, transformer: false, path: l.path }));
  return stamp({ ...d, built, ...(Object.keys(scale).length ? { scale } : {}), lines: [...d.lines, ...more] });
}

/** What the last run of the country as it is was made from. */
export interface Beside {
  bench: Bench;
  data: Dataset;
  base: Dataset;
  ready: Ready | null;
  measured: Measured;
  conditions: Conditions;
  /** the state the run began in, and the hours it kept */
  begin: number;
  from: number;
  to: number;
  districts: District[];
  today: Simulated;
}

const round = (v: number, digits = 0) => Math.round(v * 10 ** digits) / 10 ** digits;

/** What is curtailed in a run, without the small print of its plans for the lines. */
function reliefOf(sim: Simulated, d: Dataset, hours: number): RunFile['relief'] {
  const relief = sim.relief!.pack(hours, shownLines(d.lines));
  relief.plans = relief.plans.map((p) => ({ moved: [], borders: {}, swaps: p.swaps.filter((s) => s[4] >= SWAP_MW).slice(0, SWAPS), lines: p.lines.slice(0, FULLEST).map((l) => ({ ...l, by: l.by.slice(0, HELPERS) })) }));
  return relief;
}

/** The versions beside the run just made, or the last ones while they are fresh. Null where there are none. */
export function versionsFile(b: Beside, generatedAt: string, say: (text: string) => void): VersionsFile | null {
  const all = readVersions();
  if (!all.length) return null;
  const of = createHash('sha256').update(JSON.stringify(all)).digest('hex').slice(0, 10);
  const was = readJson<VersionsFile>(join(ROOT, 'out', 'versions.json'));
  if (was && was.of === of && was.gridVersion === b.data.version && was.from === iso(b.from) && Date.parse(generatedAt) - Date.parse(was.generatedAt) < GOOD_FOR) return was;
  const hours = Math.round((b.to - b.from) / H);
  const today = { lines: packLoads(b.today.flows, b.data.lines), relief: reliefOf(b.today, b.data, hours) };
  // One that fails is told and left out: the others still go out, and are not made again every quarter of an hour.
  const versions = all.flatMap((v) => {
    try {
      return made(v);
    } catch (e) {
      return say(`version ${v.id} left out: ${(e as Error).stack}`), [];
    }
  });
  return { contract: 1, kind: 'versions', generatedAt, gridVersion: b.data.version, of, from: iso(b.from), hours, today, versions };

  function made(v: Version): VersionRun[] {
    const t0 = performance.now();
    const wrong = problemsOfVersion(v, b.data);
    if (wrong.length) return say(`version ${v.id} left out: ${wrong.join('; ')}`), [];
    const d = versionOf(b.data, v);
    b.bench.use(d, b.base, b.ready, true);
    b.bench.setMarkets(b.measured, b.conditions.shift, b.begin, b.to);
    b.bench.set(b.conditions);
    const sim = b.bench.run(b.bench.stateAt(b.begin, b.conditions.shift, d.version), b.conditions.shift, b.from, b.to, { lines: d.lines, districts: b.districts });
    const out = pack(v, d, sim, b, heldOf(today.relief));
    say(`version ${v.id}: ${Object.entries(out.figures).map(([k, [a, z]]) => `${k} ${a} -> ${z}`).join(', ')} in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    return [out];
  }
}

/** MW curtailed in all the country, hour by hour. */
const heldOf = (relief: RunFile['relief']): number[] => relief.held.map((list) => list.reduce((a, v, i) => a + (i % 3 === 1 ? v : 0), 0));

/** Lines over the limit they are held to, on the mean of all frames. */
function overOf(flows: Float64Array[], lines: Line[]): number {
  let n = 0;
  for (const mw of flows) lines.forEach((l, i) => (n += !l.transformer && !l.hvdc && Math.abs(mw[i]) > ((SECURE + 0.5) / 100) * l.mva ? 1 : 0));
  return round(n / flows.length);
}

function pack(v: Version, d: Dataset, sim: Simulated, b: Beside, heldToday: number[]): VersionRun {
  const hours = Math.round((b.to - b.from) / H);
  const line = (s: Hourly, digits = 0): number[] => Array.from({ length: hours }, (_, i) => round(s.get(b.from + i * H) ?? 0, digits));
  const pair = (a: Hourly, z: Hourly, digits = 0) => ({ model: line(a, digits), today: line(z, digits) });
  const relief = reliefOf(sim, d, hours);
  const ends = lineEnds(d);
  const grown = (k: (typeof SKY)[number]) => d.built[k] / b.data.built[k];
  const installed = installedByState(ROOT, d, { solar: grown('solar'), onshore: grown('wind_onshore'), offshore: grown('wind_offshore'), ...d.scale });
  const sum = (s: Hourly) => line(s).reduce((a, x) => a + x, 0);
  const about = (s: Simulated, held: number[], over: number) => {
    const x = Object.fromEntries(SERIES.map((k) => [k, sum(s.series[k])])) as Record<(typeof SERIES)[number], number>;
    return { held: round(held.reduce((a, mw) => a + mw, 0) / 1000), price: round(line(s.series.price, 2).reduce((a, p) => a + p, 0) / hours), green: round((100 * (x.wind + x.solar + x.biomass + x.hydro)) / x.load), co2: round(co2Of(x)), net: round(x.net / 1000), over };
  };
  const [now, then] = [about(b.today, heldToday, overOf(b.today.flows, b.data.lines)), about(sim, heldOf(relief), overOf(sim.flows, d.lines))];
  const { id, name, sources, by } = v;
  return {
    id,
    name,
    about: v.about,
    sources,
    by,
    figures: Object.fromEntries(Object.keys(now).map((k) => [k, [now[k as keyof typeof now], then[k as keyof typeof now]]])) as VersionNote['figures'],
    set: v.set ?? {},
    added: d.lines.slice(b.data.lines.length).map(({ transformer: _t, xpu: _x, path, ...l }, i) => ({ ...l, name: v.lines![i].name, ends: ends.get(l.id)!.ends, path: path.flat() })),
    series: Object.fromEntries(SERIES.map((k) => [k, pair(sim.series[k], b.today.series[k], k === 'price' ? 1 : 0)])) as VersionRun['series'],
    borders: Object.fromEntries(Object.keys(sim.borders).map((k) => [k, pair(sim.borders[k], b.today.borders[k])])),
    states: Object.entries(sim.states).map(([state, s]) => ({
      id: state,
      net: line(s.net),
      load: line(s.load),
      made: Object.fromEntries(SOURCES.map((k) => [k, line(s.made[k])] as const).filter(([, mw]) => mw.some((x) => x > 0))),
      installed: installed[state],
    })),
    lines: packLoads(sim.flows, d.lines),
    relief,
    heldToday,
  };
}
