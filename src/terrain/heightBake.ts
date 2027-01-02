/**
 * Turns the raw ~17 m DEM into the smooth, detailed macro terrain. Pure functions, run in a worker.
 * The game normally runs the C++ copy of this (cpp/bake.cpp), which must give the same result: change both together.
 *
 *   DEM -> cubic B-spline resample -> snow rollers / wind drifts / rock buttresses
 *       -> gradient, sky occlusion, curvature, surface masks
 */
import { BLEND_END, PEAKS, WIND_ANGLE } from '../config';
import { toHalf } from '../core/half';
import { RAD2DEG, clamp, smoothstep } from '../core/math';
import { fbm2D, ridgedFbm2D, valueNoise2D } from '../core/noise';
import type { DemMosaic } from './demLoader';
import { latLonToWorld, worldXToTile, worldZToTile } from './geo';
import { gullies, gully } from './gullies';
import { surfaceMasks } from './surface';

export interface BakedGrid {
  size: number;
  span: number;
  /** Heights in metres; texel (i, j) sits at ((i + 0.5) / size - 0.5) * span. */
  heights: Float32Array;
  /** RGBA half float: dh/dx, dh/dz, sky visibility, ridge curvature. */
  gradient: Uint16Array;
  /** RGBA8: wind crust, glacial ice, exposed rock, wind-pack noise. */
  masks: Uint8Array;
}

/** Cubic B-spline weights: C2 continuous, so slopes and shading have no visible facets. */
export function bsplineWeights(t: number, out: Float64Array): void {
  const s = 1 - t;
  out[0] = (s * s * s) / 6;
  out[1] = (3 * t * t * t - 6 * t * t + 4) / 6;
  out[2] = (3 * s * s * s - 6 * s * s + 4) / 6;
  out[3] = (t * t * t) / 6;
}

/** Radar speckle on steep ice is as high as a house. A small binomial blur removes it; the source is no sharper anyway. */
function despeckle({ width, height, elev }: DemMosaic): Float32Array {
  const pass = (src: Float32Array, step: number, coord: (i: number) => number, last: number): Float32Array =>
    src.map((h, i) => {
      const c = coord(i);
      return c < 2 || c > last - 2 ? h : (src[i - 2 * step] + src[i + 2 * step] + 4 * (src[i - step] + src[i + step]) + 6 * h) / 16;
    });
  // Lone spikes on the ridges are radar errors too: nothing may stand clear of everything 50 m around it.
  const ring = Array.from({ length: 16 }, (_, k) => Math.round(3 * Math.sin((k * Math.PI) / 8)) * width + Math.round(3 * Math.cos((k * Math.PI) / 8)));
  const calm = elev.slice();
  for (let y = 3; y < height - 3; y++) {
    for (let x = 3; x < width - 3; x++) {
      const i = y * width + x;
      const limit = elev[i] - 2;
      let clear = true;
      let around = -Infinity;
      for (let k = 0; clear && k < 16; k++) {
        around = Math.max(around, elev[i + ring[k]]);
        clear = around < limit;
      }
      if (clear) calm[i] = around + 2;
    }
  }
  return pass(pass(calm, 1, (i) => i % width, width - 1), width, (i) => Math.floor(i / width), height - 1);
}

/** Mercator tiles are axis-aligned with the world, so the resample is separable (two cheap 1D passes). */
function resampleDem(dem: DemMosaic, size: number, span: number): Float32Array {
  const { width, height, block } = dem;
  const elev = despeckle(dem);
  const w = new Float64Array(4);
  const cols = new Int32Array(size * 4);
  const colW = new Float32Array(size * 4);
  const rows = new Int32Array(size * 4);
  const rowW = new Float32Array(size * 4);
  for (let i = 0; i < size; i++) {
    const world = ((i + 0.5) / size - 0.5) * span;
    const px = (worldXToTile(world, block.z) - block.xMin) * 256 - 0.5;
    const py = (worldZToTile(world, block.z) - block.yMin) * 256 - 0.5;
    bsplineWeights(px - Math.floor(px), w);
    for (let k = 0; k < 4; k++) {
      cols[i * 4 + k] = clamp(Math.floor(px) - 1 + k, 0, width - 1);
      colW[i * 4 + k] = w[k];
    }
    bsplineWeights(py - Math.floor(py), w);
    for (let k = 0; k < 4; k++) {
      rows[i * 4 + k] = clamp(Math.floor(py) - 1 + k, 0, height - 1);
      rowW[i * 4 + k] = w[k];
    }
  }
  const tmp = new Float32Array(size * height);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < size; i++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += elev[y * width + cols[i * 4 + k]] * colW[i * 4 + k];
      tmp[y * size + i] = sum;
    }
  }
  const out = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let k = 0; k < 4; k++) {
      const src = rows[j * 4 + k] * size;
      const weight = rowW[j * 4 + k];
      for (let i = 0; i < size; i++) out[j * size + i] += tmp[src + i] * weight;
    }
  }
  return out;
}

/** Fallback massif used when no elevation tiles are reachable. */
export function proceduralHeight(x: number, z: number): number {
  const zn = clamp((z + 2400) / 4800, 0, 1);
  const macroDescent = 1120 * Math.pow(zn, 1.16) + 190 * Math.sin(zn * Math.PI * 1.35);
  const wx = x + (fbm2D(x * 0.00045 + 11.2, z * 0.00045 - 7.4, 3) - 0.5) * 420;
  const wz = z + (fbm2D(x * 0.00045 - 5.1, z * 0.00045 + 14.8, 3) - 0.5) * 420;
  const cx = Math.sin(z * 0.00105) * 230 + Math.cos(z * 0.00052 + 0.7) * 140;
  const flankRatio = Math.abs(x - cx) / (420 + 180 * (1 - zn));
  const flankRise = Math.pow(Math.min(flankRatio, 3.2), 1.72) * 285;
  const flankMask = smoothstep(0.42, 1.65, flankRatio);
  const ridgeMajor = ridgedFbm2D(wx * 0.00058, wz * 0.00058, 4);
  const ridgeDetail = ridgedFbm2D(wx * 0.00175 + 4.3, wz * 0.00175 - 2.9, 3);
  const softSnow = fbm2D(wx * 0.0011, wz * 0.0011, 3);
  const ridges = Math.pow(ridgeMajor, 1.45) * (240 + 1120 * flankMask) + ridgeDetail * (48 + 230 * flankMask);
  const bump = (px: number, pz: number, r: number): number =>
    Math.exp(-((x - px) ** 2 + (z - pz) ** 2) / (2 * r * r));
  const massifs =
    (bump(-1550, -1950, 680) * 1380 + bump(1680, -1980, 740) * 1320 + bump(-1180, -420, 440) * 760 + bump(1220, -680, 480) * 820) *
    (0.58 + 0.55 * ridgeMajor);
  return 6250 + macroDescent + flankRise + ridges + massifs + (softSnow - 0.5) * 165 * (1 - flankMask * 0.45);
}

const slopeDegOf = (gx: number, gz: number): number => Math.atan(Math.hypot(gx, gz)) * RAD2DEG;

/** Adds the 10-150 m features a 17 m DEM cannot resolve. `strength` fades them for the coarse backdrop. */
function addMidScaleRelief(h: Float32Array, size: number, span: number, strength: number): Float32Array {
  const out = new Float32Array(h.length);
  const cell = span / size;
  const cw = Math.cos(WIND_ANGLE);
  const sw = Math.sin(WIND_ANGLE);
  // Features smaller than ~3 cells would only alias.
  const rockOctaves = clamp(Math.floor(Math.log2(210 / (cell * 3))), 2, 5);
  for (let j = 0; j < size; j++) {
    const z = ((j + 0.5) / size - 0.5) * span;
    const jU = Math.min(size - 1, j + 1) * size;
    const jD = Math.max(0, j - 1) * size;
    for (let i = 0; i < size; i++) {
      const idx = j * size + i;
      const x = ((i + 0.5) / size - 0.5) * span;
      const gx = (h[j * size + Math.min(size - 1, i + 1)] - h[j * size + Math.max(0, i - 1)]) / (2 * cell);
      const gz = (h[jU + i] - h[jD + i]) / (2 * cell);
      const slope = slopeDegOf(gx, gz);
      const rock = smoothstep(33, 47, slope);
      const snow = 1 - smoothstep(30, 42, slope);
      let d = 0;
      if (snow > 0) {
        // Rolling swells, then drifts stretched along the wind with a sharper crest.
        const swell = (fbm2D(x / 118 + 3.7, z / 118 - 9.2, 3) - 0.5) * 7.2;
        const along = (x * cw + z * sw) / 96;
        const across = (-x * sw + z * cw) / 31;
        const n = valueNoise2D(along + 31.4, across + swell * 0.09 - 12.6);
        const drift = (1 - Math.abs(n * 2 - 1)) * 1.15;
        d += (swell + drift * smoothstep(0.3, 0.65, valueNoise2D(x / 210 + 5, z / 210 - 8))) * snow;
      }
      if (rock > 0) {
        // Buttresses and gullies: warped ridged noise, centred so faces keep their mean height.
        const wx = x + (valueNoise2D(x / 90 + 7, z / 90) - 0.5) * 60;
        const wz = z + (valueNoise2D(x / 90, z / 90 + 7) - 0.5) * 60;
        d += (ridgedFbm2D(wx / 105, wz / 105, rockOctaves) - 0.36) * 46 * rock;
      }
      out[idx] = h[idx] + d * strength;
    }
  }
  return out;
}

/** Box blur, run along rows then columns; good enough as the low-pass of an unsharp mask. */
function boxBlur(src: Float32Array, size: number, r: number): Float32Array {
  const pass = (from: Float32Array, step: number, line: number): Float32Array => {
    const to = new Float32Array(from.length);
    for (let a = 0; a < size; a++) {
      const o = a * line;
      let sum = from[o] * (r + 1);
      for (let k = 1; k <= r; k++) sum += from[o + Math.min(size - 1, k) * step];
      for (let b = 0; b < size; b++) {
        to[o + b * step] = sum / (2 * r + 1);
        sum += from[o + Math.min(size - 1, b + r + 1) * step] - from[o + Math.max(0, b - r) * step];
      }
    }
    return to;
  };
  return pass(pass(src, 1, size), size, 1);
}

/**
 * Elevation tiles and the spline round every arête into a dome. Pushes heights away from their
 * local mean on steep ground, which gives summits and ridges their edge back. Gentle snow stays put,
 * and hollows are hardly deepened, or they would trap skiers.
 */
function sharpenRidges(h: Float32Array, size: number, span: number): Float32Array {
  const cell = span / size;
  const r = Math.max(1, Math.round(26 / cell));
  const low = boxBlur(boxBlur(h, size, r), size, r);
  const out = new Float32Array(h.length);
  for (let j = 0; j < size; j++) {
    const jU = Math.min(size - 1, j + r) * size;
    const jD = Math.max(0, j - r) * size;
    for (let i = 0; i < size; i++) {
      const idx = j * size + i;
      const gx = h[j * size + Math.min(size - 1, i + r)] - h[j * size + Math.max(0, i - r)];
      const gz = h[jU + i] - h[jD + i];
      const d = h[idx] - low[idx];
      // On a crest the slopes of both sides cancel, but the height above the mean gives it away.
      const steep = Math.max(Math.hypot(gx, gz) / (2 * r * cell), Math.abs(d) / (r * cell * 0.33));
      out[idx] = h[idx] + clamp(d * (d > 0 ? 1.5 : 0.5), -12, 45) * smoothstep(0.5, 1.05, steep);
    }
  }
  return out;
}

/** Longest furrow spacing in metres; each following octave halves it. */
const GULLY_SPACING = 132;

/**
 * Carves furrows and ribs into everything steeper than a gentle ski slope: flutings on snow faces,
 * couloirs on rock. Each octave follows the slope left by the previous one, so small runnels drain
 * into big ones. Without this, DEM slopes look like smooth pillows from a distance.
 */
function carveGullies(h: Float32Array, size: number, span: number): Float32Array {
  const out = new Float32Array(h.length);
  const cell = span / size;
  // Slope judged over ~25 m, so the furrows do not chase every bump.
  const r = Math.max(1, Math.round(12 / cell));
  const spacing = Math.max(GULLY_SPACING, cell * 14);
  const octaves = clamp(Math.floor(Math.log2(spacing / (cell * 3.2))) + 1, 1, 4);
  for (let j = 0; j < size; j++) {
    const z = ((j + 0.5) / size - 0.5) * span;
    const jU = Math.min(size - 1, j + r) * size;
    const jD = Math.max(0, j - r) * size;
    for (let i = 0; i < size; i++) {
      const idx = j * size + i;
      let gx = (h[j * size + Math.min(size - 1, i + r)] - h[j * size + Math.max(0, i - r)]) / (2 * r * cell);
      let gz = (h[jU + i] - h[jD + i]) / (2 * r * cell);
      const steep = Math.hypot(gx, gz);
      out[idx] = h[idx];
      const strength = smoothstep(0.3, 0.95, steep);
      if (strength <= 0) continue;
      const x = ((i + 0.5) / size - 0.5) * span;
      // Some faces are swept clean, others deeply fluted.
      const patch = 0.35 + 0.9 * smoothstep(0.25, 0.75, valueNoise2D(x / 340 + 11.3, z / 340 - 4.7));
      // Granite walls are split into pillars and couloirs, far deeper than any furrow in snow.
      const wall = smoothstep(0.8, 1.25, steep);
      let amp = (0.034 + 0.05 * wall) * strength * patch;
      let wave = spacing;
      let d = 0;
      for (let o = 0; o < octaves; o++) {
        gullies(x / wave + o * 17.3, z / wave - o * 9.1, gx, gz);
        // Rounded furrows in snow, knife-edged ribs in rock.
        // Only the largest ribs: a full set of parallel ones combs the wall into stripes.
        const rib = wall * (o === 0 ? 1 : o === 1 ? 0.45 : 0);
        const k = 1 - wall - 2 * rib * Math.sign(gully.h);
        d += ((1 - wall) * gully.h + rib * (0.7 - 2 * Math.abs(gully.h))) * amp * wave;
        gx += gully.dx * amp * k;
        gz += gully.dz * amp * k;
        wave *= 0.5;
        amp *= 0.86;
      }
      out[idx] += d;
    }
  }
  return out;
}

/** Raise the known summits to their surveyed altitude; radar tiles and smoothing leave them 50-150 m short. */
function restoreSummits(h: Float32Array, size: number, span: number): void {
  const cell = span / size;
  for (const peak of PEAKS) {
    const p = latLonToWorld(peak.lat, peak.lon);
    const ci = Math.round((p.x / span + 0.5) * size - 0.5);
    const cj = Math.round((p.z / span + 0.5) * size - 0.5);
    const reach = Math.ceil(600 / cell);
    if (ci < reach || cj < reach || ci >= size - reach || cj >= size - reach) continue;
    // The tiles put a summit up to 200 m off.
    const search = Math.ceil(200 / cell);
    let top = cj * size + ci;
    for (let j = cj - search; j <= cj + search; j++) {
      for (let i = ci - search; i <= ci + search; i++) if (h[j * size + i] > h[top]) top = j * size + i;
    }
    const ti = top % size;
    const tj = Math.floor(top / size);
    const missing = peak.alt - h[top];
    for (let j = tj - reach; j <= tj + reach; j++) {
      for (let i = ti - reach; i <= ti + reach; i++) {
        if (i < 0 || j < 0 || i >= size || j >= size) continue;
        const d = Math.hypot(i - ti, j - tj) * cell;
        h[j * size + i] += missing * Math.exp(-((d / 260) ** 2)) * (1 - smoothstep(450, 600, d));
      }
    }
  }
}

/** Average horizon height in 8 directions, evaluated on a half-resolution grid. */
function bakeSkyVisibility(h: Float32Array, size: number, span: number): (i: number, j: number) => number {
  const step = 2;
  const n = size / step;
  const cell = span / size;
  const vis = new Float32Array(n * n);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]];
  const dists = [3, 8, 20, 48, 110];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const ci = i * step;
      const cj = j * step;
      const hc = h[cj * size + ci];
      let occ = 0;
      for (const [dx, dz] of dirs) {
        let maxTan = 0;
        for (const dist of dists) {
          const si = Math.round(ci + dx * dist);
          const sj = Math.round(cj + dz * dist);
          if (si < 0 || sj < 0 || si >= size || sj >= size) break;
          const tan = (h[sj * size + si] - hc) / (dist * cell);
          if (tan > maxTan) maxTan = tan;
        }
        // sin² of the horizon angle = blocked share of the cosine-weighted sky in this direction.
        occ += (maxTan * maxTan) / (1 + maxTan * maxTan);
      }
      vis[j * n + i] = 1 - occ / dirs.length;
    }
  }
  return (i, j) => {
    const fi = Math.min(i / step, n - 1.001);
    const fj = Math.min(j / step, n - 1.001);
    const i0 = Math.floor(fi);
    const j0 = Math.floor(fj);
    const tx = fi - i0;
    const tz = fj - j0;
    const k = j0 * n + i0;
    return (vis[k] * (1 - tx) + vis[k + 1] * tx) * (1 - tz) + (vis[k + n] * (1 - tx) + vis[k + n + 1] * tx) * tz;
  };
}

export function bakeGrid(dem: DemMosaic | null, size: number, span: number, strength: number): BakedGrid {
  let base: Float32Array;
  if (dem) {
    base = resampleDem(dem, size, span);
  } else {
    base = new Float32Array(size * size);
    for (let j = 0; j < size; j++) {
      const z = ((j + 0.5) / size - 0.5) * span;
      for (let i = 0; i < size; i++) base[j * size + i] = proceduralHeight(((i + 0.5) / size - 0.5) * span, z);
    }
  }
  const relief = addMidScaleRelief(sharpenRidges(base, size, span), size, span, strength);
  const heights = strength > 0 ? carveGullies(relief, size, span) : relief;
  if (dem) restoreSummits(heights, size, span);
  const visibility = bakeSkyVisibility(heights, size, span);

  const cell = span / size;
  const gradient = new Uint16Array(size * size * 4);
  const masks = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const z = ((j + 0.5) / size - 0.5) * span;
    const jU = Math.min(size - 1, j + 1);
    const jD = Math.max(0, j - 1);
    for (let i = 0; i < size; i++) {
      const x = ((i + 0.5) / size - 0.5) * span;
      const iR = Math.min(size - 1, i + 1);
      const iL = Math.max(0, i - 1);
      const h = heights[j * size + i];
      const hR = heights[j * size + iR];
      const hL = heights[j * size + iL];
      const hU = heights[jU * size + i];
      const hD = heights[jD * size + i];
      const gx = (hR - hL) / ((iR - iL) * cell);
      const gz = (hU - hD) / ((jU - jD) * cell);
      const curv = (4 * h - hL - hR - hU - hD) / (cell * cell); // > 0 on ridges
      const p = (j * size + i) * 4;
      gradient[p] = toHalf(gx);
      gradient[p + 1] = toHalf(gz);
      gradient[p + 2] = toHalf(visibility(i, j));
      gradient[p + 3] = toHalf(clamp(curv * 14, -1, 1));
      const m = surfaceMasks(x, z, h, slopeDegOf(gx, gz), curv);
      masks[p] = m.crust * 255;
      masks[p + 1] = m.ice * 255;
      masks[p + 2] = m.rock * 255;
      masks[p + 3] = m.wind * 255;
    }
  }
  return { size, span, heights, gradient, masks };
}

/** Weight of the coarse backdrop grid at a world position. */
export const outerWeight = (x: number, z: number, start: number): number =>
  smoothstep(start, BLEND_END, Math.max(Math.abs(x), Math.abs(z)));
