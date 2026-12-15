/**
 * The municipalities as a page reads them: a table of all of them, and their outlines in a file of
 * their own, which only a map close up needs. Both come from data/places (src/municipalities.py).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './net.ts';
import type { Municipality, MunicipalitiesFile, OutlinesFile } from './types.ts';

interface Table {
  credit: string[];
  columns: string[];
  step: number;
  rows: Municipality[];
}

export function placesFiles(root: string, generatedAt: string): [MunicipalitiesFile, OutlinesFile] | null {
  const dir = join(root, 'data', 'places');
  const table = readJson<Table>(join(dir, 'municipalities.json'));
  const shapes = join(dir, 'outlines.bin');
  if (!table || !existsSync(shapes)) return null;
  return [
    { contract: 1, kind: 'municipalities', generatedAt, credits: table.credit, columns: table.columns, rows: table.rows },
    { contract: 1, kind: 'outlines', generatedAt, credits: table.credit, step: table.step, count: table.rows.length, data: readFileSync(shapes).toString('base64') },
  ];
}

/** The outlines' rings in degrees, lon and lat in turn, one list of rings for each municipality. */
export function* readOutlines(f: OutlinesFile): Generator<number[][]> {
  const bytes = Buffer.from(f.data, 'base64');
  let at = 0;
  const next = () => {
    let v = 0;
    let by = 1;
    for (;;) {
      const b = bytes[at++];
      v += (b & 127) * by;
      if (b < 128) break;
      by *= 128;
    }
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  for (let i = 0; i < f.count; i++)
    yield Array.from({ length: next() }, () => {
      const n = next();
      const ring: number[] = [];
      let [x, y] = [0, 0];
      for (let k = 0; k < n; k++) ring.push((x += next()) * f.step, (y += next()) * f.step);
      return ring;
    });
}
