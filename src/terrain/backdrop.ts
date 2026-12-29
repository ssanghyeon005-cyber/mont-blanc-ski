import { BufferAttribute, BufferGeometry, DataTexture, Group, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Mesh, RGBAFormat, ShaderMaterial, type IUniform } from 'three';
import { DEM_CENTER, FAR_TILES, OUTER_SPAN, PEAKS } from '../config';
import { IS_MOBILE } from '../core/env';
import { toHalf } from '../core/half';
import { clamp, smoothstep } from '../core/math';
import type { SharedUniforms } from '../render/lighting';
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw';
import backdropFrag from '../shaders/backdrop.frag.glsl?raw';
import backdropVert from '../shaders/backdrop.vert.glsl?raw';
import backdropMapGlsl from '../shaders/backdropMap.glsl?raw';
import noiseGlsl from '../shaders/noise.glsl?raw';
import type { DemMosaic } from './demLoader';
import { METERS_PER_DEG_LAT, METERS_PER_DEG_LON, latLonToWorld, worldXToTile, worldZToTile } from './geo';

/** Distance the ranges are drawn to, in metres. Kangchenjunga stands 125 km away. */
export const FAR_RADIUS = 165000;
const NEAR_RADIUS = OUTER_SPAN * 0.47;
const SECTORS = 16;
const ARC = IS_MOBILE ? 96 : 128; // columns per sector
const RINGS = IS_MOBILE ? 100 : 130;

const f = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** Constants and lookup of the far map, for every shader that needs the distant ground. */
export const farMapGlsl = (): string => `
#define FAR_LON ${f(DEM_CENTER.lon)}
#define FAR_LAT ${f(DEM_CENTER.lat)}
#define FAR_M_LON ${f(METERS_PER_DEG_LON)}
#define FAR_M_LAT ${f(METERS_PER_DEG_LAT)}
#define FAR_TILES ${f(2 ** FAR_TILES.z)}
#define FAR_ORIGIN vec2(${f(FAR_TILES.xMin)}, ${f(FAR_TILES.yMin)})
#define FAR_COUNT vec2(${f(FAR_TILES.xMax - FAR_TILES.xMin + 1)}, ${f(FAR_TILES.yMax - FAR_TILES.yMin + 1)})
${backdropMapGlsl}`;

/** The real Himalaya out to the horizon, coarse but true to shape: every peak stands where it does in life. */
export class Backdrop {
  readonly group = new Group();
  readonly map: DataTexture;
  private readonly heights: Float32Array;
  private readonly data: Uint16Array;
  private readonly cell: number;

  constructor(private readonly dem: DemMosaic, shared: SharedUniforms, noise: IUniform) {
    const { width, height } = dem;
    this.heights = dem.elev;
    // Metres per pixel, east-west and north-south alike in Mercator.
    this.cell = (METERS_PER_DEG_LON * 360) / 2 ** dem.block.z / 256;
    this.restoreSummits();
    this.data = new Uint16Array(width * height * 4);
    this.map = new DataTexture(this.data, width, height, RGBAFormat, HalfFloatType);
    this.map.magFilter = LinearFilter;
    this.map.minFilter = LinearMipmapLinearFilter;
    this.map.generateMipmaps = true;
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const p = j * width + i;
        const gx = (this.at(i + 1, j) - this.at(i - 1, j)) / (2 * this.cell);
        const gz = (this.at(i, j + 1) - this.at(i, j - 1)) / (2 * this.cell);
        this.data[p * 4] = toHalf(gx);
        this.data[p * 4 + 1] = toHalf(gz);
        this.data[p * 4 + 2] = toHalf(1);
        this.data[p * 4 + 3] = toHalf(this.heights[p]);
      }
    }
    this.map.needsUpdate = true;

    const material = new ShaderMaterial({
      uniforms: { ...shared, uFarMap: { value: this.map }, uNoiseTex: noise },
      vertexShader: backdropVert,
      fragmentShader: ['#define NOISE_TEXTURE', noiseGlsl, atmosphereGlsl, farMapGlsl(), backdropFrag].join('\n'),
    });
    for (let s = 0; s < SECTORS; s++) this.group.add(new Mesh(this.sector(s), material));
  }

  private at(i: number, j: number): number {
    const { width, height } = this.dem;
    return this.heights[clamp(j, 0, height - 1) * width + clamp(i, 0, width - 1)];
  }

  private pixel(x: number, z: number): [number, number] {
    const { block } = this.dem;
    return [(worldXToTile(x, block.z) - block.xMin) * 256 - 0.5, (worldZToTile(z, block.z) - block.yMin) * 256 - 0.5];
  }

  private height(x: number, z: number): number {
    const [px, py] = this.pixel(x, z);
    const i = Math.floor(px);
    const j = Math.floor(py);
    const tx = px - i;
    const tz = py - j;
    return (this.at(i, j) * (1 - tx) + this.at(i + 1, j) * tx) * (1 - tz) + (this.at(i, j + 1) * (1 - tx) + this.at(i + 1, j + 1) * tx) * tz;
  }

  private restoreSummits(): void {
    const { width, height } = this.dem;
    for (const peak of PEAKS) {
      const at = latLonToWorld(peak.lat, peak.lon);
      const [px, py] = this.pixel(at.x, at.z).map(Math.round);
      if (px < 6 || py < 6 || px > width - 7 || py > height - 7) continue;
      let top = py * width + px;
      for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) if (this.at(px + i, py + j) > this.heights[top]) top = (py + j) * width + px + i;
      const missing = peak.alt - this.heights[top];
      const ti = top % width;
      const tj = Math.floor(top / width);
      for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) this.heights[(tj + j) * width + ti + i] += missing * Math.exp(-(i * i + j * j) / 1.6);
    }
  }

  private sector(s: number): BufferGeometry {
    const pos = new Float32Array((ARC + 1) * (RINGS + 1) * 3);
    const index: number[] = [];
    const { width, height } = this.dem;
    for (let r = 0; r <= RINGS; r++) {
      const radius = NEAR_RADIUS * (FAR_RADIUS / NEAR_RADIUS) ** (r / RINGS);
      const reach = radius * ((Math.PI * 2) / (SECTORS * ARC)) * 0.35;
      for (let a = 0; a <= ARC; a++) {
        const angle = ((s + a / ARC) / SECTORS) * Math.PI * 2;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        // Keep summits that fall between two columns of the mesh.
        const h = Math.max(this.height(x, z), this.height(x + reach, z), this.height(x - reach, z), this.height(x, z + reach), this.height(x, z - reach));
        const [px, py] = this.pixel(x, z);
        const inside = Math.min(px, py, width - 1 - px, height - 1 - py);
        // Sink the first ring under the detailed terrain and the last ones under the cloud.
        const y = r === 0 ? Math.min(h, 3000) : h * smoothstep(-2, 12, inside);
        pos.set([x, y, z], (r * (ARC + 1) + a) * 3);
        if (r < RINGS && a < ARC) {
          const i = r * (ARC + 1) + a;
          const n = i + ARC + 1;
          index.push(i, i + 1, n, i + 1, n + 1, n);
        }
      }
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pos, 3));
    geometry.setIndex(index);
    return geometry;
  }

  /** Mountains shade each other; march each texel towards the sun once per lighting preset. */
  bakeShadows(sun: { x: number; y: number; z: number }): void {
    const { width, height } = this.dem;
    const flat = Math.hypot(sun.x, sun.z);
    const dx = sun.x / flat;
    const dz = sun.z / flat;
    const rise = (sun.y / flat) * this.cell;
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        const p = j * width + i;
        const h = this.heights[p];
        let vis = 1;
        for (let t = 1.5; t < 34 && vis > 0; t *= 1.32) {
          const ray = h + rise * t;
          if (ray > 8700) break;
          vis = Math.min(vis, 0.5 + (ray - this.at(Math.round(i + dx * t), Math.round(j + dz * t))) / (t * this.cell * 0.06));
        }
        this.data[p * 4 + 2] = toHalf(clamp(vis, 0, 1));
      }
    }
    this.map.needsUpdate = true;
  }
}
