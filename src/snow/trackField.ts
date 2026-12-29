import {
  BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, DynamicDrawUsage, HalfFloatType, LinearFilter,
  LinearMipmapLinearFilter, MaxEquation, Mesh, OneFactor, OrthographicCamera, RGBAFormat, Scene, ShaderMaterial,
  Vector3, WebGLRenderTarget, type WebGLRenderer,
} from 'three';
import noiseGlsl from '../shaders/noise.glsl?raw';

/** World size covered by the two trench height maps around the skier. */
export const TRACK_NEAR_SPAN = 44;
export const TRACK_FAR_SPAN = 320;
export const TRACK_FAR_SIZE = 1024;

const MAX_QUADS = 7000;
const LIVE_QUADS = 2;
/** Birth time of tracks that never fade. */
const FOREVER = 1e9;

export interface TrenchPoint {
  x: number;
  z: number;
  /** Unit vector pointing to the right of the trench (world XZ). */
  rx: number;
  rz: number;
  halfWidth: number;
  depth: number;
  /** Snow pushed up on the left / right side, in metres. */
  bermL: number;
  bermR: number;
  /** -1..1: which side of the floor is cut deeper by the edge. */
  tilt: number;
  /** 0..1: how rough and chunky the disturbed snow is. */
  churn: number;
}

/**
 * Ski trenches as real relief. Every pass of a ski is kept as a ribbon; each frame the ribbons near
 * the skier are drawn top-down into two height maps, which displace and shade the terrain.
 * Redrawing instead of accumulating keeps the maps free of drift and lets them follow the skier.
 */
export class TrackField {
  readonly near: WebGLRenderTarget;
  readonly far: WebGLRenderTarget;
  readonly nearRect = new Vector3(0, 0, TRACK_NEAR_SPAN);
  readonly farRect = new Vector3(0, 0, TRACK_FAR_SPAN);

  private readonly frame = new Float32Array((MAX_QUADS + LIVE_QUADS) * 16); // centre xz, right xz
  private readonly shape = new Float32Array((MAX_QUADS + LIVE_QUADS) * 16); // u, half width, depth, birth
  private readonly side = new Float32Array((MAX_QUADS + LIVE_QUADS) * 16); // berm L, berm R, tilt, churn
  private readonly attrs: BufferAttribute[];
  private readonly geometry = new BufferGeometry();
  /** Tracks that were there before the run started; uploaded once per drop. */
  private readonly old: Mesh;
  private readonly material: ShaderMaterial;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private cursor = 0;
  private used = 0;

  constructor(nearSize: number) {
    const make = (size: number, mips: boolean): WebGLRenderTarget =>
      new WebGLRenderTarget(size, size, {
        type: HalfFloatType,
        format: RGBAFormat,
        minFilter: mips ? LinearMipmapLinearFilter : LinearFilter,
        magFilter: LinearFilter,
        generateMipmaps: mips,
        depthBuffer: false,
      });
    this.near = make(nearSize, true);
    this.far = make(TRACK_FAR_SIZE, true);

    this.attrs = [this.frame, this.shape, this.side].map((arr) => {
      const a = new BufferAttribute(arr, 4);
      a.setUsage(DynamicDrawUsage);
      return a;
    });
    this.geometry.setAttribute('aFrame', this.attrs[0]);
    this.geometry.setAttribute('aShape', this.attrs[1]);
    this.geometry.setAttribute('aSide', this.attrs[2]);
    const index = new Uint32Array((MAX_QUADS + LIVE_QUADS) * 6);
    for (let q = 0; q < MAX_QUADS + LIVE_QUADS; q++) index.set([0, 1, 2, 2, 1, 3].map((k) => q * 4 + k), q * 6);
    this.geometry.setIndex(new BufferAttribute(index, 1));

    this.material = new ShaderMaterial({
      uniforms: {
        uRect: { value: new Vector3() },
        uMinHalf: { value: 0 },
        uTime: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
      transparent: true,
      blending: CustomBlending,
      blendEquation: MaxEquation,
      blendEquationAlpha: MaxEquation,
      blendSrc: OneFactor,
      blendDst: OneFactor,
      side: DoubleSide,
      vertexShader: /* glsl */ `
        in vec4 aFrame;
        in vec4 aShape;
        in vec4 aSide;
        uniform vec3 uRect;
        uniform float uMinHalf;
        uniform float uTime;
        out vec2 vWorld;
        out float vAcross;
        out vec4 vSide;
        out vec3 vShape; // half width, outer half width, depth
        void main() {
          float fade = 1.0 - smoothstep(150.0, 260.0, uTime - aShape.w);
          float hw = max(aShape.y, uMinHalf);
          // A trench narrower than a texel is widened and made shallower to keep its volume.
          float keep = fade * aShape.y / hw;
          float outer = hw * 1.25 + 0.03 + 2.4 * max(aSide.x, aSide.y) + uMinHalf;
          vAcross = aShape.x * outer;
          vec2 p = aFrame.xy + aFrame.zw * vAcross;
          vWorld = p;
          vShape = vec3(hw, outer, aShape.z * keep);
          vSide = vec4(aSide.xy * keep, aSide.z, aSide.w * fade);
          gl_Position = vec4((p - uRect.xy) / uRect.z * 2.0, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        ${noiseGlsl}
        in vec2 vWorld;
        in float vAcross;
        in vec4 vSide;
        in vec3 vShape;
        void main() {
          float churn = vSide.w;
          // Turned and bent, or the noise grid shows as a tyre tread along a straight run.
          vec2 lp = mat2(0.83, 0.56, -0.56, 0.83) * vWorld + (vec2(vnoise(vWorld * 2.3), vnoise(vWorld * 2.3 + 31.0)) - 0.5) * 0.5;
          float lumps = vnoise(lp * 3.9) * 0.62 + vnoise(mat2(0.42, 0.91, -0.91, 0.42) * lp * 9.7) * 0.38;
          float hw = vShape.x;
          float x = vAcross + (lumps - 0.5) * 0.035 * (0.3 + churn);
          float ax = abs(x);
          float wall = 1.0 - smoothstep(hw * 0.55, hw * 1.15 + 0.012, ax);
          // The base drags loose grains along: streaks in the direction of travel, no finer than the map can hold.
          float scrape = vnoise(vec2(vAcross * 21.0 + 2.5 * vnoise(vWorld * 0.9), 3.0));
          float depth = vShape.z * wall * (1.0 + 0.4 * vSide.z * clamp(x / hw, -1.0, 1.0)) * (1.0 - 0.22 * churn * lumps) * (0.72 + 0.50 * scrape);
          float bermSide = mix(vSide.x, vSide.y, smoothstep(-0.02, 0.02, x));
          float ramp = smoothstep(hw * 0.86, hw * 1.16 + 0.015, ax);
          float fall = clamp((vShape.y - ax) / max(vShape.y - hw * 1.1, 1e-3), 0.0, 1.0);
          float berm = bermSide * ramp * fall * fall * (3.0 - 2.0 * fall) * mix(1.0, 0.25 + 1.6 * lumps * lumps, 0.35 + 0.65 * churn);
          float mark = churn * step(ax, vShape.y) * max(wall * 0.5, ramp * fall);
          gl_FragColor = vec4(max(depth, 0.0), max(berm, 0.0), mark, 1.0);
        }
      `,
    });
    const mesh = new Mesh(this.geometry, this.material);
    this.old = new Mesh(new BufferGeometry(), this.material);
    for (const m of [mesh, this.old]) {
      m.frustumCulled = false;
      this.scene.add(m);
    }
  }

  private static fill(
    into: readonly Float32Array[], quad: number, a: TrenchPoint, b: TrenchPoint, birthA: number, birthB: number,
  ): void {
    const [frame, shape, side] = into;
    for (let k = 0; k < 4; k++) {
      const p = k < 2 ? a : b;
      const o = quad * 16 + k * 4;
      frame.set([p.x, p.z, p.rx, p.rz], o);
      shape.set([k & 1 ? 1 : -1, p.halfWidth, p.depth, k < 2 ? birthA : birthB], o);
      side.set([p.bermL, p.bermR, p.tilt, p.churn], o);
    }
  }

  /** Replace the tracks left by earlier skiers. */
  setOld(segments: readonly (readonly [TrenchPoint, TrenchPoint])[]): void {
    const arrays = [0, 1, 2].map(() => new Float32Array(segments.length * 16));
    const index = new Uint32Array(segments.length * 6);
    segments.forEach(([a, b], q) => {
      TrackField.fill(arrays, q, a, b, FOREVER, FOREVER);
      index.set([0, 1, 2, 2, 1, 3].map((k) => q * 4 + k), q * 6);
    });
    const geometry = new BufferGeometry();
    ['aFrame', 'aShape', 'aSide'].forEach((name, i) => geometry.setAttribute(name, new BufferAttribute(arrays[i], 4)));
    geometry.setIndex(new BufferAttribute(index, 1));
    this.old.geometry.dispose();
    this.old.geometry = geometry;
  }

  private write(quad: number, a: TrenchPoint, b: TrenchPoint, birthA: number, birthB: number): void {
    const base = quad * 16;
    TrackField.fill([this.frame, this.shape, this.side], quad, a, b, birthA, birthB);
    for (const attr of this.attrs) {
      attr.addUpdateRange(base, 16);
      attr.needsUpdate = true;
    }
  }

  /** Append a finished piece of trench. */
  addSegment(a: TrenchPoint, b: TrenchPoint, birthA: number, birthB: number): void {
    this.write(LIVE_QUADS + this.cursor, a, b, birthA, birthB);
    this.cursor = (this.cursor + 1) % MAX_QUADS;
    this.used = Math.min(MAX_QUADS, this.used + 1);
  }

  /** The dent directly under each ski, updated every frame. */
  setLive(ski: 0 | 1, tail: TrenchPoint, tip: TrenchPoint, now: number): void {
    this.write(ski, tail, tip, now, now);
  }

  clear(): void {
    this.cursor = 0;
    this.used = 0;
  }

  render(renderer: WebGLRenderer, centerX: number, centerZ: number, now: number): void {
    const prev = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    const clearAlpha = renderer.getClearAlpha();
    renderer.setClearAlpha(0);
    renderer.autoClear = true;
    this.geometry.setDrawRange(0, (LIVE_QUADS + this.used) * 6);
    const u = this.material.uniforms;
    u.uTime.value = now;
    for (const [target, rect] of [[this.near, this.nearRect], [this.far, this.farRect]] as const) {
      // Snap to whole texels so the relief does not crawl while moving.
      const texel = rect.z / target.width;
      rect.x = Math.round(centerX / texel) * texel;
      rect.y = Math.round(centerZ / texel) * texel;
      (u.uRect.value as Vector3).copy(rect);
      u.uMinHalf.value = target === this.far ? texel * 0.8 : 0;
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
    }
    renderer.setRenderTarget(prev);
    renderer.autoClear = autoClear;
    renderer.setClearAlpha(clearAlpha);
  }
}
