import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { correct, problemsOf, readBase } from '../src/dataset.ts';
import { daysIn, midnight, recordOf, type Kept } from '../src/days.ts';
import { installedByState, landsIn, readDistricts, smallSolar } from '../src/districts.ts';
import { fromEdm, toEdm, type EdmElement } from '../src/edm.ts';
import { inside } from '../src/geo.ts';
import { lineEnds, packLoads, shownLines } from '../src/lines.ts';
import { hourly, score, type Hourly, type Measured } from '../src/measured.ts';
import { placesFiles, readOutlines } from '../src/places.ts';
import { readyOf } from '../src/ready.ts';
import { pair, share } from '../src/relief.ts';
import { DAY, H, hourOf2025, layWindow } from '../src/time.ts';
import { SERIES, type Correction, type Plant, type SeriesKey } from '../src/types.ts';
import { plantOf } from '../src/units.ts';
import { mapWind } from '../src/weather.ts';

const T = (s: string) => Date.parse(s) / 1000;
const base = readBase();
const fix = (x: Partial<Correction>): Correction => ({ id: 't', target: 'L0001', set: { mva: 2000 }, reason: 'r', source: 's', by: '', date: '2026-12-15', ...x });

test('every day to the end of 2030 lies inside 2025, on its own weekday', () => {
  let cut = 0;
  for (let d = T('2026-12-15T00:00Z'); d < T('2031-01-01T00:00Z'); d += DAY) {
    const [from, want] = [d - 2 * DAY, d + 2 * DAY];
    const { shift, to } = layWindow(from, want);
    assert.equal(shift % (7 * DAY), 0);
    assert.ok(hourOf2025(from, shift) >= 0, `${new Date(d * 1000).toISOString()} starts before 2025`);
    assert.ok(hourOf2025(to, shift) <= 8760, `${new Date(d * 1000).toISOString()} ends after 2025`);
    if (to < want) cut++;
    assert.ok(to > d - DAY, 'some of the window is left');
  }
  assert.ok(cut <= 16, `${cut} days are cut short`);
});

test('a correction changes its target only, and the version', () => {
  const d = correct(base, [fix({})]);
  assert.equal(d.lines[0].mva, 2000);
  assert.notEqual(base.lines[0].mva, 2000);
  assert.deepEqual(d.lines.slice(1), base.lines.slice(1));
  assert.notEqual(d.version, base.version);
});

test('biomass follows the month, and the version with it', () => {
  const [july, december] = [readBase(T('2026-07-15T00:00Z')), readBase(T('2026-12-15T00:00Z'))];
  assert.ok(july.biomassMW < december.biomassMW);
  assert.notEqual(july.version, december.version);
});

test('what the plants can do is read before the hours shown, never from them', () => {
  const until = T('2026-12-14T00:00Z');
  const line = (before: number, after: number): Hourly => new Map(Array.from({ length: 10 * 24 }, (_, i) => [until + (i - 8 * 24) * H, i < 8 * 24 ? before + (i % 24) : after]));
  const m = { series: { lignite: line(9000, 99), coal: line(5000, 99999), gas: line(8000, 1) }, rest: line(5000, 0) } as unknown as Measured;
  assert.deepEqual(readyOf(m, until), { lignite: 9023, coal: 5023, gas: 8023, gasLeast: 8000, rest: 5012 });
  assert.equal(readyOf(m, until - 6 * DAY), null, 'two days are too few');
});

test('a day runs from midnight to midnight in Germany, and the clocks change its length', () => {
  assert.equal(midnight('2026-12-15'), T('2026-12-14T23:00Z'));
  assert.equal(midnight('2027-07-01'), T('2027-06-30T22:00Z'));
  const days = (since: string, until: string) => daysIn(T(since), T(until)).map((d) => [d.date, d.hours]);
  assert.deepEqual(days('2026-10-24T00:00Z', '2026-10-27T00:00Z'), [['2026-10-25', 25], ['2026-10-26', 24]]);
  assert.deepEqual(days('2027-03-27T12:00Z', '2027-03-29T22:00Z'), [['2027-03-28', 23], ['2027-03-29', 24]]);
});

test('a finished day is put together from two days UTC, and waits for its last hour', () => {
  const [day] = daysIn(T('2026-12-14T23:00Z'), T('2026-12-15T23:00Z'));
  const hours = Array.from({ length: 24 }, (_, i) => day.from + i * H);
  const flat = (mw: Record<string, number>) => Object.fromEntries(SERIES.map((k) => [k, mw[k] ?? 0])) as Record<SeriesKey, number>;
  const [real, model] = [flat({ load: 50_000, net: -10_000, lignite: 10_000, gas: 5000, price: 80.26 }), flat({ load: 52_000, net: -8000, lignite: 9000, gas: 5000, price: 90 })];
  const measured = (known: number[]) => ({ series: Object.fromEntries(SERIES.map((k) => [k, new Map(known.map((h) => [h, real[k]]))])) as Record<SeriesKey, Hourly>, borders: { DK: new Map(known.map((h): [number, number] => [h, -1000])) } });
  const kept = (d: number): Kept => ({
    gridVersion: d === T('2026-12-15T00:00Z') ? 'new' : 'old',
    series: Object.fromEntries(SERIES.map((k) => [k, new Array(24).fill(model[k])])) as Kept['series'],
    borders: { DK: new Array(24).fill(-900) },
    held: { Nordfriesland: new Array(24).fill(d === T('2026-12-15T00:00Z') ? 100 : 1000), Aurich: new Array(24).fill(10) },
  });
  const night = T('2026-12-16T01:00Z');
  const r = recordOf(day, measured(hours), kept, night)!;
  assert.deepEqual([r.date, r.from, r.hours, r.gridVersion], ['2026-12-15', '2026-12-14T23:00:00Z', 24, 'new']);
  assert.deepEqual([r.series.load.score!.hours, r.series.load.score!.mae, r.series.price.measured[0]], [24, 2000, 80.3]);
  assert.deepEqual(r.borders, { DK: [-24_000, -21_600] });
  assert.deepEqual([r.held[0], r.held[1], r.heldMost], [1010, 110, [['Nordfriesland', 3300], ['Aurich', 240]]]);
  const grams = (lignite: number) => Math.round((lignite * 1119 + 5000 * 394) / 60_000);
  assert.deepEqual([r.co2.measured, r.co2.model, r.co2.hourly.length, r.co2.hourly[7]], [grams(10_000), grams(9000), 24, grams(10_000)]);

  const alone = recordOf(day, measured(hours), () => null, night)!;
  assert.deepEqual([alone.gridVersion, alone.series.load.score, alone.series.load.model[5], alone.held[5], alone.borders.DK[1], alone.co2.model], [null, null, null, null, null, null]);
  assert.equal(recordOf(day, measured(hours.slice(0, -1)), kept, night), null, 'the last hour is not there yet');
  assert.equal(recordOf(day, measured(hours.slice(0, -1)), kept, night + DAY)!.series.load.measured[23], null, 'a day later nobody will send it');
  assert.equal(recordOf(day, measured(hours.slice(0, 12)), kept, night + DAY), null);
});

test('every municipality has people, plant of a likely size, and its middle inside its outline', () => {
  const [table, outlines] = placesFiles(fileURLToPath(new URL('..', import.meta.url)), '')!;
  const sum = (i: number) => table.rows.reduce((a, r) => a + (r[i] as number), 0);
  assert.ok(table.rows.length > 10_000 && table.rows.length < 11_500, `${table.rows.length}`);
  assert.ok(sum(4) > 82e6 && sum(4) < 86e6, `${sum(4)} people`);
  assert.ok(sum(6) > 95_000 && sum(6) < 160_000, `${sum(6)} MW of solar`);
  assert.ok(sum(7) > 60_000 && sum(7) < 100_000, `${sum(7)} MW of wind`);
  assert.equal(new Set(table.rows.map((r) => r[0])).size, table.rows.length);
  const shapes = [...readOutlines(outlines)];
  assert.equal(shapes.length, table.rows.length);
  let outside = 0;
  shapes.forEach((rings, i) => {
    const [, name, lon, lat] = table.rows[i];
    assert.ok(rings.length, name);
    if (!rings.some((r) => inside([r], lon, lat))) outside++;
  });
  assert.ok(outside < 100, `${outside} middles outside`);
});

test('every plant has its district, and what stands in the states adds up to the country', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const districts = readDistricts(root);
  assert.equal(districts.rows.length, 400);
  const codes = districts.rows.flatMap((d) => d[4]);
  assert.equal(new Set(codes).size, codes.length, 'a code belongs to one district');
  const of = (name: string) => districts.rows[districts.plants[base.plants.find((p) => p.name === name)!.id]][1];
  assert.deepEqual([of('Grosskraftwerk Mannheim'), of('Boxberg')], ['Mannheim', 'Görlitz']);
  const at = base.windPlaces.findIndex((p) => p[0] === 'Reußenköge');
  assert.equal(districts.rows[districts.windPlaces[at]][1], 'Nordfriesland');
  const states = Object.values(installedByState(root, base));
  const sum = (k: 'wind' | 'solar' | 'gas' | 'lignite') => states.reduce((a, s) => a + (s[k] ?? 0), 0);
  assert.equal(states.length, 16);
  assert.ok(Math.abs(sum('gas') - base.installed.gas) < 20 && Math.abs(sum('lignite') - base.installed.lignite) < 20);
  assert.ok(sum('wind') > 70_000 && sum('solar') > 95_000);
  const parks = base.plants.filter((p) => p.fuel === 'solar').map((p): [number, number] => [districts.plants[p.id], p.mw]);
  const roofs = smallSolar(root, districts.rows, parks).reduce((a, v) => a + v, 0);
  assert.ok(Math.abs(roofs + parks.reduce((a, p) => a + p[1], 0) - sum('solar')) < sum('solar') * 0.01, 'roofs and parks together are all solar');
  assert.deepEqual([landsIn({ lon: 13.2, lat: 55 }), landsIn({ lon: 7.7, lat: 54.5 }), landsIn({ lon: 6.3, lat: 54.4 })], ['DE-MV', 'DE-SH', 'DE-NI']);
});

test('what a state holds back is shared out whole: first as the lines ask, the rest by what is left', () => {
  const close = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} against ${b}`));
  close(share(100, [60, 0, 40], [200, 50, 80]), [60, 0, 40]);
  close(share(50, [60, 0, 40], [200, 50, 80]), [30, 0, 20]);
  close(share(130, [60, 0, 0], [100, 60, 0]), [88, 42, 0]);
  close(share(10, [0, 0], [0, 0]), [5, 5]);
});

test('who steps in for whom follows from the sums and the pairs that were tried', () => {
  const at = (list: { from: number; to: number; mw: number }[], from: number, to: number) => Math.round(list.find((p) => p.from === from && p.to === to)?.mw ?? 0);
  // 0 and 1 make 100 and 50 less, 2 and 3 make 120 and 30 more; 1 was only tried with 2.
  const one = pair([-100, -50, 120, 30], [[0, 2], [1, 2], [0, 3]]);
  assert.deepEqual([at(one, 0, 2), at(one, 0, 3), at(one, 1, 2)], [70, 30, 50]);
  // A pair that was tried and not made: the lever did not change.
  assert.deepEqual(pair([-10, 0, 10], [[1, 2], [0, 2]]).map((p) => [p.from, p.to]), [[0, 2]]);
  assert.deepEqual(pair([0, 0], []), []);
});

test('the load curve is whole and of the country', () => {
  const s = JSON.parse(readFileSync(new URL('../config/load-2025.json', import.meta.url), 'utf8'));
  for (const k of ['working', 'saturday', 'sunday']) {
    assert.equal(s[k].length, 12 * 96);
    assert.ok(s[k].every((v: number) => v > 30000 && v < 90000), k);
  }
});

test('the line loads keep their line, their way and their size', () => {
  const shown = shownLines(base.lines);
  const mw = Float64Array.from(base.lines, (l, i) => (i % 2 ? -0.7 : 0.35) * l.mva);
  mw[shown[0]] = 9 * base.lines[shown[0]].mva;
  const packed = packLoads([new Float64Array(base.lines.length), mw], base.lines);
  const bytes = new Int8Array(new Uint8Array(Buffer.from(packed.load, 'base64')).buffer);
  assert.equal(bytes.length, 2 * shown.length);
  assert.ok(bytes.subarray(0, shown.length).every((v) => v === 0));
  shown.slice(1).forEach((i, k) => assert.equal(bytes[shown.length + k + 1] * packed.step, i % 2 ? -70 : 35));
  assert.equal(bytes[shown.length], 127, 'an impossible flow stays a byte');
  assert.throws(() => packLoads([new Float64Array(base.lines.length).fill(NaN)], base.lines));
});

test('every line but a few is named after what it leads to', () => {
  const ends = lineEnds(base);
  const shown = shownLines(base.lines).map((i) => base.lines[i]);
  const bare = shown.filter((l) => ends.get(l.id)!.ends.some((n, k) => !n && !ends.get(l.id)!.abroad?.[k]));
  // Some end at a junction nothing else meets.
  assert.ok(bare.length < shown.length * 0.04, `${bare.length} without a name`);
  const abroad = new Set(base.stations.filter((s) => s.abroad).map((s) => s.id));
  for (const l of shown) if (abroad.has(l.from)) assert.match(ends.get(l.id)!.abroad![0], /^[A-Z]{2}$/);
});

test('the dataset goes out in the Energy Data Model and a change comes back as a correction', () => {
  const file = JSON.parse(JSON.stringify(toEdm(base))) as EdmElement;
  const say = { reason: 'r', source: 's', date: '2026-12-15' };
  assert.deepEqual(fromEdm(file, base, say), { corrections: [], added: 0 });
  const all: EdmElement[] = [];
  const walk = (e: EdmElement): void => void (all.push(e), e.members?.forEach(walk));
  walk(file);
  assert.equal(new Set(all.map((e) => e.id)).size, all.length, 'every id is its own');
  const of = (ref: string) => all.find((e) => e.extra?.ref === ref)!;
  const gas = base.plants.find((p) => p.fuel === 'gas')!;
  const sun = base.plants.find((p) => p.fuel === 'solar')!;
  of('L0216').capacity = 3580;
  of('L0216').extra!.circuits = 3;
  of(gas.id).extra!.capacity_mw = 123;
  of(sun.id).capacity = 45;
  of(sun.id).extra!.reason = 'own';
  of('S0001').name = 'Elsewhere';
  file.members![1].members!.push({ __type__: 'NodeAsset', id: 'x', name: 'new' });
  const { corrections, added } = fromEdm(file, base, say);
  assert.equal(added, 1);
  assert.deepEqual(Object.fromEntries(corrections.map((c) => [c.target, c.set])), { L0216: { mva: 3580, circuits: 3 }, S0001: { name: 'Elsewhere' }, [gas.id]: { mw: 123 }, [sun.id]: { mw: 45 } });
  assert.equal(corrections.find((c) => c.target === sun.id)!.reason, 'own');
  for (const c of corrections) assert.deepEqual(problemsOf(c, base), []);
});

test('a unit finds its plant by place, source, letter and room', () => {
  const p = (id: string, name: string, fuel: string, mw: number): Plant => ({ id, name, fuel, mw, lon: 10.7, lat: 50.5, state: 'DE-TH' });
  const plants = [p('A', 'PSW Goldisthal PSS A', 'pumped', 263), p('B', 'PSW Goldisthal PSS B', 'pumped', 263), p('G', 'Neurath G', 'lignite', 1060), p('X', 'Somewhere', 'lignite', 900)];
  const site = { name: 'Pumpspeicherkraftwerk Goldisthal', city: 'Goldisthal', coordinates: [50.5, 10.7] as [number, number] };
  const unit = (name: string, resource: string, power: number) => plantOf(site, { name, resource, power }, plants, new Map())?.id;
  assert.equal(unit('Block B', 'Pumpspeicher', 263), 'B');
  assert.equal(unit('Neurath G', 'Braunkohle', 1060), 'G');
  assert.equal(unit('Block 1', 'Erdgas', 400), undefined);
  assert.equal(plantOf({ ...site, coordinates: [51.5, 10.7] }, { name: 'Block B', resource: 'Pumpspeicher', power: 263 }, plants, new Map()), null);
  assert.equal(unit('Somewhere 1', 'Braunkohle', 450), 'X');
  assert.equal(plantOf(site, { name: 'Somewhere 2', resource: 'Braunkohle', power: 450 }, plants, new Map([['X', 900]])), null, 'a full plant takes no more');
});

test('a line at another voltage joins the stations of that voltage', () => {
  const set = { kv: 380, from: 'S0575', to: 'S0528', circuits: 2, mva: 3396, xpu: 0.0004 };
  const d = correct(base, [fix({ target: 'L0004', set })]);
  const l = d.lines.find((x) => x.id === 'L0004')!;
  assert.deepEqual([l.kv, l.from, l.to], [380, 'S0575', 'S0528']);
  for (const part of [{ kv: 380 }, { from: 'S0575', to: 'S0528' }, { ...set, to: 'S0007' }, { ...set, to: 'S0575' }, { ...set, kv: 220 }]) assert.ok(problemsOf(fix({ target: 'L0004', set: part as Correction['set'] }), base).length, JSON.stringify(part));
});

test('wrong corrections are refused', () => {
  assert.deepEqual(problemsOf(fix({}), base), []);
  for (const x of [{ target: 'L9999' }, { target: 'X1' }, { set: {} }, { set: { mva: -5 } }, { set: { mva: '2000' } }, { set: { from: 'S0003' } }, { set: { constructor: 1 } }, { reason: ' ' }, { source: '' }, { date: 'today' }, { set: { circuits: 1.5 } }])
    assert.ok(problemsOf(fix(x as Partial<Correction>), base).length, JSON.stringify(x));
  assert.throws(() => correct(base, [fix({ target: 'L9999' })]));
});

test('an hour with missing quarters is left out', () => {
  const at = [0, 900, 1800, 2700, 3600, 4500].map((s) => s + T('2026-12-15T00:00Z'));
  assert.deepEqual([...hourly(at, [1, 2, 3, 4, 5, 6])], [[T('2026-12-15T00:00Z'), 2.5]]);
  assert.equal(hourly(at, [1, null, 3, 4, 5, 6]).size, 0);
});

test('a score counts only hours both sides hold', () => {
  const s = score(new Map([[0, 10], [H, 20], [2 * H, 30]]), new Map([[0, 12], [H, 18]]))!;
  assert.deepEqual([s.hours, s.bias, s.mae], [2, 0, 2]);
  assert.equal(score(new Map([[0, 1]]), new Map()), null);
});

test('the wind map keeps order past both its ends', () => {
  const m = { obs: [1, 2, 3, 4, 5, 6], era: [2, 4, 5, 7, 9, 10] };
  const v = [0, 0.5, 1, 1.5, 3.2, 6, 9, 20].map((x) => mapWind(m, x));
  assert.equal(v[0], 0);
  for (let i = 1; i < v.length; i++) assert.ok(v[i] > v[i - 1]);
});

test('a hole in a ring is outside', () => {
  const rings = [[0, 0, 10, 0, 10, 10, 0, 10, 0, 0], [4, 4, 6, 4, 6, 6, 4, 6, 4, 4]];
  assert.ok(inside(rings, 2, 2));
  assert.ok(!inside(rings, 5, 5));
});
