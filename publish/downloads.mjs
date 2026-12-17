/**
 * Copy the newest results to this project's release "results", where anyone can download them. GitHub is asked
 * to start it every hour (.github/workflows/downloads.yml) but leaves many out, so the files can be some hours older than
 * the map, which reads the same.
 *
 * All files or none, but the versions may be missing: a grid file that does not belong to the run is not copied. While the source does not answer, the
 * last copy stays; only a copy older than a day makes the job fail, so that one bad hour sends no mail to anybody.
 */
import { createHash } from 'node:crypto';

const SOURCE = process.env.SOURCE ?? 'https://www.powerstate-game.com/live/data';
const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
const REPO = process.env.GITHUB_REPOSITORY;
const TOKEN = process.env.GITHUB_TOKEN;
const TAG = 'results';
const FILES = ['run', 'grid', 'days', 'units', 'municipalities', 'outlines', 'energydatamodel'];
const MAYBE = ['versions'];
const OLD_AFTER = 24 * 3600_000;
const ABOUT = `The newest results of the simulation, copied a few times a day. \`contract/README.md\` describes each file.

Simulated values are not measurements: a file says which is which, and names its sources under \`credits\`.
The terms are in \`data/LICENSE.md\`. The grid and the Energy Data Model file are under ODbL 1.0, because they come from
OpenStreetMap (© OpenStreetMap contributors).`;

if (!REPO || !TOKEN) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are missing: GitHub sets them for the job');

async function github(method, url, body, type = 'application/json') {
  const res = await fetch(url.startsWith('http') ? url : `${API}/repos/${REPO}${url}`, {
    method,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${TOKEN}`, 'x-github-api-version': '2022-11-28', ...(body ? { 'content-type': type } : {}) },
    body: body && (type === 'application/json' && !Buffer.isBuffer(body) ? JSON.stringify(body) : body),
    signal: AbortSignal.timeout(120_000),
  });
  if (res.status === 404 && method === 'GET') return null;
  if (!res.ok) throw new Error(`${method} ${new URL(res.url).pathname}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return res.status === 204 ? null : res.json();
}

/** The files as they came, or what is wrong with them. */
async function newest() {
  const got = new Map();
  for (const f of [...FILES, ...MAYBE]) {
    try {
      const res = await fetch(`${SOURCE}/${f}.json`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok && MAYBE.includes(f)) continue;
      if (!res.ok) return `${f}.json: HTTP ${res.status}`;
      const bytes = Buffer.from(await res.arrayBuffer());
      const json = JSON.parse(bytes.toString('utf8'));
      if (f === 'energydatamodel' ? !json.members?.length : json.kind !== f) return `${f}.json is not what it should be`;
      got.set(f, { bytes, json });
    } catch (e) {
      return `${f}.json: ${e.message}`;
    }
  }
  const [run, grid] = [got.get('run').json, got.get('grid').json];
  if (run.gridVersion !== grid.version) return `the run is of grid ${run.gridVersion}, the grid file is ${grid.version}`;
  return got;
}

const files = await newest();
let release = await github('GET', `/releases/tags/${TAG}`);
if (typeof files === 'string') {
  const last = release?.assets.find((a) => a.name === 'run.json');
  const old = last && Date.now() - Date.parse(last.updated_at) > OLD_AFTER;
  console.log(`::${old ? 'error' : 'notice'}::Nothing copied. ${files}`);
  process.exit(old ? 1 : 0);
}

release ??= await github('POST', '/releases', { tag_name: TAG, name: 'Newest results', body: ABOUT });
if (release.body?.replaceAll('\r\n', '\n') !== ABOUT) await github('PATCH', `/releases/${release.id}`, { body: ABOUT });
const upload = release.upload_url.replace(/\{.*$/, '');
const sent = [];
for (const [f, { bytes }] of files) {
  const name = `${f}.json`;
  const old = release.assets?.find((a) => a.name === name);
  if (old?.digest === `sha256:${createHash('sha256').update(bytes).digest('hex')}`) continue;
  // Sent under another name first, so that the file is missing for a moment only.
  const left = release.assets?.find((a) => a.name === `new-${name}`);
  if (left) await github('DELETE', `/releases/assets/${left.id}`);
  const fresh = await github('POST', `${upload}?name=new-${name}`, bytes);
  if (old) await github('DELETE', `/releases/assets/${old.id}`);
  await github('PATCH', `/releases/assets/${fresh.id}`, { name });
  sent.push(name);
}
console.log(`run of ${files.get('run').json.generatedAt}: ${sent.length ? `copied ${sent.join(', ')}` : 'nothing is new'}`);
