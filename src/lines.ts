/** What the published files say of the lines: how full each is in the model, and what its ends are called. */
import type { Dataset, Line, LineLoads } from './types.ts';

/** Hours between two frames: the engine solves its load flow every second hour and holds it in between. */
export const LINES_EVERY = 2;
/** Percent of a line's rating that one unit of a published byte stands for. A byte reaches 158 %. */
const STEP = 1.25;
/**
 * Percent of its rating the engine holds an alternating current line to (`SECURE_SHARE`), by moving
 * generation, so that the grid stands if any one line fails. A direct current link may run full.
 */
export const SECURE = 70;

/** Which lines the grid file holds, by their place in the dataset: all but a substation's transformers. */
export const shownLines = (lines: Line[]): number[] => lines.flatMap((l, i) => (l.transformer ? [] : [i]));

/** The flows as bytes. `frames`: MW for each line of the dataset, positive from its `from` to its `to`. */
export function packLoads(frames: Float64Array[], lines: Line[]): LineLoads {
  const shown = shownLines(lines);
  const bytes = new Int8Array(frames.length * shown.length);
  frames.forEach((mw, f) =>
    shown.forEach((i, k) => {
      const load = (100 * mw[i]) / lines[i].mva / STEP;
      if (!Number.isFinite(load)) throw new Error(`no flow on ${lines[i].id}`);
      bytes[f * shown.length + k] = Math.max(-127, Math.min(127, Math.round(load)));
    })
  );
  return { everyHours: LINES_EVERY, frames: frames.length, step: STEP, secure: SECURE, load: Buffer.from(bytes.buffer).toString('base64') };
}

/** The country of a neighbouring market: DK1 and DK2 are both Denmark. */
const countryOf = (market: string) => market.replace(/\d+$/, '');
/** Junctions are followed this far to find the substation a line leads to. */
const FAR = 12;

/**
 * The names of every line's two ends. Where lines only meet, an end is called after the substation
 * the line leads to; abroad, after its country (`abroad`, a two-letter code, its name left empty).
 */
export function lineEnds(d: Dataset): Map<string, { ends: [string, string]; abroad?: [string, string] }> {
  const at = new Map(d.stations.map((s) => [s.id, s]));
  const meet = new Map<string, Line[]>();
  for (const l of d.lines) for (const s of [l.from, l.to]) meet.set(s, [...(meet.get(s) ?? []), l]);
  const beyond = (start: string, along: Line): { name: string; country: string } => {
    const seen = new Set([start]);
    let front = [start];
    for (let far = 0; far < FAR && front.length; far++) {
      const next: string[] = [];
      for (const id of front) {
        const s = at.get(id)!;
        if (s.abroad) return { name: '', country: countryOf(s.abroad) };
        if (s.name && !s.junction) return { name: s.name, country: '' };
        for (const l of meet.get(id) ?? []) {
          const o = l.from === id ? l.to : l.from;
          if (l === along || seen.has(o)) continue;
          seen.add(o);
          next.push(o);
        }
      }
      front = next;
    }
    return { name: at.get(start)!.name, country: '' };
  };
  return new Map(
    d.lines.map((l) => {
      const [a, b] = [beyond(l.from, l), beyond(l.to, l)];
      return [l.id, { ends: [a.name, b.name], ...(a.country || b.country ? { abroad: [a.country, b.country] } : {}) }];
    })
  );
}
