/**
 * What the model does so that no line is too full: the wind and sun it holds back, the plants that
 * make more or less instead, and the lines it does this for. The national model replans every quarter
 * (`Redispatcher.plan`); here a run listens to its plans and writes them down by district.
 *
 * All of it is simulated. The operators publish their own measures by plant and by day, not by hour.
 */
import type { Engine } from './engine.ts';
import { BORDERS } from './measured.ts';
import type { SecurePlan } from './secure.ts';
import type { District, Line, Relief, ReliefPlan } from './types.ts';

/** Snapshot interval. Each plan is sampled from the last quarter of its labelled hour. */
export const PLANS_EVERY = 2;
/** MW under which a change is not worth a line in the file. */
const LEAST = 5;
/** How many changes are named for each line, the most effective first. */
const NAMED = 5;

/** A plan as the engine made it, at real scale. */
interface Plan {
  /** a lever's key: `wind:DE947`, `firm:DE949`, a state or a neighbouring market */
  keys: string[];
  /** MW each makes more, or less */
  mw: number[];
  /** each line over its limit without the plan: its place in the dataset, MW on it, and what it feels of a MW of each lever; with `failing`, in its worst failure */
  over: { line: number; mw: number; felt: Float64Array; failing?: number }[];
  /** MW that one lever makes less and another more in its place */
  swaps: { from: number; to: number; mw: number }[];
}

const COUNTRY = new Map(Object.entries(BORDERS).flatMap(([id, b]) => b.market.map((m) => [m, id] as const)));

type Potential = (units: Engine, state: Engine, weather: Engine, clock: number) =>
  { onshore: number; offshore: number; pv: number; rooftop: number };

export class ReliefWatch {
  private readonly vreOf: Potential;
  private readonly co: Engine;
  private readonly real: number;
  private readonly places = new Map<string, number>();
  private readonly names: Relief['places'] = [];
  private readonly district: Map<string, District>;
  private plan: Plan | null = null;
  private readonly hours: { n: number; mw: Map<number, number>; could: Map<number, number> }[] = [];
  private readonly plans: (Plan | null)[] = [];

  private readonly lines: Line[];

  constructor(co: Engine, real: number, lines: Line[], districts: District[], vreOf: Potential) {
    if (!vreOf) throw new Error('Rebuild the simulation engine with npm run engine to read renewable potential.');
    this.vreOf = vreOf;
    this.co = co;
    this.real = real;
    this.lines = lines;
    this.district = new Map(districts.flatMap((d) => d[4].map((code) => [code, d] as const)));
    const r = co.redispatcher;
    const plan = r.plan.bind(r);
    const column = r.column.bind(r);
    // The engine moves power from one lever to another, pair by pair, and asks for the two of a pair in turn.
    let asked: Engine[] = [];
    r.column = (lever: Engine) => {
      asked.push(lever);
      return column(lever);
    };
    r.plan = (levers: Engine[], flow: Float64Array, limitOf: (line: number) => number) => {
      const before = Float64Array.from(flow);
      asked = [];
      const out = plan(levers, flow, limitOf);
      const at = new Map(levers.map((l, i) => [l, i]));
      const tried: [number, number][] = [];
      for (let i = 0; i + 1 < asked.length; i += 2) tried.push([at.get(asked[i])!, at.get(asked[i + 1])!]);
      const change = Array.from(out.delta as Float64Array, (v) => v * real);
      // The plan of secure.ts writes its own pairs down, and names the lines that a failure would make too full.
      const swaps: Plan['swaps'] = out.swaps ? out.swaps.map((s: Plan['swaps'][number]) => ({ ...s, mw: s.mw * real })) : pair(change, tried);
      const over: Plan['over'] = [];
      if (out.starts) for (const { line, full, felt } of out.starts as SecurePlan['starts']) over.push({ line, mw: Math.abs(before[line]) * real, felt, failing: full });
      else r.lines.forEach((line: number, k: number) => {
        if (Math.abs(before[line]) < limitOf(line) * 1.005) return;
        const felt = new Float64Array(levers.length);
        r.feel(levers, k, felt);
        over.push({ line, mw: before[line] * real, felt });
      });
      this.plan = { keys: levers.map((l) => l.key.replace('~sea', '')), mw: change, over, swaps };
      return out;
    };
  }

  /** The place of a district or a state in the file's list. */
  private placeOf(code: string, state?: { name: string; lon: number; lat: number }): number {
    const d = this.district.get(code);
    const id = d ? d[4][0] : code;
    let i = this.places.get(id);
    if (i === undefined) {
      if (!d && !state) throw new Error(`the engine names a place that is not known: ${code}`);
      this.places.set(id, (i = this.names.length));
      this.names.push(d ? [id, d[1], d[2], d[3]] : [id, state!.name, state!.lon, state!.lat]);
    }
    return i;
  }

  /** After a step of the engine: what it held back, in the hour `h` of the run. */
  step(h: number): void {
    const e = (this.hours[h] ??= { n: 0, mw: new Map(), could: new Map() });
    e.n++;
    const { plan } = this;
    // A district by the sea has two levers, one for its farms at sea and one for its wind and sun on land.
    const lever = new Map<string, number>();
    plan?.keys.forEach((k, i) => {
      if (k.startsWith('wind:')) lever.set(k.slice(5), (lever.get(k.slice(5)) ?? 0) + Math.max(0, -plan.mw[i]));
    });
    for (const r of this.co.regions) {
      if (!r.last) continue;
      const { ids, wind, pv } = this.co.zones.vreShares(r.def.id) as { ids: string[]; wind: Float64Array; pv: Float64Array };
      // Read the same weather and units as this quarter's dispatch, before curtailment.
      // The mix of the power left afterwards is unknown when a state holds everything back.
      const m = r.engine;
      const v = this.vreOf(m.units, m, m.weather, m.clock);
      const scale = r.k * this.real;
      const windy = (v.onshore + v.offshore) * scale;
      const sunny = (v.pv + v.rooftop) * scale;
      const could = ids.map((_, i) => windy * wind[i] + sunny * pv[i]);
      const held = r.last.curtailed * this.real;
      // Subtracting two equal supplies in the engine can leave a few floating-point ulps.
      const cuts = held > 16 * Number.EPSILON * (windy + sunny)
        ? share(held, ids.map((d) => lever.get(d) ?? 0), could)
        : null;
      ids.forEach((code, i) => {
        if (!could[i]) return;
        const at = this.placeOf(code);
        // Count all four quarters in the denominator, even the ones without cuts.
        e.could.set(at, (e.could.get(at) ?? 0) + could[i]);
        if (cuts && cuts[i] > 0) e.mw.set(at, (e.mw.get(at) ?? 0) + cuts[i]);
      });
    }
    if (h % PLANS_EVERY === 0) this.plans[h / PLANS_EVERY] = plan;
  }

  /** The file's part. `shown`: the places in the dataset of the lines that the grid file holds. */
  pack(hours: number, shown: number[]): Relief {
    const held = Array.from({ length: hours }, (_, h) => {
      const e = this.hours[h];
      if (!e) return [];
      return [...e.mw]
        // A whole-MW rounding here can exceed a small district's capacity or lose its cut entirely.
        .map(([at, mw]) => [at, mw / e.n, 100 * (mw / e.could.get(at)!)])
        .sort((a, b) => b[1] - a[1])
        .flat();
    });
    const order = new Map(shown.map((line, i) => [line, i]));
    const plans = Array.from({ length: Math.ceil(hours / PLANS_EVERY) }, (_, i) => this.packPlan(this.plans[i] ?? null, order));
    return { places: this.names, held, everyHours: PLANS_EVERY, plans };
  }

  private packPlan(plan: Plan | null, order: Map<number, number>): ReliefPlan {
    const out: ReliefPlan = { moved: [], borders: {}, swaps: [], lines: [] };
    if (!plan) return out;
    const who = plan.keys.map((key): [kind: 'held' | 'plants' | 'border', where: number | string] => {
      if (key.startsWith('wind:')) return ['held', this.placeOf(key.slice(5))];
      if (key.startsWith('firm:')) return ['plants', this.placeOf(key.slice(5))];
      const border = COUNTRY.get(key);
      return border ? ['border', border] : ['plants', this.placeOf(key, this.stateOf(key))];
    });
    const moved = new Map<number, number>();
    const borders = new Map<string, number>();
    plan.mw.forEach((mw, i) => {
      const [kind, where] = who[i];
      if (kind === 'plants') moved.set(where as number, (moved.get(where as number) ?? 0) + mw);
      if (kind === 'border') borders.set(where as string, (borders.get(where as string) ?? 0) + mw);
    });
    out.moved = [...moved].filter(([, mw]) => Math.abs(mw) >= LEAST).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).flatMap(([at, mw]) => [at, Math.round(mw)]);
    out.borders = Object.fromEntries([...borders].filter(([, mw]) => Math.abs(mw) >= LEAST).map(([id, mw]) => [id, Math.round(mw)]));
    const at = new Map(who.map((w) => [w.join('|'), w]));
    out.swaps = joined(plan.swaps.map(({ from, to, mw }) => ({ from: who[from].join('|'), to: who[to].join('|'), mw })))
      .map(({ from, to, mw }): ReliefPlan['swaps'][number] => [...at.get(from)!, ...at.get(to)!, Math.round(mw)])
      .filter((x) => x[4] >= LEAST)
      .sort((a, b) => b[4] - a[4]);
    for (const { line, mw, felt, failing } of plan.over) {
      const at = order.get(line);
      if (at === undefined) continue;
      const way = Math.sign(mw);
      const by = plan.mw
        .map((change, i) => ({ i, change, off: -way * change * felt[i] }))
        .filter((x) => Math.abs(x.change) >= LEAST && x.off > 1)
        .sort((a, b) => b.off - a.off)
        .slice(0, NAMED)
        .map(({ i, change, off }): ReliefPlan['lines'][number]['by'][number] => [...who[i], Math.round(change), Math.round(off)]);
      out.lines.push({ line: at, without: Math.round((100 * Math.abs(mw)) / this.lines[line].mva), ...(failing ? { failing: Math.round(100 * failing) } : {}), by });
    }
    out.lines.sort((a, b) => (b.failing ?? b.without) - (a.failing ?? a.without));
    return out;
  }

  /** A state by its code: the plants it has outside the districts with many. They are drawn at its middle. */
  private stateOf(code: string): { name: string; lon: number; lat: number } {
    const name = this.co.regions.find((r: Engine) => r.def.id === code)?.def.name as string | undefined;
    const { ids } = this.co.zones.firmShares(code) as { ids: string[] };
    const ds = ids.map((d) => this.district.get(d)!);
    const mean = (k: 2 | 3) => Math.round((ds.reduce((a, d) => a + d[k], 0) / ds.length) * 1000) / 1000;
    if (!name || !ds.length) throw new Error(`the engine names a place that is not known: ${code}`);
    return { name, lon: mean(2), lat: mean(3) };
  }
}

/**
 * Allocate the state's actual cut against this quarter's potential. The two-hour plan
 * can be stale. First keep its proportions where feasible, then use unfilled requests,
 * then the remaining headroom in the same state. Nothing can be taken from an idle site.
 */
export function share(held: number, asked: number[], could: number[]): number[] {
  const valid = (mw: number) => Number.isFinite(mw) && mw >= 0;
  if (asked.length !== could.length || !valid(held) || !asked.every(valid) || !could.every(valid)) {
    throw new RangeError('Invalid district curtailment inputs');
  }
  const sum = (values: number[]) => values.reduce((a, v) => a + v, 0);
  const available = sum(could);
  if (held > available * (1 + 16 * Number.EPSILON)) throw new RangeError(`Cannot curtail ${held} MW from ${available} MW of renewable potential`);
  if (held >= available) return could.slice();

  const requested = sum(asked);
  const scale = requested > held ? held / requested : 1;
  const cuts = asked.map((v, i) => Math.min(v * scale, could[i]));
  for (const target of [asked, could]) {
    const left = held - sum(cuts);
    // Do not turn a rounding residual into a new request to every other district.
    if (left <= 16 * Number.EPSILON * available) break;
    const room = could.map((v, i) => Math.max(0, Math.min(v, target[i]) - cuts[i]));
    const all = sum(room);
    if (!all) continue;
    const part = Math.min(1, left / all);
    for (let i = 0; i < cuts.length; i++) cuts[i] = Math.min(could[i], cuts[i] + part * room[i]);
  }
  return cuts;
}

/**
 * The same swaps with nobody on both sides. A plan is made in rounds: one round lets a plant make more, and a later
 * one lets it make less for another line. What only goes through a place is written from its first to its last end.
 */
export function joined(swaps: { from: string; to: string; mw: number }[]): { from: string; to: string; mw: number }[] {
  const out = new Map<string, Map<string, number>>();
  const add = (from: string, to: string, mw: number) => {
    if (from === to || !(mw > 0)) return;
    const row = out.get(from) ?? out.set(from, new Map()).get(from)!;
    row.set(to, (row.get(to) ?? 0) + mw);
  };
  for (const s of swaps) add(s.from, s.to, s.mw);
  for (const place of [...out.keys()]) {
    const less = [...out].flatMap(([from, row]) => (row.has(place) ? [{ from, mw: row.get(place)! }] : [])).sort((a, b) => b.mw - a.mw);
    const more = [...out.get(place)!].map(([to, mw]) => ({ to, mw })).sort((a, b) => b.mw - a.mw);
    if (!less.length) continue;
    for (const { from } of less) out.get(from)!.delete(place);
    out.delete(place);
    for (let i = 0, j = 0; i < less.length || j < more.length; ) {
      if (j >= more.length) add(less[i].from, place, less[i++].mw);
      else if (i >= less.length) add(place, more[j].to, more[j++].mw);
      else {
        const mw = Math.min(less[i].mw, more[j].mw);
        add(less[i].from, more[j].to, mw);
        if (!((less[i].mw -= mw) > 1e-9)) i++;
        if (!((more[j].mw -= mw) > 1e-9)) j++;
      }
    }
  }
  return [...out].flatMap(([from, row]) => [...row].map(([to, mw]) => ({ from, to, mw })));
}

/**
 * How much each pair swapped, from what every lever changed by in all and the pairs that were tried: the
 * amounts that give each lever its sum. Where the pairs leave more than one answer, the even one.
 */
export function pair(change: number[], tried: [from: number, to: number][]): { from: number; to: number; mw: number }[] {
  const pairs = [...new Map(tried.map((p) => [p.join('|'), p])).values()].filter(([from, to]) => change[from] < 0 && change[to] > 0).map(([from, to]) => ({ from, to, mw: 1 }));
  for (let round = 0; round < 200; round++)
    for (const side of ['from', 'to'] as const) {
      const sum = new Map<number, number>();
      for (const p of pairs) sum.set(p[side], (sum.get(p[side]) ?? 0) + p.mw);
      for (const p of pairs) p.mw *= Math.abs(change[p[side]]) / (sum.get(p[side]) || 1);
    }
  return pairs.filter((p) => p.mw > 0.5);
}
