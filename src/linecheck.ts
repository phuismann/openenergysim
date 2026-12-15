/**
 * Are the model's full lines the real ones? Measured loads of single lines are not public. What is
 * public is which lines Germany's operators found overloaded for the most hours, and this sets the
 * last run beside that list: how full each of them is, and how much of the grid is less full.
 *
 *   npm run lines
 *
 * A pattern, not a proof: the list is of another winter, and lines were built since.
 */
import { join } from 'node:path';
import { ROOT } from './engine.ts';
import { readJson } from './net.ts';
import type { GridFile, LngLat, RunFile } from './types.ts';

interface Official {
  credit: string;
  elements: { name: string; hours: number; from: LngLat; to: LngLat }[];
}

const grid = readJson<GridFile>(join(ROOT, 'out', 'grid.json'));
const run = readJson<RunFile>(join(ROOT, 'out', 'run.json'));
const official = readJson<Official>(join(ROOT, 'data', 'official', 'overloaded-2023-q4.json'));
if (!grid || !run?.lines || !official) throw new Error('no run to check: npm run run first');
if (run.gridVersion !== grid.version) throw new Error('out/ holds a run and a grid of different datasets');

const { frames, step, load } = run.lines;
const bytes = new Int8Array(new Uint8Array(Buffer.from(load, 'base64')).buffer);
const n = grid.lines.length;
const mean = grid.lines.map((_, i) => Array.from({ length: frames }, (_, f) => (Math.abs(bytes[f * n + i]) * step) / 100).reduce((a, b) => a + b, 0) / frames);

const km = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * 111.32 * Math.cos(((a[1] + b[1]) * Math.PI) / 360), (a[1] - b[1]) * 110.57);
const place = new Map(grid.stations.map((s) => [s.id, [s.lon, s.lat] as LngLat]));
/** Where one can go from a station: along a line, or within a site from one voltage to the other (no line). */
const ways = new Map<string, { to: string; km: number; line: number }[]>(grid.stations.map((s) => [s.id, []]));
grid.lines.forEach((l, line) => {
  if (l.hvdc) return;
  ways.get(l.from)!.push({ to: l.to, km: l.km + 0.5, line });
  ways.get(l.to)!.push({ to: l.from, km: l.km + 0.5, line });
});
for (const a of grid.stations) for (const b of grid.stations) if (a !== b && a.kv !== b.kv && km([a.lon, a.lat], [b.lon, b.lat]) < 1) ways.get(a.id)!.push({ to: b.id, km: 3, line: -1 });

/** The substations that stand for a place: those about as near as the nearest. */
function near(at: LngLat): string[] {
  const all = grid!.stations.filter((s) => !s.junction && ways.get(s.id)!.length).map((s) => ({ id: s.id, far: km(at, place.get(s.id)!) })).sort((a, b) => a.far - b.far);
  return all.filter((x) => x.far < Math.max(6, all[0].far + 1.5)).map((x) => x.id);
}

/** The lines of the shortest way between two places. */
function route(a: LngLat, b: LngLat): number[] {
  const goal = new Set(near(b));
  const far = new Map(near(a).map((id) => [id, 0]));
  const back = new Map<string, { from: string; line: number }>();
  const done = new Set<string>();
  for (;;) {
    const open = [...far].filter(([id]) => !done.has(id));
    if (!open.length) return [];
    const [id, so] = open.reduce((x, y) => (y[1] < x[1] ? y : x));
    if (goal.has(id)) {
      const out: number[] = [];
      for (let at = back.get(id); at; at = back.get(at.from)) if (at.line >= 0) out.push(at.line);
      return out;
    }
    done.add(id);
    for (const w of ways.get(id)!) {
      if (so + w.km >= (far.get(w.to) ?? Infinity)) continue;
      far.set(w.to, so + w.km);
      back.set(w.to, { from: id, line: w.line });
    }
  }
}

// The whole grid by length, its shortest pieces left out: they say little and are the least sure.
const all = grid.lines.flatMap((l, i) => (l.hvdc || l.km < 3 ? [] : [i]));
const length = all.reduce((a, i) => a + grid.lines[i].km, 0);
const by = (lines: number[]) => lines.reduce((a, i) => a + grid.lines[i].km * mean[i], 0) / lines.reduce((a, i) => a + grid.lines[i].km, 0);
const pct = (v: number) => `${Math.round(v * 100)} %`;
const rows = official.elements.flatMap((e) => {
  const lines = route(e.from, e.to);
  if (!lines.length) return [];
  const full = by(lines);
  return [{ ...e, full, above: all.reduce((a, i) => a + (mean[i] < full ? grid.lines[i].km : 0), 0) / length }];
});
console.log(`${run.from} + ${run.hours} h against: ${official.credit}`);
console.table(Object.fromEntries(rows.map((r) => [r.name, { 'hours overloaded': r.hours, 'mean load in the model': pct(r.full), 'fuller than': `${pct(r.above)} of the grid` }])));
const top = rows.filter((r) => r.above > 0.75).length;
console.log(`Mean load: ${pct(rows.reduce((a, r) => a + r.full, 0) / rows.length)} on the list, ${pct(by(all))} on the whole grid.`);
console.log(`${top} of ${rows.length} are in the fullest quarter of the grid. By chance it would be about ${Math.round(rows.length / 4)}.`);
