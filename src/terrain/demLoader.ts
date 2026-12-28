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

/** Tiles ship with the game (public/dem); the public AWS bucket is the backup. Each is tried twice. */
const SOURCES = [`${import.meta.env.BASE_URL}dem`, REMOTE, `${import.meta.env.BASE_URL}dem`, REMOTE];
/** Give up on a request only when nothing at all has arrived for this long: slow is not the same as broken. */
const STALL_MS = 15000;

/** Time of the last byte received by any tile. Waiting tiles are fine as long as others make progress. */
let lastByte = 0;

async function download(url: string): Promise<Blob> {
  const controller = new AbortController();
  const watchdog = setInterval(() => {
    if (performance.now() - lastByte > STALL_MS) controller.abort();
  }, 1000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} (${url})`);
    const reader = res.body.getReader();
    const chunks: BlobPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      lastByte = performance.now();
      if (done) break;
      chunks.push(value);
    }
    return new Blob(chunks, { type: 'image/png' });
  } finally {
    clearInterval(watchdog);
  }
}

async function fetchTile(path: string): Promise<ImageBitmap> {
  let lastError: unknown;
  for (const [attempt, base] of SOURCES.entries()) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    // A retry gets the full time again, whatever happened before it.
    lastByte = performance.now();
    try {
      // Colour management would corrupt the packed heights.
      return await createImageBitmap(await download(`${base}/${path}`), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

export async function loadDemMosaic(block: TileBlock, onTile: () => void): Promise<DemMosaic> {
  const cols = block.xMax - block.xMin + 1;
  const rows = block.yMax - block.yMin + 1;
  const width = cols * TILE_SIZE;
  const height = rows * TILE_SIZE;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D Canvas 컨텍스트 생성 실패');

  const jobs: Promise<void>[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const path = `${block.z}/${block.xMin + col}/${block.yMin + row}.png`;
      jobs.push(
        fetchTile(path).then((img) => {
          ctx.drawImage(img, col * TILE_SIZE, row * TILE_SIZE);
          img.close();
          onTile();
        }),
      );
    }
  }
  await Promise.all(jobs);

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
