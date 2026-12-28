// Downloads the elevation tiles the game ships with into public/dem.  Usage: npm run fetch-dem
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'dem');
const BASE = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';
// Keep in sync with INNER_TILES / OUTER_TILES in src/config.ts.
const BLOCKS = [
  { z: 13, xMin: 4252, xMax: 4254, yMin: 2917, yMax: 2919 },
  { z: 11, xMin: 1062, xMax: 1064, yMin: 728, yMax: 730 },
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
