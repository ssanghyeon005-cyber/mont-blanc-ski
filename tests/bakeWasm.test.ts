import { describe, expect, it } from 'vitest';
import { INNER_SPAN, INNER_TILES } from '../src/config';
import type { DemMosaic } from '../src/terrain/demLoader';
import { bakeGrid, proceduralHeight } from '../src/terrain/heightBake';
import { bakeGridWasm } from '../src/terrain/wasmBake';

/** A rough mountain with radar spikes, so every step of the bake has something to do. */
function mosaic(): DemMosaic {
  const width = 768;
  const elev = new Float32Array(width * width);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      elev[y * width + x] = Math.round(proceduralHeight((x - 384) * 8, (y - 384) * 8)) + ((x * 31 + y * 17) % 997 === 0 ? 90 : 0);
    }
  }
  return { block: INNER_TILES, width, height: width, elev };
}

/** Largest difference between two grids. */
const apart = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  expect(a.length).toBe(b.length);
  let worst = 0;
  for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  return worst;
};

describe('C++ terrain bake', () => {
  it.each([1, 0])('gives the same ground as the TypeScript one (strength %d)', async (strength) => {
    const dem = mosaic();
    const ts = bakeGrid(dem, 512, INNER_SPAN, strength);
    const cpp = await bakeGridWasm(dem, 512, INNER_SPAN, strength);
    expect(Math.max(...ts.heights.subarray(0, 512))).toBeGreaterThan(5000);
    // Sines and roots may differ in the last digit between engines, no more.
    expect(apart(ts.heights, cpp.heights)).toBeLessThan(0.002);
    expect(apart(ts.gradient, cpp.gradient)).toBeLessThanOrEqual(2);
    expect(apart(ts.masks, cpp.masks)).toBeLessThanOrEqual(1);
  }, 20_000);
});
