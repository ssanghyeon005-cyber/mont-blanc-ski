import {
  BufferAttribute, DataTexture, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, HalfFloatType,
  LinearFilter, LinearMipmapLinearFilter, Mesh, RedFormat, RepeatWrapping, ShaderMaterial,
  type IUniform, type Vector3,
} from 'three';
import { INNER_SPAN, OUTER_SPAN, WIND_ANGLE } from '../config';
import { IS_MOBILE } from '../core/env';
import { toHalf } from '../core/half';
import { clamp, smoothstep } from '../core/math';
import { hash2 } from '../core/noise';
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw';
import cloudsGlsl from '../shaders/clouds.glsl?raw';
import macroGlsl from '../shaders/macro.glsl?raw';
import mistFrag from '../shaders/mist.frag.glsl?raw';
import mistVert from '../shaders/mist.vert.glsl?raw';
import noiseGlsl from '../shaders/noise.glsl?raw';
import type { TerrainField } from '../terrain/terrainField';
import { CONSTANTS } from '../terrain/terrainRenderer';

const TILE = 256;

const HEAD = [CONSTANTS, '#define NOISE_TEXTURE', noiseGlsl, atmosphereGlsl, cloudsGlsl];

/** Seamless tile of cumulus heads: round domes, with smaller domes budding from the big ones. */
export function cloudTile(): DataTexture {
  const height = new Float32Array(TILE * TILE).fill(0.12);
  const domes = (cells: number, seed: number, amount: number): void => {
    const size = TILE / cells;
    const layer = new Float32Array(TILE * TILE);
    for (let cj = 0; cj < cells; cj++) {
      for (let ci = 0; ci < cells; ci++) {
        const rnd = (n: number): number => hash2(ci * 13 + n + seed, cj * 17 + seed);
        const x = (ci + rnd(1)) * size;
        const y = (cj + rnd(2)) * size;
        const radius = size * (0.75 + 0.7 * rnd(3));
        const top = 0.55 + 0.45 * rnd(4);
        const r = Math.ceil(radius);
        for (let j = -r; j <= r; j++) {
          for (let i = -r; i <= r; i++) {
            const d = 1 - (i * i + j * j) / (radius * radius);
            if (d <= 0) continue;
            const p = ((Math.floor(y) + j + TILE) % TILE) * TILE + ((Math.floor(x) + i + TILE) % TILE);
            layer[p] = Math.max(layer[p], Math.sqrt(d) * top);
          }
        }
      }
    }
    for (let p = 0; p < height.length; p++) height[p] += layer[p] * amount * (cells < 12 ? 1 : 0.35 + height[p]);
  };
  domes(8, 3, 0.52);
  domes(17, 41, 0.26);
  domes(37, 97, 0.13);
  domes(79, 151, 0.06);
  const t = new DataTexture(Uint16Array.from(height, toHalf), TILE, TILE, RedFormat, HalfFloatType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

const MAX_BANKS = IS_MOBILE ? 12 : 22;
/** Small clouds caught on the mountainsides, in loose groups. */
const MAX_PUFFS = IS_MOBILE ? 40 : 64;
const GRID = 430;
const PUFF_GRID = 2600;

interface Bank { x: number; y: number; z: number; size: number; seed: number; stretch: number; opacity: number; puff: boolean }

/** Mist that forms in the lee of ridges, climbs over the edge and dissolves in the sun; and small clouds on the slopes below. */
export class RidgeMist {
  readonly mesh: Mesh;
  private readonly banks: Bank[] = [];
  private readonly place: InstancedBufferAttribute;
  private readonly look: InstancedBufferAttribute;
  private readonly geometry = new InstancedBufferGeometry();

  constructor(uniforms: Record<string, IUniform>, field: TerrainField) {
    const wx = Math.cos(WIND_ANGLE);
    const wz = Math.sin(WIND_ANGLE);
    const n = Math.floor((INNER_SPAN * 0.48) / GRID);
    for (let j = -n; j <= n; j++) {
      for (let i = -n; i <= n; i++) {
        const x = (i + hash2(i + 90, j) - 0.5) * GRID;
        const z = (j + hash2(i, j + 90) - 0.5) * GRID;
        const y = field.macroHeight(x, z);
        const lee = y - field.macroHeight(x + wx * 420, z + wz * 420);
        const windward = y - field.macroHeight(x - wx * 420, z - wz * 420);
        // A crest that falls away steeply downwind.
        if (y < 6350 || lee < 190 || windward < -140) continue;
        const seed = hash2(i * 7 + 3, j * 11 + 5);
        const size = 260 + 420 * seed + clamp(lee, 0, 600) * 0.35;
        this.banks.push({ x: x + wx * size * 0.55, y: y - size * 0.3, z: z + wz * size * 0.55, size, seed, stretch: 1.25 + hash2(i, j) * 0.8, opacity: 0.30 + 0.28 * hash2(j, i), puff: false });
      }
    }
    const m = Math.floor((OUTER_SPAN * 0.46) / PUFF_GRID);
    for (let j = -m; j <= m; j++) {
      for (let i = -m; i <= m; i++) {
        const rnd = (k: number): number => hash2(i * 19 + k, j * 23 + 7);
        const x = (i + rnd(1) - 0.5) * PUFF_GRID;
        const z = (j + rnd(2) - 0.5) * PUFF_GRID;
        const ground = field.macroHeight(x, z);
        const top = 5650 + 700 * rnd(3);
        // Over the lower slopes, never wrapped around a start or out over the plain.
        if (rnd(4) > 0.42 || ground > top - 60 || ground < top - 900) continue;
        const along = rnd(5) * Math.PI;
        const count = 3 + Math.floor(rnd(6) * 5);
        for (let k = 0; k < count; k++) {
          const at = (k - count / 2) * (230 + 260 * rnd(20 + k));
          const size = 150 + 330 * rnd(30 + k) ** 2;
          this.banks.push({
            x: x + Math.cos(along) * at + 90 * (rnd(40 + k) - 0.5), y: top + size * 0.35 + 160 * (rnd(80 + k) - 0.5), z: z + Math.sin(along) * at + 90 * (rnd(50 + k) - 0.5),
            size, seed: rnd(60 + k), stretch: 1.3 + rnd(70 + k) * 0.7, opacity: 0.85, puff: true,
          });
        }
      }
    }
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    const attr = (): InstancedBufferAttribute => {
      const a = new InstancedBufferAttribute(new Float32Array((MAX_BANKS + MAX_PUFFS) * 4), 4);
      a.setUsage(DynamicDrawUsage);
      return a;
    };
    this.place = attr();
    this.look = attr();
    this.geometry.setAttribute('aPlace', this.place);
    this.geometry.setAttribute('aLook', this.look);
    this.mesh = new Mesh(
      this.geometry,
      new ShaderMaterial({
        uniforms, transparent: true, depthWrite: false, side: DoubleSide,
        vertexShader: [...HEAD, mistVert].join('\n'),
        fragmentShader: [...HEAD, macroGlsl, mistFrag].join('\n'),
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
  }

  /** `clear` 0..1: how much of the mist this weather leaves. */
  update(eye: Vector3, time: number, clear: number): void {
    const shown: { b: Bank; x: number; y: number; z: number; d: number; alpha: number }[] = [];
    const puffs: typeof shown = [];
    for (const b of this.banks) {
      if (b.puff) {
        const x = b.x + Math.sin(time * 0.006 + b.seed * 6) * 60;
        const d = Math.hypot(x - eye.x, b.y - eye.y, b.z - eye.z);
        puffs.push({ b, x, y: b.y, z: b.z, d, alpha: b.opacity * clear * smoothstep(7, 15, d / b.size) });
        continue;
      }
      const life = (time / (70 + 50 * b.seed) + b.seed * 7) % 1;
      // Carried off the crest, sinking a little in the lee while it thins out.
      const drift = (life - 0.4) * 260;
      const x = b.x + Math.cos(WIND_ANGLE) * drift;
      const z = b.z + Math.sin(WIND_ANGLE) * drift;
      const y = b.y + Math.sin(life * Math.PI) * 70;
      const d = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
      const alpha = b.opacity * clear * smoothstep(0, 0.22, life) * (1 - smoothstep(0.65, 1, life)) * (1 - smoothstep(5200, 7500, d));
      if (alpha > 0.01) shown.push({ b, x, y, z, d, alpha });
    }
    shown.sort((a, b) => a.d - b.d);
    shown.length = Math.min(shown.length, MAX_BANKS);
    puffs.sort((a, b) => a.d - b.d);
    shown.push(...puffs.slice(0, MAX_PUFFS));
    shown.sort((a, b) => a.d - b.d);
    shown.reverse(); // far ones first
    shown.forEach(({ b, x, y, z, alpha }, i) => {
      this.place.setXYZW(i, x, y, z, b.size);
      this.look.setXYZW(i, b.seed, alpha, b.stretch, b.puff ? 1 : 0);
    });
    this.place.needsUpdate = this.look.needsUpdate = true;
    this.geometry.instanceCount = shown.length;
  }
}
