/**
 * Does a correction bring the model closer to what was measured? Runs the same days twice, with
 * and without it, under the same weather, prices and tuning, and prints both errors.
 *
 *   npm run check -- <correction.json>
 *
 * Works on the cache of the last run. It reports and never decides: a true correction can make
 * the totals worse where another error hid it.
 */
import { resolve } from 'node:path';
import { Bench, keptTuning, windConfig } from './bench.ts';
import { correct, problemsOf, readBase, readCorrection, readCorrections } from './dataset.ts';
import { measured, score } from './measured.ts';
import { readyOf } from './ready.ts';
import { DAY, H, iso, layWindow } from './time.ts';
import { SERIES } from './types.ts';
import { forecastRuns } from './weather.ts';

/** Under this change in the mean error the two runs count as the same. */
const SAME = 0.0005;

const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) throw new Error('usage: npm run check -- <correction.json>');
const today = Math.floor(Date.now() / 1000 / DAY) * DAY;
const base = readBase(today - DAY);
const c = readCorrection(resolve(file));
const wrong = problemsOf(c, base);
if (wrong.length) {
  console.error(`${c.id} is not valid:\n  ${wrong.join('\n  ')}`);
  process.exit(1);
}
const standing = readCorrections().filter((x) => x.id !== c.id);
const without = correct(base, standing);
const withIt = correct(base, [...standing, c]);

const { shift } = layWindow(today - 2 * DAY, today + 2 * DAY);
const runs = await forecastRuns(windConfig(), today - 8 * DAY, true);
const m = await measured(today - 8 * DAY, true);
const days = Bench.keptDays(without.version, shift).filter((d) => d >= today - 8 * DAY && d < today);
const last = Math.max(...m.series.load.keys()) + H;
if (!days.length || !runs.length) throw new Error('nothing kept to check against: npm run run first');
const start = days[0];
const from = Math.max(start, runs[0].from + H);

const bench = await Bench.open();
const ready = readyOf(m, today - DAY);
bench.use(without, base, ready);
bench.setMarkets(m, shift, start, last);
const tuning = keptTuning(without.version, today - DAY);
const conditions = { runs, shift, windFactor: tuning?.windFactor ?? 1, sunFactor: tuning?.sunFactor ?? 1, gas: tuning?.gasEurPerMWh ?? null };
bench.set(conditions);
const state = bench.stateAt(start, shift, without.version);
const a = bench.run(state, shift, from, last);
const { notSimulated } = bench.use(withIt, base, ready);
const b = bench.run(state, shift, from, last);

console.log(`${c.target}: ${JSON.stringify(c.set)}\n${iso(from)} to ${iso(last)}`);
if (notSimulated.includes(c.target)) console.log('This plant is in the dataset but not in the simulation, so nothing can change.');
const rows: Record<string, { before: number; after: number; change: number }> = {};
let sumBefore = 0;
let sumAfter = 0;
let n = 0;
const put = (key: string, before: ReturnType<typeof score>, after: ReturnType<typeof score>) => {
  if (!before || !after) return;
  rows[key] = { before: before.mae, after: after.mae, change: Math.round((after.mae - before.mae) * 10) / 10 };
};
for (const k of SERIES) {
  const x = score(a.series[k], m.series[k]);
  const y = score(b.series[k], m.series[k]);
  put(k, x, y);
  if (!x || !y) continue;
  // Each series counts by its own size, so the price weighs as much as the wind.
  const size = [...m.series[k]].filter(([h]) => h >= from && h < last).reduce((s, [, v], _, all) => s + Math.abs(v) / all.length, 0) || 1;
  sumBefore += x.mae / size;
  sumAfter += y.mae / size;
  n++;
}
for (const id of Object.keys(a.borders)) put(`border ${id}`, score(a.borders[id], m.borders[id]), score(b.borders[id], m.borders[id]));
console.log('Mean error against the measured hours (MW; price in EUR/MWh):');
console.table(rows);
const before = sumBefore / n;
const after = sumAfter / n;
const pct = (v: number) => `${(v * 100).toFixed(2)} %`;
console.log(`All series together: ${pct(before)} before, ${pct(after)} after.`);
console.log(Math.abs(after - before) < SAME ? 'SAME: the totals cannot tell the two apart. Judge it by its source.' : after < before ? 'CLOSER to what was measured.' : 'FURTHER from what was measured.');
