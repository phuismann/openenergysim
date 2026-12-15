/**
 * Germany's mean load in 2025 by month, kind of day and quarter hour, from Energy-Charts: what the
 * engine's own curve is brought to (`putDataset`). It peaks twice a day and an hour too early,
 * and gas follows every such error. Writes config/load-2025.json, which is kept in git.
 *
 *   npm run loadshape
 *
 * 2025, because the engine moves its load by how far the weather is from 2025's.
 */
import { join } from 'node:path';
import { loadEngine, ROOT } from './engine.ts';
import { download, writeWhole } from './net.ts';
import { DAY } from './time.ts';

/** Days the whole country has off, beside the Sundays. */
const HOLIDAYS = ['01-01', '04-18', '04-21', '05-01', '05-29', '06-09', '10-03', '12-25', '12-26'];
/** Between the years many works stand still: no measure of a working day. */
const BETWEEN = (day: string) => day >= '12-22' || day <= '01-06';

const E = await loadEngine();
const body = await download('https://api.energy-charts.info/public_power?country=de&start=2025-01-01&end=2025-12-31', 2, 31_000);
if (!body) throw new Error('Energy-Charts gave nothing');
const power = JSON.parse(Buffer.from(body).toString('utf8')) as { unix_seconds: number[]; production_types: { name: string; data: (number | null)[] }[] };
const load = power.production_types.find((p) => p.name === 'Load')!.data;

/** month x 96 for a working day, a Saturday, a Sunday or holiday */
const sum = [0, 1, 2].map(() => new Float64Array(12 * 96));
const n = [0, 1, 2].map(() => new Float64Array(12 * 96));
power.unix_seconds.forEach((unix, i) => {
  const v = load[i];
  if (v === null) return;
  // The engine's clock, forty minutes ahead of UTC; the middle of the quarter hour.
  const at = new Date((unix + (E.UTC_LAG_MIN + 7.5) * 60) * 1000);
  if (at.getUTCFullYear() !== 2025) return;
  const day = at.toISOString().slice(5, 10);
  const week = at.getUTCDay();
  const kind = week === 0 || HOLIDAYS.includes(day) ? 2 : week === 6 ? 1 : 0;
  if (kind === 0 && BETWEEN(day)) return;
  const slot = at.getUTCMonth() * 96 + Math.floor((at.getTime() / 1000 % DAY) / 900);
  sum[kind][slot] += v;
  n[kind][slot]++;
});
const [working, saturday, sunday] = sum.map((s, k) =>
  Array.from(s, (v, i) => {
    if (!n[k][i]) throw new Error(`no load for kind ${k}, slot ${i}`);
    return Math.round(v / n[k][i]);
  })
);
const file = { about: 'Mean load of Germany in 2025, MW, by month (12) and quarter hour (96) of a clock 40 minutes ahead of UTC', source: 'Energy-Charts (CC BY 4.0)', working, saturday, sunday };
writeWhole(join(ROOT, 'config', 'load-2025.json'), JSON.stringify(file).replace(/"(working|saturday|sunday)"/g, '\n"$1"') + '\n');
console.log(`load of 2025 written; January at noon ${working[48]} MW on a working day, ${sunday[48]} MW on a Sunday`);
