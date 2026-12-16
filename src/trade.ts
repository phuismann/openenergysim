/**
 * What crosses Germany's borders, and the price it is made at.
 *
 * What is traded with each neighbour is agreed on the exchange the day before, and published. It follows from the
 * weather and the plants of all of Europe, which this model does not have: worked out here it was further from what
 * happened than the day before was. So it is not simulated. It is taken as agreed, as the weather is taken from the
 * forecast, and the model's plants make the rest.
 *
 * On the exchange Germany is one zone. The engine trades between the states instead, each at a price of its own behind
 * the lines to the next: the north then sold to Denmark what it could not send south, in hours when Denmark sold to
 * Germany. So two steps stand in the place of the engine's:
 *
 * 1. The price. All plants, loads and stores of the country in one list, beside neighbours who trade what was agreed
 *    at their own price, and more or less of it as Germany's price moves away from theirs.
 * 2. The delivery. What was agreed crosses the borders, and the plants make the rest, the cheapest first.
 *
 * No line limits either step, as none does on the exchange. The engine moves power for the full lines after it.
 */
import type { Engine } from './engine.ts';
import { BORDERS, type Hourly, type Measured } from './measured.ts';
import { DAY, H, hourOf2025 } from './time.ts';

/** The price moves between these, as on the exchange the engine stands for, EUR/MWh. */
const LOWEST = -500;
const HIGHEST = 3000;
/** The engine spreads each block of an offer over this much, EUR/MWh, so that there is a price to find in it. */
const BLOCK = 1;
/** How far a neighbour's price moves when all of its border changes, as a share of its mean price of 2025: all of Europe stands behind it. */
const DEPTH = 0.125;
/** The share of a border that the control rooms may trade back for a full line. The operators did so with 5 TWh in 2025. */
const FOR_LINES = 0.15;
/** The same in the engine (`NEIGHBOUR_REDISPATCH`). */
const FOR_LINES_THERE = 0.6;

/** What a state takes or gives at each price: `base` under all of its blocks, and each block's MW more from its price on. */
export interface Offer {
  base: number;
  /** ascending */
  prices: ArrayLike<number>;
  mw: ArrayLike<number>;
}

export interface Neighbour {
  /** MW into Germany, as agreed */
  agreed: number;
  price: number;
  /** MW its border carries */
  cap: number;
  /** EUR/MWh its price rises with each MW it sells */
  rise: number;
}

const gives = (o: Offer, price: number): number => {
  let mw = o.base;
  for (let i = 0; i < o.prices.length; i++) {
    const part = (price - o.prices[i]) / BLOCK + 0.5;
    if (part <= 0) break;
    mw += o.mw[i] * Math.min(1, part);
  }
  return mw;
};

/** What a neighbour sells at Germany's price: what was agreed at its own, and never more than its border carries or was agreed. */
const sells = (n: Neighbour, price: number): number => Math.max(Math.min(-n.cap, n.agreed), Math.min(Math.max(n.cap, n.agreed), n.agreed + (price - n.price) / n.rise));

/** Where what is sold meets what is bought: `left` rises with the price. */
function meet(left: (price: number) => number): number {
  if (left(HIGHEST) < 0) return HIGHEST;
  let [lo, hi] = [LOWEST, HIGHEST];
  for (let i = 0; i < 44; i++) {
    const mid = (lo + hi) / 2;
    if (left(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

/** The exchange's price for an hour, and MW each state sends out when what was agreed is delivered. */
export function settle(states: Offer[], neighbours: Neighbour[]): HourPrices & { sent: number[] } {
  const home = (price: number) => states.reduce((a, s) => a + gives(s, price), 0);
  const price = meet((p) => home(p) + neighbours.reduce((a, n) => a + sells(n, p), 0));
  const agreed = neighbours.reduce((a, n) => a + n.agreed, 0);
  const last = meet((p) => home(p) + agreed);
  return { price, last, sent: states.map((s) => gives(s, last)) };
}

/** Two prices of an hour in the country as it is: the exchange's, and the one at which its own plants deliver what was agreed, EUR/MWh. */
export interface HourPrices {
  price: number;
  last: number;
}

/**
 * The same for another version of the country, whose plants or stores differ: nobody agreed any trade with that one.
 * Its neighbours trade as they did with the country as it is (`today`), and more or less as its price moves away from
 * today's. Without a change that is today's trade.
 */
export function settleVersion(states: Offer[], neighbours: Neighbour[], today: HourPrices): HourPrices & { sent: number[]; trade: number[] } {
  const home = (price: number) => states.reduce((a, s) => a + gives(s, price), 0);
  const trade = (price: number) => neighbours.map((n) => sells({ ...n, price: today.last }, price));
  const last = meet((p) => home(p) + trade(p).reduce((a, mw) => a + mw, 0));
  return { price: Math.max(LOWEST, today.price + last - today.last), last, sent: states.map((s) => gives(s, last)), trade: trade(last) };
}

/** MW into Germany from each of the engine's markets, by the hour of its year; NaN where nothing is known. */
export type Agreed = Map<string, Float64Array>;

/** A country with two price zones has one figure: shared by what the lines and cables to each carry, GW. */
const ZONES: Record<string, number> = { DK1: 3.5, DK2: 1 };

/**
 * What was agreed, laid on the engine's hours. An hour not known yet repeats the day before, as the neighbours'
 * prices do: what is agreed for a day comes out in the evening before it.
 */
export function agreedTrade(E: Engine, m: Pick<Measured, 'borders'>, shift: number, from: number, to: number): Agreed {
  const out: Agreed = new Map();
  for (const [id, { market }] of Object.entries(BORDERS)) {
    const known = [...(m.borders[id] ?? [])].sort((a, b) => a[0] - b[0]);
    if (!known.length) continue;
    const laid = E.campaignHoursOf(known.map(([h]) => h - shift), known.map(([, mw]) => mw)) as Float64Array;
    const until = Math.min(laid.length, Math.ceil(hourOf2025(to, shift)) + 2);
    for (let h = Math.max(24, Math.floor(hourOf2025(from, shift))); h < until; h++) if (!Number.isFinite(laid[h])) laid[h] = laid[h - 24];
    const all = market.reduce((a, z) => a + (ZONES[z] ?? 1), 0);
    for (const z of market) out.set(z, laid.map((mw) => (mw * (ZONES[z] ?? 1)) / all));
  }
  return out;
}

/** The same for one series by the hour, such as what Luxembourg takes: the last one known at that time of the day. */
export function lastKnown(s: Hourly, at: number): number {
  for (let h = at; h > at - 8 * DAY; h -= 24 * H) if (s.has(h)) return s.get(h)!;
  return 0;
}

/**
 * From now on this country trades as agreed. In hours for which nothing is known the engine's own auction stands:
 * that is how the country lives through the months before the days that are shown.
 *
 * `prices`: the prices of each of the engine's hours. A run of the country as it is writes them down (`keep`); a run of another
 * version of it reads them, and trades by `settleVersion`.
 */
export function tradeAsAgreed(co: Engine, scale: number, agreed: Agreed, prices: Map<number, HourPrices> = new Map(), keep = true): void {
  const market = co.market;
  const { net, neighbourDefs: abroad, branches } = market;
  const states: number = market.regionCount;
  const cap: number[] = abroad.map((_: unknown, i: number) => market.borderCapMW(states + i));
  // A neighbour behind cables alone: what it trades is what they carry.
  const cables = abroad.map((_: unknown, i: number) => {
    const own = branches.flatMap((b: Engine, k: number) => (b.a === states + i || b.b === states + i ? [{ k, cap: b.capMW, way: b.a === states + i ? 1 : -1, cable: b.kind === 'hvdc' }] : [])) as { k: number; cap: number; way: number; cable: boolean }[];
    return own.every((b) => b.cable) ? own : [];
  });
  // Inside the country no line limits what is sold, so none limits what a state in need draws from the others either.
  for (const b of branches) if (b.a < states && b.b < states) b.capMW *= 10;
  const auction = net.clear.bind(net);
  net.clear = (bids: Engine[], ...rest: unknown[]) => {
    const hour = Math.floor(co.clock / 60);
    const mw = abroad.map((n: Engine) => (agreed.get(n.id)?.[hour] ?? NaN) * scale) as number[];
    if (mw.some((v) => !Number.isFinite(v)) || bids.slice(0, states).some((b) => !b.curve)) return auction(bids, ...rest);
    const neighbours = abroad.map((n: Engine, i: number): Neighbour => ({
      agreed: cables[i].length ? Math.max(-cap[i], Math.min(cap[i], mw[i])) : mw[i],
      price: bids[states + i].price,
      cap: cap[i],
      rise: (DEPTH * n.basePrice) / cap[i],
    })) as Neighbour[];
    const offers = bids.slice(0, states).map((b) => b.curve);
    const today = keep ? undefined : prices.get(hour);
    const { price, last, sent, trade } = today ? settleVersion(offers, neighbours, today) : { ...settle(offers, neighbours), trade: neighbours.map((n) => n.agreed) };
    if (keep) prices.set(hour, { price, last });
    const flow = new Float64Array(branches.length);
    cables.forEach((own: { k: number; cap: number; way: number }[], i: number) => own.forEach((b) => (flow[b.k] = (b.way * trade[i] * b.cap) / cap[i])));
    return {
      np: Float64Array.from([...sent, ...trade]),
      price: Float64Array.from([...sent.map(() => price), ...neighbours.map((n) => n.price)]),
      flow,
      shadow: new Float64Array(branches.length),
      iterations: 1,
      overload: 0,
      imbalance: 0,
    };
  };
  const control = co.redispatcher;
  const plan = control.plan.bind(control);
  const ids = new Set(abroad.map((n: Engine) => n.id));
  control.plan = (levers: Engine[], ...rest: unknown[]) => {
    for (const l of levers) if (ids.has(l.key)) [l.up, l.down] = [l.up, l.down].map((v: number) => (v * FOR_LINES) / FOR_LINES_THERE);
    return plan(levers, ...rest);
  };
}
