import { PEAKS, WIND_ANGLE } from '../config';
import wasmUrl from './cpp/bake.wasm?url&inline';
import type { DemMosaic } from './demLoader';
import { latLonToWorld, worldXToTile, worldZToTile } from './geo';
import type { BakedGrid } from './heightBake';

interface Exports {
  memory: WebAssembly.Memory;
  _initialize?(): void;
  alloc(bytes: number): number;
  bake(
    elev: number, width: number, height: number, px: number, py: number, size: number, span: number, strength: number,
    wind: number, peaks: number, peakCount: number, heights: number, gradient: number, masks: number,
  ): void;
}

/** Grid size of the rehearsal; smaller than any real grid. */
const WARM_UP = 128;

/** `bakeGrid` in C++ (cpp/bake.cpp). Same result, less time. Rejects where WebAssembly cannot run. */
export async function bakeGridWasm(dem: DemMosaic, size: number, span: number, strength: number): Promise<BakedGrid> {
  // The module is part of the worker's code, so there is no extra file to fetch.
  const bytes = Uint8Array.from(atob(wasmUrl.slice(wasmUrl.indexOf(',') + 1)), (c) => c.charCodeAt(0));
  const { instance } = await WebAssembly.instantiate(bytes, { env: { emscripten_notify_memory_growth: () => {} } });
  const wasm = instance.exports as unknown as Exports;
  wasm._initialize?.();

  const { width, height, block, elev } = dem;
  const at = Float64Array.from({ length: size }, (_, i) => ((i + 0.5) / size - 0.5) * span);
  const px = at.map((w) => (worldXToTile(w, block.z) - block.xMin) * 256 - 0.5);
  const py = at.map((w) => (worldZToTile(w, block.z) - block.yMin) * 256 - 0.5);
  const peaks = Float64Array.from(PEAKS.flatMap((p) => {
    const { x, z } = latLonToWorld(p.lat, p.lon);
    return [x, z, p.alt];
  }));

  const alloc = (n: number): number => {
    const p = wasm.alloc(n);
    if (!p) throw new Error('WebAssembly memory');
    return p;
  };
  const put = (data: Float32Array | Float64Array): number => {
    const p = alloc(data.byteLength);
    new Uint8Array(wasm.memory.buffer).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), p);
    return p;
  };
  const texels = size * size;
  const [pElev, pPx, pPy, pPeaks] = [elev, px, py, peaks].map(put);
  const [pHeights, pGradient, pMasks] = [texels * 4, texels * 8, texels * 4].map(alloc);
  const bake = (n: number): void =>
    wasm.bake(pElev, width, height, pPx, pPy, n, span, strength, WIND_ANGLE, pPeaks, PEAKS.length, pHeights, pGradient, pMasks);
  // Browsers start with quickly compiled, slow code and only swap in the optimised one at the next call. A tiny
  // bake of a few hundredths of a second gets the full one there, which saves about a quarter of its time.
  bake(WARM_UP);
  bake(size);
  const { buffer } = wasm.memory; // only now: it is replaced whenever the memory grows
  return {
    size,
    span,
    heights: new Float32Array(buffer, pHeights, texels).slice(),
    gradient: new Uint16Array(buffer, pGradient, texels * 4).slice(),
    masks: new Uint8Array(buffer, pMasks, texels * 4).slice(),
  };
}
