/**
 * Make data/ for the first time: the grid the engine was calibrated on and the named plants,
 * written as GeoJSON that people can read and correct.
 *
 *   npm run seed -- --plants=<germany-map.json> [--force]
 *
 * Run once. Afterwards data/ is the source and this file is only the record of where it came
 * from; a second run needs --force and gives every id anew, so corrections may not fit.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadEngine, ROOT } from './engine.ts';
import { writeGeojson } from './dataset.ts';
import { inside, unprojectMap } from './geo.ts';

const opt = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? '';
if (existsSync(join(ROOT, 'data/grid/lines.geojson')) && !process.argv.includes('--force')) throw new Error('data/ is there already; --force replaces it');
const E = await loadEngine();
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const at = (x: number, y: number) => E.unprojectLcc(x, y).map(r5);
const id = (k: string, i: number) => `${k}${String(i + 1).padStart(4, '0')}`;

const grid = new E.NationalGrid();
const LICENCE = 'ODbL 1.0';
writeGeojson(
  'grid/stations.geojson',
  E.GRID_DATA.nodes.map((n: [string, number, number, number, string, string, number], i: number) => ({
    type: 'Feature',
    id: id('S', i),
    geometry: { type: 'Point', coordinates: at(n[1], n[2]) },
    properties: { name: n[0], kv: n[3], district: n[4], abroad: n[5], junction: !!n[6] },
  })),
  { licence: LICENCE, credit: '© OpenStreetMap contributors, through PyPSA-Eur\'s prebuilt network v0.7 (zenodo.org/records/18619025)' }
);
writeGeojson(
  'grid/lines.geojson',
  E.GRID_DATA.lines.map((l: number[], i: number) => {
    const route: Float64Array = grid.routeOf(grid.lines[i]);
    const path: number[][] = [];
    for (let k = 0; k + 1 < route.length; k += 2) path.push(at(route[k], route[k + 1]));
    return {
      type: 'Feature',
      id: id('L', i),
      geometry: { type: 'LineString', coordinates: path },
      properties: { from: id('S', l[0]), to: id('S', l[1]), kv: l[2], circuits: l[3], mva: l[4], xpu: l[5], km: l[6], cable: !!(l[7] & 1), hvdc: !!(l[7] & 2), transformer: !!(l[7] & 4) },
    };
  }),
  { licence: LICENCE, credit: '© OpenStreetMap contributors, through PyPSA-Eur\'s prebuilt network v0.7 (zenodo.org/records/18619025)' }
);

const map = JSON.parse(readFileSync(opt('plants'), 'utf8'));
// The map file keys states by their official number, 01 to 16.
const CODE = ['SH', 'HH', 'NI', 'HB', 'NW', 'HE', 'RP', 'BW', 'BY', 'SL', 'BE', 'BB', 'MV', 'SN', 'ST', 'TH'];
const stateAt = (x: number, y: number): string => {
  const s = map.states.find((st: { rings: number[][] }) => inside(st.rings, x, y));
  return s ? `DE-${CODE[Number(s.id) - 1]}` : '';
};
writeGeojson(
  'plants/plants.geojson',
  map.plants.map((p: { n: string; f: string; mw: number; x: number; y: number }, i: number) => ({
    type: 'Feature',
    id: id('P', i),
    geometry: { type: 'Point', coordinates: unprojectMap(p.x, p.y).map(r5) },
    properties: { name: p.n, fuel: p.f, mw: p.mw, state: stateAt(p.x, p.y) },
  })),
  {
    licence: 'dl-de/by-2-0',
    credit: `Marktstammdatenregister, © Bundesnetzagentur, export of ${map.register}`,
    installedMW: { ...map.installed, offshore: map.installed.wind_offshore },
  }
);
console.log(`${E.GRID_DATA.nodes.length} stations, ${E.GRID_DATA.lines.length} lines, ${map.plants.length} plants`);
