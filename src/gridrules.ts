/**
 * How this project's grid is run, in place of the engine's flat 70 percent: a line may carry what the weather of the hour
 * allows (ampacity.ts), and what is moved for the lines keeps the grid whole if any one circuit fails (secure.ts). Here
 * too are the facts about single places that these need, each with where it can be looked up.
 *
 * The engine takes them as an option when a country is opened (`GRID_RULES` in its bundle says that it knows them).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lineShares } from './ampacity.ts';
import { ROOT, type Engine } from './engine.ts';
import { securePlanner, type SecurePlan } from './secure.ts';
import { YEAR_START } from './time.ts';
import type { Dataset, Station } from './types.ts';

/** Where the cables from the wind farms at sea reach the grid, and the farms' MW, by district: Dörpen West, Diele, Emden Ost, Wilhelmshaven, Büttel, Lubmin, Bentwisch (OpenStreetMap). */
const LANDS: Record<string, [station: string, mw: number]> = { DE949: ['S0499', 2616], DE94C: ['S0317', 1200], DE942: ['S0539', 1600], DE94A: ['S0497', 111], DEF0E: ['S0486', 2130], DE80N: ['S0494', 1476], DE80K: ['S0454', 351] };
/**
 * What the operators trade back for the lines, MW at most: less power from Denmark West, more from Vorarlberg's storage
 * plants. Other borders are hardly in their lists of 2024 and 2025 (netztransparenz.de, redispatch).
 */
const TRADED_BACK: Record<string, { up: number; down: number }> = { DK1: { up: 0, down: 1100 }, AT: { up: 716, down: 0 } };
/** The same in the engine's MW, one of which stands for `real` of the country's. */
export const tradedBack = (real: number): Record<string, { up: number; down: number }> => Object.fromEntries(Object.entries(TRADED_BACK).map(([k, v]) => [k, { up: v.up / real, down: v.down / real }]));
/** The line from Diele to Meeden stands behind phase shifters, which keep what flows to the Netherlands within so many MW (OpenStreetMap; how many MW is an assumption, chosen by the operators' list of 2025). */
const HELD: Record<string, number> = { L3383: 1000 };
/** Baltic Cable gives way when Siems-Lübeck-Hamburg/Nord gets too full, since 1994 (Bundesnetzagentur, BK6-14-130, page 4). L3031 and L0238 are its last 5 km. */
const GIVES = { cable: 'L1215', lines: ['L3739', 'L3031', 'L0238'] };
/** Lübeck-Siems shares its load with circuits at 110 kV, which the model does not hold: no limit is read off it. */
const NO_LIMIT = 'L3747';
/** After a failure a line may carry this much more for the minutes until something is done about it. */
const FOR_MINUTES = 1.15;
/** EUR/MWh that the operators must count wind and sun held back at, from 1 October on (netztransparenz.de, calculated prices). */
const COUNTED_AT: [from: number, price: number][] = [[2023, 575.7], [2024, 325.8], [2025, 942.8], [2026, 798.6]];
/**
 * Farms at sea hang on the transmission grid itself and are told first. What stands on land is reached through the
 * distribution grids, and counts this many times dearer. An assumption, chosen by the operators' list of 2025.
 */
const ON_LAND = 10;

export function countedAt(unix: number): number {
  const day = new Date(unix * 1000);
  const year = day.getUTCFullYear() - (day.getUTCMonth() < 9 ? 1 : 0);
  return (COUNTED_AT.findLast(([from]) => from <= year) ?? COUNTED_AT[0])[1];
}

type Spots = Record<string, Record<string, { node: number; w: number }[]>>;

/** Each district's wind farms and plants at the nearest of its own substations: shares by MW. */
export function spotsOf(d: Dataset, root = ROOT): Spots {
  const { rows, plants, windPlaces } = JSON.parse(readFileSync(join(root, 'data', 'places', 'districts.json'), 'utf8'));
  const own = new Map<string, number[]>();
  d.stations.forEach((s, i) => {
    if (!s.junction && !s.abroad) own.set(s.district, [...(own.get(s.district) ?? []), i]);
  });
  const sum = new Map<string, Map<string, Map<number, number>>>();
  const put = (row: number, kind: string, lon: number, lat: number, mw: number): void => {
    if (!(row >= 0)) return;
    const code = String(rows[row][4]).split(',')[0];
    const at = own.get(code);
    if (!at) return;
    // A plant is on the 220 kV where both voltages stand at the same place.
    const far = (s: Station) => Math.hypot((s.lon - lon) * 0.63, s.lat - lat) - (kind !== 'wind' && s.kv >= 380 ? 0.01 : 0);
    const best = at.reduce((a, b) => (far(d.stations[b]) < far(d.stations[a]) ? b : a));
    const kinds = sum.get(code) ?? sum.set(code, new Map()).get(code)!;
    for (const k of kind === 'wind' ? ['wind'] : [kind, 'firm']) {
      const nodes = kinds.get(k) ?? kinds.set(k, new Map()).get(k)!;
      nodes.set(best, (nodes.get(best) ?? 0) + mw);
    }
  };
  d.windPlaces.forEach((w, i) => put(windPlaces[i], 'wind', w[1], w[2], w[3]));
  for (const p of d.plants) if (['lignite', 'coal', 'gas'].includes(p.fuel) && plants[p.id] !== undefined) put(plants[p.id], p.fuel, p.lon, p.lat, p.mw);
  const shares = (nodes: Map<number, number>) => {
    const all = [...nodes.values()].reduce((a, b) => a + b, 0);
    return [...nodes].map(([node, mw]) => ({ node, w: mw / all }));
  };
  return Object.fromEntries([...sum].map(([code, kinds]) => [code, Object.fromEntries([...kinds].map(([k, nodes]) => [k, shares(nodes)]))]));
}

/** What the engine takes as `rules` (its src/largescale/gridrules.ts). `lineShare` and `heldAt` change while the country runs. */
interface EngineRules {
  lineShare: Float64Array;
  heldAt: number;
  onLand: number;
  shared: boolean;
  keepsRenewable: boolean;
  sea: Record<string, { node: number; mw: number }>;
  spots: Spots;
}

/** The part of the rules that a dataset sets for all its runs. */
export interface GridRules {
  data: Dataset;
  sea: EngineRules['sea'];
  spots: Spots;
}

export function gridRulesOf(data: Dataset): GridRules {
  const sea = Object.fromEntries(
    Object.entries(LANDS).map(([district, [id, mw]]) => {
      const node = data.stations.findIndex((s) => s.id === id);
      if (node < 0) throw new Error(`the substation ${id}, where power from the sea lands, is not in the data`);
      return [district, { node, mw }];
    })
  );
  return { data, sea, spots: spotsOf(data) };
}

/** The rules for one country, to open it with. */
export const engineRules = ({ data, sea, spots }: GridRules): EngineRules => ({ lineShare: new Float64Array(data.lines.length).fill(1), heldAt: 0, onLand: ON_LAND, shared: true, keepsRenewable: true, sea, spots });

/**
 * Run a country that was just opened with `rules` by them. `real`: how many MW of the country one of the engine's stands for.
 * `quick`: for the days that only run in: the engine's own plan at 70 percent, which is many times faster.
 */
export function installGridRules(co: Engine, era: Engine, data: Dataset, rules: EngineRules, real: number, shift: number, lagMin: number, quick: boolean): void {
  const carries = lineShares(era, data.lines, NO_LIMIT);
  const weather = (): void => rules.lineShare.set(carries(co.clock));
  weather();
  const at = new Map(data.lines.map((l, i) => [l.id, i]));
  const r = co.redispatcher;
  const own = r.plan.bind(r);
  const secure = quick
    ? null
    : securePlanner(r.grid, {
        most: (line) => (FOR_MINUTES * rules.lineShare[line] * r.grid.lines[line].mva) / real,
        held: Object.entries(HELD).flatMap(([id, mw]): [number, number][] => (at.has(id) ? [[at.get(id)!, mw / real]] : [])),
        gives: at.has(GIVES.cable) ? { cable: at.get(GIVES.cable)!, lines: GIVES.lines.flatMap((id) => (at.has(id) ? [at.get(id)!] : [])) } : null,
      });
  r.plan = (levers: Engine[], flow: Float64Array, limitOf: (line: number) => number): SecurePlan => {
    weather();
    rules.heldAt = countedAt(YEAR_START + (co.clock - lagMin) * 60 + shift);
    if (!secure) return own(levers, flow, limitOf);
    co.borderLimits(levers);
    return secure(levers, flow);
  };
}
