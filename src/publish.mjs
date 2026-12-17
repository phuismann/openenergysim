/**
 * Run the model once and put its files in the public store, those that changed since the last time. Started every quarter of an hour
 * (publish/task.ps1); `npm run publish` does it by hand. `-- --no-run` only uploads what is in out/.
 *
 * A run that fails or looks wrong is not uploaded: the page keeps the last good one, and says so
 * itself once that is ninety minutes old. The upload uses the Supabase CLI's own sign-in, so no key
 * is kept here. publish/local.json says where the CLI is: {"cli": "<path to the supabase package's binary script>"}.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(ROOT, 'cache', 'publish.log');
mkdirSync(dirname(LOG), { recursive: true });
if (existsSync(LOG) && statSync(LOG).size > 500_000) writeFileSync(LOG, readFileSync(LOG, 'utf8').slice(-100_000));
const say = (text) => {
  const line = `${new Date().toISOString()} ${text}`;
  console.log(line);
  appendFileSync(LOG, line + '\n');
};
const fail = (text) => {
  say(`FAILED ${text}`);
  process.exit(1);
};
const start = (args, minutes) => {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: minutes * 60_000, windowsHide: true });
  return { ok: r.status === 0, text: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim() };
};
const read = (name) => JSON.parse(readFileSync(join(ROOT, 'out', name), 'utf8'));

const began = Date.now();
if (!process.argv.includes('--no-run')) {
  const r = start(['--experimental-strip-types', '--no-warnings', 'src/run.ts'], 12);
  if (!r.ok) fail(`the run: ${r.text.slice(-1500)}`);
  if (Date.parse(read('run.json').generatedAt) < began) fail('the run wrote no new file');
}

const run = read('run.json');
const grid = read('grid.json');
const wrong = [];
if (run.gridVersion !== grid.version) wrong.push('the two files are of different datasets');
if (run.hours < 24) wrong.push(`only ${run.hours} hours`);
for (const [k, s] of Object.entries(run.series)) if (s.model.length !== run.hours || s.model.some((v) => !Number.isFinite(v))) wrong.push(`${k} has gaps`);
const full = new Int8Array(new Uint8Array(Buffer.from(run.lines.load, 'base64')).buffer);
if (full.length !== run.lines.frames * grid.lines.length) wrong.push('the line loads are not of this grid');
const over = full.filter((v) => Math.abs(v) * run.lines.step > 100).length / full.length;
if (!full.some((v) => v) || over > 0.02) wrong.push(`${Math.round(over * 100)} % of the line loads are over the rating`);
const load = run.series.load.model;
if (Math.min(...load) < 25_000 || Math.max(...load) > 100_000) wrong.push(`a load of ${Math.min(...load)} to ${Math.max(...load)} MW`);
const states = run.states.reduce((a, s) => a + s.load[0], 0);
if (Math.abs(states - load[0]) > 0.1 * load[0]) wrong.push(`the states need ${Math.round(states)} MW, the country ${load[0]}`);
const { relief } = run;
const held = relief.held.map((list) => list.filter((_, i) => i % 3 === 1).reduce((a, mw) => a + mw, 0));
if (held.length !== run.hours || relief.plans.length !== Math.ceil(run.hours / relief.everyHours)) wrong.push('what is held back has gaps');
// More than half of the wind and sun of an hour was never held back.
if (held.some((mw, h) => !(mw <= 1000 + run.series.wind.model[h] + run.series.solar.model[h]))) wrong.push(`${Math.max(...held)} MW are held back`);
const versions = existsSync(join(ROOT, 'out', 'versions.json')) ? read('versions.json') : null;
// Only those of this run are named in it. They may overload lines: that can be what they show.
if (run.versions) {
  if (versions?.from !== run.from || versions.gridVersion !== run.gridVersion) wrong.push('the versions are of another run');
  // A file from before 17 December 2026 has no `today`, and stays for up to an hour.
  if (versions?.today && (Buffer.from(versions.today.lines.load, 'base64').length !== versions.today.lines.frames * grid.lines.length || versions.today.relief.held.length !== run.hours)) wrong.push('today beside the versions has gaps');
  for (const v of versions?.versions ?? []) {
    if (Object.values(v.series).some((s) => s.model.length !== run.hours || s.model.some((x) => !Number.isFinite(x)))) wrong.push(`version ${v.id} has gaps`);
    if (Buffer.from(v.lines.load, 'base64').length !== v.lines.frames * (grid.lines.length + v.added.length)) wrong.push(`the line loads of version ${v.id} are not of its grid`);
  }
}
const days = existsSync(join(ROOT, 'out', 'days.json')) ? read('days.json').days : [];
for (const d of days) if (Object.values(d.series).some((s) => s.model.length !== d.hours || s.measured.length !== d.hours) || d.held.length !== d.hours) wrong.push(`${d.date} is not whole`);
if (wrong.length) fail(`not uploaded: ${wrong.join('; ')}`);

const local = join(ROOT, 'publish', 'local.json');
if (!existsSync(local)) fail('publish/local.json is missing');
const { cli } = JSON.parse(readFileSync(local, 'utf8'));

// The upload takes a folder whole: only what is new goes into it.
const FILES = ['run.json', 'grid.json', 'versions.json', 'days.json', 'units.json', 'energydatamodel.json', 'municipalities.json', 'outlines.json'].filter((f) => existsSync(join(ROOT, 'out', f)));
const RECORD = join(ROOT, 'cache', 'uploaded.json');
const before = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, 'utf8')) : {};
const now = Object.fromEntries(FILES.map((f) => [f, createHash('sha256').update(readFileSync(join(ROOT, 'out', f))).digest('hex')]));
const fresh = FILES.filter((f) => now[f] !== before[f]);
const folder = join(ROOT, 'cache', 'upload');
rmSync(folder, { recursive: true, force: true });
mkdirSync(folder, { recursive: true });
for (const f of fresh) copyFileSync(join(ROOT, 'out', f), join(folder, f));

const up = start([cli, 'seed', 'buckets', '--linked', '--workdir', join(ROOT, 'publish'), '--yes'], 3);
if (!up.ok || fresh.some((f) => !up.text.includes(`grid-model/${f}`))) fail(`the upload: ${up.text.slice(-800)}`);
writeFileSync(RECORD, JSON.stringify(now));
say(`ok: run of ${run.generatedAt}, measured until ${run.measuredUntil}, sent ${fresh.join(' ')}, ${Math.round((Date.now() - began) / 1000)} s`);
