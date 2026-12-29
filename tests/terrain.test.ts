import { beforeAll, describe, expect, it } from 'vitest';
import { INNER_TILES } from '../src/config';
import type { DemMosaic } from '../src/terrain/demLoader';
import { bakeGrid } from '../src/terrain/heightBake';
import type { TerrainField } from '../src/terrain/terrainField';
import { rockRelief } from '../src/terrain/detailLayers';
import { smallField } from './helpers';

let field: TerrainField;
beforeAll(() => {
  field = smallField();
}, 30000);

describe('terrain surface', () => {
  it('has no steps: the slope changes gradually along any line', () => {
    const e = 0.5;
    const slope = (x: number, z: number) => (field.macroHeight(x + e, z) - field.macroHeight(x - e, z)) / (2 * e);
    let worst = 0;
    for (let x = -600; x < 600; x += 1) worst = Math.max(worst, Math.abs(slope(x + 1, 37) - slope(x, 37)));
    expect(worst).toBeLessThan(0.15);
  });

  it('smooths whole-metre DEM quantisation instead of turning it into terraces', () => {
    // A gentle ramp stored in whole metres is a staircase: 1 m risers every few pixels.
    const width = 768;
    const elev = new Float32Array(width * width);
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) elev[y * width + x] = Math.round(3000 + x * 0.3 + y * 0.12);
    const dem: DemMosaic = { block: INNER_TILES, width, height: width, elev };
    const { heights, size, span } = bakeGrid(dem, 2048, 9400, 0);
    const cell = span / size;
    /** Largest change of slope from one cell to the next. */
    const kink = (h: (i: number) => number): number => {
      let worst = 0;
      for (let i = 800; i < 1248; i++) worst = Math.max(worst, Math.abs(h(i + 1) - 2 * h(i) + h(i - 1)) / cell);
      return worst;
    };
    // What plain bilinear sampling of the same tiles would give (as in the original game).
    const demPerCell = 0.4;
    const bilinear = (i: number): number => {
      const x = i * demPerCell;
      const x0 = Math.floor(x);
      return elev[384 * width + x0] * (1 - (x - x0)) + elev[384 * width + x0 + 1] * (x - x0);
    };
    const smooth = kink((i) => heights[1024 * size + i]);
    expect(smooth).toBeLessThan(kink(bilinear) * 0.6);
  }, 20_000); // bakes a full-size map

  it('never displaces steep walls from above', () => {
    expect(rockRelief(0.3)).toBe(1);
    expect(rockRelief(2.5)).toBe(0);
  });

  it('reports unit normals that face up', () => {
    for (let i = 0; i < 50; i++) {
      const t = field.sample(i * 31 - 700, i * -17 + 300);
      expect(Math.hypot(t.nx, t.ny, t.nz)).toBeCloseTo(1, 9);
      expect(t.ny).toBeGreaterThan(0);
    }
  });
});
