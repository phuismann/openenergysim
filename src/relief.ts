/**
 * What the model does so that no line is too full: the wind and sun it holds back, the plants that
 * make more or less instead, and the lines it does this for. The engine plans this every second hour
 * (`Redispatcher.plan`); here a run listens to its plans and writes them down by district.
 *
 * All of it is simulated. The operators publish their own measures by plant and by day, not by hour.
 */
import type { Engine } from './engine.ts';
import { BORDERS } from './measured.ts';
import type { District, Line, Relief, ReliefPlan } from './types.ts';

/** Hours one plan holds for: the engine's `PLAN_EVERY`. */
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
  /** each line over its limit without the plan: its place in the dataset, MW on it, and what it feels of a MW of each lever */
  over: { line: number; mw: number; felt: Float64Array }[];
  /** MW that one lever makes less and another more in its place */
  swaps: { from: number; to: number; mw: number }[];
}

const COUNTRY = new Map(Object.entries(BORDERS).flatMap(([id, b]) => b.market.map((m) => [m, id] as const)));

export class ReliefWatch {
  private readonly co: Engine;
  private readonly real: number;
  private readonly places = new Map<string, number>();
  private readonly names: Relief['places'] = [];
  private readonly district: Map<string, District>;
  private plan: Plan | null = null;
  private readonly hours: { n: number; mw: Map<number, number>; could: Map<number, number> }[] = [];
  private readonly plans: (Plan | null)[] = [];

  private readonly lines: Line[];

  constructor(co: Engine, real: number, lines: Line[], districts: District[]) {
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
      const swaps = pair(Array.from(out.delta as Float64Array, (v) => v * real), tried);
      const over: Plan['over'] = [];
      r.lines.forEach((line: number, k: number) => {
        if (Math.abs(before[line]) < limitOf(line) * 1.005) return;
        const felt = new Float64Array(levers.length);
        r.feel(levers, k, felt);
        over.push({ line, mw: before[line] * real, felt });
      });
      this.plan = { keys: levers.map((l) => l.key), mw: Array.from(out.delta as Float64Array, (v) => v * real), over, swaps };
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
    const lever = new Map(plan ? plan.keys.flatMap((k, i) => (k.startsWith('wind:') ? [[k.slice(5), Math.max(0, -plan.mw[i])] as const] : [])) : []);
    for (const r of this.co.regions) {
      const held = (r.last?.curtailed ?? 0) * this.real;
      if (held < 0.5) continue;
      const { ids, wind, pv } = this.co.zones.vreShares(r.def.id) as { ids: string[]; wind: Float64Array; pv: Float64Array };
      const made = [(r.last.byFuel.wind ?? 0) * this.real, (r.last.byFuel.solar ?? 0) * this.real];
      const all = made[0] + made[1];
      const could = ids.map((_, i) => (all > 1 ? (made[0] * wind[i] + made[1] * pv[i]) / all : (wind[i] + pv[i]) / 2) * (all + held));
      share(held, ids.map((d) => lever.get(d) ?? 0), could).forEach((mw, i) => {
        if (mw <= 0) return;
        const at = this.placeOf(ids[i]);
        e.mw.set(at, (e.mw.get(at) ?? 0) + mw);
        e.could.set(at, (e.could.get(at) ?? 0) + Math.max(mw, could[i]));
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
        .map(([at, mw]) => [at, Math.round(mw / e.n), Math.round((100 * mw) / e.could.get(at)!)])
        .filter(([, mw]) => mw >= 1)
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
    const swaps = new Map<string, ReliefPlan['swaps'][number]>();
    for (const { from, to, mw } of plan.swaps) {
      const key = [...who[from], ...who[to]].join('|');
      const was = swaps.get(key)?.[4] ?? 0;
      swaps.set(key, [...who[from], ...who[to], was + mw] as ReliefPlan['swaps'][number]);
    }
    out.swaps = [...swaps.values()].map((x): ReliefPlan['swaps'][number] => [x[0], x[1], x[2], x[3], Math.round(x[4])]).filter((x) => x[4] >= LEAST).sort((a, b) => b[4] - a[4]);
    for (const { line, mw, felt } of plan.over) {
      const at = order.get(line);
      if (at === undefined) continue;
      const way = Math.sign(mw);
      const by = plan.mw
        .map((change, i) => ({ i, change, off: -way * change * felt[i] }))
        .filter((x) => Math.abs(x.change) >= LEAST && x.off > 1)
        .sort((a, b) => b.off - a.off)
        .slice(0, NAMED)
        .map(({ i, change, off }): ReliefPlan['lines'][number]['by'][number] => [...who[i], Math.round(change), Math.round(off)]);
      out.lines.push({ line: at, without: Math.round((100 * Math.abs(mw)) / this.lines[line].mva), by });
    }
    out.lines.sort((a, b) => b.without - a.without);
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
 * What a state held back, by district: first what the lines asked of each, then the rest by what each
 * could still make. Less than the lines asked for (the wind dropped since the plan): all of them less.
 */
export function share(held: number, asked: number[], could: number[]): number[] {
  const sum = asked.reduce((a, v) => a + v, 0);
  if (sum >= held) return asked.map((v) => (v * held) / (sum || 1));
  const room = could.map((v, i) => Math.max(0, v - asked[i]));
  const all = room.reduce((a, v) => a + v, 0);
  return asked.map((v, i) => v + (held - sum) * (all > 0 ? room[i] / all : 1 / asked.length));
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
