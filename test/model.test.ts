import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correct, problemsOf, readBase } from '../src/dataset.ts';
import { inside } from '../src/geo.ts';
import { hourly, score } from '../src/measured.ts';
import { DAY, H, hourOf2025, layWindow } from '../src/time.ts';
import type { Correction } from '../src/types.ts';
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
