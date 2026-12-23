/** Powerstate's national engine, as engine/build.mjs bundles it, with this project's dataset put into it. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Ready } from './ready.ts';
import type { Dataset } from './types.ts';

const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The offline study can replay the archived inputs with the current source
// and locally built engine. Never redirect the publisher or executable code.
export const ROOT = process.argv.includes('--frozen-r5') && process.env.GRID_STUDY_SNAPSHOT
  ? resolve(process.env.GRID_STUDY_SNAPSHOT) : CHECKOUT;
const DIST = join(CHECKOUT, 'engine', 'dist');

// The bundle carries no types: what is used of it is named where it is used.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Engine = any;

let loaded: Engine | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let pristine: any[] = [];

export async function loadEngine(): Promise<Engine> {
  if (loaded) return loaded;
  const file = join(DIST, 'engine.mjs');
  if (!existsSync(file)) throw new Error('The engine is not built. Run: npm run engine -- --src=<Powerstate checkout>');
  loaded = await import(pathToFileURL(file).href);
  // An older engine would leave out the rules of src/gridrules.ts without a word.
  if (loaded.GRID_RULES !== 1) throw new Error('This engine does not know the rules of src/gridrules.ts. Build it again: npm run engine -- --src=<Powerstate checkout>');
  pristine = structuredClone(loaded.MODELS_2025);
  return loaded;
}

export const engineVersion = (): string => JSON.parse(readFileSync(join(DIST, 'version.json'), 'utf8')).version;
export const engineFile = (name: string): Buffer => readFileSync(join(DIST, name));

/** The kinds of plant in the engine's state models that a fuel on the register stands for. */
export const MODEL_KINDS: Record<string, string[]> = {
  lignite: ['lignite'],
  coal: ['coal'],
  gas: ['gas', 'peaker'],
  biomass: ['biomass'],
  waste: ['waste'],
  hydro: ['hydro'],
  solar: ['pv'],
  offshore: ['offshore'],
};
const STORES = ['pumped', 'battery'];
/** Raise it when `putDataset`, trade.ts, plants.ts, weather.ts or calendar.ts change how the country runs: kept states and tunings of before are then left. */
export const RULES = 12;
/**
 * The country's wind turbines on land: which share of their power is all there from which wind at 100 m on (m/s). Fitted on
 * what they made in the hours of 2025 with a price over 5 EUR, with what was held back for the grid; either half of the weeks
 * gives nearly the same. In the engine all of them make full power from 10.2 m/s on. In the country four fifths do at the most.
 */
const TURBINES: [from: number, share: number][] = [[7, 0.2], [11, 0.61]];
/** The engine's own share of each kind that runs at any price (`MUST_RUN_2025`), and the bid it holds such plant at. */
const HELD = { lignite: 0.22, coal: 0.1, gas: 0.15 };
const ANY_PRICE = -50;
/** Of what biogas and wood plants make in a day, the part that runs all day, and the part they can put off to its dearest hours (2025). */
const BIOMASS = { steady: 0.9, later: 0.2 };
/** Of the engine's sun the part that reaches the public grid, 70.9 of 90.4 TWh in 2025. The rest is used behind the meter: it is not in the measured sun, and the measured load is without it. */
const PUBLIC_SUN = 0.784;
/** The states with a coast, by the start of their districts' codes. */
const SEA_STATES: Record<string, string> = { DE8: 'DE-MV', DE9: 'DE-NI', DEF: 'DE-SH' };
/** MWh that the country's pumped storage holds: what it filled and emptied in a usual week of 2025. And what comes back of it: 8.7 of 11.6 TWh. */
const PUMPED_MWH = 40_000;
const PUMPED_BACK = 0.75;
/**
 * MW: the most that gas plants made in an hour since the winter of 2022/23, on 7 December 2026 (Energy-Charts). In a
 * version with less coal those run that stand still today, which the most of the last week does not count.
 */
const GAS_MOST = 20_574;
export const isSimulated = (fuel: string, state: string): boolean => !!state && (fuel in MODEL_KINDS || STORES.includes(fuel));

/** What a state makes from the weather in the engine, its turbines on land as the country has them (`TURBINES`). */
export const turbinesOf = (weather: unknown[][]): unknown[][] =>
  weather.flatMap((w) => (w[9] === 'onshore' ? TURBINES.map(([from, share]) => [...w.slice(0, 5), (w[5] as number) * share, w[6], from, ...w.slice(8)]) : [w]));

/** Part of a state's plants of one kind runs at any price, the other as its cost says: how much of them each is. */
function split(m: Engine, kind: string, runs: number, rest: number, as: string): void {
  for (const f of m.firm.filter((x: unknown[]) => x[3] === kind)) {
    m.firm.push([f[0], f[1] * runs, ANY_PRICE, as]);
    f[1] *= rest;
  }
}

/**
 * Put the dataset into the engine. The grid is replaced whole: what the engine solves is
 * data/grid, not its own copy. A state's plant is the engine's calibrated fleet, moved by what
 * the corrections changed: a corrected MW counts at the share of its fuel the engine holds
 * available (its model's MW over the register's).
 *
 * Biomass comes down to what it makes in the month. The engine holds its whole installed
 * power ready whenever the price pays, but a biogas plant has engines for more than its gas.
 * Turbines on land make what they made in 2025 at the same wind (`turbinesOf`). Wind and sun grow by what
 * was built since 2025, the farms at sea stand with the state where their power
 * lands (data/plants/sea.json), and the sun comes down to what reaches the public
 * grid, as it is measured. Pumped storage, which the engine has none of, is added from the register.
 *
 * Each state's load keeps its size beside the others', and all of them together follow the
 * country's measured load of 2025 (`loadshape.ts`).
 *
 * `ready` then sets lignite, hard coal, gas and hydro to what each could make lately, and to what each
 * made at any price; and the plants that burn waste to all the supply the engine has no source for.
 */
export function putDataset(E: Engine, d: Dataset, base: Dataset, ready: Ready | null = null): { notSimulated: string[] } {
  const index = new Map(d.stations.map((s, i) => [s.id, i]));
  E.GRID_DATA.nodes = d.stations.map((s) => {
    const [x, y] = E.projectLcc(s.lon, s.lat);
    return [s.name, x, y, s.kv, s.district, s.abroad, s.junction ? 1 : 0];
  });
  E.GRID_DATA.lines = d.lines.map((l) => [index.get(l.from), index.get(l.to), l.kv, l.circuits, l.mva, l.xpu, l.km, (l.cable ? 1 : 0) | (l.hvdc ? 2 : 0) | (l.transformer ? 4 : 0), '']);

  const models = structuredClone(pristine);
  for (const m of models) m.weather = turbinesOf(m.weather);
  const national = (kinds: string[]): number =>
    models.reduce((a, m) => a + m.firm.reduce((s: number, f: unknown[]) => s + (kinds.includes(f[3] as string) ? (f[1] as number) : 0), 0) + m.weather.reduce((s: number, w: unknown[]) => s + (kinds.includes(w[9] as string) ? (w[5] as number) : 0), 0), 0);
  const bring = (fuel: string, mw: number): void => {
    const k = (mw * E.NATIONAL_SCALE) / national(MODEL_KINDS[fuel]);
    for (const m of models) for (const f of m.firm) if (MODEL_KINDS[fuel].includes(f[3])) f[1] *= k;
  };
  bring('biomass', d.biomassMW);
  const shape = JSON.parse(readFileSync(join(ROOT, 'config', 'load-2025.json'), 'utf8')) as Record<'working' | 'saturday' | 'sunday', number[]>;
  for (const [key, mw] of [['load', shape.working], ['weekend', shape.saturday], ['sunday', shape.sunday]] as const) {
    const was = mw.map((_, i) => models.reduce((a, m) => a + m[key][i], 0));
    for (const m of models) m[key] = m[key].map((v: number, i: number) => (v * mw[i] * E.NATIONAL_SCALE) / was[i]);
  }
  if (ready) {
    const lessCoal = (d.scale?.lignite ?? 1) < 1 || (d.scale?.coal ?? 1) < 1;
    const made = { ...ready, gas: lessCoal ? Math.max(ready.gas, GAS_MOST) : ready.gas };
    for (const fuel of ['lignite', 'coal', 'gas', 'hydro'] as const) bring(fuel, made[fuel]);
    bring('waste', ready.rest);
    // Gas plant whose heat is wanted, and coal blocks that do not stop for a cheap night, bid under every
    // price. The engine holds a share of them down the same way, so only what that leaves open is set apart.
    for (const [kind, least] of [['gas', ready.gasLeast], ['lignite', ready.ligniteLeast], ['coal', ready.coalLeast]] as const) {
      const runs = Math.min(1, Math.max(0, ((least * E.NATIONAL_SCALE) / national([kind]) - HELD[kind]) / (1 - HELD[kind])));
      for (const m of models) split(m, kind, runs, 1 - runs, kind);
    }
  }
  for (const [fuel, times] of Object.entries(d.scale ?? {})) {
    if (fuel === 'battery') for (const m of models) m.store = [m.store[0] * times, m.store[1] * times, m.store[2]];
    else for (const m of models) for (const f of m.firm) if (MODEL_KINDS[fuel].includes(f[3])) f[1] *= times;
  }
  const fleet: Record<string, number> = { pv: d.built.solar * PUBLIC_SUN, onshore: d.built.wind_onshore, offshore: d.built.wind_offshore };
  // The farms at sea by the state where their power lands today: what was built since 2025 is nearly all off Lower Saxony.
  const atSea = (m: Engine): number => m.weather.reduce((a: number, w: unknown[]) => a + (w[9] === 'offshore' ? (w[5] as number) : 0), 0);
  const lands = (id: string): number => d.sea.reduce((a, x) => a + (SEA_STATES[x.district.slice(0, 3)] === id ? x.mw : 0), 0);
  const [stood, landed] = [models.reduce((a, m) => a + atSea(m), 0), d.sea.reduce((a, x) => a + x.mw, 0)];
  for (const m of models) {
    const k = atSea(m) > 0 ? ((lands(m.id) / landed) * stood) / atSea(m) : 1;
    for (const w of m.weather) w[5] *= (fleet[w[9]] ?? 1) * (w[9] === 'offshore' ? k : 1);
    m.rooftopMW *= fleet.pv;
  }
  const was = new Map(base.plants.map((p) => [p.id, p.mw]));
  const notSimulated: string[] = [];
  for (const p of d.plants) {
    const delta = p.mw - (was.get(p.id) ?? 0);
    if (!delta) continue;
    const m = models.find((x) => x.id === p.state);
    const kinds = MODEL_KINDS[p.fuel];
    // Pumped storage is added below, as it stands in the corrected register.
    if (m && p.fuel === 'pumped') continue;
    if (m && p.fuel === 'battery') {
      const stored = models.reduce((a, x) => a + x.store[1], 0);
      const k = Math.max(0, (m.store[1] + (delta * stored) / d.installed.battery) / m.store[1]);
      if (Number.isFinite(k)) {
        m.store[0] *= k;
        m.store[1] *= k;
        continue;
      }
    } else if (m && kinds) {
      const firm = m.firm.filter((f: unknown[]) => kinds.includes(f[3] as string));
      const sky = m.weather.filter((w: unknown[]) => kinds.includes(w[9] as string));
      const here = firm.reduce((a: number, f: number[]) => a + f[1], 0) + sky.reduce((a: number, w: number[]) => a + w[5], 0);
      if (here > 0) {
        const k = Math.max(0, (here + (delta * national(kinds)) / d.installed[p.fuel]) / here);
        for (const f of firm) f[1] *= k;
        for (const w of sky) w[5] *= k;
        continue;
      }
    }
    notSimulated.push(p.id);
  }
  const pumped = (state?: string) => d.plants.reduce((a, p) => a + (p.fuel === 'pumped' && (state ? p.state === state : p.state) ? p.mw : 0), 0);
  const all = pumped();
  for (const m of models) {
    const mw = pumped(m.id);
    const hydro = mw > 0 ? (PUMPED_MWH * mw / all) * E.NATIONAL_SCALE : 0;
    m.fleets = { battery: [...m.store], pumped: [hydro, mw * E.NATIONAL_SCALE, PUMPED_BACK] };
    // Only the capacity envelope is needed to read the engine's legacy save field.
    m.store = [m.store[0] + hydro, m.store[1] + mw * E.NATIONAL_SCALE, m.store[2]];
    // As a kind without a floor under its bid, which the engine gives biomass.
    split(m, 'biomass', BIOMASS.steady, BIOMASS.later, 'waste');
  }
  E.MODELS_2025.splice(0, E.MODELS_2025.length, ...models);
  return { notSimulated };
}
