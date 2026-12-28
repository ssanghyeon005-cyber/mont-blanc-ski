/// <reference lib="webworker" />
import type { DemMosaic } from './demLoader';
import { bakeDetailTile, type DetailName, type DetailTile } from './detailBake';
import { bakeGrid, type BakedGrid } from './heightBake';

export type BakeRequest =
  | { kind: 'grid'; dem: DemMosaic | null; size: number; span: number; strength: number }
  | { kind: 'detail'; name: DetailName; size: number };
export type BakeResponse = BakedGrid | DetailTile;

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<BakeRequest>) => {
  const req = event.data;
  if (req.kind === 'grid') {
    const grid = bakeGrid(req.dem, req.size, req.span, req.strength);
    scope.postMessage(grid, [grid.heights.buffer, grid.gradient.buffer, grid.masks.buffer]);
  } else {
    const tile = bakeDetailTile(req.name, req.size);
    scope.postMessage(tile, [tile.heights.buffer, ...tile.mips.map((m) => m.buffer)]);
  }
};
