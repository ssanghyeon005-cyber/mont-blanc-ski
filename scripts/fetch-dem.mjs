// Downloads the elevation tiles the game ships with into public/dem.  Usage: npm run fetch-dem
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dem');
const BASE = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
// Keep in sync with INNER_TILES / OUTER_TILES / FAR_TILES in src/config.ts.
const BLOCKS = [
  { z: 13, xMin: 6072, xMax: 6074, yMin: 3431, yMax: 3433 },
  { z: 11, xMin: 1517, xMax: 1519, yMin: 857, yMax: 859 },
  { z: 9, xMin: 378, xMax: 381, yMin: 213, yMax: 215 },
];

const paths = BLOCKS.flatMap(({ z, xMin, xMax, yMin, yMax }) => {
  const out = [];
  for (let x = xMin; x <= xMax; x++) for (let y = yMin; y <= yMax; y++) out.push(`${z}/${x}/${y}.png`);
  return out;
});

await Promise.all(
  paths.map(async (path) => {
    const res = await fetch(`${BASE}/${path}`);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const file = join(OUT, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    console.log(path);
  }),
);
