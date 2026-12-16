/**
 * What the plants could really do lately, read from the seven days before the hours shown.
 *
 * Two things the engine cannot know. Its fleets are 2025's average, all of it free to run at a
 * high enough price, while plants stand in repair or reserve. And it holds only the sources it
 * names, while about a tenth of the country's supply is oil, waste, works' own plants and what no
 * source is recorded for. Without both, gas makes up the difference.
 */
import type { Hourly, Measured } from './measured.ts';
import { DAY, H } from './time.ts';

export interface Ready {
  /** MW: the most each made in any hour of the days read */
  lignite: number;
  coal: number;
  gas: number;
  /** MW: the least gas made in any hour of the days read. Its heat is wanted at any price. */
  gasLeast: number;
  /** MW that lignite and hard coal made or more in nineteen hours of twenty: blocks that run on when the price does not pay for them */
  ligniteLeast: number;
  coalLeast: number;
  /** MW, the mean of what the load took beyond the sources compared, pumped storage and trade */
  rest: number;
}

const DAYS = 7;
/** Under this many hours the days read say too little. */
const ENOUGH = 5 * 24;

export function readyOf(m: Measured, until: number): Ready | null {
  const seen = (s: Hourly) => [...s].filter(([h]) => h >= until - DAYS * DAY && h + H <= until).map(([, v]) => v);
  const { lignite, coal, gas } = m.series;
  const rest = seen(m.rest);
  if ([lignite, coal, gas].some((s) => seen(s).length < ENOUGH) || rest.length < ENOUGH) return null;
  const most = (s: Hourly) => Math.round(Math.max(...seen(s)));
  const least = (s: Hourly) => {
    const low = seen(s).sort((a, b) => a - b);
    return Math.round(low[Math.floor(low.length / 20)]);
  };
  return { lignite: most(lignite), coal: most(coal), gas: most(gas), gasLeast: Math.round(Math.min(...seen(gas))), ligniteLeast: least(lignite), coalLeast: least(coal), rest: Math.max(0, Math.round(rest.reduce((a, v) => a + v, 0) / rest.length)) };
}
