/** Check data/ without the engine: what a pull request can run. `npm run validate` */
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { correct, problemsOf, readBase, readCorrections, type SeaFarm } from './dataset.ts';
import { readDistricts } from './districts.ts';
import { problemsOfVersion, readVersions } from './versions.ts';

const base = readBase();
const out: string[] = [];
const stations = new Set(base.stations.map((s) => s.id));
const ids = new Set<string>();
for (const x of [...base.stations, ...base.lines, ...base.plants]) {
  if (ids.has(x.id)) out.push(`${x.id} is there twice`);
  ids.add(x.id);
}
for (const l of base.lines) {
  if (!stations.has(l.from) || !stations.has(l.to)) out.push(`${l.id} ends at a station that does not exist`);
  if (!(l.mva > 0) || !(l.hvdc || l.xpu > 0)) out.push(`${l.id} has no rating or no reactance`);
}
for (let m = 0; m < 12; m++) {
  const mw = readBase(Date.UTC(2026, m, 15) / 1000).biomassMW;
  if (!(mw > 0 && mw < 10000)) out.push(`biomass-months.json has no sound value for month ${m + 1}`);
}
const farms: SeaFarm[] = JSON.parse(readFileSync(new URL('../data/plants/sea.json', import.meta.url), 'utf8')).farms;
for (const f of farms) if (!f.name || !(f.mw > 0) || !f.from !== !f.full || (f.from && !(Date.parse(f.from) < Date.parse(f.full!)))) out.push(`sea.json: ${f.name || JSON.stringify(f)} is not whole`);
for (const m of [Date.UTC(2025, 0, 15) / 1000, Date.now() / 1000]) if (new Set(readBase(m).sea.map((x) => x.district)).size < readBase(m).sea.length) out.push('sea.json: the simulation takes one substation a district');
for (const p of base.windPlaces) if (p.length !== 8 || !p[0] || !(p[3] > 0) || !(p[4] >= 1)) out.push(`wind-places.json: ${JSON.stringify(p)} is not whole`);
const districts = readDistricts(fileURLToPath(new URL('..', import.meta.url)));
const codes = new Set(districts.rows.flatMap((d) => d[4]));
for (const s of base.stations) if (s.district && !codes.has(s.district)) out.push(`${s.id} lies in a district that places/districts.json does not have: ${s.district}`);
const row = (i: number | undefined) => i !== undefined && !!districts.rows[i];
for (const p of base.plants) if (p.fuel !== 'offshore' && !row(districts.plants[p.id])) out.push(`${p.id} has no district: run src/districts.py`);
if (districts.windPlaces.length !== base.windPlaces.length || base.windPlaces.some((p, i) => !!p[7] === row(districts.windPlaces[i]))) out.push('the wind places and their districts do not fit: run src/districts.py');
const corrections = readCorrections();
for (const c of corrections) for (const p of problemsOf(c, base)) out.push(`corrections/${c.id}.json: ${p}`);
if (!out.length) correct(base, corrections);
const versions = readVersions();
for (const v of versions) for (const p of problemsOfVersion(v, base)) out.push(`versions/${v.id}.json: ${p}`);
console.log(out.length ? out.join('\n') : `${base.stations.length} stations, ${base.lines.length} lines, ${base.plants.length} plants, ${corrections.length} corrections and ${versions.length} versions are fine`);
process.exitCode = out.length ? 1 : 0;
