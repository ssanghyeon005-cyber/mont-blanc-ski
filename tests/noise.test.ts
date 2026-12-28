import { describe, expect, it } from 'vitest';
import { fromHalf, toHalf } from '../src/core/half';
import { tileCells, tilePerlin } from '../src/core/noise';
import { bakeDetailTile, type DetailName } from '../src/terrain/detailBake';

describe('half floats', () => {
  it('round-trips gradients within half precision', () => {
    for (const v of [0, 1, -1, 0.1, -2.75, 3.3333, 1e-4, -1e-6, 60000]) {
      expect(Math.abs(fromHalf(toHalf(v)) - v)).toBeLessThanOrEqual(Math.max(6e-8, Math.abs(v) / 1000));
    }
  });
});

describe('tiling patterns', () => {
  it('repeat exactly after one period', () => {
    for (let i = 0; i < 200; i++) {
      const x = i * 0.137;
      const z = i * 0.311;
      expect(tilePerlin(x + 7, z - 7, 7, 7, 3)).toBeCloseTo(tilePerlin(x, z, 7, 7, 3), 9);
      const a = { ...tileCells(x, z, 9, 5) };
      const b = tileCells(x + 9, z + 18, 9, 5);
      expect([b.d1, b.d2, b.id1]).toEqual([expect.closeTo(a.d1, 9), expect.closeTo(a.d2, 9), a.id1]);
    }
  });

  it.each<DetailName>(['soft', 'sastrugi', 'grain', 'rock'])('%s tile has no seam', (name) => {
    const size = 256;
    const { heights } = bakeDetailTile(name, size);
    const rms = (col: number): number => {
      let sum = 0;
      for (let y = 0; y < size; y++) sum += (heights[y * size + ((col + 1) % size)] - heights[y * size + col]) ** 2;
      return Math.sqrt(sum / size);
    };
    const typical = Array.from({ length: size - 1 }, (_, c) => rms(c));
    expect(rms(size - 1)).toBeLessThanOrEqual(typical.reduce((m, v) => Math.max(m, v), 0));
  });
});
