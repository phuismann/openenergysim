/** The country on the bench: one dataset, the sky, the neighbours' prices, and runs hour by hour. */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { engineFile, engineVersion, loadEngine, putDataset, ROOT, RULES, type Engine } from './engine.ts';
import { keepCalendar } from './calendar.ts';
import { engineRules, gridRulesOf, installGridRules, tradedBack, type GridRules } from './gridrules.ts';
import { LINES_EVERY } from './lines.ts';
import { steerLinks } from './links.ts';
import { CACHE, readJson, writeWhole } from './net.ts';
import { BORDERS, type Hourly, type Measured } from './measured.ts';
import { spreadPlants, biogasByDay } from './plants.ts';
import { DAY, H, hourOf2025, iso, YEAR_START } from './time.ts';
import type { Ready } from './ready.ts';
import { ReliefWatch } from './relief.ts';
import { agreedTrade, lastKnown, nationalMarket, DEPTH, type Agreed, type Expected, type Today } from './trade.ts';
import { attachStorage } from './storage.ts';
import { SOURCES, type Dataset, type District, type Line, type SeriesKey, type SkyFrames, type Source } from './types.ts';
import { Sky, type ForecastRun, type WindConfig } from './weather.ts';

const STATES = join(CACHE, 'states');
export interface Simulated {
  series: Record<SeriesKey, Hourly>;
  borders: Record<string, Hourly>;
  states: Record<string, { net: Hourly; load: Hourly; made: Record<Source, Hourly> }>;
  /** every `LINES_EVERY` hours from the first: MW on each line of the dataset, positive from its `from` to its `to` */
  flows: Float64Array[];
  /** what was done so that no line is too full; only where a run was asked to watch it */
  relief: ReliefWatch | null;
}

export interface Conditions {
  runs: ForecastRun[];
  shift: number;
  /** the forecast's wind times this */
  windFactor: number;
  /** what the panels send into the grid times this */
  sunFactor: number;
  /** EUR/MWh, or null for the engine's own */
  gas: number | null;
}

export const windConfig = (): WindConfig => JSON.parse(readFileSync(join(ROOT, 'config', 'wind.json'), 'utf8'));
/**
 * How long a new country runs before its first day. Its stores are all that it remembers: started 14, 28 or 56 days
 * before 14 December 2026, the week after came out the same to the last digit.
 */
const RUN_IN = 28 * DAY;
const stateKey = (dataset: string, shift: number) => `${engineVersion().replace('+', '-')}_r${RULES}_${dataset}_${shift / DAY}_`;

export class Bench {
  private readonly E: Engine;
  private readonly sky: Sky;
  private readonly era: Engine;
  private grid: GridRules | null = null;
  private readonly dap: Engine;
  private readonly gasBase: number[];
  private readonly priceBase: Map<string, Float64Array>;
  /** the panels of each state as the dataset has them */
  private panels: { state: Engine; roofs: number; parks: { unit: number[]; mw: number }[] }[] = [];
  private sunFactor = 1;
  private agreed: Agreed = new Map();
  borderDepth = DEPTH;
  /** another version of the country is on the bench: it may lack power (`settle` in trade.ts) */
  private version = false;
  private hub = (_h:number):number=>{throw Error('Call setMarkets before running the grid')};
  /** for the battery study: both of its cases answer to Germany's published price, which the map's runs never read */
  answersToHub = false;
  private ready: Ready | null = null;
  /** what the country as it is paid, and the trade it expected where none is agreed yet; its other versions trade by both */
  private today: Today = new Map();
  private expected: Expected = new Map();
  private luxembourg: Hourly = new Map();

  private constructor(E: Engine) {
    this.E = E;
    const era = E.Era5Field.parse(engineFile('era5-2025.bin'));
    E.setEra5(era);
    this.era = era;
    this.sky = new Sky(era, windConfig());
    this.dap = E.DayAheadPrices.parse(engineFile('prices-2025.bin'));
    E.setDayAheadPrices(this.dap);
    this.gasBase = E.ECONOMY_2025.fuelPath.gas.map((e: number[]) => e[1]);
    this.priceBase = new Map(this.dap.zones.map((z: string) => [z, this.dap.series(z).slice()]));
  }

  static async open(): Promise<Bench> {
    return new Bench(await loadEngine());
  }

  /** `version`: another one than the country as it is. It trades by what that one paid in its last run (trade.ts). */
  use(d: Dataset, base: Dataset, ready: Ready | null, version = false): { notSimulated: string[] } {
    this.version = version;
    this.ready = ready;
    if (!version) this.today = new Map();
    const done = putDataset(this.E, d, base, ready);
    this.grid = gridRulesOf(d);
    this.panels = this.E.MODELS_2025.map((state: Engine) => ({ state, roofs: state.rooftopMW, parks: state.weather.filter((w: unknown[]) => w[9] === 'pv').map((unit: number[]) => ({ unit, mw: unit[5] })) }));
    this.shine(this.sunFactor);
    return done;
  }

  private shine(factor: number): void {
    this.sunFactor = factor;
    for (const { state, roofs, parks } of this.panels) {
      state.rooftopMW = roofs * factor;
      for (const { unit, mw } of parks) unit[5] = mw * factor;
    }
  }

  set(c: Conditions): void {
    this.shine(c.sunFactor);
    this.sky.lay(c.runs, c.shift, c.windFactor);
    this.E.ECONOMY_2025.fuelPath.gas.forEach((e: number[], i: number) => (e[1] = c.gas ?? this.gasBase[i]));
  }

  /** The weather now laid, for the page. */
  skyFrames(from: number, hours: number, shift: number): SkyFrames {
    return this.sky.frames(from, hours, shift);
  }

  /** The neighbours' real day-ahead prices, and what was agreed to trade with them. A price not known yet repeats the day before; trade.ts moves it. */
  setMarkets(m: Measured, shift: number, from: number, to: number): void {
    this.agreed = agreedTrade(this.E, m, shift);
    this.luxembourg = m.luxembourg;
    const series=m.prices['DE-LU'];
    const known=[...(series??new Map<number,number>())].sort((a,b)=>a[0]-b[0]);
    const reference: Float64Array=known.length?this.E.campaignHoursOf(known.map(([h])=>h-shift),known.map(([,p])=>p)):new Float64Array(8760).fill(NaN);
    // Keep the 24-hour continuation estimate on the same information set.
    const mean=(h:number)=>['NL','BE','FR','AT','CZ','PL','DK1'].reduce((a,z)=>a+this.dap.series(z)[h],0)/7;
    for(let i=24;i<reference.length;i++) if(!Number.isFinite(reference[i])) reference[i]=reference[i-24];
    this.hub=h=>{
      const i=Math.max(0,h>=reference.length?reference.length-24+(h-reference.length)%24:h);
      return Number.isFinite(reference[i])?reference[i]:mean(i);
    };
    for (const z of this.dap.zones as string[]) {
      const s = this.dap.series(z);
      s.set(this.priceBase.get(z)!);
      const real = m.prices[z];
      if (!real?.size) continue;
      // Laid by the engine's own rule for a price's hour.
      const hs = [...real.keys()].sort((a, b) => a - b);
      const laid = this.E.campaignHoursOf(hs.map((h) => h - shift), hs.map((h) => real.get(h)!));
      const a = Math.max(24, Math.floor(hourOf2025(from, shift)));
      const b = Math.min(s.length, Math.ceil(hourOf2025(to + DAY, shift)) + 2);
      for (let h = a; h < b; h++) s[h] = Number.isFinite(laid[h]) ? laid[h] : s[h - 24];
    }
  }

  private minute(unix: number, shift: number): number {
    return Math.ceil((hourOf2025(unix, shift) * 60 + this.E.UTC_LAG_MIN) / 15) * 15;
  }

  /** `runningIn`: the days before the ones asked for. The plants of now can be too few for a colder week of the year; the country as shown may not run short. */
  private open(json: string | null, shift: number, runningIn = false): Engine {
    const saved=json===null?null:JSON.parse(json);
    const rules = engineRules(this.grid!);
    const real = 1 / this.E.NATIONAL_SCALE;
    const options={ couplingMinutes:15, rules };
    const co = saved === null ? this.E.foundCampaign(this.E.GERMANY,options) : this.E.campaignOf(this.E.GERMANY,saved,options);
    if (!co) throw new Error('the kept state does not open');
    keepCalendar(co, shift);
    spreadPlants(co, { lignite: this.ready?.lignitePays ?? null, coal: this.ready?.coalPays ?? null });
    biogasByDay(co, this.dap);
    attachStorage(co,this.E.MODELS_2025,saved);
    if (!this.version) this.expected = new Map();
    nationalMarket(co, this.E.NATIONAL_SCALE, this.agreed, {
      vreOf: this.E.vreOf,
      expected: this.expected,
      depth: this.borderDepth,
      back: tradedBack(real),
      mayRunShort: this.version || runningIn,
      ...(this.answersToHub ? { hub: this.hub } : this.version ? { today: this.today } : { keep: this.today }),
    });
    installGridRules(co, this.era, this.grid!.data, rules, real, shift, this.E.UTC_LAG_MIN, runningIn);
    steerLinks(co);
    return co;
  }

  /**
   * The country as it stands at `at`, as a string: kept from before, or stepped on from the
   * latest kept state before it, or run in anew (half a minute). Set the conditions first.
   */
  stateAt(at: number, shift: number, dataset: string): string {
    const file = (t: number) => join(STATES, `${stateKey(dataset, shift)}${iso(t).slice(0, 10)}.json`);
    if (existsSync(file(at))) return readFileSync(file(at), 'utf8');
    let co: Engine = null;
    for (let t = at - DAY; t >= at - 8 * DAY && !co; t -= DAY) if (existsSync(file(t))) co = this.open(readFileSync(file(t), 'utf8'), shift, true);
    co ??= this.open(this.fresh(this.minute(at - RUN_IN, shift)), shift, true);
    const end = this.minute(at, shift);
    while (co.clock < end) co.step(15);
    const json = this.E.campaignToJson(co);
    writeWhole(file(at), json);
    return json;
  }

  /** A new country whose clock stands at this minute of the engine's year; null for one on 1 January. */
  private fresh(clock: number): string | null {
    if (clock <= 0) return null;
    const saved = JSON.parse(this.E.campaignToJson(this.E.foundCampaign(this.E.GERMANY, { couplingMinutes: 15 })));
    for (const s of saved.states) s.model.clock = clock;
    return JSON.stringify(saved);
  }

  /** Days with a kept state for this dataset, oldest first. */
  static keptDays(dataset: string, shift: number): number[] {
    if (!existsSync(STATES)) return [];
    const key = stateKey(dataset, shift);
    return readdirSync(STATES)
      .filter((f) => f.startsWith(key) && f.endsWith('.json'))
      .map((f) => Date.parse(f.slice(key.length, -5)) / 1000)
      .sort((a, b) => a - b);
  }

  static forgetStates(before: number): void {
    if (!existsSync(STATES)) return;
    for (const f of readdirSync(STATES)) if (Date.parse(f.slice(-15, -5)) / 1000 < before) rmSync(join(STATES, f));
  }

  /** Run from a state to `to`, keeping the hours from `from` on, at real scale. `watch`: write down what is done for the lines too. */
  run(state: string, shift: number, from: number, to: number, watch?: {
    lines: Line[]; districts: District[];
    /** Optional changes local to this campaign, before warm-up and the first market offer. */
    prepare?: (co: Engine, real: number) => void;
    /** Observe the dispatched state after each quarter, including warm-up. */
    afterStep?: (co: Engine, real: number, hour: number) => void;
  }): Simulated {
    const co = this.open(state, shift);
    const real = 1 / this.E.NATIONAL_SCALE;
    watch?.prepare?.(co, real);
    const relief = watch ? new ReliefWatch(co, real, watch.lines, watch.districts, this.E.vreOf) : null;
    const acc = new Map<number, { n: number; v: Record<string, number> }>();
    const end = this.minute(to, shift);
    const flows: { n: number; mw: Float64Array }[] = [];
    const border = new Map(Object.entries(BORDERS).flatMap(([id, b]) => b.market.map((m) => [m, id] as const)));
    while (co.clock < end) {
      co.step(15);
      const mid = YEAR_START + (co.clock - 7.5 - this.E.UTC_LAG_MIN) * 60 + shift;
      const hour = Math.floor(mid / H) * H;
      watch?.afterStep?.(co, real, (hour - from) / H);
      if (hour < from || hour >= to) continue;
      relief?.step((hour - from) / H);
      const frame = (hour - from) / H / LINES_EVERY;
      if (Number.isInteger(frame)) {
        const f = (flows[frame] ??= { n: 0, mw: new Float64Array(co.grid.flow.length) });
        f.n++;
        for (let i = 0; i < f.mw.length; i++) f.mw[i] += co.grid.flow[i] * real;
      }
      const snap = co.snapshot();
      const e = acc.get(hour) ?? { n: 0, v: {} };
      acc.set(hour, e);
      e.n++;
      const put = (k: string, v: number) => (e.v[k] = (e.v[k] ?? 0) + v);
      const losses = co.regions.reduce((a: number, r: Engine) => a + (r.last?.losses ?? 0), 0);
      put('load', (snap.totals.demand + losses) * real);
      put('net', (snap.totals.imports - snap.totals.exports) * real);
      put('price', snap.totals.price);
      for (const r of snap.regions) {
        for (const [f, v] of Object.entries(r.byFuel)) {
          put(f, (v as number) * real);
          put(`${f} ${r.id}`, (v as number) * real);
        }
        put(r.id, r.np * real);
        put(`load ${r.id}`, r.demand * real);
      }
      // What the neighbours make more or less of for the lines crosses the border too, as in the totals above.
      snap.neighbours.forEach((n: { id: string; np: number }, j: number) => {
        if (border.has(n.id)) put(`border ${border.get(n.id)}`, (n.np + (co.redispatch[co.regions.length + j] ?? 0)) * real);
      });
    }
    const line = (key: string): Hourly => new Map([...acc].map(([h, e]) => [h, (e.v[key] ?? 0) / e.n]));
    return {
      series: {
        load: line('load'),
        net: new Map([...line('net')].map(([h, mw]) => [h, mw + lastKnown(this.luxembourg, h)])),
        price: line('price'),
        ...(Object.fromEntries(SOURCES.map((f) => [f, line(f)])) as Record<Source, Hourly>),
      },
      borders: Object.fromEntries(Object.keys(BORDERS).map((id) => [id, line(`border ${id}`)])),
      states: Object.fromEntries(this.E.GERMANY.regions.map((r: { id: string }) => [r.id, { net: line(r.id), load: line(`load ${r.id}`), made: Object.fromEntries(SOURCES.map((f) => [f, line(`${f} ${r.id}`)])) as Record<Source, Hourly> }])),
      flows: flows.map((f) => f.mw.map((v) => v / f.n)),
      relief,
    };
  }
}

/** What a day's tuning found, kept so a run every quarter hour does not repeat it. */
export interface Tuning {
  windFactor: number;
  sunFactor: number;
  gasEurPerMWh: number | null;
  from: number;
  to: number;
}

/** GWh of sun that the days read have to weigh up before their own factor counts as much as none: three dark days in winter are no measure. */
const SUN_WEIGHT = 100;
/** How far the wind of a whole week is off as a rule: a tenth. In 2025 and 2026 the three days after a week came out a twentieth nearer with it than with the week's whole factor. */
const WIND_VARIES = 0.1;

/**
 * How much of the wind's factor of some days holds for the days after them, by what was measured and modelled on each: nearly
 * all of it when they all ask for the same, little when one is far over and the next far under. A single day tells nothing of that.
 */
export function holds(days: { real: number; model: number }[]): number {
  if (days.length < 3) return 0.5;
  const all = days.reduce((a, d) => a + d.model, 0);
  const off = days.map((d) => ({ by: Math.log(d.real / d.model), w: d.model / all }));
  const mean = off.reduce((a, x) => a + x.w * x.by, 0);
  const squares = off.reduce((a, x) => a + x.w ** 2, 0);
  const error = (off.reduce((a, x) => a + x.w * (x.by - mean) ** 2, 0) * squares) / (1 - squares);
  return WIND_VARIES ** 2 / (WIND_VARIES ** 2 + error);
}

/**
 * The wind and the sun factor for the days after [from, to), from what was measured in it, or null with under twenty hours.
 * Of as many days as there are forecasts for, up to a week: from a single day the wind came out a quarter further off (2025).
 * `ahead` false: those that meet the hours themselves.
 */
export function tuneWeather(b: Bench, state: string, c: Conditions, m: Measured, from: number, to: number, ahead = true): { windFactor: number; sunFactor: number } | null {
  const hs: number[] = [];
  for (let h = from; h < to; h += H) if (m.series.wind.has(h) && m.series.solar.has(h)) hs.push(h);
  if (hs.length < 20) return null;
  const sum = (s: Hourly, over = hs) => over.reduce((a, h) => a + s.get(h)!, 0);
  const at = (windFactor: number) => {
    b.set({ ...c, windFactor, sunFactor: 1 });
    return b.run(state, c.shift, from, to).series;
  };
  const wind = sum(m.series.wind);
  let x = c.windFactor;
  let s = at(x);
  let off = sum(s.wind) / wind - 1;
  // Its output grows a little faster than the wind: each step from the last two, until it is within half a percent.
  let slope = 1.3;
  for (let i = 0; i < 5 && Math.abs(off) > 0.005; i++) {
    const next = Math.min(1.6, Math.max(0.6, x - (x * off) / slope));
    if (next === x) break;
    s = at(next);
    const then = sum(s.wind) / wind - 1;
    const found = ((then - off) * x) / (next - x);
    if (found > 0.3 && found < 4) slope = found;
    [x, off] = [next, then];
  }
  const [real, model] = [sum(m.series.solar) / 1000, sum(s.solar) / 1000];
  const days: { real: number; model: number }[] = [];
  for (let d = Math.floor(from / DAY) * DAY; d < to; d += DAY) {
    const day = hs.filter((h) => h >= d && h < d + DAY);
    if (day.length > 18) days.push({ real: sum(m.series.wind, day), model: sum(s.wind, day) });
  }
  const [weight, part] = ahead ? [SUN_WEIGHT, holds(days)] : [1, 1];
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { windFactor: round(1 + part * (x - 1)), sunFactor: round((real + weight) / (model + weight)) };
}

/**
 * The gas price that meets what was measured in [from, to), or null with under ten hours: the one with the
 * least error in price and gas output together. On a day when gas did not set the price, the price alone
 * fits almost any.
 */
export function tuneGas(b: Bench, state: string, c: Conditions, m: Measured, from: number, to: number): number | null {
  const hs: number[] = [];
  for (let h = from; h < to; h += H) if (m.series.price.has(h) && m.series.gas.has(h)) hs.push(h);
  if (hs.length < 10) return null;
  const errorAt = (gas: number): number => {
    b.set({ ...c, gas });
    const s = b.run(state, c.shift, from, to).series;
    const off = (k: SeriesKey) => hs.reduce((a, h) => a + Math.abs(s[k].get(h)! - m.series[k].get(h)!), 0) / Math.max(1, hs.reduce((a, h) => a + Math.abs(m.series[k].get(h)!), 0));
    return off('price') + off('gas');
  };
  const tried = new Map<number, number>();
  const best = (gas: number[]): number => {
    for (const g of gas) if (!tried.has(g)) tried.set(g, errorAt(g));
    return [...tried].reduce((a, x) => (x[1] < a[1] ? x : a))[0];
  };
  const near = best([20, 30, 40, 50, 60, 70, 80, 95, 110, 130]);
  return best([near - 5, near + 5]);
}

const tuningFile = (dataset: string, day: number) => join(CACHE, 'tuning', `${engineVersion().replace('+', '-')}_r${RULES}_${dataset}_${iso(day).slice(0, 10)}.json`);
export const keptTuning = (dataset: string, day: number) => readJson<Tuning>(tuningFile(dataset, day));
export const keepTuning = (dataset: string, day: number, t: Tuning) => writeWhole(tuningFile(dataset, day), JSON.stringify(t));
