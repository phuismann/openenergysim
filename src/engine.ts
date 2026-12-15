/** Powerstate's national engine, as engine/build.mjs bundles it, with this project's dataset put into it. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Ready } from './ready.ts';
import type { Dataset } from './types.ts';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'engine', 'dist');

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
/** Raise it when `putDataset` changes what the engine is given: kept states and tunings of before are then left. */
export const RULES = 4;
/** The engine's own share of gas plant that runs at any price (`MUST_RUN_2025`), and the bid it holds such plant at. */
const GAS_HELD = 0.15;
const HEAT_BID = -50;
export const isSimulated = (fuel: string, state: string): boolean => !!state && (fuel in MODEL_KINDS || STORES.includes(fuel));

/**
 * Put the dataset into the engine. The grid is replaced whole: what the engine solves is
 * data/grid, not its own copy. A state's plant is the engine's calibrated fleet, moved by what
 * the corrections changed: a corrected MW counts at the share of its fuel the engine holds
 * available (its model's MW over the register's).
 *
 * Biomass first comes down to what it makes in the month. The engine holds its whole installed
 * power ready whenever the price pays, but a biogas plant has engines for more than its gas.
 *
 * Each state's load keeps its size beside the others', and all of them together follow the
 * country's measured load of 2025 (`loadshape.ts`).
 *
 * `ready` then sets lignite, hard coal and gas to what each could make lately, and the plants
 * that burn waste to all the supply the engine has no source for: they run whatever the price.
 */
export function putDataset(E: Engine, d: Dataset, base: Dataset, ready: Ready | null = null): { notSimulated: string[] } {
  const index = new Map(d.stations.map((s, i) => [s.id, i]));
  E.GRID_DATA.nodes = d.stations.map((s) => {
    const [x, y] = E.projectLcc(s.lon, s.lat);
    return [s.name, x, y, s.kv, s.district, s.abroad, s.junction ? 1 : 0];
  });
  E.GRID_DATA.lines = d.lines.map((l) => [index.get(l.from), index.get(l.to), l.kv, l.circuits, l.mva, l.xpu, l.km, (l.cable ? 1 : 0) | (l.hvdc ? 2 : 0) | (l.transformer ? 4 : 0), '']);

  const models = structuredClone(pristine);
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
    for (const fuel of ['lignite', 'coal', 'gas'] as const) bring(fuel, ready[fuel]);
    bring('waste', ready.rest);
    // Gas plant whose heat is wanted bids under every price. The engine holds a share of the
    // rest down the same way, so only what that leaves open is set apart.
    const ccgt = national(['gas']);
    const heat = Math.min(1, Math.max(0, ((ready.gasLeast * E.NATIONAL_SCALE) / ccgt - GAS_HELD) / (1 - GAS_HELD)));
    for (const m of models)
      for (const f of m.firm.filter((x: unknown[]) => x[3] === 'gas')) {
        m.firm.push([f[0], f[1] * heat, HEAT_BID, 'gas']);
        f[1] *= 1 - heat;
      }
  }
  const was = new Map(base.plants.map((p) => [p.id, p.mw]));
  const notSimulated: string[] = [];
  for (const p of d.plants) {
    const delta = p.mw - (was.get(p.id) ?? 0);
    if (!delta) continue;
    const m = models.find((x) => x.id === p.state);
    const kinds = MODEL_KINDS[p.fuel];
    if (m && STORES.includes(p.fuel)) {
      const installed = STORES.reduce((a, f) => a + (d.installed[f] ?? 0), 0);
      const stored = models.reduce((a, x) => a + x.store[1], 0);
      const k = Math.max(0, (m.store[1] + (delta * stored) / installed) / m.store[1]);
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
  E.MODELS_2025.splice(0, E.MODELS_2025.length, ...models);
  return { notSimulated };
}
