/**
 * What was measured: Energy-Charts (CC BY 4.0, energy-charts.info), with the day-ahead prices of
 * Bundesnetzagentur | SMARD.de. Every series by the UTC hour, the mean of its quarter hours.
 */
import { join } from 'node:path';
import { CACHE, download, readJson, sleep, writeWhole } from './net.ts';
import { DAY, H, iso } from './time.ts';
import type { Score, SeriesKey } from './types.ts';

const API = 'https://api.energy-charts.info';
const DIR = join(CACHE, 'measured');
const ZONES = ['DE-LU', 'NL', 'BE', 'FR', 'CH', 'AT', 'CZ', 'PL', 'DK1', 'DK2', 'SE4', 'NO2'];
/** The API allows two calls a minute to one endpoint. */
const PRICE_GAP_MS = 31_000;

export type Hourly = Map<number, number>;

export function hourly(unix: number[], vals: (number | null)[], times = 1): Hourly {
  const sum = new Map<number, [number, number]>();
  unix.forEach((s, i) => {
    const v = vals[i];
    if (v === null || v === undefined || !Number.isFinite(v)) return;
    const h = Math.floor(s / H) * H;
    const [a, n] = sum.get(h) ?? [0, 0];
    sum.set(h, [a + v * times, n + 1]);
  });
  // An hour still under way has fewer readings than a whole one: left out.
  const whole = unix.length > 1 ? Math.max(1, Math.round(H / (unix[1] - unix[0]))) : 1;
  return new Map([...sum].filter(([, [, n]]) => n >= whole).map(([h, [a, n]]) => [h, a / n]));
}

/** Hour by hour over the hours all of them hold. */
const add = (...ms: Hourly[]): Hourly =>
  new Map([...ms[0]].filter(([h]) => ms.every((m) => m.has(h))).map(([h]) => [h, ms.reduce((a, m) => a + m.get(h)!, 0)]));

export interface Measured {
  series: Record<SeriesKey, Hourly>;
  borders: Record<string, Hourly>;
  /** MW the load took that none of the compared sources, pumped storage or trade brought */
  rest: Hourly;
  /** day-ahead price by bidding zone */
  prices: Record<string, Hourly>;
}

interface Power {
  unix_seconds: number[];
  production_types: { name: string; data: (number | null)[] }[];
}
interface Cross {
  unix_seconds: number[];
  countries: { name: string; data: (number | null)[] }[];
}
interface Price {
  unix_seconds: number[];
  price: (number | null)[];
}

/** The neighbours as the two sides name them. Luxembourg is part of Germany's price zone. */
export const BORDERS: Record<string, { market: string[]; country: string }> = {
  DK: { market: ['DK1', 'DK2'], country: 'Denmark' },
  PL: { market: ['PL'], country: 'Poland' },
  CZ: { market: ['CZ'], country: 'Czech Republic' },
  AT: { market: ['AT'], country: 'Austria' },
  CH: { market: ['CH'], country: 'Switzerland' },
  FR: { market: ['FR'], country: 'France' },
  BE: { market: ['BE'], country: 'Belgium' },
  NL: { market: ['NL'], country: 'Netherlands' },
  NO: { market: ['NO2'], country: 'Norway' },
  SE: { market: ['SE4'], country: 'Sweden' },
};

/** Fetch into the cache. A source that fails leaves the last file it gave. `anew`: the prices too, however new they are. */
async function refresh(from: number, anew: boolean): Promise<void> {
  const now = Date.now() / 1000;
  const range = `start=${iso(from).slice(0, 10)}&end=${iso(now + 2 * DAY).slice(0, 10)}`;
  const get = async (name: string, path: string): Promise<boolean> => {
    try {
      const body = await download(`${API}/${path}&${range}`, 2, PRICE_GAP_MS);
      if (body) writeWhole(join(DIR, name), body);
      return !!body;
    } catch (e) {
      console.log(`measured: ${name} kept from before (${String(e).slice(0, 120)})`);
      return false;
    }
  };
  await get('power.json', 'public_power?country=de');
  await get('cross.json', 'cbet?country=de');
  // Prices come once a day, early in the afternoon: asked for twice a day.
  const half = `${iso(now).slice(0, 10)}-${new Date().getUTCHours() >= 13 ? 'pm' : 'am'}`;
  const stamp = join(DIR, 'prices-asked.json');
  if (!anew && readJson<string>(stamp) === half) return;
  let all = true;
  for (const [i, z] of ZONES.entries()) {
    if (i) await sleep(PRICE_GAP_MS);
    all = (await get(`price-${z}.json`, `price?bzn=${z}`)) && all;
  }
  if (all) writeWhole(stamp, JSON.stringify(half));
}

export async function measured(from: number, offline = false, anew = false): Promise<Measured> {
  if (!offline) await refresh(from, anew);
  const power = readJson<Power>(join(DIR, 'power.json'));
  const cross = readJson<Cross>(join(DIR, 'cross.json'));
  if (!power) throw new Error('no measured power in the cache: run once with the network');
  const pt = (name: string): Hourly => {
    const p = power.production_types.find((x) => x.name === name);
    return p ? hourly(power.unix_seconds, p.data) : new Map();
  };
  const prices: Record<string, Hourly> = {};
  for (const z of ZONES) {
    const p = readJson<Price>(join(DIR, `price-${z}.json`));
    prices[z] = p ? hourly(p.unix_seconds, p.price) : new Map();
  }
  const borders: Record<string, Hourly> = {};
  for (const [id, b] of Object.entries(BORDERS)) {
    const c = cross?.countries.find((x) => x.name === b.country);
    borders[id] = c ? hourly(cross!.unix_seconds, c.data, 1000) : new Map();
  }
  const minus = (s: Hourly): Hourly => new Map([...s].map(([h, v]) => [h, -v]));
  const SUPPLY = [
    'Wind onshore', 'Wind offshore', 'Solar', 'Fossil brown coal / lignite', 'Fossil hard coal', 'Fossil gas', 'Biomass', 'Hydro Run-of-River', 'Hydro water reservoir',
    // The pumps' own use is negative, and so are net exports.
    'Hydro pumped storage', 'Hydro pumped storage consumption', 'Cross border electricity trading',
  ];
  return {
    rest: add(pt('Load'), ...SUPPLY.map((n) => minus(pt(n)))),
    series: {
      load: pt('Load'),
      wind: add(pt('Wind onshore'), pt('Wind offshore')),
      solar: pt('Solar'),
      lignite: pt('Fossil brown coal / lignite'),
      coal: pt('Fossil hard coal'),
      gas: pt('Fossil gas'),
      biomass: pt('Biomass'),
      hydro: add(pt('Hydro Run-of-River'), pt('Hydro water reservoir')),
      net: pt('Cross border electricity trading'),
      price: prices['DE-LU'],
    },
    borders,
    prices,
  };
}

/** A model's hours against the measured ones, over the hours both hold in [from, to). */
export function score(model: Hourly, real: Hourly, from = -Infinity, to = Infinity): Score | null {
  const hs = [...model.keys()].filter((h) => real.has(h) && h >= from && h < to);
  const n = hs.length;
  if (!n) return null;
  const a = hs.map((h) => model.get(h)!);
  const b = hs.map((h) => real.get(h)!);
  const mean = (x: number[]) => x.reduce((p, q) => p + q, 0) / n;
  const ma = mean(a);
  const mb = mean(b);
  const cov = (x: number[], mx: number, y: number[], my: number) => x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0);
  const spread = Math.sqrt(cov(a, ma, a, ma) * cov(b, mb, b, mb));
  const r1 = (v: number) => Math.round(v * 10) / 10;
  return {
    hours: n,
    model: r1(ma),
    measured: r1(mb),
    bias: r1(ma - mb),
    mae: r1(mean(a.map((v, i) => Math.abs(v - b[i])))),
    corr: n > 2 && spread > 1e-9 ? Math.round((cov(a, ma, b, mb) / spread) * 100) / 100 : null,
  };
}
