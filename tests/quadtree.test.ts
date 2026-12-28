import { describe, expect, it } from 'vitest';
import { OUTER_SPAN } from '../src/config';
import { MORPH_START, TerrainQuadtree } from '../src/terrain/quadtree';

const flat = { query: () => [0, 0] as const };
const make = (): TerrainQuadtree => new TerrainQuadtree({ maxDepth: 14, nearRatio: 4.5, farRatio: 9 }, flat);
const patches = (t: TerrainQuadtree) =>
  Array.from({ length: t.count }, (_, i) => {
    const [x, z, size, end] = t.instances.subarray(i * 4, i * 4 + 4);
    return { x, z, size, end };
  });

describe('terrain quadtree', () => {
  const views: [number, number][] = [[0, 0], [1234.5, -3210.7], [-4300, 4300]];

  it.each(views)('covers the world exactly once from (%d, %d)', (x, z) => {
    const t = make();
    t.update(x, z, () => true);
    expect(t.count).toBeLessThan(t.capacity);
    const area = patches(t).reduce((a, p) => a + p.size * p.size, 0);
    expect(area / (OUTER_SPAN * OUTER_SPAN)).toBeCloseTo(1, 6);
  });

  it.each(views)('never leaves a crack between levels around (%d, %d)', (x, z) => {
    const t = make();
    t.update(x, z, () => true);
    const all = patches(t);
    // Wherever a patch touches a patch twice its size, its own vertices must have fully morphed,
    // and a patch may never touch one more than twice its size.
    for (const p of all) {
      for (const q of all) {
        if (q.size <= p.size) continue;
        const dx = Math.max(q.x - p.x - p.size, p.x - q.x - q.size);
        const dz = Math.max(q.z - p.z - p.size, p.z - q.z - q.size);
        if (Math.max(dx, dz) > 1e-3 || Math.min(dx, dz) >= 0) continue;
        expect(q.size / p.size).toBe(2);
        const nx = Math.min(Math.max(x, Math.max(p.x, q.x)), Math.min(p.x + p.size, q.x + q.size));
        const nz = Math.min(Math.max(z, Math.max(p.z, q.z)), Math.min(p.z + p.size, q.z + q.size));
        const d = Math.hypot(nx - x, nz - z);
        expect((d / p.end - MORPH_START) / (0.99 - MORPH_START)).toBeGreaterThanOrEqual(0.999);
        expect(d / q.end).toBeLessThanOrEqual(MORPH_START + 1e-3);
      }
    }
  });

  it('puts centimetre-scale cells under the skier', () => {
    const t = make();
    t.update(10, 10, () => true);
    expect(Math.min(...patches(t).map((p) => p.size)) / 16).toBeLessThan(0.08);
  });
});
