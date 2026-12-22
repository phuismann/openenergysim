/** The dataset, and the two files this project publishes (contract/README.md). */

export type LngLat = [number, number];

export interface Station {
  id: string;
  name: string;
  kv: number;
  lon: number;
  lat: number;
  /** NUTS 3 district, '' abroad */
  district: string;
  /** the neighbouring market, '' at home */
  abroad: string;
  /** lines meet here without a substation */
  junction: boolean;
}

export interface Line {
  id: string;
  from: string;
  to: string;
  kv: number;
  circuits: number;
  /** rating of all circuits together */
  mva: number;
  /** series reactance, per unit of 100 MVA */
  xpu: number;
  km: number;
  cable: boolean;
  hvdc: boolean;
  /** a substation's own transformers: part of the flow, not a line to draw */
  transformer: boolean;
  path: LngLat[];
}

export interface Plant {
  id: string;
  name: string;
  fuel: string;
  mw: number;
  lon: number;
  lat: number;
  /** 'DE-BY' and so on, '' at sea */
  state: string;
}

/** Wind turbines at one place: name, lon, lat, MW, how many, mean hub height and rotor (m, 0 unknown), 1 at sea. */
export type WindPlace = [string, number, number, number, number, number, number, 0 | 1];

export interface Correction {
  /** the file's name without .json */
  id: string;
  /** a line's, station's or plant's id */
  target: string;
  set: Record<string, number | string>;
  reason: string;
  source: string;
  by: string;
  date: string;
}

export interface Dataset {
  stations: Station[];
  lines: Line[];
  plants: Plant[];
  /** Germany's installed MW by fuel on the register, the small units too */
  installed: Record<string, number>;
  /** MW the biomass plants make on average in this month of the year: their fuel, not their engines, is the limit */
  biomassMW: number;
  /** what stands of each by now, as a share of the fleet of 2025 that the engine has */
  built: { solar: number; wind_onshore: number; wind_offshore: number };
  /** the wind farms at sea that feed in by now, by the substation where their power reaches the grid on land, and the district they are counted in */
  sea: { district: string; station: string; mw: number }[];
  /** only in another version of the country (src/versions.ts): how many times as much of it there is */
  scale?: Partial<Record<'lignite' | 'coal' | 'gas' | 'battery', number>>;
  /** for the map; the simulation has its own turbines */
  windPlaces: WindPlace[];
  corrections: Correction[];
  /** a hash of all of it */
  version: string;
}

/** What may be corrected, and the range a value must lie in. */
export const EDITABLE: Record<'line' | 'station' | 'plant', Record<string, [number, number] | 'text'>> = {
  line: { mva: [50, 12000], circuits: [1, 8], km: [0.1, 900], xpu: [0, 1] },
  station: { name: 'text' },
  plant: { mw: [0, 6000], name: 'text' },
};

/**
 * What a correction file may also set, all three together: a line that runs at another voltage now joins the
 * stations of that voltage. Not offered on the map.
 */
export const VOLTAGE = ['kv', 'from', 'to'] as const;

export const kindOf = (id: string): 'line' | 'station' | 'plant' | null =>
  /^L\d{4}$/.test(id) ? 'line' : /^S\d{4}$/.test(id) ? 'station' : /^P\d{4}$/.test(id) ? 'plant' : null;

export type SeriesKey = 'load' | 'wind' | 'solar' | 'lignite' | 'coal' | 'gas' | 'biomass' | 'hydro' | 'net' | 'price';
export const SERIES: SeriesKey[] = ['load', 'wind', 'solar', 'lignite', 'coal', 'gas', 'biomass', 'hydro', 'net', 'price'];

/** The sources a state's output is told apart by. */
export const SOURCES = ['wind', 'solar', 'lignite', 'coal', 'gas', 'biomass', 'hydro'] as const;
export type Source = (typeof SOURCES)[number];

/** A district: its official key, name, lon, lat, and its NUTS 3 codes, the newest first. */
export type District = [key: string, name: string, lon: number, lat: number, codes: string[]];

export interface Score {
  hours: number;
  model: number;
  measured: number;
  bias: number;
  mae: number;
  corr: number | null;
}

export interface Pair {
  model: (number | null)[];
  measured: (number | null)[];
}

export interface GridFile {
  contract: 1;
  kind: 'grid';
  version: string;
  generatedAt: string;
  credits: string[];
  /** where a correction is proposed: an address taking ?title= and &body=, or null */
  suggestUrl: string | null;
  editable: typeof EDITABLE;
  stations: Omit<Station, 'district' | 'abroad'>[];
  /** `ends`: what the line leads to at each end; `abroad`: the country's code where an end is not in Germany */
  lines: (Omit<Line, 'path' | 'transformer' | 'xpu'> & { name: string; ends: [string, string]; abroad?: [string, string]; path: number[]; corrected?: string[] })[];
  /** `district`: its place in `districts`; `feeds`: the state a farm at sea sends its power to */
  plants: (Plant & { simulated: boolean; corrected?: string[]; district?: number; feeds?: string })[];
  /** a ninth value: the place in `districts`, -1 at sea */
  windPlaces: [...WindPlace, number][];
  /**
   * [NUTS 3 code, name, lon, lat, official key (the first five digits of its municipalities' keys), MW of solar
   * on its roofs and in parks too small for `plants`]
   */
  districts: [string, string, number, number, string, number][];
  corrections: Correction[];
}

/**
 * The wind, cloud, rain and sunlight the run was made under, on a net of rows by cols from the north-west corner.
 * Each frame is rows x cols bytes, row by row from the north; the frames follow one another in base64.
 */
export interface SkyFrames {
  north: number;
  west: number;
  /** degrees between two points of the net */
  step: number;
  rows: number;
  cols: number;
  /** towards the east and the north at 100 m: signed bytes of 0.5 m/s, a frame every `everyHours` from the run's first hour */
  wind: { everyHours: number; frames: number; u: string; v: string };
  /** unsigned bytes, 0 clear to 200 covered */
  cloud: { everyHours: number; frames: number; cover: string };
  /** unsigned bytes of 0.1 mm an hour: the mean from a frame to the next */
  rain: { everyHours: number; frames: number; fall: string };
  /** sunlight on level ground, unsigned bytes of 4 W/m2: the mean of the hour that begins with the frame */
  sun: { everyHours: number; frames: number; light: string };
}

/**
 * How full each line is in the model: a signed byte for each line of the grid file, in its order,
 * frame after frame, in base64. A unit is `step` percent of the line's rating; positive runs from
 * the line's `from` to its `to`. Simulated only: measured loads of single lines are not public.
 */
export interface LineLoads {
  everyHours: number;
  frames: number;
  step: number;
  /** percent of its rating an alternating current line is held to, so the grid stands if another fails */
  secure: number;
  load: string;
}

/**
 * What the model does so that no line is too full. The market may plan more power through a line than
 * it can carry: then wind and sun before it are held back and plants behind it make more. Simulated only.
 */
export interface Relief {
  /** [NUTS 3 code or state, name, lon, lat]: the lists below count in this one */
  places: [string, string, number, number][];
  /** for each hour, three numbers a place, the largest first: place, mean MW of wind and sun held back there (including fractions), percent of full-hour potential */
  held: number[][];
  /** hours from one plan to the next, the first for the run's first hour */
  everyHours: number;
  plans: ReliefPlan[];
}

export interface ReliefPlan {
  /** two numbers a place: place, MW its other plants make more for the lines, or less where negative */
  moved: number[];
  /** the same by neighbour: MW more into Germany */
  borders: Record<string, number>;
  /** who makes less, who makes more in its place, and how many MW: the largest first. Kinds and places as in `by` */
  swaps: [kind: 'held' | 'plants' | 'border', from: number | string, kind: 'held' | 'plants' | 'border', to: number | string, mw: number][];
  /** the lines that would pass their limit without the plan, the fullest first */
  lines: {
    /** its place in the grid file */
    line: number;
    /** percent of its rating it would carry */
    without: number;
    /** percent of what it may carry that would be on it after the worst single failure; from `rules` 9 on */
    failing?: number;
    /**
     * who takes most off it: wind and sun held back, other plants, or trade with a neighbour; its place
     * (a neighbour's code); MW it makes more or less in all; MW this takes off the line (with `failing`: in that failure)
     */
    by: [kind: 'held' | 'plants' | 'border', where: number | string, mw: number, off: number][];
  }[];
}

/** A unit of a power plant as the regulator lists it. */
export interface PlantUnit {
  name: string;
  mw: number;
  /** the year it went into service, 0 where not known */
  since: number;
  /** `reserve`: kept for emergencies, not for the market; `paused`: out of service for now */
  status: 'running' | 'reserve' | 'paused';
  /** it gives heat too */
  heat: boolean;
  /** measured MW, hour by hour from the file's `from`, null where not published; absent for units under 100 MW */
  out?: (number | null)[];
}

/** units.json: what each plant consists of and what its units really made, some days back. */
export interface UnitsFile {
  contract: 1;
  kind: 'units';
  generatedAt: string;
  credits: string[];
  gridVersion: string;
  /** the first hour of every `out` */
  from: string;
  hours: number;
  /** by the plant's id in grid.json; plants the regulator does not list are absent */
  plants: Record<string, { company: string; units: PlantUnit[] }>;
  /** what the model made in the days up to the run file's first hour, MW by source, null where it did not run */
  model: { from: string; hours: number; series: Partial<Record<SeriesKey, (number | null)[]>> };
}

/** A finished day, from midnight to midnight in Germany. */
export interface DayRecord {
  /** 2026-12-15 */
  date: string;
  /** its first hour, and how many it has: 23 or 25 when the clocks change */
  from: string;
  hours: number;
  /** the dataset the model ran on; null on a day it did not run: its values are then null too */
  gridVersion: string | null;
  /** as in the run file, over the day's hours */
  series: Record<SeriesKey, Pair & { score: Score | null }>;
  /** MWh into Germany over the day, by neighbour */
  borders: Record<string, [measured: number | null, model: number | null]>;
  /** MW of wind and sun that the model curtailed, hour by hour, and the places with the most of it, in MWh */
  held: (number | null)[];
  heldMost: [name: string, mwh: number][];
  /** g of CO2 from lignite, hard coal and gas for each kWh made in Germany: over the day, and hour by hour as measured */
  co2: { measured: number | null; model: number | null; hourly: (number | null)[] };
  /** Hz: the lowest and the highest second of the day, and when */
  frequency: { low: [hz: number, at: string]; high: [hz: number, at: string] } | null;
}

/** days.json: the last finished days, the newest last. */
export interface DaysFile {
  contract: 1;
  kind: 'days';
  generatedAt: string;
  credits: string[];
  days: DayRecord[];
}

/** [official key, name, lon, lat, people, km2, MW of solar, wind, biomass, hydro and batteries, wind turbines] */
export type Municipality = [string, string, number, number, number, number, number, number, number, number, number, number];

export interface MunicipalitiesFile {
  contract: 1;
  kind: 'municipalities';
  generatedAt: string;
  credits: string[];
  columns: string[];
  /** largest first */
  rows: Municipality[];
}

/** The outlines of the municipalities, in the order of their table. */
export interface OutlinesFile {
  contract: 1;
  kind: 'outlines';
  generatedAt: string;
  credits: string[];
  /** degrees in one step of a point */
  step: number;
  count: number;
  /**
   * Base64 of zigzag varints. For each municipality: how many rings, then for each ring how many points and
   * the points, lon and lat in steps: the first as it is, each next as its step from the one before.
   */
  data: string;
}

export interface StorageTrace {
  mw:number; mwh:number; initial:number;
  charge:number[]; discharge:number[]; stored:number[];
}
export interface RunFile {
  /** Optional for older runs. Simulated state dispatch by technology. */
  rules?:number;
  storage?:{id:string; battery:StorageTrace; pumped:StorageTrace}[];
  contract: 1;
  kind: 'run';
  generatedAt: string;
  gridVersion: string;
  engine: string;
  /** the newest forecast run used, YYYYMMDDHH UTC */
  forecastRun: string;
  /**
   * set on the days before the first hour shown, never on the hours shown: wind and sun on up to a week, gas on
   * the last day; null where they could not be read
   */
  tuning: { windFactor: number; sunFactor: number; gasEurPerMWh: number | null; from: string; to: string } | null;
  credits: string[];
  /** the first hour, and one value an hour from it */
  from: string;
  hours: number;
  /** the hour the measured figures reach (exclusive) */
  measuredUntil: string | null;
  /** MW; the price in EUR/MWh; net imports positive */
  series: Record<SeriesKey, Pair & { score: Score | null }>;
  /** MW into Germany, by neighbour */
  borders: Record<string, Pair & { score: Score | null }>;
  /**
   * MW a state sends out (positive) or takes in, what it needs, and what each source makes there, as
   * simulated; `installed`: MW of each source that stands there, the farms at sea with the state they feed
   */
  states: { id: string; net: number[]; load: number[]; made: Partial<Record<Source, number[]>>; installed: Partial<Record<Source, number>> }[];
  lines: LineLoads;
  relief: Relief;
  sky: SkyFrames;
  /** other versions of the country that were run beside it (versions.json); absent where there are none */
  versions?: VersionNote[];
}

export type Words = { en: string; de: string };

/** Another version of the country (data/versions): what it is about, and what it changed in this run. */
export interface VersionNote {
  id: string;
  name: Words;
  about: Words;
  sources: string[];
  by: string;
  /**
   * For the country as it is and for the version, over all hours of the run: GWh curtailed, the mean price in EUR/MWh,
   * the renewable share of the load in percent, g of CO2 for each kWh made, GWh of net imports, and how many lines
   * are over the limit they are held to at a time
   */
  figures: Record<'held' | 'price' | 'green' | 'co2' | 'net' | 'over', [today: number, version: number]>;
}

/** The run of a version, as a run file tells it. Beside it stands the country as it is, simulated too: nothing here is measured. */
export interface VersionRun extends VersionNote {
  /** MW that stand in the whole country, in place of what stands there today */
  set: Record<string, number>;
  /** the lines that are added: they follow after those of the grid file */
  added: GridFile['lines'];
  series: Record<SeriesKey, { model: number[]; today: number[] }>;
  borders: Record<string, { model: number[]; today: number[] }>;
  states: RunFile['states'];
  /** of the grid file's lines and then the added ones */
  lines: LineLoads;
  /** less than in a run file: of each plan only the largest swaps and the fullest lines, and its sums (`moved`, `borders`) are left empty */
  relief: Relief;
  /** MW curtailed in the country as it is, hour by hour */
  heldToday: number[];
}

/** versions.json: the versions, each with its run over the hours of a run file. */
export interface VersionsFile {
  contract: 1;
  kind: 'versions';
  generatedAt: string;
  /** the grid file they change */
  gridVersion: string;
  /** a hash of data/versions */
  of: string;
  from: string;
  hours: number;
  /** the country as it is in the same run, to set a version beside: how full its lines are, and what is curtailed where */
  today: Pick<RunFile, 'lines' | 'relief'>;
  versions: VersionRun[];
}
