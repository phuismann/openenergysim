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

export const kindOf = (id: string): 'line' | 'station' | 'plant' | null =>
  /^L\d{4}$/.test(id) ? 'line' : /^S\d{4}$/.test(id) ? 'station' : /^P\d{4}$/.test(id) ? 'plant' : null;

export type SeriesKey = 'load' | 'wind' | 'solar' | 'lignite' | 'coal' | 'gas' | 'biomass' | 'hydro' | 'net' | 'price';
export const SERIES: SeriesKey[] = ['load', 'wind', 'solar', 'lignite', 'coal', 'gas', 'biomass', 'hydro', 'net', 'price'];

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
  plants: (Plant & { simulated: boolean; corrected?: string[] })[];
  windPlaces: WindPlace[];
  corrections: Correction[];
}

/**
 * The wind and cloud the run was made under, on a net of rows by cols from the north-west corner.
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

export interface RunFile {
  contract: 1;
  kind: 'run';
  generatedAt: string;
  gridVersion: string;
  engine: string;
  /** the newest forecast run used, YYYYMMDDHH UTC */
  forecastRun: string;
  /** set on the day before the first hour shown, never on the hours shown; null where that day could not be read */
  tuning: { windFactor: number; gasEurPerMWh: number | null; from: string; to: string } | null;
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
  /** MW a state sends out (positive) or takes in, and what it needs, as simulated */
  states: { id: string; net: number[]; load: number[] }[];
  lines: LineLoads;
  sky: SkyFrames;
}
