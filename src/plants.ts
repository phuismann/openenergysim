/**
 * How the country's plants and stores run, where the engine knows it too roughly. Both are set in each country as it is
 * opened (`Bench`): the engine has no place for them in its data.
 */
import type { Engine } from './engine.ts';

/**
 * The plants of one kind are not all alike: the newest lignite, hard coal and gas plants burn about this share less for
 * a MWh than the mean, the oldest about as much more. With one mean for all, every one of them started in the same hour.
 */
const SPREAD = 0.2;
export const PARTS = [-1, -0.5, 0, 0.5, 1];
/** Where the price from which a kind of plant runs is read from the week (`paysFrom`), its cheapest and dearest are this share off it. */
export const WIDE = 0.35;
const ALIKE = new Set(['lignite', 'coal', 'gas']);

/** `pays`: EUR/MWh from which a kind ran lately, by kind; the others cost what their fuel does. */
export function spreadPlants(co: Engine, pays: Record<string, number | null> = {}): void {
  for (const { engine } of co.regions) {
    engine.units.firm = engine.units.firm.flatMap((f: Engine) => {
      if (f.fixedCost !== null || !ALIKE.has(engine.spec.firm[f.id][3])) return [f];
      const from = pays[engine.spec.firm[f.id][3]] ?? null;
      return PARTS.map((x) => ({ ...f, ...(from === null ? { def: { ...f.def, eff: f.def.eff / (1 + x * SPREAD) } } : { fixedCost: from * (1 + x * WIDE) }), avail: f.avail / PARTS.length, mustRun: (f.mustRun ?? 0) / PARTS.length }));
    });
  }
}

/** The neighbours whose prices go with Germany's: their mean says which hours of a day are cheap. */
const LIKE = ['NL', 'BE', 'FR', 'AT', 'CZ', 'PL', 'DK1'];
/** Hours before and after an hour that make its day. */
const AROUND = 12;
/** Stores fill in the cheapest of them and run in the dearest, these shares of the hours. */
const CHEAP = 0.3;
const DEAR = 0.7;
/** What comes back of what a store takes: under this gap between the two prices it does not pay. */
const BACK = 0.76;

/** The prices under which stores fill and over which they run, for the day around an hour. */
export function dayPrices(price: (hour: number) => number, hour: number): { cheap: number; dear: number } {
  const day = Array.from({ length: 2 * AROUND }, (_, i) => price(hour - AROUND + i)).sort((a, b) => a - b);
  const at = (share: number) => day[Math.round(share * (day.length - 1))];
  const cheap = at(CHEAP);
  return { cheap, dear: Math.max(at(DEAR), cheap / BACK) };
}

/**
 * Keep the pre-existing biogas price floor independent of the storage optimiser.
 */
export function biogasByDay(co: Engine, zones: { series: (zone: string) => ArrayLike<number> }): void {
  const all = LIKE.map((z) => zones.series(z));
  const mean = (h: number) => all.reduce((a, s) => a + s[Math.max(0, Math.min(s.length - 1, h))], 0) / all.length;
  const step = co.step.bind(co);
  let last = -1;
  co.step = (minutes: number) => {
    const hour = Math.floor(co.clock / 60);
    if (hour !== last) {
      const { dear } = dayPrices(mean, (last = hour));
      for (const { engine } of co.regions) {
        for (const f of engine.units.firm) if (f.floor !== undefined) f.floor = dear;
      }
    }
    return step(minutes);
  };
}
