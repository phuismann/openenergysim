/**
 * What a line may carry in the weather of the hour. Its rating holds for a hot, still day. In wind and cold it carries
 * more, and the operators use that: the German transmission operators' planning principles (October 2024, 4.4.1.5, figures
 * 4 and 5) give each of nine regions a share of the rating, from 100 to 150 percent, by its highest temperature and its
 * lowest wind. No circuit at 380 kV goes over 3,600 A (4.4.2).
 */
import type { Engine } from './engine.ts';
import type { Line } from './types.ts';

const AMPERES = 3600;
const MOST_380 = (Math.sqrt(3) * 380 * AMPERES) / 1000;
/** The wind at 10 m, where the stations stand that the principles read, from the 100 m of the weather field. */
const LOW = (10 / 100) ** 0.2;
/** Figure 5: percent of the rating by the region's highest temperature (up to 5, 15, 25, 35 °C) and its lowest wind (under 3, from 3, 4, 5, 6 m/s). */
const TABLE = [[130, 135, 145, 150, 150], [120, 125, 135, 145, 150], [110, 115, 120, 130, 140], [100, 105, 110, 115, 125]];
const REGIONS = 9;

export function regional(wind: number, temp: number): number {
  if (temp > 35) return 1;
  return TABLE[temp <= 5 ? 0 : temp <= 15 ? 1 : temp <= 25 ? 2 : 3][wind < 3 ? 0 : wind < 4 ? 1 : wind < 5 ? 2 : wind < 6 ? 3 : 4] / 100;
}

/** Figure 4: the nine regions, their borders read off the map to about a tenth of a degree. */
export function regionOf(lon: number, lat: number): number {
  const edge = (pts: [number, number][]): number => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [a, b] = [pts[i], pts[i + 1]];
      if (lon <= b[0] || i === pts.length - 2) return a[1] + ((b[1] - a[1]) * (lon - a[0])) / (b[0] - a[0]);
    }
    return 0;
  };
  if (lon < 11 && lat > (lon < 8.6 ? 52.7 : 52.4)) return 1;
  if (lon >= 11 && lat > 52.9) return 2;
  if (lon < 8.5 && lat > 51) return 3;
  if (lon < 10.4 && lat > edge([[8.5, 51.2], [8.7, 51.3], [10.3, 51.9], [10.4, 51.9]])) return 3;
  if (lon >= 10.4 && lat > edge([[10.4, 51.9], [11.1, 51.85], [12.2, 51.4], [12.4, 51.25], [13, 51.05], [13.6, 50.85], [15.1, 50.85]])) return 4;
  if (lat > 50.1 && lon > (lat > 50.6 ? 8.7 : 9.7)) return 6;
  if (lon < 9.75 && lat > 49.05) return 5;
  if (lon < (lat > 48.3 ? 10.5 : 10.1)) return 7;
  return lat > 48.25 ? 8 : 9;
}

/** Roughly inside the country, sea and high mountains left out: enough to read its weather. */
function inGermany(lon: number, lat: number): boolean {
  if (lat > 53.6) return lon > 8.4 && lon < 14.2 && lat < 54.75 - (lon > 11 ? 0.45 : 0) && !(lon < 8.9 && lat < 54.2);
  if (lat > 51.4) return lon > (lat > 52.4 ? 7.1 : 6.3) && lon < (lat > 52.9 ? 14.2 : 14.6);
  if (lat > 50.3) return lon > 6.2 && lon < (lat > 50.9 ? 14.7 : 12.4);
  if (lat > 48.9) return lon > (lat > 49.5 ? 6.5 : 7.2) && lon < (lat > 49.5 ? 12.2 : 13);
  return lon > 7.8 && lon < 12.9 && lat > 47.75;
}

/**
 * For each line the share of its rating it may carry, at a minute of the engine's clock: the least of the regions it runs
 * through. Read from the weather field as it lies there, so under a forecast by the forecast. Cables, direct current and
 * transformers keep their rating. `open`: a line that no limit is read off, by its id.
 */
export function lineShares(era: Engine, lines: Line[], open: string): (minute: number) => Float64Array {
  const cells: Engine[][] = Array.from({ length: REGIONS + 1 }, () => []);
  for (let lat = 47.4; lat <= 54.9; lat += 0.25) for (let lon = 6.1; lon <= 14.9; lon += 0.35) if (inGermany(lon, lat)) cells[regionOf(lon, lat)].push(era.spot(lon, lat));
  const where = lines.map((l) => {
    if (l.hvdc || l.transformer || l.cable) return null;
    return [...new Set([0, 0.25, 0.5, 0.75, 1].map((q) => l.path[Math.round(q * (l.path.length - 1))]).map(([x, y]) => regionOf(x, y)))];
  });
  const cap = lines.map((l) => ((l.kv >= 380 ? MOST_380 : (MOST_380 * l.kv) / 380) * (l.circuits || 1)) / l.mva);
  const at = lines.findIndex((l) => l.id === open);
  const out = new Float64Array(lines.length).fill(1);
  const of = new Float64Array(REGIONS + 1);
  let hour = -1;
  return (minute) => {
    const h = Math.floor(minute / 60);
    if (h === hour) return out;
    hour = h;
    for (let r = 1; r <= REGIONS; r++) {
      let wind = Infinity;
      let temp = -Infinity;
      for (const x of cells[r]) {
        wind = Math.min(wind, LOW * Math.hypot(era.read('u', x, h * 60), era.read('v', x, h * 60)));
        temp = Math.max(temp, era.read('temp', x, h * 60));
      }
      of[r] = regional(wind, temp);
    }
    where.forEach((rs, i) => {
      if (rs) out[i] = Math.max(1, Math.min(cap[i], ...rs.map((r) => of[r])));
    });
    if (at >= 0) out[at] = 9;
    return out;
  };
}
