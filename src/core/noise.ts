import { clamp } from './math';

export function hash2(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** Fractal value noise in [0, 1]. */
export function fbm2D(x: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const rx = x * freq * 0.8 - z * freq * 0.6;
    const rz = x * freq * 0.6 + z * freq * 0.8;
    sum += valueNoise2D(rx, rz) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

/** Ridged multifractal in [0, 1]; crests are sharp, valleys are smooth. */
export function ridgedFbm2D(x: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.52;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const rx = x * freq * 0.8 - z * freq * 0.6 + i * 19.7;
    const rz = x * freq * 0.6 + z * freq * 0.8 - i * 13.3;
    let n = 1 - Math.abs(valueNoise2D(rx, rz) * 2 - 1);
    n = n * n * weight;
    weight = clamp(n * 1.85, 0.25, 1);
    sum += n * amp;
    norm += amp;
    amp *= 0.48;
    freq *= 2.08;
  }
  return sum / norm;
}

const GRADS = 64;
const GX = Float64Array.from({ length: GRADS }, (_, i) => Math.cos((i / GRADS) * Math.PI * 2));
const GZ = Float64Array.from({ length: GRADS }, (_, i) => Math.sin((i / GRADS) * Math.PI * 2));
const mod = (a: number, n: number): number => ((a % n) + n) % n;

/**
 * Perlin gradient noise repeating every (px, pz) lattice cells, so textures baked from it tile
 * without a seam. Output is roughly [-1, 1].
 */
export function tilePerlin(x: number, z: number, px: number, pz: number, seed: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const s = seed * 1013;
  const x0 = mod(ix, px);
  const z0 = mod(iz, pz);
  const x1 = x0 + 1 === px ? 0 : x0 + 1;
  const z1 = z0 + 1 === pz ? 0 : z0 + 1;
  const g00 = (hash2(x0 + s, z0 - s) * GRADS) | 0;
  const g10 = (hash2(x1 + s, z0 - s) * GRADS) | 0;
  const g01 = (hash2(x0 + s, z1 - s) * GRADS) | 0;
  const g11 = (hash2(x1 + s, z1 - s) * GRADS) | 0;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const n00 = GX[g00] * fx + GZ[g00] * fz;
  const n10 = GX[g10] * (fx - 1) + GZ[g10] * fz;
  const n01 = GX[g01] * fx + GZ[g01] * (fz - 1);
  const n11 = GX[g11] * (fx - 1) + GZ[g11] * (fz - 1);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  return (a + (b - a) * v) * 1.5;
}

/** Two nearest jittered lattice points of a tiling cellular pattern. Reused between calls. */
export interface CellHit {
  /** Distances to the nearest and second-nearest point, in cells. */
  d1: number;
  d2: number;
  /** Vector from each point to the sample, and a stable id per point. */
  x1: number;
  z1: number;
  id1: number;
  x2: number;
  z2: number;
  id2: number;
}
const hit: CellHit = { d1: 0, d2: 0, x1: 0, z1: 0, id1: 0, x2: 0, z2: 0, id2: 0 };

export function tileCells(x: number, z: number, period: number, seed: number): CellHit {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const s = seed * 733;
  hit.d1 = hit.d2 = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = mod(ix + i, period);
      const cz = mod(iz + j, period);
      const dx = x - (ix + i + hash2(cx + s, cz));
      const dz = z - (iz + j + hash2(cx, cz + s + 57));
      const d = dx * dx + dz * dz;
      if (d < hit.d1) {
        hit.d2 = hit.d1;
        hit.x2 = hit.x1;
        hit.z2 = hit.z1;
        hit.id2 = hit.id1;
        hit.d1 = d;
        hit.x1 = dx;
        hit.z1 = dz;
        hit.id1 = cz * period + cx;
      } else if (d < hit.d2) {
        hit.d2 = d;
        hit.x2 = dx;
        hit.z2 = dz;
        hit.id2 = cz * period + cx;
      }
    }
  }
  hit.d1 = Math.sqrt(hit.d1);
  hit.d2 = Math.sqrt(hit.d2);
  return hit;
}
