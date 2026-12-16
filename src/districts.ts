/**
 * The districts, which one each plant lies in, and what stands in each state. The simulation holds wind
 * and sun back by district and runs each state's plants together: a page needs both to say what a single
 * plant on its map does.
 */
import { join } from 'node:path';
import { readJson } from './net.ts';
import type { Dataset, District, Municipality, Source } from './types.ts';

/** The states by the first two digits of an official key, 01 to 16. */
const STATES = ['SH', 'HH', 'NI', 'HB', 'NW', 'HE', 'RP', 'BW', 'BY', 'SL', 'BE', 'BB', 'MV', 'SN', 'ST', 'TH'].map((s) => `DE-${s}`);

/** data/places/districts.json (src/districts.py): `plants` by id and `windPlaces` in their order count in `rows`. */
export interface Districts {
  rows: District[];
  plants: Record<string, number>;
  windPlaces: number[];
}

export function readDistricts(root: string): Districts {
  const d = readJson<Districts>(join(root, 'data', 'places', 'districts.json'));
  if (!d) throw new Error('data/places/districts.json is missing: python src/districts.py');
  return d;
}

/** The state a wind farm at sea sends its power to: the Baltic's to the east, those off Sylt and Heligoland to the north. */
export const landsIn = (p: { lon: number; lat: number }): string => (p.lon > 10.5 ? 'DE-MV' : p.lat > 54.9 || (p.lon > 7.5 && p.lat > 54.2) ? 'DE-SH' : 'DE-NI');

/**
 * MW installed by state and source: what the register counts in each municipality, the farms at sea,
 * and of lignite, hard coal and gas the named plants, raised to the whole country's figure. `times`: how many times as
 * much of each stands in another version of the country.
 */
export function installedByState(root: string, d: Dataset, times: Partial<Record<Source | 'onshore' | 'offshore' | 'battery', number>> = {}): Record<string, Partial<Record<Source, number>>> {
  const out: Record<string, Partial<Record<Source, number>>> = Object.fromEntries(STATES.map((s) => [s, {}]));
  const add = (state: string, k: Source, mw: number, of: keyof typeof times = k) => out[state] && (out[state][k] = (out[state][k] ?? 0) + mw * (times[of] ?? 1));
  for (const r of readJson<{ rows: Municipality[] }>(join(root, 'data', 'places', 'municipalities.json'))?.rows ?? []) {
    const state = STATES[Number(r[0].slice(0, 2)) - 1];
    ([['solar', 6], ['wind', 7], ['biomass', 8], ['hydro', 9]] as const).forEach(([k, i]) => add(state, k, r[i], k === 'wind' ? 'onshore' : k));
  }
  const named = (fuel: string) => d.plants.reduce((a, p) => a + (p.fuel === fuel ? p.mw : 0), 0);
  const whole = Object.fromEntries((['lignite', 'coal', 'gas'] as const).map((f) => [f, d.installed[f] / named(f)]));
  for (const p of d.plants) {
    if (p.fuel === 'offshore') add(landsIn(p), 'wind', p.mw, 'offshore');
    else if (p.fuel in whole) add(p.state, p.fuel as Source, p.mw * whole[p.fuel]);
  }
  for (const s of STATES) for (const k of Object.keys(out[s]) as Source[]) out[s][k] = Math.round(out[s][k]!);
  return out;
}

/** MW of solar in each district that no named plant stands for: roofs and small parks. `at`: the district of each named solar plant, with its MW. */
export function smallSolar(root: string, districts: District[], at: [district: number, mw: number][]): number[] {
  const number = new Map(districts.map((d, i) => [d[0], i]));
  const out = new Array<number>(districts.length).fill(0);
  for (const r of readJson<{ rows: Municipality[] }>(join(root, 'data', 'places', 'municipalities.json'))?.rows ?? []) out[number.get(r[0].slice(0, 5))!] += r[6];
  for (const [i, mw] of at) out[i] -= mw;
  return out.map((v) => Math.max(0, Math.round(v)));
}
