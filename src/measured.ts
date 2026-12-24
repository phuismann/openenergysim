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
/** Calls in a row that failed, after which this run asks no more: a source that is down would use up the run's twelve minutes in waiting. */
const GIVE_UP_AFTER = 2;
/** From then on no further price is asked for. The next run goes on where this one stopped. */
const ASK_FOR_S = 6 * 60;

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
  /** MW from Luxembourg, which is in Germany's price zone: in the measured trade, but no border of the model's */
  luxembourg: Hourly;
  /** MW the load took that none of the compared sources, pumped storage or trade at the model's borders brought */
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

/** The neighbours as the two sides name them, and whether a cable alone leads there, which can stand still. Luxembourg is part of Germany's price zone. */
export const BORDERS: Record<string, { market: string[]; country: string; cable?: true }> = {
  DK: { market: ['DK1', 'DK2'], country: 'Denmark' },
  PL: { market: ['PL'], country: 'Poland' },
  CZ: { market: ['CZ'], country: 'Czech Republic' },
  AT: { market: ['AT'], country: 'Austria' },
  CH: { market: ['CH'], country: 'Switzerland' },
  FR: { market: ['FR'], country: 'France' },
  BE: { market: ['BE'], country: 'Belgium', cable: true },
  NL: { market: ['NL'], country: 'Netherlands' },
  NO: { market: ['NO2'], country: 'Norway', cable: true },
  SE: { market: ['SE4'], country: 'Sweden', cable: true },
};
const LUXEMBOURG = 'Luxembourg';
/** GW. Under it for a whole hour, a border of many lines has no figure. */
const NOTHING = 0.01;

/**
 * The trade agreed with each country, MW by the hour, without the noughts that the source writes where it has no figure:
 * for all of the next day until the evening, and at the Swiss border for days on end. What flowed over such a border is
 * taken then, as far as it is measured. `lacks`: MW that the source's own sum is short of by that.
 */
export function tradeOf(cross: Cross | null, flows: Cross | null): { by: Record<string, Hourly>; lacks: (hour: number) => number } {
  const countries = [...Object.values(BORDERS), { country: LUXEMBOURG, cable: undefined }];
  const of = (file: Cross | null, country: string) => file?.countries.find((c) => c.name === country)?.data ?? [];
  const told: Record<string, Hourly> = {};
  const moves: Record<string, Set<number>> = {};
  for (const { country } of countries) {
    const data = of(cross, country);
    told[country] = hourly(cross?.unix_seconds ?? [], data, 1000);
    moves[country] = new Set(cross?.unix_seconds.flatMap((t, i) => (Math.abs(data[i] ?? 0) >= NOTHING ? [Math.floor(t / H) * H] : [])));
  }
  const wide = countries.filter((c) => !c.cable).map((c) => c.country);
  const isOut = (hour: number) => wide.filter((c) => moves[c].has(hour)).length * 2 > wide.length;
  const by: Record<string, Hourly> = {};
  for (const { country, cable } of countries) {
    const flow = cable ? new Map<number, number>() : hourly(flows?.unix_seconds ?? [], of(flows, country), 1000);
    by[country] = new Map(
      [...told[country]].flatMap(([h, mw]) => {
        const known = cable ? isOut(h) : moves[country].has(h);
        const here = known ? mw : flow.get(h);
        return here === undefined ? [] : [[h, here] as const];
      })
    );
  }
  return { by, lacks: (h) => countries.reduce((a, { country }) => a + (by[country].has(h) ? by[country].get(h)! - told[country].get(h)! : 0), 0) };
}

/** Fetch into the cache. A source that fails leaves the last file it gave. `anew`: the prices too, however new they are. */
async function refresh(from: number, anew: boolean): Promise<void> {
  const now = Date.now() / 1000;
  const range = `start=${iso(from).slice(0, 10)}&end=${iso(now + 2 * DAY).slice(0, 10)}`;
  let failed = 0;
  const get = async (name: string, path: string): Promise<boolean> => {
    if (failed >= GIVE_UP_AFTER) return false;
    try {
      const body = await download(`${API}/${path}&${range}`, failed ? 1 : 2, PRICE_GAP_MS);
      failed = 0;
      if (body) writeWhole(join(DIR, name), body);
      return !!body;
    } catch (e) {
      console.log(`measured: ${name} kept from before (${String(e).slice(0, 120)})`);
      if (++failed === GIVE_UP_AFTER) console.log('measured: Energy-Charts does not answer, everything else is kept from before');
      return false;
    }
  };
  await get('power.json', 'public_power?country=de');
  await get('cross.json', 'cbet?country=de');
  await get('flows.json', 'cbpf?country=de');
  // Prices come once a day, early in the afternoon: asked for twice a day, each zone until it was had.
  const half = `${iso(now).slice(0, 10)}-${new Date().getUTCHours() >= 13 ? 'pm' : 'am'}`;
  const stamp = join(DIR, 'prices-asked.json');
  const asked = readJson<{ half: string; zones: string[] }>(stamp);
  const had = !anew && asked?.half === half ? asked.zones : [];
  for (const [i, z] of ZONES.filter((x) => !had.includes(x)).entries()) {
    if (failed >= GIVE_UP_AFTER || (!anew && Date.now() / 1000 - now > ASK_FOR_S)) return;
    if (i) await sleep(PRICE_GAP_MS);
    if (!(await get(`price-${z}.json`, `price?bzn=${z}`))) continue;
    had.push(z);
    writeWhole(stamp, JSON.stringify({ half, zones: had }));
  }
}

export async function measured(from: number, offline = false, anew = false): Promise<Measured> {
  if (!offline) await refresh(from, anew);
  const power = readJson<Power>(join(DIR, 'power.json'));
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
  const trade = tradeOf(readJson<Cross>(join(DIR, 'cross.json')), readJson<Cross>(join(DIR, 'flows.json')));
  const luxembourg = trade.by[LUXEMBOURG];
  const minus = (s: Hourly): Hourly => new Map([...s].map(([h, v]) => [h, -v]));
  const SUPPLY = [
    'Wind onshore', 'Wind offshore', 'Solar', 'Fossil brown coal / lignite', 'Fossil hard coal', 'Fossil gas', 'Biomass', 'Hydro Run-of-River', 'Hydro water reservoir',
    // The pumps' own use is negative, and so are net exports.
    'Hydro pumped storage', 'Hydro pumped storage consumption', 'Cross border electricity trading',
  ];
  const rest = add(pt('Load'), ...SUPPLY.map((n) => minus(pt(n))));
  return {
    luxembourg,
    rest: new Map([...rest].map(([h, mw]) => [h, mw + (luxembourg.get(h) ?? 0) - trade.lacks(h)])),
    series: {
      load: pt('Load'),
      wind: add(pt('Wind onshore'), pt('Wind offshore')),
      solar: pt('Solar'),
      lignite: pt('Fossil brown coal / lignite'),
      coal: pt('Fossil hard coal'),
      gas: pt('Fossil gas'),
      biomass: pt('Biomass'),
      hydro: add(pt('Hydro Run-of-River'), pt('Hydro water reservoir')),
      net: new Map([...pt('Cross border electricity trading')].map(([h, mw]) => [h, mw + trade.lacks(h)])),
      price: prices['DE-LU'],
    },
    borders: Object.fromEntries(Object.entries(BORDERS).map(([id, b]) => [id, trade.by[b.country]])),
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
