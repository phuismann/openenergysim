/**
 * 2025 again, week by week, for the check of what the model holds back against the list that the operators publish of
 * their own measures (netztransparenz.de, redispatch). The country runs as `run.ts` runs it, under the real weather,
 * trade and prices of 2025, with the plants of the week before. Written down: what each lever was asked for, by hour.
 *
 *   node --experimental-strip-types src/replay-2025.ts <name> --weeks=2,6,10
 *
 * Reads what was measured in 2025 (Energy-Charts, CC BY 4.0) and a state of the country for the day before each week
 * from cache/2025, which is not in the repository. Writes cache/2025/out/<name>.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { Bench } from './bench.ts';
import { correct, readBase, readCorrections } from './dataset.ts';
import { readDistricts } from './districts.ts';
import { ROOT, type Engine } from './engine.ts';
import { BORDERS, hourly, type Hourly, type Measured } from './measured.ts';
import { readyOf } from './ready.ts';
import { DAY, H, YEAR_START } from './time.ts';
import { SERIES } from './types.ts';

const DIR = join(ROOT, 'cache', '2025');
const read = (f: string) => JSON.parse(readFileSync(join(DIR, f), 'utf8'));
const add = (...ms: Hourly[]): Hourly => new Map([...ms[0]].filter(([h]) => ms.every((m) => m.has(h))).map(([h]) => [h, ms.reduce((a, m) => a + m.get(h)!, 0)]));
const minus = (s: Hourly): Hourly => new Map([...s].map(([h, v]) => [h, -v]));

function measured2025(): Measured {
  const [power, cross, paid] = [read('power-2025.json'), read('cbet-2025.json'), read('price-DE-LU-2025.json')];
  const of = (name: string): Hourly => {
    const p = power.production_types.find((x: { name: string }) => x.name === name);
    return p ? hourly(power.unix_seconds, p.data) : new Map();
  };
  const country = (name: string): Hourly => hourly(cross.unix_seconds, cross.countries.find((c: { name: string }) => c.name === name).data, 1000);
  const supply = ['Wind onshore', 'Wind offshore', 'Solar', 'Fossil brown coal / lignite', 'Fossil hard coal', 'Fossil gas', 'Biomass', 'Hydro Run-of-River', 'Hydro water reservoir', 'Hydro pumped storage', 'Hydro pumped storage consumption', 'Cross border electricity trading'];
  const price = hourly(paid.unix_seconds, paid.price);
  return {
    luxembourg: country('Luxembourg'),
    pumps: add(of('Hydro pumped storage'), of('Hydro pumped storage consumption')),
    rest: add(of('Load'), country('Luxembourg'), ...supply.map((n) => minus(of(n)))),
    series: {
      load: of('Load'), wind: add(of('Wind onshore'), of('Wind offshore')), solar: of('Solar'), lignite: of('Fossil brown coal / lignite'), coal: of('Fossil hard coal'),
      gas: of('Fossil gas'), biomass: of('Biomass'), hydro: add(of('Hydro Run-of-River'), of('Hydro water reservoir')), net: of('Cross border electricity trading'), price,
    },
    borders: Object.fromEntries(Object.entries(BORDERS).map(([id, b]) => [id, country(b.country)])),
    prices: { 'DE-LU': price },
  } as unknown as Measured;
}

os.setPriority(os.constants.priority.PRIORITY_LOW);
const name = process.argv[2];
const weeks = (process.argv.find((a) => a.startsWith('--weeks='))?.slice(8) ?? '').split(',').filter(Boolean).map(Number);
if (!name || !weeks.length) throw new Error('usage: replay-2025.ts <name> --weeks=2,6,10');
const m = measured2025();
/** The wind of each day as the live run would read it, from the seven days before. */
const level: number[] = read('windlevel.json');
const bench = await Bench.open();
const E = (bench as Engine).E;
bench.setMarkets(m, 0, YEAR_START, YEAR_START + 365 * DAY);
const open = (bench as Engine).open.bind(bench);
let last: Engine = null;
(bench as Engine).open = (json: string | null, shift: number, quick = false) => (last = open(json, shift, quick));
const districts = readDistricts(ROOT);
const corrections = readCorrections();
const out = { first: 0, days: 365, dayIds: [] as number[], series: Object.fromEntries([...SERIES, 'curtailed'].map((k) => [k, [] as number[]])), ask: [] as Record<string, number>[], districts: districts.rows };
const t0 = performance.now();
for (const w of weeks) {
  // The day before the week runs in; the first week has none.
  const first = w * 7;
  let json: string | null = w ? readFileSync(join(DIR, 'snap', `${first - 1}.json`), 'utf8') : null;
  for (let d = first - (w ? 1 : 0); d < Math.min(365, first + 7); d++) {
    const from = YEAR_START + d * DAY;
    const base = readBase(from);
    const data = correct(base, corrections);
    data.built = { ...data.built, wind_onshore: data.built.wind_onshore * level[d], wind_offshore: data.built.wind_offshore * level[d] };
    bench.use(data, base, readyOf(m, from));
    bench.set({ runs: [], shift: 0, windFactor: 1, sunFactor: 1, gas: null });
    json ??= E.campaignToJson(E.foundCampaign(E.GERMANY, { couplingMinutes: 15 }));
    let plan: { keys: string[]; mw: number[] } | null = null;
    const hours = Array.from({ length: 24 }, () => ({ n: 0, cut: 0, ask: {} as Record<string, number> }));
    const s = bench.run(json!, 0, from, from + DAY, {
      lines: data.lines,
      districts: districts.rows,
      prepare(co, real) {
        const r = co.redispatcher;
        const own = r.plan;
        r.plan = (levers: Engine[], ...rest: unknown[]) => {
          const done = own(levers, ...rest);
          plan = { keys: levers.map((l) => l.key.replace('~sea', '')), mw: Array.from(done.delta as Float64Array, (v) => v * real) };
          return done;
        };
      },
      afterStep(co, real, hour) {
        const x = hours[Math.floor(hour + 1e-6)];
        if (!x) return;
        x.n++;
        x.cut += co.regions.reduce((a: number, r: Engine) => a + (r.last?.curtailed ?? 0), 0) * real;
        plan?.keys.forEach((k, i) => {
          if (Math.abs(plan!.mw[i]) > 0.5) x.ask[k] = (x.ask[k] ?? 0) + plan!.mw[i];
        });
      },
    });
    json = E.campaignToJson(last);
    if (d < first) continue;
    out.dayIds.push(d);
    hours.forEach((x, h) => {
      for (const k of SERIES) out.series[k].push(Math.round((s.series[k].get(from + h * H) ?? NaN) * 10) / 10);
      out.series.curtailed.push(Math.round(x.cut / x.n));
      out.ask.push(Object.fromEntries(Object.entries(x.ask).map(([k, v]) => [k, Math.round(v / x.n)] as const).filter(([, v]) => v)));
    });
  }
}
mkdirSync(join(DIR, 'out'), { recursive: true });
writeFileSync(join(DIR, 'out', `${name}.json`), JSON.stringify(out));
console.log(name, out.dayIds.length, 'days in', Math.round((performance.now() - t0) / 1000), 's');
