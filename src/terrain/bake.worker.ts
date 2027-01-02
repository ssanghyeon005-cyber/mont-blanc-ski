/// <reference lib="webworker" />
import type { DemMosaic } from './demLoader';
import { bakeDetailTile, type DetailName, type DetailTile } from './detailBake';
import { bakeGrid, type BakedGrid } from './heightBake';
import { bakeGridWasm } from './wasmBake';

export type BakeRequest =
  | { kind: 'grid'; dem: DemMosaic | null; size: number; span: number; strength: number }
  | { kind: 'detail'; name: DetailName; size: number };
export type BakeResponse = BakedGrid | DetailTile;

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** In C++ where that runs, otherwise (and for the procedural mountain) in TypeScript. */
async function grid({ dem, size, span, strength }: Extract<BakeRequest, { kind: 'grid' }>): Promise<BakedGrid> {
  if (dem) {
    try {
      return await bakeGridWasm(dem, size, span, strength);
    } catch (err) {
      console.warn('C++ terrain bake is not available here, using the TypeScript one:', err);
    }
  }
  return bakeGrid(dem, size, span, strength);
}

async function bake(req: BakeRequest): Promise<void> {
  if (req.kind === 'grid') {
    const baked = await grid(req);
    scope.postMessage(baked, [baked.heights.buffer, baked.gradient.buffer, baked.masks.buffer]);
  } else {
    const tile = bakeDetailTile(req.name, req.size);
    scope.postMessage(tile, [tile.heights.buffer, ...tile.mips.map((m) => m.buffer)]);
  }
}

scope.onmessage = (event: MessageEvent<BakeRequest>) => {
  // Thrown outside the promise, a failure reaches the page's worker.onerror instead of hanging the loader.
  bake(event.data).catch((err: unknown) => setTimeout(() => { throw err; }));
};
