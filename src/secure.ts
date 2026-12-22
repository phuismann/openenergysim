/**
 * What the control rooms look at: no line may go over what it can carry when any one circuit of the grid fails (n-1).
 * The engine by itself holds every line to a flat 70 percent of its rating in its place. Here it follows from the grid:
 * the reactances say where the power of a lost circuit goes.
 *
 * Two kinds of failure are looked at for each line: one of its own circuits, whose power the others take over, less what
 * finds another way; and a circuit of another line, of which the share `D` comes over to this one.
 *
 * What helps, in this order: switching a 220 kV line off, which costs nothing (EnWG 13 (1): measures in the grid before
 * measures in the market), then plants, wind, sun and trade, swapped pair by pair as the engine does it.
 */
import type { Engine } from './engine.ts';

/** A swap that takes less than this share off a line does not help it. */
const MIN_EFFECT = 0.05;
const MOVES = 600;
const ROUNDS = 4;
/** How many levers are looked at for each limit, and how many pairs of them are tried. */
const SENDERS = 16;
const RECEIVERS = 12;
const TRIES = 6;
/** EUR/MWh: no swap counts as cheaper. */
const CHEAPEST = 30;
/** Limits this near to being reached are watched while power is moved. */
const NEAR = 0.6;
/** The worst failures that are kept for each line. */
const KEEP = 3;
/** A failure that moves less than this share onto a line is not looked at. The operators leave out what is under 5 percent, too. */
const LEAST = 0.03;
/** Lines switched off at the same time at most, and what of the strain must be gone for it to be worth it. */
const SWITCHES = 4;
const GAIN = 0.85;
/** Grids with lines switched off that are kept. */
const KEPT = 14;

/** Where power goes in one state of the grid. All lists run over `ac`, the lines that power finds its own way through. */
interface Table {
  ac: Int32Array;
  n: number;
  /** MW on a line for each MW put in at a place */
  rows: Float64Array[];
  /** MW on line l for each MW sent from one end of line m to its other: M[l * n + m] */
  M: Float32Array;
  /** share of what m carried on one circuit that line l takes when that circuit fails */
  D: Float32Array;
  /** what is left of a line's own limit when one of its circuits fails */
  own: Float64Array;
  /** the lines whose failure a line feels */
  near: Int32Array[];
}

export interface Rules {
  /** MW a line may carry after a failure, at the engine's scale */
  most: (line: number) => number;
  /** lines behind a phase shifter that keeps them within so many MW: what is more goes the other ways round */
  held: [line: number, mw: number][];
  /**
   * A cable from abroad that gives way by itself when a line fails: these lines may then carry more, by what the cable
   * takes off them.
   */
  gives: { cable: number; lines: number[] } | null;
}

export interface SecurePlan {
  delta: Float64Array;
  moved: number;
  cost: number;
  residual: { lines: number; mw: number };
  /**
   * the lines that would be over a limit without the plan, how full the worst failure would make them, 1 for just full,
   * and the MW that each lever puts on them in that failure for each MW it makes
   */
  starts: { line: number; full: number; felt: Float64Array }[];
  /** who makes less, who makes more in its place, and how much */
  swaps: { from: number; to: number; mw: number }[];
  /** the lines that are switched off */
  off: number[];
}

const tables = new Map<string, { base: Table; opened: Map<string, Table | null> }>();
const GRIDS = 6;

function finish(ac: Int32Array, n: number, rows: Float64Array[], M: Float32Array, circuits: (m: number) => number, skip = -1, was?: Float32Array): Table | null {
  const D = new Float32Array(n * n);
  const own = new Float64Array(n).fill(1);
  for (let m = 0; m < n; m++) {
    if (m === skip) continue;
    const c = circuits(m);
    const stays = 1 - M[m * n + m] / c;
    if (c > 1) own[m] = Math.max(0.02, stays);
    if (stays < 0.02) {
      // The only way to a place: nothing takes over. A switch that makes one is none.
      if (was && was[m * n + m] / c < 0.98) return null;
      continue;
    }
    for (let l = 0; l < n; l++) if (l !== m) D[l * n + m] = M[l * n + m] / c / stays;
  }
  const near = Array.from({ length: n }, (_, l) => {
    const out: number[] = [];
    for (let m = 0; m < n; m++) if (Math.abs(D[l * n + m]) >= LEAST) out.push(m);
    return Int32Array.from(out);
  });
  return { ac, n, rows, D, own, M, near };
}

function tableOf(grid: Engine): { base: Table; opened: Map<string, Table | null> } {
  const t = grid.topology();
  const ac = Int32Array.from(t.ac.filter((k: number) => !grid.lines[k].transformer));
  const n = ac.length;
  let hash = 0;
  for (const k of t.ac) hash = (hash * 31 + t.edgeW[k] * 1e3 + grid.lines[k].circuits) % 1e12;
  const key = `${n}:${t.ac.length}:${hash}`;
  const was = tables.get(key);
  if (was) return was;
  const rows = Array.from(ac, (k) => grid.lineRow(k) as Float64Array);
  const M = new Float32Array(n * n);
  const a = Int32Array.from(ac, (k) => t.star[grid.lines[k].a]);
  const b = Int32Array.from(ac, (k) => t.star[grid.lines[k].b]);
  for (let l = 0; l < n; l++) for (let m = 0; m < n; m++) M[l * n + m] = rows[l][a[m]] - rows[l][b[m]];
  const made = { base: finish(ac, n, rows, M, (m) => Math.max(1, grid.lines[ac[m]].circuits || 1))!, opened: new Map<string, Table | null>() };
  if (tables.size >= GRIDS) tables.delete(tables.keys().next().value!);
  tables.set(key, made);
  return made;
}

/** The same grid with line q switched off. Null where that leaves a place with a single circuit. */
function opened(grid: Engine, T: Table, q: number): Table | null {
  const { ac, n } = T;
  const left = 1 - T.M[q * n + q];
  if (left < 0.05) return null;
  const M = new Float32Array(n * n);
  const rows = T.rows.map((r, l) => {
    if (l === q) return new Float64Array(r.length);
    const s = T.M[l * n + q] / left;
    return s ? r.map((v, i) => v + s * T.rows[q][i]) : r;
  });
  for (let l = 0; l < n; l++) {
    if (l === q) continue;
    const s = T.M[l * n + q] / left;
    for (let m = 0; m < n; m++) if (m !== q) M[l * n + m] = T.M[l * n + m] + s * T.M[q * n + m];
  }
  return finish(ac, n, rows, M, (m) => Math.max(1, grid.lines[ac[m]].circuits || 1), q, T.M);
}

/** A planner for the engine's `Redispatcher.plan`: the levers and the flow on every line in, what each lever does out. The flow is changed to what it is after. */
export function securePlanner(grid: Engine, rules: Rules): (levers: Engine[], flow: Float64Array) => SecurePlan {
  const known = tableOf(grid);
  const T0 = known.base;
  const { ac, n } = T0;
  const place = new Map(Array.from(ac, (k, i) => [k, i]));
  const at = (line: number): number => place.get(line) ?? -1;
  let T = T0;
  let off: number[] = [];
  const maySwitch = Array.from(ac, (k) => grid.lines[k].kv === 220);
  const without = (list: number[]): Table | null => {
    if (!list.length) return T0;
    const key = list.join();
    let t = known.opened.get(key);
    if (t === undefined) {
      const base = without(list.slice(0, -1));
      t = base ? opened(grid, base, list[list.length - 1]) : null;
    } else known.opened.delete(key);
    known.opened.set(key, t);
    if (known.opened.size > KEPT) known.opened.delete(known.opened.keys().next().value!);
    return t;
  };

  const cable = rules.gives && rules.gives.cable >= 0
    ? { line: rules.gives.cable, node: grid.topology().star[grid.lines[rules.gives.cable].a] as number, on: new Set(rules.gives.lines.map(at).filter((i) => i >= 0)) }
    : null;
  let import_ = 0;
  const mean = new Map<Float64Array, number>();
  /** MW that the cable puts on line l */
  const pull = (t: Table, l: number): number => {
    const r = t.rows[l];
    let a = mean.get(r);
    if (a === undefined) mean.set(r, (a = r.reduce((x, y) => x + y, 0) / Math.max(1, r.length)));
    return import_ * (r[cable!.node] - a);
  };
  /** MW that the cable takes off line l by giving way when m fails (m < 0: one of its own circuits), where l then carries v */
  const eased = (t: Table, l: number, m: number, v: number): number => {
    if (!cable || !import_ || !cable.on.has(l)) return 0;
    return Math.max(0, (pull(t, l) + (m < 0 ? 0 : t.D[l * n + m] * pull(t, m))) * Math.sign(v));
  };

  const shifted = rules.held.map(([k, mw]) => [at(k), mw] as const).filter(([i]) => i >= 0);
  const holdBack = (t: Table, f: Float64Array): void => {
    for (let pass = 0; pass < 2; pass++)
      for (const [q, most] of shifted) {
        if (Math.abs(f[q]) <= most * 1.001) continue;
        const x = (Math.sign(f[q]) * most - f[q]) / Math.max(0.05, 1 - t.M[q * n + q]);
        for (let i = 0; i < n; i++) f[i] += x * (i === q ? 1 - t.M[q * n + q] : -t.M[i * n + q]);
      }
  };

  /** What is over its limit in the worst failure of each line, in all and line by line, the worst first. */
  const strain = (t: Table, f: Float64Array, most: Float64Array): { sum: number; by: [number, number][] } => {
    let sum = 0;
    const by: [number, number][] = [];
    for (let l = 0; l < n; l++) {
      const list = t.near[l];
      let w = Math.max(Math.abs(f[l]) - most[l], (Math.abs(f[l]) - eased(t, l, -1, f[l])) / t.own[l] - most[l]);
      for (let i = 0; i < list.length; i++) {
        const y = f[l] + t.D[l * n + list[i]] * f[list[i]];
        const x = Math.abs(y) - most[l];
        if (x > w) w = Math.max(w, x - eased(t, l, list[i], y));
      }
      if (w > 0.005 * most[l]) {
        sum += w;
        by.push([w, l]);
      }
    }
    return { sum, by: by.sort((a, b) => b[0] - a[0]) };
  };

  /** Lines at 220 kV off, one after the other, while each takes a good part of the strain away. */
  const switchOff = (f0: Float64Array, most: Float64Array): Float64Array => {
    let f = f0;
    let now = strain(T, f, most);
    while (off.length < SWITCHES && now.sum > 0) {
      const tries = new Set<number>();
      for (const [, l] of now.by.slice(0, 3)) {
        if (maySwitch[l]) tries.add(l);
        const ways: [number, number][] = [];
        for (let q = 0; q < n; q++) {
          if (!maySwitch[q] || q === l || off.includes(q)) continue;
          const d = (T.M[l * n + q] / Math.max(0.05, 1 - T.M[q * n + q])) * f[q];
          if (d * f[l] < 0) ways.push([Math.abs(d), q]);
        }
        for (const [, q] of ways.sort((a, b) => b[0] - a[0]).slice(0, 2)) tries.add(q);
      }
      let best: { list: number[]; t: Table; f: Float64Array; then: ReturnType<typeof strain> } | null = null;
      for (const q of tries) {
        const list = [...off, q];
        const t = without(list);
        if (!t) continue;
        const s = f[q] / (1 - T.M[q * n + q]);
        const g = f.map((v, l) => v + T.M[l * n + q] * s);
        g[q] = 0;
        const then = strain(t, g, most);
        if (then.sum < now.sum * GAIN && (!best || then.sum < best.then.sum)) best = { list, t, f: g, then };
      }
      if (!best) break;
      ({ list: off, t: T, f, then: now } = best);
    }
    return f;
  };

  const packs = new Map<string, { node: number; w: number }[]>();
  const columns = new Map<string, Float64Array>();
  const everywhere = new Map<string, Float64Array>();
  const felt = new Map<number, { g: Float64Array; order: Int32Array }>();
  let last: Engine[] | null = null;
  const packOf = (l: Engine) => packs.get(l.key) ?? (packs.set(l.key, l.weights()), packs.get(l.key)!);
  /** MW on each line for each MW of a lever, with the lines off that are switched off. */
  const column = (l: Engine): Float64Array => {
    let c = columns.get(l.key);
    if (c) return c;
    const w = packOf(l);
    const s: Float64Array | null = w.length ? grid.sensitivity(w) : null;
    c = Float64Array.from(ac, (k) => (s ? s[k] : 0));
    off.forEach((q, i) => {
      const t = without(off.slice(0, i))!;
      const x = c![q] / (1 - t.M[q * n + q]);
      for (let j = 0; j < n; j++) c![j] += t.M[j * n + q] * x;
      c![q] = 0;
    });
    columns.set(l.key, c);
    if (s) everywhere.set(l.key, Float64Array.from(s));
    return c;
  };

  return (levers, flow) => {
    if (cable) import_ = Math.max(0, -flow[cable.line]);
    let f: Float64Array = Float64Array.from(ac, (k) => flow[k]);
    const most = Float64Array.from(ac, (k) => Math.max(1e-6, rules.most(k)));
    const before = off.join();
    off = [];
    T = T0;
    holdBack(T, f);
    f = switchOff(f, most);
    const { rows, D, own } = T;
    if (last !== levers || before !== off.join()) {
      last = levers;
      for (const m of [columns, packs, everywhere, felt]) m.clear();
    }

    // One limit for each line and failure that matters: the line, what fails (-1: one of its own circuits), and the MW.
    const cl: number[] = [];
    const cm: number[] = [];
    const cd: number[] = [];
    const limit: number[] = [];
    const givenUp: boolean[] = [];
    const seen = new Set<number>();
    const add = (l: number, m: number): boolean => {
      const key = l * (n + 1) + (m < 0 ? n : m);
      if (seen.has(key)) return false;
      seen.add(key);
      cl.push(l);
      cm.push(m);
      cd.push(m < 0 ? 0 : D[l * n + m]);
      limit.push(m < 0 ? Math.min(most[l], most[l] * own[l] + eased(T, l, -1, f[l])) : most[l] + eased(T, l, m, f[l] + D[l * n + m] * f[m]));
      givenUp.push(false);
      return true;
    };
    const value = (c: number): number => (cm[c] < 0 ? f[cl[c]] : f[cl[c]] + cd[c] * f[cm[c]]);
    /** Each line with its worst failures, as the flows stand: true when one over its limit was not known yet. */
    const watch = (from: number): boolean => {
      let fresh = false;
      for (let l = 0; l < n; l++) {
        const best = new Array(KEEP).fill(-1) as number[];
        const v = new Array(KEEP).fill(from * most[l]) as number[];
        const list = T.near[l];
        for (let i = 0; i < list.length; i++) {
          const m = list[i];
          const x = Math.abs(f[l] + D[l * n + m] * f[m]);
          if (x <= v[KEEP - 1]) continue;
          let j = KEEP - 1;
          while (j > 0 && v[j - 1] < x) {
            v[j] = v[j - 1];
            best[j] = best[j - 1];
            j--;
          }
          v[j] = x;
          best[j] = m;
        }
        best.forEach((m, i) => {
          if (m >= 0 && add(l, m) && v[i] > most[l] * 1.001) fresh = true;
        });
      }
      return fresh;
    };
    for (let l = 0; l < n; l++) add(l, -1);
    watch(0.8);
    const count = levers.length;
    /** What a limit feels of a MW of each lever: of the line, and of what it takes over from the one that fails. */
    const feels = (c: number): Float64Array => {
      const g = new Float64Array(count);
      const A = rows[cl[c]];
      const other = cm[c] < 0 ? null : rows[cm[c]];
      const d = cd[c];
      for (let z = 0; z < count; z++) {
        let q = 0;
        for (const { node, w } of packOf(levers[z])) q += w * (A[node] + (other ? d * other[node] : 0));
        g[z] = q;
      }
      return g;
    };
    const worstOf = new Map<number, { c: number; full: number }>();
    for (let c = 0; c < cl.length; c++) {
      const full = Math.abs(value(c)) / limit[c];
      if (full > 1.005 && full > (worstOf.get(cl[c])?.full ?? 0)) worstOf.set(cl[c], { c, full });
    }
    const starts = [...worstOf].map(([l, { c, full }]) => ({ line: ac[l], full, felt: feels(c).map((x) => x * Math.sign(value(c))) }));

    const up = Float64Array.from(levers, (l) => Math.max(0, l.up));
    const down = Float64Array.from(levers, (l) => Math.max(0, l.down));
    const delta = new Float64Array(count);
    const swaps = new Map<number, number>();
    const e = new Float64Array(n);
    let cost = 0;
    let near: number[] = [];
    /** What is over in all, after a move of x whose effect on each line is e. */
    const over = (x: number): number => {
      let s = 0;
      for (let i = 0; i < near.length; i++) {
        const c = near[i];
        const l = cl[c];
        const m = cm[c];
        const v = f[l] + x * e[l] + (m < 0 ? 0 : cd[c] * (f[m] + x * e[m]));
        const a = Math.abs(v) - limit[c];
        if (a > 0) s += (a / limit[c]) * most[l];
      }
      return s;
    };
    const wind = levers.map((l) => (l.key as string).startsWith('wind:'));
    for (let round = 0; round < ROUNDS; round++) {
      if (round) holdBack(T, f);
      for (let move = 0; move < MOVES; move++) {
        let worst = -1;
        let full = 1 + 1e-4;
        let sum = 0;
        near = [];
        for (let c = 0; c < cl.length; c++) {
          if (givenUp[c]) continue;
          const a = Math.abs(value(c));
          if (a < NEAR * limit[c]) continue;
          near.push(c);
          if (a > limit[c]) sum += (a / limit[c]) * most[cl[c]] - most[cl[c]];
          if (a / limit[c] > full) {
            worst = c;
            full = a / limit[c];
          }
        }
        if (worst < 0) break;
        const l = cl[worst];
        const m = cm[worst];
        const v = value(worst);
        const s = v > 0 ? 1 : -1;
        const need = Math.abs(v) - limit[worst];
        const id = l * (n + 1) + (m < 0 ? n : m);
        let by = felt.get(id);
        if (!by) {
          const g = feels(worst);
          felt.set(id, (by = { g, order: Int32Array.from({ length: count }, (_, z) => z).sort((a, b) => g[b] - g[a]) }));
        }
        const { g, order } = by;
        const from: number[] = [];
        const to: number[] = [];
        for (let i = 0; i < count && from.length < SENDERS; i++) {
          const z = order[s > 0 ? i : count - 1 - i];
          if (down[z] > 1e-9) from.push(z);
        }
        for (let i = 0; i < count && to.length < RECEIVERS; i++) {
          const z = order[s > 0 ? count - 1 - i : i];
          if (up[z] > 1e-9) to.push(z);
        }
        const pairs: { u: number; d: number; effect: number; worth: number }[] = [];
        for (const u of from)
          for (const d of to) {
            if (u === d) continue;
            const effect = s * (g[u] - g[d]);
            if (effect < MIN_EFFECT) continue;
            // The more a district's wind is held back already, the sooner the next one's turn comes.
            const more = levers[u].down > 1e-9 && wind[u] ? 1 + Math.max(0, -delta[u]) / levers[u].down : 1;
            pairs.push({ u, d, effect, worth: effect / Math.max(CHEAPEST, levers[d].priceUp - levers[u].priceDown * more) });
          }
        pairs.sort((a, b) => b.worth - a.worth);
        let done = false;
        for (const { u, d, effect } of pairs.slice(0, TRIES)) {
          const less = column(levers[u]);
          const more = column(levers[d]);
          for (let i = 0; i < n; i++) e[i] = more[i] - less[i];
          let x = Math.min(need / effect, down[u], up[d]);
          if (wind[u]) x = Math.min(x, Math.max(0.1 * levers[u].down, 1e-3));
          for (let t = 0; t < 3 && x > 1e-6; t++, x /= 2) {
            if (over(x) >= sum - 1e-6 * (1 + sum)) continue;
            delta[u] -= x;
            delta[d] += x;
            down[u] -= x;
            up[u] += x;
            up[d] -= x;
            down[d] += x;
            cost += x * Math.max(CHEAPEST, levers[d].priceUp - levers[u].priceDown);
            swaps.set(u * count + d, (swaps.get(u * count + d) ?? 0) + x);
            for (let i = 0; i < n; i++) f[i] += x * e[i];
            done = true;
            break;
          }
          if (done) break;
        }
        if (!done) givenUp[worst] = true;
      }
      if (!watch(0.9)) break;
    }

    let moved = 0;
    for (let z = 0; z < count; z++) {
      if (!delta[z]) continue;
      if (delta[z] > 0) moved += delta[z];
      const s = everywhere.get(levers[z].key);
      if (s) for (let k = 0; k < flow.length; k++) if (grid.lines[k].transformer) flow[k] += delta[z] * s[k];
    }
    ac.forEach((k, i) => (flow[k] = f[i]));
    return {
      delta,
      moved,
      cost,
      residual: { lines: 0, mw: 0 },
      starts,
      swaps: [...swaps].map(([key, mw]) => ({ from: Math.floor(key / count), to: key % count, mw })),
      off: off.map((q) => ac[q]),
    };
  };
}
