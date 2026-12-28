/**
 * Tileable relief textures for everything smaller than the macro grid (a few mm to ~10 m).
 * Each texel stores real height in metres plus its gradient, so the same data drives vertex
 * displacement, per-pixel normals, micro shadows and the CPU physics.
 */
import { toHalf } from '../core/half';
import { clamp, smoothstep } from '../core/math';
import { hash2, tileCells, tilePerlin } from '../core/noise';

export type DetailName = 'soft' | 'sastrugi' | 'grain' | 'rock';

export interface DetailTile {
  name: DetailName;
  size: number;
  /** World size in metres covered by one repeat. */
  span: number;
  heights: Float32Array;
  /** RGBA half-float mip chain: height, dh/du, dh/dv, height². */
  mips: Uint16Array[];
}

export const DETAIL_SPAN: Record<DetailName, number> = { soft: 48, sastrugi: 48, grain: 3, rock: 36 };

type HeightFn = (u: number, v: number) => number;

/**
 * Tiling Perlin noise on a lattice turned by atan(n/m). Stacking octaves at different angles keeps
 * the square lattice from showing through as a woven pattern.
 */
const turned = (u: number, v: number, period: number, m: number, n: number, seed: number): number =>
  tilePerlin((m * u + n * v) * period, (m * v - n * u) * period, period, period, seed);

/** Fresh snow: soft pillows, with faint and irregular wind scallops in patches. */
const soft: HeightFn = (u, v) => {
  const n = (f: number, s: number): number => tilePerlin(u * f, v * f, f, f, s);
  // No single wavelength may dominate, or the tile's lattice shows as fish scales on far slopes.
  const wu = u + n(4, 11) * 0.03;
  const wv = v + n(5, 12) * 0.03;
  const pillows = turned(wu, wv, 3, 2, 1, 1) * 0.062 + turned(wu, wv, 5, 1, 2, 2) * 0.04 + turned(wu, wv, 2, 3, 1, 13) * 0.066 +
    // Metre-sized lumps stay faint: strong ones read as blurry clouds, not as settled snow.
    turned(u, v, 9, 1, 3, 3) * 0.013 +
    turned(u, v, 17, 3, 2, 4) * 0.006 + turned(u, v, 23, 2, 3, 9) * 0.004 + turned(u, v, 47, 2, 1, 10) * 0.002;
  const patch = smoothstep(0.05, 0.6, n(5, 5));
  // Noise rather than a sine: evenly spaced waves turn into fingerprint moiré on distant slopes.
  const crest = 1 - Math.abs(tilePerlin(u * 34 + n(9, 6) * 1.6, v * 13 + n(7, 7) * 0.9, 34, 13, 8));
  return pillows + (crest * crest - 0.5) * 0.013 * patch;
};

/**
 * Scoops eroded by the wind, as on the exposed parts of the Vallée Blanche: a sharp curved lip
 * upwind, a hollow behind it, and a floor that rises smoothly back to the surface downwind.
 */
const scoops = (u: number, v: number, fu: number, fv: number, seed: number): number => {
  const x = u * fu;
  const z = v * fv;
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  let deepest = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = (((ix + i) % fu) + fu) % fu;
      const cz = (((iz + j) % fv) + fv) % fv;
      const size = hash2(cx + seed * 311, cz);
      if (size < 0.3) continue;
      const half = 0.38 + 0.6 * size;
      const dz = (z - (iz + j + 0.2 + 0.6 * hash2(cx, cz + seed * 173))) / half;
      if (Math.abs(dz) >= 1) continue;
      // The lip bows slightly upwind in the middle.
      const t = (x - (ix + i + 0.6 * hash2(cx + 91, cz + seed * 59))) / (0.55 + 0.5 * size) + 0.5 - 0.16 * dz * dz;
      if (t <= 0 || t >= 1) continue;
      const side = 1 - dz * dz;
      deepest = Math.max(deepest, smoothstep(0, 0.17, t) * (1 - t) * (1 - t * 0.5) * side * size);
    }
  }
  return deepest;
};

/** Wind-carved sastrugi, long axis on U: low streamlined ridges cut by scoops of two sizes. */
const sastrugi: HeightFn = (u, v) => {
  const ridge = (x: number, fu: number, fv: number, s: number): number => {
    const warp = tilePerlin(x * 7, v * 7, 7, 7, s + 20) * 0.35;
    const r = 1 - Math.abs(tilePerlin(x * fu, v * fv + warp, fu, fv, s)) * 1.7;
    return r * Math.abs(r);
  };
  // Shifting the lookup by the height itself steepens the upwind side of each ridge.
  let h = ridge(u, 7, 22, 11);
  h = ridge(u + h * 0.016, 7, 22, 11);
  let h2 = ridge(u, 17, 47, 12);
  h2 = ridge(u + h2 * 0.007, 17, 47, 12);
  const h3 = ridge(u, 38, 104, 13);
  const field = 0.45 + 0.55 * smoothstep(-0.35, 0.35, tilePerlin(u * 4, v * 6, 4, 6, 14));
  // Ragged, slanted lips: a clean outline would read as hoof prints.
  const n = (f: number, s: number): number => tilePerlin(u * f, v * f, f, f, s);
  const wu = u + n(31, 17) * 0.011 + n(83, 18) * 0.0032;
  const wv = v + n(29, 19) * 0.008;
  const cut = scoops(wu, wv, 40, 58, 15) * 0.1 + scoops(wu + 0.31, wv, 97, 139, 16) * 0.034;
  return (h * 0.04 + h2 * 0.008 + h3 * 0.002 - cut) * field;
};

/** Crumbs of settled snow: rounded clods of several sizes on a gently uneven bed. */
const grain: HeightFn = (u, v) => {
  const crumbs = (f: number, s: number): number => {
    const wu = u + turned(u, v, f, 1, 1, s + 9) * (0.22 / f);
    const wv = v + turned(u, v, f, 1, -1, s + 10) * (0.22 / f);
    const c = tileCells(wu * f, wv * f, f, s);
    const dome = (id: number, d: number): number => {
      const size = 0.35 + 0.65 * hash2(id, s);
      return Math.max(0, 1 - (d * d) / (0.5 * size + 0.12)) * size;
    };
    // Neighbouring clods differ in size: blend across the border so the height stays continuous.
    const t = 0.5 - 0.5 * smoothstep(0, 0.3, c.d2 - c.d1);
    const a = dome(c.id1, c.d1);
    return a + (dome(c.id2, c.d2) - a) * t;
  };
  return (
    turned(u, v, 5, 1, 0, 31) * 0.01 + turned(u, v, 5, 2, 1, 32) * 0.007 + turned(u, v, 7, 1, 3, 33) * 0.0035 +
    crumbs(19, 34) * 0.0085 + crumbs(43, 35) * 0.0046 + crumbs(101, 36) * 0.0019 +
    turned(u, v, 41, 2, 1, 37) * 0.0011 + turned(u, v, 67, 1, 2, 38) * 0.0006
  );
};

/** Jointed granite: tilted flat-faced blocks at three scales, split by cracks. */
const rock: HeightFn = (u, v) => {
  const wu = u + turned(u, v, 6, 1, 0, 51) * 0.014 + turned(u, v, 11, 2, 1, 52) * 0.004;
  const wv = v + turned(u, v, 6, 1, 0, 53) * 0.014 + turned(u, v, 11, 2, 1, 54) * 0.004;
  const blocks = (f: number, s: number, crack: number): number => {
    const c = tileCells(wu * f, wv * f, f, s);
    const face = (id: number, x: number, z: number): number =>
      hash2(id, s) - 0.5 + (hash2(id, s + 1) - 0.5) * 2.1 * x + (hash2(id, s + 2) - 0.5) * 2.1 * z;
    const gap = c.d2 - c.d1;
    // Bevel between neighbouring faces instead of an infinitely sharp step.
    const t = 0.5 - 0.5 * smoothstep(0, 0.13, gap);
    // Only some joints are open.
    const open = smoothstep(0.6, 0.95, hash2(Math.min(c.id1, c.id2), Math.max(c.id1, c.id2) + s));
    const a = face(c.id1, c.x1, c.z1);
    return a + (face(c.id2, c.x2, c.z2) - a) * t - crack * open * (1 - smoothstep(0, 0.09, gap));
  };
  return (
    turned(u, v, 4, 1, 0, 41) * 0.55 + blocks(7, 42, 0.16) * 0.92 + blocks(19, 45, 0.25) * 0.36 + blocks(47, 48, 0.3) * 0.13 +
    turned(u, v, 23, 2, 1, 55) * 0.035 + turned(u, v, 47, 2, 1, 56) * 0.014
  );
};

const FUNCTIONS: Record<DetailName, HeightFn> = { soft, sastrugi, grain, rock };

function encode(src: Float32Array): Uint16Array {
  const out = new Uint16Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = toHalf(src[i]);
  return out;
}

export function bakeDetailTile(name: DetailName, size: number): DetailTile {
  const fn = FUNCTIONS[name];
  const span = DETAIL_SPAN[name];
  const heights = new Float32Array(size * size);
  let mean = 0;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const h = fn(i / size, j / size);
      heights[j * size + i] = h;
      mean += h;
    }
  }
  mean /= heights.length;
  for (let i = 0; i < heights.length; i++) heights[i] -= mean;

  const mask = size - 1;
  const inv = size / (2 * span);
  let level = new Float32Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const p = (j * size + i) * 4;
      const h = heights[j * size + i];
      level[p] = h;
      level[p + 1] = clamp((heights[j * size + ((i + 1) & mask)] - heights[j * size + ((i - 1) & mask)]) * inv, -4, 4);
      level[p + 2] = clamp((heights[((j + 1) & mask) * size + i] - heights[((j - 1) & mask) * size + i]) * inv, -4, 4);
      level[p + 3] = h * h;
    }
  }
  const mips = [encode(level)];
  for (let s = size; s > 1; s >>= 1) {
    const n = s >> 1;
    const next = new Float32Array(n * n * 4);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = (j * 2 * s + i * 2) * 4;
        const b = a + s * 4;
        const d = (j * n + i) * 4;
        for (let c = 0; c < 4; c++) next[d + c] = (level[a + c] + level[a + 4 + c] + level[b + c] + level[b + 4 + c]) * 0.25;
      }
    }
    mips.push(encode(next));
    level = next;
  }
  return { name, size, span, heights, mips };
}
