/**
 * Choose the forecast stations and fit their wind to the engine's: one station near each
 * half-degree cell, and for those with a climate record within 3 km a quantile map from the 10 m
 * wind measured in October to December 2025 to ERA5's 100 m wind at the same place and hour.
 * What the maps miss of the day, when the air mixes, and of the night is read from all of 2025, by how
 * open the place is. A station without a record is as open as the forecasts of now make it beside the others.
 * Writes config/wind.json, which is kept in git.
 *
 *   npm run calibrate
 */
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { engineFile, loadEngine, ROOT } from './engine.ts';
import { download, pool, writeWhole } from './net.ts';
import { YEAR_START } from './time.ts';
import { forecastRuns, mapWind, type DailyWind, type PlacedStation, type WindConfig, type WindMap } from './weather.ts';

const CDC = 'https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/hourly/wind/historical';
const CATALOG = 'https://www.dwd.de/DE/leistungen/met_verfahren_mosmix/mosmix_stationskatalog.cfg?view=nasPublication&nn=16102';
const lines = (b: Uint8Array | null) => strFromU8(b ?? new Uint8Array(), true).split('\n');
const km = (a: { lon: number; lat: number }, b: { lon: number; lat: number }) =>
  Math.hypot((a.lon - b.lon) * 111.32 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180)), (a.lat - b.lat) * 110.57);
/** The catalogue writes degrees.minutes. */
const dm = (s: string) => Math.trunc(Number(s)) + ((Number(s) - Math.trunc(Number(s))) * 100) / 60;

const box: PlacedStation[] = [];
for (const line of lines(await download(CATALOG)).slice(2)) {
  const id = line.slice(0, 5).trim();
  const m = line.slice(5).match(/^\s*(\S+)\s+(.+?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+)\s*$/);
  if (!id || !m) continue;
  const s = { id, lat: dm(m[3]), lon: dm(m[4]), mean: 0 };
  if (s.lat > 46.8 && s.lat < 55.6 && s.lon > 5 && s.lon < 16) box.push(s);
}
const chosen = new Map<string, PlacedStation>();
for (let lat = 47; lat <= 55.5; lat += 0.5)
  for (let lon = 5.5; lon <= 15.5; lon += 0.5) {
    const best = box.map((s) => ({ s, d: km({ lon, lat }, s) })).sort((a, b) => a.d - b.d)[0];
    if (best && best.d < 30) chosen.set(best.s.id, best.s);
  }
const stations = [...chosen.values()];

const climate = lines(await download(`${CDC}/FF_Stundenwerte_Beschreibung_Stationen.txt`))
  .slice(2)
  .map((l) => l.trim().split(/\s+/))
  .filter((p) => p.length >= 6 && Number(p[2]) >= 20251231)
  .map((p) => ({ id: p[0], lat: Number(p[4]), lon: Number(p[5]) }));

/** The names of the records say their years. */
const records = new Map([...strFromU8((await download(`${CDC}/`)) ?? new Uint8Array(), true).matchAll(/href="(stundenwerte_FF_(\d{5})_\d{8}_(\d{8})_hist\.zip)"/g)].filter((m) => m[3] >= '20251231').map((m) => [m[2], m[1]]));

const E = await loadEngine();
const era = E.Era5Field.parse(engineFile('era5-2025.bin'));
const QS = Array.from({ length: 49 }, (_, i) => 0.02 + i * 0.02);
function quantiles(xs: number[]): number[] {
  const s = [...xs].sort((a, b) => a - b);
  return QS.map((q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 100) / 100);
}
const obs: number[] = [];
const real: number[] = [];
/** month, hour, the mapped wind, ERA5's, and the place's mean at 10 m: every second hour of 2025 at every station with a record */
const year: [month: number, hour: number, mapped: number, wind: number, mean: number][] = [];
let fitted = 0;
await pool(
  stations.map((s) => async () => {
    const c = climate.map((x) => ({ x, d: km(s, x) })).sort((a, b) => a.d - b.d)[0];
    if (!c || c.d > 3) return;
    const record = records.get(c.x.id);
    const zip = record ? await download(`${CDC}/${record}`) : null;
    if (!zip) return;
    const z = unzipSync(zip);
    const name = Object.keys(z).find((n) => n.startsWith('produkt'))!;
    const sky = { u: 0, v: 0, wind: 0, temp: 0, cloud: 0, ghi: 0, rain: 0 };
    const spot = era.spot(s.lon, s.lat);
    const map: WindMap = { obs: [], era: [] };
    const seen: [number, number, number, number][] = [];
    for (const line of strFromU8(z[name]).split('\n').slice(1)) {
      const p = line.split(';');
      const d = p[1]?.trim() ?? '';
      const f = Number(p[3]);
      if (d < '2025010100' || d > '2025123123' || !(f >= 0)) continue;
      const h = (Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(8, 10)) / 1000 - YEAR_START) / 3600;
      if (h % 2) continue; // ERA5's wind stands at every second hour
      era.sample(spot, h * 60 + E.UTC_LAG_MIN, sky);
      seen.push([+d.slice(4, 6) - 1, +d.slice(8, 10), f, sky.wind]);
      if (d < '2025100100') continue;
      map.obs.push(f);
      map.era.push(sky.wind);
    }
    if (map.obs.length < 400) return;
    obs.push(...map.obs);
    real.push(...map.era);
    const wind = (s.wind = { obs: quantiles(map.obs), era: quantiles(map.era) });
    s.mean = seen.reduce((a, x) => a + x[2], 0) / seen.length;
    for (const [month, hour, f, w] of seen) year.push([month, hour, mapWind(wind, f), w, s.mean]);
    fitted++;
  }),
  6
);
if (fitted < 10) throw new Error(`only ${fitted} stations could be fitted`);

/** m/s of the mapped wind: the middles of the classes that the daily course is read in, and the ends of them. */
const SPEEDS = [2.5, 5.5, 8.5, 12, 17];
const ENDS = [0, 4, 7, 10, 14, Infinity];
/** m/s: sheltered, open and exposed places, by their mean wind at 10 m: the middles and the ends. */
const MEANS = [2.6, 3.8, 6.5];
const PLACES = [0, 3.2, 4.8, Infinity];
/** Each month with the one before and the one after it, for enough hours in every class. */
const MONTHS = [11, 0, 1];
/** Under this many hours a class takes the factor of the one below it. */
const FEW = 60;
const daily: DailyWind = {
  means: MEANS,
  speeds: SPEEDS,
  factor: MEANS.map((_, place) => {
    const there = year.filter((x) => x[4] >= PLACES[place] && x[4] < PLACES[place + 1]);
    return Array.from({ length: 12 }, (_, month) =>
      Array.from({ length: 12 }, (_, step) => {
        const here = there.filter(([m, h]) => h === 2 * step && MONTHS.some((d) => (month + d) % 12 === m));
        let last = 1;
        return SPEEDS.map((_, i) => {
          const of = here.filter(([, , v]) => v >= ENDS[i] && v < ENDS[i + 1]);
          if (of.length >= FEW) last = Math.round((1000 * of.reduce((a, x) => a + x[3], 0)) / of.reduce((a, x) => a + x[2], 0)) / 1000;
          return last;
        });
      })
    );
  }),
};

// How open the other places are: their mean in the forecasts of now, at the scale of the stations with a record.
const runs = await forecastRuns({ stations }, Date.now() / 1000 - 9 * 86_400);
if (!runs.length) throw new Error('no forecast to read the places without a record from');
const now = new Map(stations.map((s) => {
  const ff = runs.flatMap((r) => r.stations.find((x) => x.id === s.id)?.ff.filter((v) => v !== null) ?? []);
  return [s.id, ff.length ? ff.reduce((a, v) => a + v, 0) / ff.length : 0] as const;
}));
const known = stations.filter((s) => s.mean && now.get(s.id));
const scale = known.reduce((a, s) => a + s.mean, 0) / known.reduce((a, s) => a + now.get(s.id)!, 0);
const usual = known.reduce((a, s) => a + s.mean, 0) / known.length;
for (const s of stations) s.mean = Math.round(100 * (s.mean || scale * now.get(s.id)! || usual)) / 100;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const cfg: WindConfig = { stations: stations.map((s) => ({ ...s, lon: r4(s.lon), lat: r4(s.lat) })), pooled: { obs: quantiles(obs), era: quantiles(real) }, daily };
writeWhole(join(ROOT, 'config', 'wind.json'), JSON.stringify(cfg).replaceAll('{"id"', '\n{"id"').replace('"pooled"', '\n"pooled"').replace('"daily"', '\n"daily"') + '\n');
console.log(`${stations.length} forecast stations, ${fitted} with a wind record of their own, ${obs.length} hours compared, ${year.length} for the course of the day`);
