/**
 * What the plants could really do lately, read from the seven days before the hours shown.
 *
 * Two things the engine cannot know. Its fleets are 2025's average, all of it free to run at a
 * high enough price, while plants stand in repair or reserve. And it holds only the sources it
 * names, while about a tenth of the country's supply is oil, waste, works' own plants and what no
 * source is recorded for. Without both, gas makes up the difference.
 */
import type { Hourly, Measured } from './measured.ts';
import { PARTS, WIDE } from './plants.ts';
import { DAY, H } from './time.ts';

export interface Ready {
  /** MW: the most each made lately in the hours that paid for all of it (`calledFor`) */
  lignite: number;
  coal: number;
  /** MW: the most made in any hour of the days read */
  gas: number;
  /** MW, the mean of the days read. The rivers set it, not the price. */
  hydro: number;
  /** MW: the least gas made in any hour of the days read. Its heat is wanted at any price. */
  gasLeast: number;
  /** MW that lignite and hard coal made or more in nineteen hours of twenty: blocks that run on when the price does not pay for them */
  ligniteLeast: number;
  coalLeast: number;
  /** EUR/MWh from which half of the plants above that least ran (`paysFrom`) */
  lignitePays: number | null;
  coalPays: number | null;
  /** MW, the mean of what the load took beyond the sources compared, pumped storage and trade */
  rest: number;
}

const DAYS = 7;
/** Plants that made this share of the most of the days read were all called for, */
const FULL = 0.9;
/** the price that this share of such hours lay under is one that calls for them, */
const PAYS = 0.25;
/** and the most of this many newest hours at such a price is what there is now. In 2025 it was half as far off as the most of the week. */
const NEWEST = 4;
/** Under this many hours the days read say too little. */
const ENOUGH = 5 * 24;

const quantile = (values: number[], share: number): number => {
  const v = [...values].sort((a, b) => a - b);
  return v[Math.min(v.length - 1, Math.floor(v.length * share))];
};

/**
 * What a kind of plant can make now, MW. The most of the whole week still counts a block that has gone out of service
 * since, and the most of the last day alone takes a cheap, windy one for an outage. So: the newest hours whose price
 * was one at which the plants ran full in the week.
 */
export function calledFor(made: Hourly, price: Hourly, from: number, until: number): number | null {
  const hours = [...made].filter(([h]) => h >= from && h + H <= until && price.has(h)).sort(([a], [b]) => a - b);
  if (hours.length < ENOUGH) return null;
  const most = Math.max(...hours.map(([, mw]) => mw));
  const pays = quantile(hours.filter(([, mw]) => mw >= FULL * most).map(([h]) => price.get(h)!), PAYS);
  return Math.round(Math.max(...hours.filter(([h]) => price.get(h)! >= pays).slice(-NEWEST).map(([, mw]) => mw)));
}

/** EUR/MWh between which it is looked for, and the steps. */
const PRICES = Array.from({ length: 77 }, (_, i) => 20 + 5 * i);

/**
 * The price from which a kind of plant runs: the one that fits best what it made at the prices of the week, some of its
 * plants cheaper and some dearer (`spreadPlants`). The engine knows what fuel and CO2 cost in 2025. What they cost now,
 * what was sold long before and how much a start costs are all in this one figure.
 */
export function paysFrom(made: Hourly, price: Hourly, from: number, until: number, there: number, least: number): number | null {
  const hours = [...made].filter(([h]) => h >= from && h + H <= until && price.has(h));
  if (hours.length < ENOUGH || there <= least) return null;
  const off = (pays: number) => hours.reduce((a, [h, mw]) => {
    const running = PARTS.filter((x) => price.get(h)! >= pays * (1 + WIDE * x)).length / PARTS.length;
    return a + Math.abs(Math.min(mw, there) - least - (there - least) * running);
  }, 0);
  return PRICES.reduce((best, p) => (off(p) < off(best) ? p : best));
}

export function readyOf(m: Measured, until: number): Ready | null {
  const seen = (s: Hourly) => [...s].filter(([h]) => h >= until - DAYS * DAY && h + H <= until).map(([, v]) => v);
  const { lignite, coal, gas, hydro, price } = m.series;
  const rest = seen(m.rest);
  // Both are read from the price: without it the engine keeps its own plants.
  if ([lignite, coal, gas, hydro, price].some((s) => seen(s).length < ENOUGH) || rest.length < ENOUGH) return null;
  const most = (s: Hourly) => Math.round(Math.max(...seen(s)));
  const least = (s: Hourly) => {
    const low = seen(s).sort((a, b) => a - b);
    return Math.round(low[Math.floor(low.length / 20)]);
  };
  const mean = (v: number[]) => Math.round(v.reduce((a, x) => a + x, 0) / v.length);
  // Blocks that are out of service do not run on through a cheap night either.
  const now = (s: Hourly) => {
    const there = calledFor(s, price, until - DAYS * DAY, until) ?? most(s);
    const runsOn = Math.round((least(s) * there) / most(s));
    return { there, least: runsOn, pays: paysFrom(s, price, until - DAYS * DAY, until, there, runsOn) };
  };
  const [l, c] = [now(lignite), now(coal)];
  return { lignite: l.there, coal: c.there, gas: most(gas), hydro: mean(seen(hydro)), gasLeast: Math.round(Math.min(...seen(gas))), ligniteLeast: l.least, coalLeast: c.least, lignitePays: l.pays, coalPays: c.pays, rest: Math.max(0, mean(rest)) };
}
