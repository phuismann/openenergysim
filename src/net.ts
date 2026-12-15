/** Downloads: a plain client name, a few tries, files written whole or not at all. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROOT } from './engine.ts';

export const CACHE = join(ROOT, 'cache');
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Write through a second file, so a reader never meets half a file. */
export function writeWhole(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const part = `${path}.part`;
  writeFileSync(part, data);
  renameSync(part, path);
}

export const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null);

/** The body, or null where the file does not exist (404). */
export async function download(url: string, tries = 3, waitMs = 2000): Promise<Uint8Array | null> {
  let why = '';
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(waitMs);
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'germany-grid-model' }, signal: AbortSignal.timeout(40_000) });
      if (res.status === 404) return null;
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      why = `HTTP ${res.status}`;
    } catch (e) {
      why = String(e);
    }
  }
  throw new Error(`${url}: ${why}`);
}

/** Run jobs a few at a time. */
export async function pool(jobs: (() => Promise<void>)[], width: number): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < jobs.length) await jobs[next++]();
    })
  );
}
