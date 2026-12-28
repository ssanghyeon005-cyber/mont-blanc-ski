import { hash2 } from '../core/noise';

/** Lookup tables: the bake evaluates tens of millions of these waves. */
const STEPS = 1024;
const COS = Float32Array.from({ length: STEPS + 1 }, (_, i) => Math.cos((i / STEPS) * Math.PI * 2));
const SIN = Float32Array.from({ length: STEPS + 1 }, (_, i) => Math.sin((i / STEPS) * Math.PI * 2));
const JITTER = 256;
const JX = new Float32Array(JITTER * JITTER);
const JZ = new Float32Array(JITTER * JITTER);
for (let j = 0; j < JITTER; j++) {
  for (let i = 0; i < JITTER; i++) {
    JX[j * JITTER + i] = 0.15 + 0.7 * hash2(i + 701, j);
    JZ[j * JITTER + i] = 0.15 + 0.7 * hash2(i, j + 907);
  }
}

/** Result of the last `gullies` call: height in [-1, 1] and its gradient per wavelength. */
export const gully = { h: 0, dx: 0, dz: 0 };

/**
 * Furrows running straight down the slope (gx, gz), as avalanches and sluffs carve them. Every cell
 * holds a wave aligned with the local fall line; blending neighbours makes the furrows fork and
 * merge instead of running in parallel. Mirrored by gullies() in relief.glsl.
 */
export function gullies(x: number, z: number, gx: number, gz: number): void {
  const len = Math.hypot(gx, gz) || 1;
  const sx = -gz / len;
  const sz = gx / len;
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  let h = 0;
  let d = 0;
  let sum = 1e-6;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const k = ((iz + j) & (JITTER - 1)) * JITTER + ((ix + i) & (JITTER - 1));
      const rx = fx - i - JX[k];
      const rz = fz - j - JZ[k];
      const r2 = rx * rx + rz * rz;
      if (r2 >= 1.44) continue;
      const w = (1 - r2 / 1.44) ** 3;
      let t = rx * sx + rz * sz;
      t = (t - Math.floor(t)) * STEPS;
      h += w * COS[t | 0];
      d -= w * SIN[t | 0];
      sum += w;
    }
  }
  gully.h = h / sum;
  const slope = (d / sum) * Math.PI * 2;
  gully.dx = slope * sx;
  gully.dz = slope * sz;
}
