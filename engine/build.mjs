/**
 * Build Powerstate's national engine into one file this project can run: engine/dist/engine.mjs.
 *
 *   npm run engine -- --src=<a Powerstate checkout that has src/largescale>
 *
 * The path is kept in engine/local.json, so the next build needs no argument. The engine is
 * private: engine/dist is git-ignored, and nothing else in this project comes from the game.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const local = join(here, 'local.json');
const given = process.argv.find((a) => a.startsWith('--src='))?.slice(6) ?? process.env.POWERSTATE_SRC;
const src = given ? resolve(given) : existsSync(local) ? JSON.parse(readFileSync(local, 'utf8')).src : '';
if (!src || !existsSync(join(src, 'src/largescale/gridrules.ts'))) {
  console.error('No engine source. Run: npm run engine -- --src=<a Powerstate checkout that has src/largescale/gridrules.ts>');
  process.exit(1);
}
writeFileSync(local, JSON.stringify({ src }, null, 2));
const dist = join(here, 'dist');
mkdirSync(dist, { recursive: true });

await build({
  stdin: {
    contents: `
      export { Era5Field, setEra5, UTC_LAG_MIN } from './src/largescale/era5.ts';
      export { DayAheadPrices, campaignHoursOf, setDayAheadPrices } from './src/largescale/prices.ts';
      export { campaignOf, campaignToJson, foundCampaign } from './src/largescale/campaign.ts';
      export { GERMANY } from './src/largescale/germany.ts';
      export { ECONOMY_2025, NATIONAL_SCALE } from './src/largescale/start.ts';
      export { MODELS_2025 } from './src/largescale/models2025.gen.ts';
      export { GRID_DATA } from './src/largescale/grid.gen.ts';
      export { NationalGrid } from './src/largescale/grid.ts';
      export { GRID_RULES } from './src/largescale/gridrules.ts';
      export { vreOf } from './src/largescale/reduced.ts';
      export { projectLcc, unprojectLcc } from './src/largescale/geo.ts';
    `,
    resolveDir: src,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  define: { 'import.meta.env': '{}' },
  outfile: join(dist, 'engine.mjs'),
  logLevel: 'warning',
});
for (const f of ['era5-2025.bin', 'prices-2025.bin']) copyFileSync(join(src, 'public/largescale', f), join(dist, f));
const git = (...a) => execFileSync('git', ['-C', src, ...a], { encoding: 'utf8' }).trim();
const version = git('rev-parse', '--short=8', 'HEAD') + (git('status', '--porcelain', '--untracked-files=no', '--', 'src') ? '+changes' : '');
writeFileSync(join(dist, 'version.json'), JSON.stringify({ version, builtAt: new Date().toISOString() }));
console.log(`engine ${version} built from ${src}`);
