/**
 * The dataset in the Energy Data Model (energydatamodel.org, version 0.12), the open format for
 * energy systems, and the way back: what somebody changed in such a file, as corrections.
 *
 * A station is a `JunctionPoint`, a line a `Line`, a direct current line a `Link`, a substation's
 * transformers a `Transformer`. Wind, solar, hydro and batteries have classes of their own. The
 * model has none for a plant that burns something: such a plant is a `NodeAsset` with its power in
 * `extra.capacity_mw`. What the classes have no field for stands in `extra`, named with its unit,
 * and `extra.ref` is this project's own id, by which a changed file finds its way back.
 */
import { createHash } from 'node:crypto';
import type { Correction, Dataset, LngLat, Plant } from './types.ts';

type Json = Record<string, unknown>;
export interface EdmElement {
  __type__: string;
  id: string;
  name?: string;
  extra?: Json;
  members?: EdmElement[];
  [field: string]: unknown;
}

const SPACE = Buffer.from('6f1c7a5e0c5b4f0e9b1d2a7c83e4d950', 'hex');
/** The same id for the same thing in every export (UUID version 5). */
function idOf(ref: string): string {
  const b = createHash('sha1').update(SPACE).update(ref).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}
const point = (lon: number, lat: number) => ({ __geometry__: true, type: 'Point', coordinates: [lon, lat] });
const route = (path: LngLat[]) => ({ __geometry__: true, type: 'LineString', coordinates: path });
const ELECTRICITY = { __type__: 'Carrier', name: 'electricity', type: 'electricity' };

/** A plant's class, and the fields of that class that hold its power. */
const CLASS: Record<string, [type: string, power: string[]]> = {
  offshore: ['WindFarm', ['capacity']],
  solar: ['PVSystem', ['capacity']],
  hydro: ['HydroPowerPlant', ['capacity']],
  pumped: ['HydroPowerPlant', ['capacity']],
  battery: ['Battery', ['max_discharge', 'max_charge']],
};
const classOf = (fuel: string) => CLASS[fuel] ?? ['NodeAsset', []];

function plant(p: Plant): EdmElement {
  const [type, power] = classOf(p.fuel);
  return {
    __type__: type,
    id: idOf(p.id),
    name: p.name,
    geometry: point(p.lon, p.lat),
    extra: { ref: p.id, fuel: p.fuel, ...(p.state ? { state: p.state } : {}), ...(power.length ? {} : { capacity_mw: p.mw }) },
    ...Object.fromEntries(power.map((f) => [f, p.mw])),
  };
}

/** The whole dataset, corrections in, as one `Network`. */
export function toEdm(d: Dataset): EdmElement {
  const at = new Map(d.stations.map((s) => [s.id, s]));
  const grid: EdmElement[] = d.stations.map((s) => ({
    __type__: 'JunctionPoint',
    id: idOf(s.id),
    ...(s.name ? { name: s.name } : {}),
    geometry: point(s.lon, s.lat),
    extra: { ref: s.id, voltage_kv: s.kv, ...(s.junction ? { junction_only: true } : {}), ...(s.abroad ? { market: s.abroad } : {}), ...(s.district ? { nuts3: s.district } : {}) },
    carrier: ELECTRICITY,
  }));
  for (const l of d.lines) {
    const [a, b] = [at.get(l.from)!, at.get(l.to)!];
    const ends = { from_element: { __ref__: idOf(l.from) }, to_element: { __ref__: idOf(l.to) }, directed: false };
    if (l.transformer) {
      const [high, low] = a.kv >= b.kv ? [a, b] : [b, a];
      grid.push({ __type__: 'Transformer', id: idOf(l.id), name: high.name || low.name, geometry: point(high.lon, high.lat), extra: { ref: l.id, station_hv: high.id, station_lv: low.id, reactance_pu: l.xpu }, capacity: l.mva, voltage_hv: high.kv, voltage_lv: low.kv });
      continue;
    }
    const name = [a.name, b.name].filter(Boolean).join(' – ');
    grid.push({
      __type__: l.hvdc ? 'Link' : 'Line',
      id: idOf(l.id),
      ...(name ? { name } : {}),
      geometry: route(l.path),
      extra: { ref: l.id, voltage_kv: l.kv, circuits: l.circuits, length_km: l.km, ...(l.hvdc ? {} : { reactance_pu: l.xpu }), cable: l.cable },
      ...ends,
      capacity: l.mva,
    });
  }
  return {
    __type__: 'Network',
    id: idOf('network'),
    name: 'Germany grid model',
    extra: {
      version: d.version,
      units: 'capacity in MW for plants and MVA for lines, all circuits together; reactance per unit of 100 MVA',
      licence: 'grid: ODbL 1.0, © OpenStreetMap contributors, in part through PyPSA-Eur; plants and wind farms: dl-de/by-2-0, Marktstammdatenregister, © Bundesnetzagentur',
    },
    members: [
      { __type__: 'SubNetwork', id: idOf('grid'), name: 'Transmission grid', members: grid },
      { __type__: 'Portfolio', id: idOf('plants'), name: 'Power plants of 10 MW and more', members: d.plants.map(plant) },
      {
        __type__: 'Portfolio',
        id: idOf('wind'),
        name: 'Wind turbines on land, by town',
        members: d.windPlaces
          .filter((p) => !p[7])
          .map(([name, lon, lat, mw, turbines, hub, rotor]) => ({ __type__: 'WindFarm', id: idOf(`wind ${name} ${lon} ${lat}`), name, geometry: point(lon, lat), extra: { turbines, ...(hub ? { hub_height_m: hub } : {}), ...(rotor ? { rotor_diameter_m: rotor } : {}) }, capacity: mw })),
      },
    ],
  };
}

/** Where each value that can be corrected stands in an element. */
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
function valuesOf(e: EdmElement): Record<string, number | string | undefined> {
  const x = e.extra ?? {};
  const name = typeof e.name === 'string' ? e.name : undefined;
  const ref = String(x.ref);
  if (ref.startsWith('L')) return { mva: num(e.capacity), circuits: num(x.circuits), km: num(x.length_km), xpu: num(x.reactance_pu) };
  if (ref.startsWith('S')) return { name };
  const power = classOf(String(x.fuel))[1];
  return { mw: power.length ? num(e[power[0]]) : num(x.capacity_mw), name };
}

/**
 * What a file in the Energy Data Model says otherwise than the dataset, as corrections. A changed
 * element gives its own `extra.reason`, `extra.source` and `extra.by`, or takes those given here.
 * `added` counts elements without a known `extra.ref`: new things cannot be brought in yet.
 */
export function fromEdm(root: EdmElement, d: Dataset, given: { reason?: string; source?: string; by?: string; date: string }): { corrections: Correction[]; added: number } {
  const now = new Map<string, EdmElement>();
  const walk = (e: EdmElement, into: (e: EdmElement) => void): void => {
    into(e);
    for (const m of e.members ?? []) walk(m, into);
  };
  walk(toEdm(d), (e) => e.extra?.ref && now.set(String(e.extra.ref), e));
  const corrections: Correction[] = [];
  let added = 0;
  walk(root, (e) => {
    const ref = e.extra?.ref === undefined ? '' : String(e.extra.ref);
    const was = now.get(ref);
    // Collections and the wind farms, which are read from the register whole, carry no ref.
    if (!was) return void (added += e.members || (e.__type__ === 'WindFarm' && !ref) ? 0 : 1);
    const [a, b] = [valuesOf(was), valuesOf(e)];
    const set = Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && v !== a[k])) as Correction['set'];
    if (!Object.keys(set).length) return;
    const own = (k: string, or = '') => (typeof e.extra?.[k] === 'string' ? (e.extra[k] as string) : or);
    corrections.push({ id: `${given.date}-${ref}`, target: ref, set, reason: own('reason', given.reason), source: own('source', given.source), by: own('by', given.by), date: given.date });
  });
  return { corrections, added };
}
