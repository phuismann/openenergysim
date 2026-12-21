/**
 * Choose the forecast stations and fit their wind to the engine's: one station near each
 * half-degree cell, and for those with a climate record within 3 km a quantile map from the 10 m
 * wind measured in October to December 2025 to ERA5's 100 m wind at the same place and hour.
 * How much the hour itself, the day around it and the stations around the place each say of the wind at 100 m is
 * fitted on all of 2025, by the month, the hour and how open the place is. A station without a record is as open as
 * the forecasts of now make it beside the others.
 * Writes config/wind.json, which is kept in git.
 *
 *   npm run calibrate
 */
import { join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { engineFile, loadEngine, ROOT } from './engine.ts';
import { download, pool, writeWhole } from './net.ts';
import { YEAR_START } from './time.ts';
import { DAY_AROUND, forecastRuns, mapWind, meanOf, nearest, type DailyWind, type PlacedStation, type Three, type WindConfig, type WindMap } from './weather.ts';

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
/** ERA5's wind stands at every second hour of the year. */
const STEPS = 365 * 12;
/** At each station with a record, at every one of them: the mapped wind and ERA5's at 100 m, NaN where nothing was measured. */
const year: { at: PlacedStation; mapped: Float64Array; wind: Float64Array }[] = [];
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
    const seen: [step: number, measured: number, wind: number][] = [];
    for (const line of strFromU8(z[name]).split('\n').slice(1)) {
      const p = line.split(';');
      const d = p[1]?.trim() ?? '';
      const f = Number(p[3]);
      if (d < '2025010100' || d > '2025123123' || !(f >= 0)) continue;
      const h = (Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(8, 10)) / 1000 - YEAR_START) / 3600;
      if (h % 2) continue; // ERA5's wind stands at every second hour
      era.sample(spot, h * 60 + E.UTC_LAG_MIN, sky);
      seen.push([h / 2, f, sky.wind]);
      if (d < '2025100100') continue;
      map.obs.push(f);
      map.era.push(sky.wind);
    }
    if (map.obs.length < 400) return;
    obs.push(...map.obs);
    real.push(...map.era);
    const wind = (s.wind = { obs: quantiles(map.obs), era: quantiles(map.era) });
    s.mean = seen.reduce((a, x) => a + x[1], 0) / seen.length;
    const mapped = new Float64Array(STEPS).fill(NaN);
    const above = mapped.slice();
    for (const [i, f, w] of seen) [mapped[i], above[i]] = [mapWind(wind, f), w];
    year.push({ at: s, mapped, wind: above });
  }),
  6
);
if (year.length < 10) throw new Error(`only ${year.length} stations could be fitted`);
year.sort((a, b) => (a.at.id < b.at.id ? -1 : 1)); // as they came from the network: always summed in the same order

/** m/s: sheltered, open and exposed places, by their mean wind at 10 m: the middles and the ends. */
const MEANS = [2.6, 3.8, 6.5];
const PLACES = [0, 3.2, 4.8, Infinity];
/** Each month with the one before and the one after it, for enough hours to fit. */
const MONTHS = [11, 0, 1];

/** The three winds of an hour, and ERA5's at 100 m. */
const rows = year.map(({ at, mapped, wind }, self) => {
  const others = nearest(year.map((x) => x.at), at.lon, at.lat, self);
  return Array.from({ length: STEPS }, (_, i): [...Three, number] | null => {
    if (Number.isNaN(mapped[i])) return null;
    const around = meanOf(others, ({ k }) => year[k].mapped[i], ({ w }) => w);
    return [mapped[i], meanOf(DAY_AROUND, (h) => mapped[i + h / 2], () => 1), Number.isNaN(around) ? mapped[i] : around, wind[i]];
  });
});
const monthOf = Array.from({ length: STEPS }, (_, i) => new Date((YEAR_START + i * 7200) * 1000).getUTCMonth());

/** What each of the three counts, by least squares: the normal equations, by elimination. */
function sharesOf(here: [...Three, number][]): Three {
  const a = [0, 1, 2].map((i) => [0, 1, 2, 3].map((j) => here.reduce((sum, x) => sum + x[i] * x[j], 0)));
  for (let i = 0; i < 3; i++)
    for (let k = 0; k < 3; k++) {
      if (k === i) continue;
      const by = a[k][i] / a[i][i];
      for (let j = i; j < 4; j++) a[k][j] -= by * a[i][j];
    }
  return a.map((row, i) => Math.round((1000 * row[3]) / row[i]) / 1000) as Three;
}
const daily: DailyWind = {
  means: MEANS,
  shares: MEANS.map((_, place) => {
    const there = rows.filter((_, k) => year[k].at.mean >= PLACES[place] && year[k].at.mean < PLACES[place + 1]);
    return Array.from({ length: 12 }, (_, month) =>
      Array.from({ length: 12 }, (_, step) =>
        sharesOf(there.flatMap((x) => x.filter((row, i): row is [...Three, number] => row !== null && i % 12 === step && MONTHS.some((d) => (month + d) % 12 === monthOf[i]))))
      )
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
console.log(`${stations.length} forecast stations, ${year.length} with a wind record of their own, ${obs.length} hours compared, ${rows.flat().filter(Boolean).length} for the day and the stations around`);
