/**
 * Take a changed file in the Energy Data Model back in: one correction for each element that says
 * something else than the dataset. Nothing is written when one of them is not valid.
 *
 *   npm run import -- changed.json --reason="..." --source="https://..." [--by="..."] [--dry]
 *
 * An element may carry its own `reason`, `source` and `by` in `extra` instead.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { correct, problemsOf, readBase, readCorrections } from './dataset.ts';
import { fromEdm, type EdmElement } from './edm.ts';
import { ROOT } from './engine.ts';

const opt = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) throw new Error('usage: npm run import -- <file.json> --reason="..." --source="https://..."');

const root = JSON.parse(readFileSync(resolve(file), 'utf8')) as EdmElement;
const base = readBase();
const { corrections, added } = fromEdm(root, correct(base, readCorrections()), { reason: opt('reason'), source: opt('source'), by: opt('by'), date: new Date().toISOString().slice(0, 10) });
if (added) console.log(`${added} elements are new to the dataset. New ones cannot be brought in yet: they are left out.`);
if (!corrections.length) console.log('Nothing is different.');
const wrong = corrections.flatMap((c) => problemsOf(c, base).map((p) => `${c.target}: ${p}`));
if (wrong.length) {
  console.error(wrong.join('\n'));
  process.exit(1);
}
for (const { id, ...c } of corrections) {
  console.log(`${c.target}: ${JSON.stringify(c.set)}`);
  if (!process.argv.includes('--dry')) writeFileSync(join(ROOT, 'data', 'corrections', `${id}.json`), JSON.stringify(c, null, 2) + '\n');
}
if (corrections.length) console.log(process.argv.includes('--dry') ? 'Nothing was written.' : `${corrections.length} corrections are in data/corrections. Try one with: npm run check -- data/corrections/${corrections[0].id}.json`);
