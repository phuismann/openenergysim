/**
 * One run: fetch the weather and what was measured, simulate yesterday to tomorrow on the
 * corrected dataset, set it beside the measured hours, and write out/grid.json and out/run.json.
 *
 *   npm run run               with the network
 *   npm run run -- --offline  on what the cache holds
 *   npm run run -- --back=31  also fill in the last 31 days of days.json with what was measured (about 20 minutes)
 *
 * Meant to be started every quarter of an hour. It keeps the country's state by day, so a run is
 * seconds; the first on a new dataset or engine runs the country in anew and takes a few minutes.
 * Once an hour the other versions of the country are run beside it (versions.ts).
 */
import { join } from 'node:path';
import { batteryWatch } from './battery-study.ts';
import { Bench, keepTuning, keptTuning, tuneGas, tuneWeather, windConfig, type Conditions } from './bench.ts';
import { correct, readBase, readCorrections } from './dataset.ts';
import { daysFile, keepDay } from './days.ts';
import { installedByState, landsIn, readDistricts, smallSolar } from './districts.ts';
import { toEdm } from './edm.ts';
import { engineVersion, isSimulated, ROOT, RULES, loadEngine } from './engine.ts';
import { lineEnds, packLoads, shownLines } from './lines.ts';
import { measured, score, type Hourly } from './measured.ts';
import { readJson, writeWhole } from './net.ts';
import { placesFiles } from './places.ts';
import { readyOf } from './ready.ts';
import { DAY, H, iso, layWindow } from './time.ts';
import { EDITABLE, SERIES, SOURCES, type Dataset, type GridFile, type Pair, type Plant, type RunFile, type Score, type SeriesKey } from './types.ts';
import { unitsFile } from './units.ts';
import { versionsFile } from './versions.ts';
import { forecastRuns } from './weather.ts';

const CREDITS = [
  'Grid: © OpenStreetMap contributors (ODbL 1.0), in part through PyPSA-Eur',
  'Plants: Marktstammdatenregister, © Bundesnetzagentur (dl-de/by-2-0)',
  'Weather: Deutscher Wetterdienst; ERA5, Copernicus Climate Change Service',
  'Measured: Energy-Charts (CC BY 4.0); prices Bundesnetzagentur | SMARD.de',
  'Municipalities: © BKG (2025) dl-de/by-2-0; © Statistisches Bundesamt',
];

/** Minutes after which the versions of the country wait for the next run: a new dataset takes its time. */
const VERSIONS_BEFORE = 4;
/** Days of measured values a run reads. */
const BACK = 8;
/** The days before the first one shown that say how the forecast's wind and the sun are read. */
const WEEK = 7 * DAY;
const offline = process.argv.includes('--offline');
const back = Math.max(BACK, Number(process.argv.find((a) => a.startsWith('--back='))?.slice(7)) || 0);
const t0 = performance.now();
const suggestUrl = await openAddress(readJson<{ suggestUrl: string | null }>(join(ROOT, 'config', 'publish.json'))?.suggestUrl ?? null);
// The days before yesterday tune, yesterday is the first day shown, the end is two days from today.
const now = Date.now() / 1000;
const today = Math.floor(now / DAY) * DAY;
const from = today - DAY;
const tuneFrom = from - DAY;
const base = readBase(from);
const data = correct(base, readCorrections());
const { shift, to } = layWindow(tuneFrom, today + 2 * DAY);

const runs = await forecastRuns(windConfig(), from - WEEK, offline);
if (!runs.length) throw new Error('no forecast run: nothing to simulate under');
const m = await measured(today - back * DAY, offline, back > BACK);
const fetched = performance.now();

const ready = readyOf(m, from);
const bench = await Bench.open();
const { notSimulated } = bench.use(data, base, ready);
const before = keptTuning(data.version, from - DAY);
let tuning = keptTuning(data.version, from);
let c: Conditions = { runs, shift, windFactor: before?.windFactor ?? 1, sunFactor: before?.sunFactor ?? 1, gas: before?.gasEurPerMWh ?? null };
if (!tuning) {
  // As many days as there are forecasts for, laid on the engine's year by themselves: the days shown may need another place in it.
  const first = runs[0].from + H;
  const since = Math.max(from - WEEK, Math.floor(first / DAY) * DAY);
  const laid = layWindow(since, from);
  const week = { ...c, shift: laid.shift };
  bench.setMarkets(m, week.shift, since, laid.to);
  bench.set(week);
  const sky = tuneWeather(bench, bench.stateAt(since, week.shift, data.version), week, m, Math.max(since, first), laid.to);
  if (sky) c = { ...c, ...sky };
  bench.setMarkets(m, shift, tuneFrom, to);
  bench.set(c);
  const lastDay = bench.stateAt(tuneFrom, shift, data.version);
  // The gas price is read under the wind and the sun that the last day had: wind that the model missed would pass for dear gas.
  const had = tuneWeather(bench, lastDay, c, m, Math.max(tuneFrom, first), from, false);
  const gas = tuneGas(bench, lastDay, { ...c, ...had }, m, Math.max(tuneFrom, first), from);
  if (sky || gas) {
    tuning = { windFactor: c.windFactor, sunFactor: c.sunFactor, gasEurPerMWh: gas ?? c.gas, from: Math.max(since, first), to: from };
    keepTuning(data.version, from, tuning);
  }
}
bench.setMarkets(m, shift, tuneFrom, to);
if (tuning) c = { ...c, windFactor: tuning.windFactor, sunFactor: tuning.sunFactor, gas: tuning.gasEurPerMWh };
bench.set(c);
const state = bench.stateAt(tuneFrom, shift, data.version);
const districts = readDistricts(ROOT);
const storage=batteryWatch({mw:0,hours:4,efficiency:.88},{},(await loadEngine()).vreOf);
const sim = bench.run(state, shift, from, to, { lines: data.lines, districts: districts.rows, prepare:storage.prepare, afterStep:storage.afterStep });
Bench.forgetStates(today - 9 * DAY);

const hours = Math.round((to - from) / H);
const line = (s: Hourly, digits = 0): (number | null)[] =>
  Array.from({ length: hours }, (_, i) => {
    const v = s.get(from + i * H);
    return v === undefined ? null : Math.round(v * 10 ** digits) / 10 ** digits;
  });
const pair = (a: Hourly, b: Hourly, digits = 0): Pair & { score: Score | null } => ({ model: line(a, digits), measured: line(b, digits), score: score(a, b, from, to) });
const last = [...m.series.load.keys()].filter((h) => h < to).sort((a, b) => b - a)[0];
const at = new Date().toISOString();
const installed = installedByState(ROOT, data);

const run: RunFile = {
  rules:RULES, storage:storage.storage(),
  contract: 1,
  kind: 'run',
  generatedAt: at,
  gridVersion: data.version,
  engine: engineVersion(),
  forecastRun: runs.at(-1)!.issue,
  tuning: tuning && { windFactor: tuning.windFactor, sunFactor: tuning.sunFactor, gasEurPerMWh: tuning.gasEurPerMWh, from: iso(tuning.from), to: iso(tuning.to) },
  credits: CREDITS,
  from: iso(from),
  hours,
  measuredUntil: last === undefined ? null : iso(last + H),
  series: Object.fromEntries(SERIES.map((k) => [k, pair(sim.series[k], m.series[k], k === 'price' ? 1 : 0)])) as RunFile['series'],
  borders: Object.fromEntries(Object.keys(sim.borders).map((k) => [k, pair(sim.borders[k], m.borders[k])])),
  states: Object.entries(sim.states).map(([id, s]) => {
    const whole = (x: Hourly) => line(x).map((v) => v ?? 0);
    const made = SOURCES.map((k) => [k, whole(s.made[k])] as const).filter(([, mw]) => mw.some((v) => v > 0));
    return { id, net: whole(s.net), load: whole(s.load), made: Object.fromEntries(made), installed: installed[id] };
  }),
  lines: packLoads(sim.flows, data.lines),
  relief: sim.relief!.pack(hours, shownLines(data.lines)),
  sky: bench.skyFrames(from, hours, shift),
};
writeWhole(join(ROOT, 'out', 'run.json'), JSON.stringify(run));
writeNew('grid.json', gridFile(data, at));
writeNew('energydatamodel.json', toEdm(data));
const places = placesFiles(ROOT, at);
if (places) for (const f of places) writeNew(`${f.kind}.json`, f);
keepDay(run);
const days = await daysFile(m, today - back * DAY, from + DAY, ['Measured: Energy-Charts (CC BY 4.0); prices Bundesnetzagentur | SMARD.de', 'CO2 of each source: Umweltbundesamt, Climate Change 16/2026'], offline, back > BACK);
if (days) writeNew('days.json', days);
const units = await unitsFile(data, from, offline, ['Units and their output: Bundesnetzagentur | SMARD.de (CC BY 4.0)']);
if (units) writeNew('units.json', units);
// Last, and never in the way of the run itself: what fails here is told, and the page shows the country as it is.
if (performance.now() - t0 < VERSIONS_BEFORE * 60_000)
  try {
    const versions = versionsFile({ bench, data, base, ready, measured: m, conditions: c, begin: tuneFrom, from, to, districts: districts.rows, today: sim }, at, console.log);
    if (versions?.versions.length) {
      writeNew('versions.json', versions);
      run.versions = versions.versions.map(({ id, name, about, sources, by, figures }) => ({ id, name, about, sources, by, figures }));
      writeWhole(join(ROOT, 'out', 'run.json'), JSON.stringify(run));
    }
  } catch (e) {
    console.error(`versions: ${(e as Error).stack}`);
  }

/**
 * Where a page sends suggestions, once anyone can open it: while the project is private its address leads
 * a reader to an error. Not known (no network, a busy server): as in the last run.
 */
async function openAddress(url: string | null): Promise<string | null> {
  if (!url) return null;
  const was = readJson<GridFile>(join(ROOT, 'out', 'grid.json'))?.suggestUrl ?? null;
  if (offline) return was;
  const res = await fetch(url.replace(/\/issues\/new.*$/, ''), { method: 'HEAD', signal: AbortSignal.timeout(8_000) }).catch(() => null);
  return res?.ok ? url : res?.status === 404 ? null : was;
}

/** Write a file only when more than the time of writing is new, so that nothing is uploaded twice. */
function writeNew(name: string, file: object): void {
  const path = join(ROOT, 'out', name);
  const text = (x: object) => JSON.stringify({ ...x, generatedAt: '' });
  const was = readJson<object>(path);
  if (!was || text(was) !== text(file)) writeWhole(path, JSON.stringify(file));
}

/** The dataset as the page reads it: names on the lines, paths flat, what was corrected marked. */
function gridFile(d: Dataset, generatedAt: string): GridFile {
  const ends = lineEnds(d);
  const touched = new Map<string, string[]>();
  for (const k of d.corrections) touched.set(k.target, [...(touched.get(k.target) ?? []), k.id]);
  const mark = (id: string) => (touched.has(id) ? { corrected: touched.get(id) } : {});
  const home = (p: Plant) => (p.fuel === 'offshore' ? { feeds: landsIn(p) } : { district: districts.plants[p.id] });
  const roofs = smallSolar(ROOT, districts.rows, d.plants.flatMap((p) => (p.fuel === 'solar' ? [[districts.plants[p.id], p.mw]] : [])));
  return {
    contract: 1,
    kind: 'grid',
    version: d.version,
    generatedAt,
    credits: CREDITS.slice(0, 2),
    suggestUrl,
    editable: EDITABLE,
    stations: d.stations.map(({ district: _d, abroad: _a, ...s }) => ({ ...s, ...mark(s.id) })),
    lines: shownLines(d.lines)
      .map((i) => d.lines[i])
      .map(({ transformer: _t, xpu: _x, path, ...l }) => ({ ...l, name: ends.get(l.id)!.ends.filter(Boolean).join(' – '), ...ends.get(l.id)!, path: path.flat(), ...mark(l.id) })),
    plants: d.plants.map((p) => ({ ...p, simulated: isSimulated(p.fuel, p.state) && !notSimulated.includes(p.id), ...home(p), ...mark(p.id) })),
    windPlaces: d.windPlaces.map((p, i) => [...p, districts.windPlaces[i]]),
    districts: districts.rows.map(([key, name, lon, lat, codes], i) => [codes[0], name, lon, lat, key, roofs[i]]),
    corrections: d.corrections,
  };
}

const s = (a: number, b: number) => `${((b - a) / 1000).toFixed(1)} s`;
console.log(`${run.from} + ${hours} h, forecast ${run.forecastRun}, measured until ${run.measuredUntil}, dataset ${data.version} with ${data.corrections.length} corrections`);
console.log(`tuning ${tuning ? `wind x${tuning.windFactor}, sun x${tuning.sunFactor}, gas ${tuning.gasEurPerMWh} EUR/MWh` : 'none'}; fetched in ${s(t0, fetched)}, simulated in ${s(fetched, performance.now())}`);
console.log(`ready: ${ready ? JSON.stringify(ready) : 'not known, the engine keeps its own'}`);
const told = days?.days.at(-1);
console.log(`days: ${told ? `${days!.days.length} up to ${told.date}, ${days!.days.filter((d) => d.gridVersion).length} of them simulated` : 'none is finished yet'}`);
console.log(`units: ${units ? `${Object.keys(units.plants).length} plants, ${Object.values(units.plants).flatMap((p) => p.units).filter((u) => u.out).length} units with their output up to ${iso(Date.parse(units.from) / 1000 + units.hours * H)}` : 'none'}`);
console.table(Object.fromEntries(SERIES.map((k: SeriesKey) => [k, run.series[k].score])));
