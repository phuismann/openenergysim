/** Serve out/ to a page on this computer: http://localhost:4180/run.json and the others. `npm run serve` */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'out');
const FILES = new Set(['/run.json', '/grid.json', '/days.json', '/units.json', '/energydatamodel.json', '/municipalities.json', '/outlines.json']);
const port = Number(process.env.PORT) || 4180;

createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://localhost').pathname;
  res.setHeader('access-control-allow-origin', '*');
  const body = FILES.has(path) ? await readFile(join(OUT, path)).catch(() => null) : null;
  if (!body) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/run.json`));
