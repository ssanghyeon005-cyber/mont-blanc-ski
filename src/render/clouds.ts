import {
  BufferAttribute, BufferGeometry, DataTexture, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, HalfFloatType,
  LinearFilter, LinearMipmapLinearFilter, Mesh, RGBAFormat, RepeatWrapping, ShaderMaterial, Vector2,
  type IUniform, type Vector3,
} from 'three';
import { INNER_SPAN, OUTER_SPAN, WIND_ANGLE } from '../config';
import { IS_MOBILE } from '../core/env';
import { toHalf } from '../core/half';
import { clamp, smoothstep } from '../core/math';
import { hash2 } from '../core/noise';
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw';
import cloudsGlsl from '../shaders/clouds.glsl?raw';
import cloudSeaFrag from '../shaders/cloudSea.frag.glsl?raw';
import cloudSeaVert from '../shaders/cloudSea.vert.glsl?raw';
import macroGlsl from '../shaders/macro.glsl?raw';
import mistFrag from '../shaders/mist.frag.glsl?raw';
import mistVert from '../shaders/mist.vert.glsl?raw';
import noiseGlsl from '../shaders/noise.glsl?raw';
import { FAR_RADIUS, farMapGlsl } from '../terrain/backdrop';
import type { TerrainField } from '../terrain/terrainField';
import { CONSTANTS } from '../terrain/terrainRenderer';

const TILE = 512;

const HEAD = [CONSTANTS, `#define CLOUD_TEXELS ${TILE}.0`, '#define NOISE_TEXTURE', noiseGlsl, atmosphereGlsl, cloudsGlsl];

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
  const data = new Uint16Array(TILE * TILE * 4);
  for (let j = 0; j < TILE; j++) {
    for (let i = 0; i < TILE; i++) {
      const at = (di: number, dj: number): number => height[((j + dj + TILE) % TILE) * TILE + ((i + di + TILE) % TILE)];
      const p = (j * TILE + i) * 4;
      // Slopes at the foot of a dome are endless; cloud is softer than that.
      const soft = (s: number): number => (s / (1 + Math.abs(s) * 14)) * TILE * 0.5;
      data[p] = toHalf((at(0, 0) * 2 + at(1, 0) + at(-1, 0) + at(0, 1) + at(0, -1)) / 6);
      data[p + 1] = toHalf(soft(at(1, 0) - at(-1, 0)));
      data[p + 2] = toHalf(soft(at(0, 1) - at(0, -1)));
      data[p + 3] = toHalf(1);
    }
  }
  const t = new DataTexture(data, TILE, TILE, RGBAFormat, HalfFloatType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Rings around the skier, wider apart the farther out, so cloud heads keep the same size on screen. */
function disc(inner: number, outer: number, rings: number, arcs: number): BufferGeometry {
  const pos = new Float32Array((rings + 1) * (arcs + 1) * 3);
  const index: number[] = [];
  // Far rings first: the sheet is see-through, so nearer heads have to be painted over the ones behind.
  for (let r = rings - 1; r >= 0; r--) {
    for (let a = 0; a < arcs; a++) {
      const i = r * (arcs + 1) + a;
      const n = i + arcs + 1;
      index.push(i, i + 1, n, i + 1, n + 1, n);
    }
  }
  for (let r = 0; r <= rings; r++) {
    const radius = inner * (outer / inner) ** (r / rings);
    for (let a = 0; a <= arcs; a++) {
      const angle = (a / arcs) * Math.PI * 2;
      pos.set([Math.cos(angle) * (r === 0 ? 0 : radius), 0, Math.sin(angle) * (r === 0 ? 0 : radius)], (r * (arcs + 1) + a) * 3);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setIndex(index);
  return g;
}

/** The sea of clouds in the valleys: one sheet over the detailed terrain, one between the distant ranges. */
export class CloudSea {
  readonly near: Mesh;
  readonly far: Mesh | null;
  private readonly center = { value: new Vector2() };

  constructor(uniforms: Record<string, IUniform>, farMap: IUniform | null) {
    const sheet = (far: boolean): Mesh => {
      const material = new ShaderMaterial({
        uniforms: { ...uniforms, uCenter: this.center, ...(farMap ? { uFarMap: farMap } : {}) },
        defines: far ? { FAR_SHEET: 1 } : {},
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        vertexShader: [...HEAD, cloudSeaVert].join('\n'),
        fragmentShader: [...HEAD, far ? farMapGlsl() : macroGlsl, cloudSeaFrag].join('\n'),
      });
      const geometry = far ? disc(OUTER_SPAN * 0.34, FAR_RADIUS, 90, 260) : disc(400, OUTER_SPAN * 0.86, IS_MOBILE ? 130 : 190, IS_MOBILE ? 220 : 320);
      const mesh = new Mesh(geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      return mesh;
    };
    this.near = sheet(false);
    this.far = farMap ? sheet(true) : null;
  }

  update(x: number, z: number): void {
    // Moving in steps keeps the heads from boiling as the mesh slides under them.
    this.center.value.set(Math.round(x / 150) * 150, Math.round(z / 150) * 150);
  }
}

const MAX_BANKS = IS_MOBILE ? 16 : 30;
const GRID = 430;

interface Bank { x: number; y: number; z: number; size: number; seed: number; stretch: number; opacity: number }

/** Mist that forms in the lee of ridges, climbs over the edge and dissolves in the sun. */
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
        this.banks.push({ x: x + wx * size * 0.55, y: y - size * 0.3, z: z + wz * size * 0.55, size, seed, stretch: 1.25 + hash2(i, j) * 0.8, opacity: 0.55 + 0.4 * hash2(j, i) });
      }
    }
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    const attr = (): InstancedBufferAttribute => {
      const a = new InstancedBufferAttribute(new Float32Array(MAX_BANKS * 4), 4);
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
    for (const b of this.banks) {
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
    shown.reverse(); // far ones first
    shown.forEach(({ b, x, y, z, alpha }, i) => {
      this.place.setXYZW(i, x, y, z, b.size);
      this.look.setXYZW(i, b.seed, alpha, b.stretch, 1);
    });
    this.place.needsUpdate = this.look.needsUpdate = true;
    this.geometry.instanceCount = shown.length;
  }
}
