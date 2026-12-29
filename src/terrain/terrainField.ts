import { BLEND_START } from '../config';
import { fromHalf } from '../core/half';
import { RAD2DEG, clamp } from '../core/math';
import type { DetailName, DetailTile } from './detailBake';
import type { DemMosaic } from './demLoader';
import { DETAIL_LAYERS, LAYER_IDS, layerWeights, rockRelief } from './detailLayers';
import { bsplineWeights, outerWeight, type BakedGrid } from './heightBake';
import { classifySurface, type SnowSurface, type SurfaceMasks } from './surface';

export interface TerrainSample {
  y: number;
  nx: number;
  ny: number;
  nz: number;
  gx: number;
  gz: number;
  slopeDeg: number;
  surface: SnowSurface;
}

/** Half length of the patch of snow a ski bridges; relief is averaged over it. */
const FOOTPRINT = 0.7;

/** CPU twin of the terrain vertex shader: samples exactly the surface that is drawn. */
/** Skiable half-extent in metres: well past the detailed map, so a fast run does not end at an invisible wall. */
const PLAY_HALF = 11500;

export class TerrainField {
  private readonly wx = new Float64Array(4);
  private readonly wz = new Float64Array(4);
  private readonly layers;

  constructor(
    readonly inner: BakedGrid,
    readonly outer: BakedGrid,
    readonly tiles: Record<DetailName, DetailTile>,
    readonly usingDem: boolean,
    /** Elevation of the distant ranges, if it could be loaded. */
    readonly far: DemMosaic | null = null,
  ) {
    this.layers = LAYER_IDS.map((id) => {
      const l = DETAIL_LAYERS[id];
      return { id, tile: tiles[l.tile], cos: Math.cos(l.angle), sin: Math.sin(l.angle), scale: l.scale, amp: l.amp };
    });
  }

  /** Skiable half-extent in metres. */
  get playHalfBound(): number {
    return this.usingDem ? PLAY_HALF : 2380;
  }

  private spline(grid: BakedGrid, x: number, z: number): number {
    const { size, span, heights } = grid;
    const fx = (x / span + 0.5) * size - 0.5;
    const fz = (z / span + 0.5) * size - 0.5;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    bsplineWeights(fx - ix, this.wx);
    bsplineWeights(fz - iz, this.wz);
    let sum = 0;
    for (let j = 0; j < 4; j++) {
      const row = clamp(iz - 1 + j, 0, size - 1) * size;
      let r = 0;
      for (let i = 0; i < 4; i++) r += heights[row + clamp(ix - 1 + i, 0, size - 1)] * this.wx[i];
      sum += r * this.wz[j];
    }
    return sum;
  }

  /** Large-scale height without centimetre relief. */
  macroHeight(x: number, z: number): number {
    const w = outerWeight(x, z, BLEND_START);
    if (w <= 0) return this.spline(this.inner, x, z);
    const o = this.spline(this.outer, x, z);
    return w >= 1 ? o : this.spline(this.inner, x, z) * (1 - w) + o * w;
  }

  /** Four values around a point and their weights, for grids sampled per corner. */
  private bilinear(grid: BakedGrid, x: number, z: number, at: (texel: number) => number): number {
    const { size, span } = grid;
    const fx = clamp((x / span + 0.5) * size - 0.5, 0, size - 1.001);
    const fz = clamp((z / span + 0.5) * size - 0.5, 0, size - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const p = iz * size + ix;
    return (at(p) * (1 - tx) + at(p + 1) * tx) * (1 - tz) + (at(p + size) * (1 - tx) + at(p + size + 1) * tx) * tz;
  }

  /** Detailed map in the middle, the coarser one around it, blended like the heights. */
  private blended(x: number, z: number, value: (grid: BakedGrid) => number): number {
    const w = outerWeight(x, z, BLEND_START);
    return w <= 0 ? value(this.inner) : w >= 1 ? value(this.outer) : value(this.inner) * (1 - w) + value(this.outer) * w;
  }

  masks(x: number, z: number): SurfaceMasks {
    const at = (c: number): number => this.blended(x, z, (g) => this.bilinear(g, x, z, (p) => g.masks[p * 4 + c]) / 255);
    return { crust: at(0), ice: at(1), rock: at(2), wind: at(3) };
  }

  /** Steepness of the baked macro surface (rise over run). */
  private gradientLength(x: number, z: number): number {
    const at = (c: number): number => this.blended(x, z, (g) => this.bilinear(g, x, z, (p) => fromHalf(g.gradient[p * 4 + c])));
    return Math.hypot(at(0), at(1));
  }

  /** Drift, sastrugi and rock relief in metres (snow grain is too fine to matter to a ski). */
  detailHeight(x: number, z: number, m: SurfaceMasks = this.masks(x, z)): number {
    const w = layerWeights(m.crust, m.ice, m.rock, m.wind);
    if (w.rockA > 0) w.rockA *= rockRelief(this.gradientLength(x, z));
    let sum = 0;
    for (const l of this.layers) {
      const weight = w[l.id] * l.amp;
      if (weight < 1e-4) continue;
      const { size, span, heights } = l.tile;
      const k = (l.scale * size) / span;
      const u = (l.cos * x + l.sin * z) * k - 0.5;
      const v = (-l.sin * x + l.cos * z) * k - 0.5;
      const iu = Math.floor(u);
      const iv = Math.floor(v);
      const fu = u - iu;
      const fv = v - iv;
      const mask = size - 1;
      const u0 = iu & mask;
      const u1 = (iu + 1) & mask;
      const v0 = (iv & mask) * size;
      const v1 = ((iv + 1) & mask) * size;
      sum +=
        weight *
        ((heights[v0 + u0] * (1 - fu) + heights[v0 + u1] * fu) * (1 - fv) + (heights[v1 + u0] * (1 - fu) + heights[v1 + u1] * fu) * fv);
    }
    return sum;
  }

  /** Full rendered surface height (excluding ski tracks). */
  height(x: number, z: number): number {
    return this.macroHeight(x, z) + this.detailHeight(x, z);
  }

  /** Ground under a skier: position, slope and snow type averaged over a ski-sized footprint. */
  sample(x: number, z: number): TerrainSample {
    const m = this.masks(x, z);
    const e = FOOTPRINT;
    const hC = this.height(x, z);
    const hL = this.height(x - e, z);
    const hR = this.height(x + e, z);
    const hD = this.height(x, z - e);
    const hU = this.height(x, z + e);
    const y = hC * 0.4 + (hL + hR + hD + hU) * 0.15;
    const gx = (hR - hL) / (2 * e);
    const gz = (hU - hD) / (2 * e);
    const ny = 1 / Math.hypot(gx, 1, gz);
    return { y, nx: -gx * ny, ny, nz: -gz * ny, gx, gz, slopeDeg: Math.acos(ny) * RAD2DEG, surface: classifySurface(m) };
  }

  /** 1 when the sun is visible from a point, 0 in the shadow of terrain. `sun` must be normalised. */
  sunVisibility(x: number, y: number, z: number, sun: { x: number; y: number; z: number }): number {
    let vis = 1;
    for (let t = 6; t < 9000 && vis > 0; t *= 1.13) {
      const h = y + sun.y * t;
      if (h > 8950) break;
      vis = Math.min(vis, 0.5 + (h - this.macroHeight(x + sun.x * t, z + sun.z * t)) / (t * 0.028));
    }
    return clamp(vis, 0, 1);
  }

  /** Highest point within 260 m. */
  summitNear(x: number, z: number): { x: number; z: number } {
    let best = { x, z };
    let top = -Infinity;
    for (let step = 20, reach = 260; step > 1; reach = step * 2, step /= 4) {
      const c = best;
      for (let dz = -reach; dz <= reach; dz += step) {
        for (let dx = -reach; dx <= reach; dx += step) {
          const h = this.macroHeight(c.x + dx, c.z + dz);
          if (h > top) {
            top = h;
            best = { x: c.x + dx, z: c.z + dz };
          }
        }
      }
    }
    return best;
  }

  /** Slope over ~20 m, ignoring small relief. */
  macroSlopeDeg(x: number, z: number): number {
    const e = 10;
    const gx = (this.macroHeight(x + e, z) - this.macroHeight(x - e, z)) / (2 * e);
    const gz = (this.macroHeight(x, z + e) - this.macroHeight(x, z - e)) / (2 * e);
    return Math.atan(Math.hypot(gx, gz)) * RAD2DEG;
  }

  /**
   * Nearest comfortable place to stand around (x, z). Landmarks from a map often fall on a cliff
   * now that the terrain resolves real cliffs.
   */
  findDropPoint(x: number, z: number): { x: number; z: number } {
    let best = { x, z };
    let bestCost = Infinity;
    for (let r = 0; r <= 420; r += 14) {
      const n = r === 0 ? 1 : Math.ceil((Math.PI * 2 * r) / 24);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const px = x + Math.cos(a) * r;
        const pz = z + Math.sin(a) * r;
        const m = this.masks(px, pz);
        const slope = this.macroSlopeDeg(px, pz);
        // Follow the fall line for 600 m: a good start leads somewhere skiable, and keeps going down.
        let qx = px;
        let qz = pz;
        let below = 0;
        const top = this.macroHeight(px, pz);
        let bottom = top;
        for (let s = 0; s < 20; s++) {
          const gx = this.macroHeight(qx + 8, qz) - this.macroHeight(qx - 8, qz);
          const gz = this.macroHeight(qx, qz + 8) - this.macroHeight(qx, qz - 8);
          const len = Math.hypot(gx, gz) || 1;
          qx -= (gx / len) * 30;
          qz -= (gz / len) * 30;
          const mq = this.masks(qx, qz);
          const h = this.macroHeight(qx, qz);
          // Trouble right after the start matters most.
          below += (mq.rock * 1.2 + mq.ice * 0.25 + (len / 16 < 0.12 ? 0.5 : 0)) * (s < 6 ? 1 : 0.25);
          below += Math.max(0, len / 16 - 0.7) * 7; // cliffs are for later, not for the first minute
          if (h > bottom + 4) break; // the line ends in a hollow
          bottom = Math.min(bottom, h);
        }
        const slopeCost = slope < 14 ? (14 - slope) * 0.12 : slope > 30 ? (slope - 30) * 0.2 : 0;
        const cost = r / 160 + slopeCost + m.rock * 4 + m.ice + below - Math.min(1, (top - bottom) / 200) * 3.5;
        if (cost < bestCost) {
          bestCost = cost;
          best = { x: px, z: pz };
        }
      }
    }
    return best;
  }
}
