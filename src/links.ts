/**
 * Direct current lines inside the country. Their converters set how much they carry: power does not find its own way
 * through them, as it does through the other lines. The engine knows such lines only from one market to another, and
 * takes what they carry from the trade. Here each is set as the control rooms would: so that the other lines stay
 * clear of their limits, before any plant is told to make more or less.
 */
import type { Engine } from './engine.ts';
import { SECURE } from './lines.ts';

/** From this share of its limit on a line counts as getting full. */
const FULL_FROM = 0.6;
/** What it costs to carry a MW without need, against a line that gets full. */
const IDLE = 0.004;
const ROUNDS = 40;

/**
 * MW on each link, within its rating, that leave the least on the lines that get full. `flow`: MW on each line while the
 * links stand still, `limit`: MW it may carry, `felt[k][i]`: MW on line i for each MW on link k.
 */
export function setLinks(flow: ArrayLike<number>, limit: ArrayLike<number>, felt: ArrayLike<number>[], rating: number[]): number[] {
  const set = rating.map(() => 0);
  const now = Float64Array.from(flow);
  for (let round = 0; round < ROUNDS; round++) {
    let most = 0;
    felt.forEach((on, k) => {
      let slope = (IDLE * set[k]) / rating[k];
      let bend = IDLE / rating[k];
      for (let i = 0; i < now.length; i++) {
        const over = Math.abs(now[i]) - FULL_FROM * limit[i];
        if (over <= 0 || !on[i]) continue;
        slope += (over * Math.sign(now[i]) * on[i]) / limit[i];
        bend += (on[i] * on[i]) / limit[i];
      }
      const to = Math.max(-rating[k], Math.min(rating[k], set[k] - slope / bend));
      const by = to - set[k];
      if (!by) return;
      set[k] = to;
      for (let i = 0; i < now.length; i++) now[i] += by * on[i];
      most = Math.max(most, Math.abs(by) / rating[k]);
    });
    if (most < 1e-3) break;
  }
  return set;
}

/** From now on the links of this country are set anew each time its load flow is worked out. */
export function steerLinks(co: Engine): void {
  const { grid } = co;
  const links = grid.lines.filter((l: Engine) => l.hvdc && !grid.nodes[l.a].abroad && !grid.nodes[l.b].abroad);
  if (!links.length) return;
  const solve = grid.solve.bind(grid);
  let felt: Float64Array[] = [];
  let of = -1;
  grid.solve = (put: Float64Array, across: (l: Engine) => number, clock: number) => {
    const set = new Map<number, number>(links.map((l: Engine) => [l.id, 0]));
    const carries = (l: Engine) => set.get(l.id) ?? across(l);
    solve(put, carries, clock);
    const still = Float64Array.from(grid.flow as Float64Array);
    if (of !== grid.revision) {
      of = grid.revision;
      felt = links.map((l: Engine) => grid.sensitivity([{ node: grid.solveNodeOf(l.a), w: -1 }, { node: grid.solveNodeOf(l.b), w: 1 }]));
    }
    const limit = grid.lines.map((l: Engine) => (l.hvdc || l.transformer ? Infinity : ((SECURE / 100) * l.mva) / grid.real));
    setLinks(still, limit, felt, links.map((l: Engine) => l.mva / grid.real)).forEach((mw, k) => set.set(links[k].id, mw));
    solve(put, carries, clock);
  };
}
