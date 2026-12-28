import type { TileBlock } from '../config';

const TILE_SIZE = 256;
const REMOTE = 'https://elevation-tiles-prod.s3.amazonaws.com/terrarium';

export interface DemMosaic {
  block: TileBlock;
  width: number;
  height: number;
  /** Elevation in metres, row-major, north row first. */
  elev: Float32Array;
}

async function fetchTile(path: string, signal: AbortSignal): Promise<ImageBitmap> {
  // Tiles ship with the game (public/dem); the public AWS bucket is only a backup.
  let lastError: unknown;
  for (const base of [`${import.meta.env.BASE_URL}dem`, REMOTE]) {
    try {
      const res = await fetch(`${base}/${path}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status} (${path})`);
      // Colour management would corrupt the packed heights.
      return await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export async function loadDemMosaic(block: TileBlock, onTile: () => void, timeoutMs = 12000): Promise<DemMosaic> {
  const cols = block.xMax - block.xMin + 1;
  const rows = block.yMax - block.yMin + 1;
  const width = cols * TILE_SIZE;
  const height = rows * TILE_SIZE;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D Canvas 컨텍스트 생성 실패');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const jobs: Promise<void>[] = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const path = `${block.z}/${block.xMin + col}/${block.yMin + row}.png`;
        jobs.push(
          fetchTile(path, controller.signal).then((img) => {
            ctx.drawImage(img, col * TILE_SIZE, row * TILE_SIZE);
            img.close();
            onTile();
          }),
        );
      }
    }
    await Promise.all(jobs);
  } finally {
    clearTimeout(timeout);
  }

  const rgba = ctx.getImageData(0, 0, width, height).data;
  const elev = new Float32Array(width * height);
  for (let i = 0, p = 0; i < elev.length; i++, p += 4) {
    elev[i] = rgba[p] * 256 + rgba[p + 1] + rgba[p + 2] / 256 - 32768;
  }
  // Release the backing store promptly (matters on iOS Safari).
  canvas.width = 1;
  canvas.height = 1;
  return { block, width, height, elev };
}
