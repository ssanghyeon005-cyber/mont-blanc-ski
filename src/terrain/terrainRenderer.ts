import {
  Box3, BufferAttribute, DataTexture, DynamicDrawUsage, FloatType, Frustum, HalfFloatType, InstancedBufferAttribute, InstancedBufferGeometry,
  LinearFilter, LinearMipmapLinearFilter, Matrix4, Mesh, NearestFilter, NearestMipmapNearestFilter, OrthographicCamera, PlaneGeometry, RGBAFormat, RedFormat,
  RepeatWrapping, Scene, ShaderMaterial, UnsignedByteType, type Texture, Vector2, Vector3, Vector4, WebGLRenderTarget,
  type IUniform, type PerspectiveCamera, type PixelFormat, type TextureDataType, type WebGLRenderer,
} from 'three';
import { toHalf } from '../core/half';
import { hash2 } from '../core/noise';
import { BLEND_END, BLEND_START, INNER_SPAN, OUTER_SPAN, WIND_ANGLE } from '../config';
import { IS_MOBILE } from '../core/env';
import type { SharedUniforms } from '../render/lighting';
import { LOAD_QUALITY, type Quality } from '../render/quality';
import atmosphereGlsl from '../shaders/atmosphere.glsl?raw';
import detailGlsl from '../shaders/detail.glsl?raw';
import macroGlsl from '../shaders/macro.glsl?raw';
import noiseGlsl from '../shaders/noise.glsl?raw';
import reliefGlsl from '../shaders/relief.glsl?raw';
import sunShadowFrag from '../shaders/sunShadow.frag.glsl?raw';
import terrainFrag from '../shaders/terrain.frag.glsl?raw';
import terrainVert from '../shaders/terrain.vert.glsl?raw';
import { TRACK_FAR_SIZE, TRACK_FAR_SPAN, TRACK_NEAR_SPAN, type TrackField } from '../snow/trackField';
import { DETAIL_SPAN, type DetailTile } from './detailBake';
import { DETAIL_LAYERS, LAYER_IDS } from './detailLayers';
import type { BakedGrid } from './heightBake';
import { MORPH_START, PATCH_CELLS, TerrainQuadtree, type HeightBounds } from './quadtree';
import type { TerrainField } from './terrainField';

/** Capsules used for the skier's cast shadow (legs, torso, head, arms, skis). */
export const BODY_CAPSULES = 12;

/** Format a number as a GLSL float literal. */
const f = (n: number): string => (Number.isInteger(n) ? n.toFixed(1) : String(n));

export const CONSTANTS = `
#define INNER_SPAN ${f(INNER_SPAN)}
#define OUTER_SPAN ${f(OUTER_SPAN)}
#define BLEND_START ${f(BLEND_START)}
#define BLEND_END ${f(BLEND_END)}
#define PATCH_CELLS ${f(PATCH_CELLS)}
#define MORPH_START ${f(MORPH_START)}
#define GRAIN_SPAN ${f(DETAIL_SPAN.grain)}
#define ROCK_SPAN ${f(DETAIL_SPAN.rock)}
#define TRACK_TEXEL ${f(TRACK_NEAR_SPAN / LOAD_QUALITY.trackSize)}
#define TRACK_FAR_TEXEL ${f(TRACK_FAR_SPAN / TRACK_FAR_SIZE)}
#define BODY_CAPSULES ${BODY_CAPSULES}
#define WIND_COS ${f(Math.cos(WIND_ANGLE))}
#define WIND_SIN ${f(Math.sin(WIND_ANGLE))}
`;

/** GLSL lookup helpers for each entry of DETAIL_LAYERS. */
function layerGlsl(): string {
  return LAYER_IDS.map((id) => {
    const l = DETAIL_LAYERS[id];
    const c = f(Math.cos(l.angle));
    const s = f(Math.sin(l.angle));
    const k = f(l.scale / DETAIL_SPAN[l.tile]);
    const texel = DETAIL_SPAN[l.tile] / LOAD_QUALITY.detailSize / l.scale;
    return `
#define LAYER_AMP_${id} ${f(l.amp)}
vec2 layerUV_${id}(vec2 p) { return vec2(${c} * p.x + ${s} * p.y, -(${s}) * p.x + ${c} * p.y) * ${k}; }
/** World-space gradient of the layer from a texture sample. */
vec2 layerGrad_${id}(vec4 t) { return mat2(${c}, ${s}, -(${s}), ${c}) * t.yz * ${f(l.scale * l.amp)}; }
float layerLod_${id}(float spacing) { return max(0.0, log2(spacing / ${f(texel)})); }`;
  }).join('\n');
}

function dataTexture(
  data: Float32Array | Uint16Array | Uint8Array, size: number, format: PixelFormat, type: TextureDataType, filtered: boolean,
): DataTexture {
  const t = new DataTexture(data, size, size, format, type);
  t.magFilter = filtered ? LinearFilter : NearestFilter;
  t.minFilter = filtered ? LinearMipmapLinearFilter : NearestFilter;
  t.needsUpdate = true;
  return t;
}

/** Heights stay 32-bit; float mipmaps are built here because WebGL cannot filter them everywhere. */
function heightTexture(grid: BakedGrid): DataTexture {
  const t = dataTexture(grid.heights, grid.size, RedFormat, FloatType, false);
  t.minFilter = NearestMipmapNearestFilter; // only texelFetch reads this texture
  const mips = [{ data: grid.heights, width: grid.size, height: grid.size }];
  let src = grid.heights;
  for (let s = grid.size; s > 1; s = Math.floor(s / 2)) {
    const n = Math.floor(s / 2);
    const dst = new Float32Array(n * n);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * 2 * s + i * 2;
        dst[j * n + i] = (src[a] + src[a + 1] + src[a + s] + src[a + s + 1]) * 0.25;
      }
    }
    mips.push({ data: dst, width: n, height: n });
    src = dst;
  }
  t.mipmaps = mips as unknown as typeof t.mipmaps;
  return t;
}

/** One random value per cell; the shader blends them into smooth noise with a single fetch. */
function noiseTexture(): DataTexture {
  const n = 256;
  const data = Uint16Array.from({ length: n * n }, (_, i) => toHalf(hash2(i % n, Math.floor(i / n))));
  const t = dataTexture(data, n, RedFormat, HalfFloatType, true);
  t.minFilter = LinearFilter;
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

function detailTexture(tile: DetailTile): DataTexture {
  const t = dataTexture(tile.mips[0], tile.size, RGBAFormat, HalfFloatType, true);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = LOAD_QUALITY.anisotropy;
  t.mipmaps = tile.mips.map((data, i) => ({ data, width: tile.size >> i, height: tile.size >> i })) as unknown as typeof t.mipmaps;
  return t;
}

/** Min/max height pyramid over the quadtree, for frustum culling. */
class BoundsPyramid implements HeightBounds {
  private static readonly DEPTH = 9;
  private readonly levels: Float32Array[] = [];
  private readonly out: [number, number] = [0, 0];

  constructor(inner: BakedGrid, outer: BakedGrid) {
    const n = 2 ** BoundsPyramid.DEPTH;
    const cells = new Float32Array(n * n * 2);
    for (let i = 0; i < n * n; i++) {
      cells[i * 2] = Infinity;
      cells[i * 2 + 1] = -Infinity;
    }
    for (const g of [outer, inner]) {
      const step = g.span / g.size;
      for (let j = 0; j < g.size; j++) {
        const cj = Math.floor((((j + 0.5) * step - g.span / 2) / OUTER_SPAN + 0.5) * n);
        for (let i = 0; i < g.size; i++) {
          const ci = Math.floor((((i + 0.5) * step - g.span / 2) / OUTER_SPAN + 0.5) * n);
          const p = (cj * n + ci) * 2;
          const h = g.heights[j * g.size + i];
          if (h < cells[p]) cells[p] = h;
          if (h > cells[p + 1]) cells[p + 1] = h;
        }
      }
    }
    this.levels[BoundsPyramid.DEPTH] = cells;
    for (let d = BoundsPyramid.DEPTH - 1; d >= 0; d--) {
      const m = 2 ** d;
      const src = this.levels[d + 1];
      const dst = new Float32Array(m * m * 2);
      for (let j = 0; j < m; j++) {
        for (let i = 0; i < m; i++) {
          let lo = Infinity;
          let hi = -Infinity;
          for (let q = 0; q < 4; q++) {
            const p = ((j * 2 + (q >> 1)) * m * 2 + i * 2 + (q & 1)) * 2;
            lo = Math.min(lo, src[p]);
            hi = Math.max(hi, src[p + 1]);
          }
          dst[(j * m + i) * 2] = lo;
          dst[(j * m + i) * 2 + 1] = hi;
        }
      }
      this.levels[d] = dst;
    }
  }

  query(x: number, z: number, size: number): readonly [number, number] {
    const d = Math.min(BoundsPyramid.DEPTH, Math.round(Math.log2(OUTER_SPAN / size)));
    const n = 2 ** d;
    const i = Math.min(n - 1, Math.floor((x / OUTER_SPAN + 0.5) * n + 1e-6));
    const j = Math.min(n - 1, Math.floor((z / OUTER_SPAN + 0.5) * n + 1e-6));
    const p = (j * n + i) * 2;
    // Margin: smoothing reaches into neighbouring cells, and relief is added on top.
    const margin = 8 + (OUTER_SPAN / n) * 0.35;
    this.out[0] = this.levels[d][p] - margin;
    this.out[1] = this.levels[d][p + 1] + margin;
    return this.out;
  }
}

export class TerrainRenderer {
  readonly mesh: Mesh;
  readonly bodyA = Array.from({ length: BODY_CAPSULES }, () => new Vector4());
  readonly bodyB = Array.from({ length: BODY_CAPSULES }, () => new Vector3());

  /** Shadows of the mountains on the sea of clouds. */
  private readonly cloudShadow = new WebGLRenderTarget(512, 512, { depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter });
  readonly uniforms: Record<string, IUniform>;
  private readonly bounds: BoundsPyramid;
  private readonly instanceAttr: InstancedBufferAttribute;
  private readonly geometry = new InstancedBufferGeometry();
  private quadtree: TerrainQuadtree;
  private readonly shadowTargets: { target: WebGLRenderTarget; span: number }[];
  private readonly frustum = new Frustum();
  private readonly viewProj = new Matrix4();
  private readonly box = new Box3();

  constructor(field: TerrainField, shared: SharedUniforms, tracks: TrackField, sky: Texture) {
    this.bounds = new BoundsPyramid(field.inner, field.outer);

    const gradTex = (g: BakedGrid): DataTexture => {
      const t = dataTexture(g.gradient, g.size, RGBAFormat, HalfFloatType, true);
      t.generateMipmaps = true;
      t.anisotropy = LOAD_QUALITY.anisotropy;
      return t;
    };
    const maskTex = (g: BakedGrid): DataTexture => {
      const t = dataTexture(g.masks, g.size, RGBAFormat, UnsignedByteType, true);
      t.generateMipmaps = true;
      t.anisotropy = 4;
      return t;
    };
    const shadowTarget = (size: number): WebGLRenderTarget =>
      new WebGLRenderTarget(size, size, {
        depthBuffer: false, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
      });
    this.shadowTargets = [
      { target: shadowTarget(LOAD_QUALITY.shadowSize), span: INNER_SPAN },
      { target: shadowTarget(LOAD_QUALITY.shadowSize / 2), span: OUTER_SPAN },
    ];

    this.uniforms = {
      ...shared,
      uInnerHeight: { value: heightTexture(field.inner) },
      uOuterHeight: { value: heightTexture(field.outer) },
      uInnerGrad: { value: gradTex(field.inner) },
      uOuterGrad: { value: gradTex(field.outer) },
      uInnerMasks: { value: maskTex(field.inner) },
      uOuterMasks: { value: maskTex(field.outer) },
      uInnerShadow: { value: this.shadowTargets[0].target.texture },
      uOuterShadow: { value: this.shadowTargets[1].target.texture },
      uNoiseTex: { value: noiseTexture() },
      uSoftTex: { value: detailTexture(field.tiles.soft) },
      uSastrugiTex: { value: detailTexture(field.tiles.sastrugi) },
      uGrainTex: { value: detailTexture(field.tiles.grain) },
      uRockTex: { value: detailTexture(field.tiles.rock) },
      uTrackNear: { value: tracks.near.texture },
      uTrackFar: { value: tracks.far.texture },
      uTrackNearRect: { value: tracks.nearRect },
      uTrackFarRect: { value: tracks.farRect },
      uCloudShadow: { value: this.cloudShadow.texture },
      uLodCenter: { value: new Vector2() },
      uMicroSteps: { value: 0 },
      uGlints: { value: 0 },
      uRelief: { value: 0 },
      uSky: { value: sky },
      uBodyA: { value: this.bodyA },
      uBodyB: { value: this.bodyB },
    };

    const layers = layerGlsl();
    const material = new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: [CONSTANTS, macroGlsl, detailGlsl, layers, terrainVert].join('\n'),
      fragmentShader: [
        CONSTANTS, '#define NOISE_TEXTURE', `#define FACET_OCTAVES ${IS_MOBILE ? 4 : 5}`, noiseGlsl, atmosphereGlsl, reliefGlsl,
        'float outerWeight(vec2 p) { return smoothstep(BLEND_START, BLEND_END, max(abs(p.x), abs(p.y))); }',
        detailGlsl, layers, terrainFrag,
      ].join('\n'),
    });

    this.buildPatch();
    this.quadtree = this.makeQuadtree(3, 4);
    this.instanceAttr = new InstancedBufferAttribute(this.quadtree.instances, 4);
    this.instanceAttr.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('aPatch', this.instanceAttr);
    this.mesh = new Mesh(this.geometry, material);
    this.mesh.frustumCulled = false;
  }

  private buildPatch(): void {
    const n = PATCH_CELLS;
    const pos = new Float32Array((n + 1) * (n + 1) * 3);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.set([i, 0, j], (j * (n + 1) + i) * 3);
    const index: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const a = j * (n + 1) + i;
        const b = a + 1;
        const c = a + n + 1;
        const d = c + 1;
        // Alternate the diagonal so ridges do not lean one way.
        if ((i + j) & 1) index.push(a, c, b, b, c, d);
        else index.push(a, c, d, a, d, b);
      }
    }
    this.geometry.setAttribute('position', new BufferAttribute(pos, 3));
    this.geometry.setIndex(index);
  }

  private makeQuadtree(nearRatio: number, farRatio: number): TerrainQuadtree {
    return new TerrainQuadtree({ maxDepth: 14, nearRatio, farRatio }, this.bounds);
  }

  setQuality(q: Quality): void {
    this.quadtree = this.makeQuadtree(q.nearRatio, q.farRatio);
    this.uniforms.uMicroSteps.value = q.microSteps;
    this.uniforms.uGlints.value = q.glints;
    this.uniforms.uRelief.value = q.relief;
  }

  /** Re-bake mountain shadows; call whenever the sun moves. */
  bakeSunShadows(renderer: WebGLRenderer): void {
    const scene = new Scene();
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const quad = new PlaneGeometry(2, 2);
    const targets = [...this.shadowTargets.map((t) => ({ ...t, clouds: false })), { target: this.cloudShadow, span: OUTER_SPAN, clouds: true }];
    for (const { target, span, clouds } of targets) {
      const material = new ShaderMaterial({
        uniforms: {
          uSunDir: this.uniforms.uSunDir,
          uInnerHeight: this.uniforms.uInnerHeight,
          uOuterHeight: this.uniforms.uOuterHeight,
          uSpan: { value: span },
          uValleyCloudAlt: this.uniforms.uValleyCloudAlt,
        },
        defines: { SHADOW_SIZE: target.width, ...(clouds ? { ON_CLOUDS: 1 } : {}) },
        depthTest: false,
        depthWrite: false,
        vertexShader: 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: [CONSTANTS, macroGlsl, sunShadowFrag].join('\n'),
      });
      const mesh = new Mesh(quad, material);
      mesh.frustumCulled = false;
      scene.add(mesh);
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      scene.remove(mesh);
      material.dispose();
    }
    renderer.setRenderTarget(null);
    quad.dispose();
  }

  /** Select and upload the visible patches for this camera. */
  update(camera: PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProj);
    const { frustum, box, quadtree } = this;
    quadtree.update(camera.position.x, camera.position.z, (x0, y0, z0, x1, y1, z1) => {
      box.min.set(x0, y0, z0);
      box.max.set(x1, y1, z1);
      return frustum.intersectsBox(box);
    });
    (this.uniforms.uLodCenter.value as Vector2).set(camera.position.x, camera.position.z);
    this.instanceAttr.array = quadtree.instances;
    this.instanceAttr.clearUpdateRanges();
    this.instanceAttr.addUpdateRange(0, quadtree.count * 4);
    this.instanceAttr.needsUpdate = true;
    this.geometry.instanceCount = quadtree.count;
  }
}
