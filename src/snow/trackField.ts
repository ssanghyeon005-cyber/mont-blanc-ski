import {
  BufferAttribute, CustomBlending, DoubleSide, DynamicDrawUsage, HalfFloatType, InstancedBufferAttribute,
  InstancedBufferGeometry, LinearFilter, LinearMipmapLinearFilter, MaxEquation, Mesh, OneFactor, OrthographicCamera,
  RGBAFormat, Scene, ShaderMaterial, Vector3, WebGLRenderTarget, type WebGLRenderer,
} from 'three';
import noiseGlsl from '../shaders/noise.glsl?raw';

/** World size covered by the two height maps around the skier: fine enough for the outline of a ski, and the rest. */
export const TRACK_NEAR_SPAN = 26;
export const TRACK_FAR_SPAN = 130;
export const TRACK_FAR_SIZE = 1024;

const MAX_STAMPS = 6000;
const LIVE = 2;
const ATTRIBUTES = ['aPose', 'aMove', 'aCut', 'aRim'] as const;
/** Birth time of tracks that never fade. */
const FOREVER = 1e9;

/** One ski (or boot) pressed into the snow while it slides from where it was a moment ago to where it is now. */
export interface Stamp {
  /** Centre now. */
  x: number;
  z: number;
  /** Direction the ski points in (unit, world XZ). */
  fx: number;
  fz: number;
  /** How far the centre came since the last stamp. */
  dx: number;
  dz: number;
  halfLength: number;
  halfWidth: number;
  /** Depth under the edge that carries the weight, in metres. */
  depth: number;
  /** Sideways slope of the base: 0 = flat on the snow, positive = rolled onto the right edge. */
  tilt: number;
  /** Snow pushed up on the left / right side, in metres. */
  bermL: number;
  bermR: number;
  /** 0..1: how rough and chunky the disturbed snow is. */
  churn: number;
  /** How far the ski turned since the last stamp (rad, left positive): tips and tails sweep over the snow. */
  turn: number;
  /** Height of the snow piled up in front of the side the ski is pushed towards, in metres. */
  plough: number;
}

/**
 * Ski tracks as real relief. Every pass keeps the ski's outline, direction and edge angle; each frame the
 * stamps near the skier are drawn top-down into two height maps, which displace and shade the terrain. So a
 * straight run leaves two flat grooves, a carve a narrow cut that is deep on one side, a skid a wide scrape, and
 * skis turned on the spot shave out a round hollow with the snow pushed up around it.
 * Redrawing instead of accumulating keeps the maps free of drift and lets them follow the skier.
 */
export class TrackField {
  readonly near: WebGLRenderTarget;
  readonly far: WebGLRenderTarget;
  readonly nearRect = new Vector3(0, 0, TRACK_NEAR_SPAN);
  readonly farRect = new Vector3(0, 0, TRACK_FAR_SPAN);

  private readonly pool = TrackField.allocate(LIVE + MAX_STAMPS, true);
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

    this.material = new ShaderMaterial({
      uniforms: {
        uRect: { value: new Vector3() },
        uTexel: { value: 0 },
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
        in vec4 aPose; // centre xz, direction xz
        in vec4 aMove; // travel xz, half length, half width
        in vec4 aCut; // depth, tilt, churn, birth
        in vec4 aRim; // berm left, berm right, plough, turn
        uniform vec3 uRect;
        uniform float uTexel;
        uniform float uTime;
        out vec2 vWorld;
        out vec2 vLocal; // along and across the ski
        flat out vec3 vMove;
        flat out vec2 vHalf;
        flat out vec3 vCut;
        flat out vec3 vRim;
        void main() {
          float fade = 1.0 - smoothstep(150.0, 260.0, uTime - aCut.w);
          vec2 fwd = aPose.zw, right = vec2(-fwd.y, fwd.x);
          // A groove narrower than the map can hold is widened and made shallower to keep its volume.
          float hw = max(aMove.w, uTexel * 0.75);
          float keep = fade * aMove.w / hw;
          vHalf = vec2(max(aMove.z, uTexel), hw);
          vMove = vec3(dot(aMove.xy, fwd), dot(aMove.xy, right), aRim.w);
          vCut = vec3(aCut.x * keep, aCut.y * keep, aCut.z * fade);
          vRim = aRim.xyz * keep;
          vec2 margin = vHalf + 0.06 + uTexel + 2.6 * max(aRim.z, max(aRim.x, aRim.y));
          margin.y += abs(aRim.w) * vHalf.x;
          vec2 lo = min(vec2(0.0), -vMove.xy) - margin, hi = max(vec2(0.0), -vMove.xy) + margin;
          vLocal = mix(lo, hi, position.xy);
          vWorld = aPose.xy + fwd * vLocal.x + right * vLocal.y;
          gl_Position = vec4((vWorld - uRect.xy) / uRect.z * 2.0, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        ${noiseGlsl}
        uniform float uTexel;
        in vec2 vWorld;
        in vec2 vLocal;
        flat in vec3 vMove;
        flat in vec2 vHalf;
        flat in vec3 vCut;
        flat in vec3 vRim;
        void main() {
          // The way this part of the ski came: turning, the tips and tails swing out sideways.
          float reachAlong = clamp(vLocal.x, -vHalf.x, vHalf.x);
          vec2 move = vec2(vMove.x, vMove.y - vMove.z * reachAlong);
          float widest = abs(vMove.y) + abs(vMove.z) * vHalf.x;
          float pivot = abs(vMove.z) * vHalf.x / (widest + 0.25 * abs(vMove.x) + 1e-4); // 1 = turns on the spot
          // Where along its slide the ski came closest to this point; squeezed lengthwise, a ski is nearly round.
          vec2 squeeze = vec2(vHalf.y / vHalf.x, 1.0);
          vec2 back = -move * squeeze;
          float t = clamp(dot(vLocal * squeeze, back) / max(dot(back, back), 1e-8), 0.0, 1.0);
          vec2 q = vLocal + move * t;
          float swung = vMove.z * t;
          q.x += (vLocal.y + vMove.y * t) * swung - 0.5 * q.x * swung * swung; // the tips run on a circle, not on its chords

          vec2 bent = mat2(0.83, 0.56, -0.56, 0.83) * vWorld;
          float lumps = vnoise(bent * 5.3) * 0.58 + vnoise(mat2(0.42, 0.91, -0.91, 0.42) * bent * 13.0) * 0.42;
          float churn = vCut.z;
          float slid = abs(move.y) / (abs(move.y) + 0.25 * abs(move.x) + 0.02); // 0 = runs along its length, 1 = thrown sideways
          // Thrown sideways, half a ski's width beyond the end of a slide belongs to the slide that carries on from
          // there: follow the same line, or every joint shows as a step across the scrape.
          float along = q.x - slid * q.y * move.x * move.y / (move.y * move.y + 0.02 * move.x * move.x + 1e-6);
          float s = along / vHalf.x;
          // Outline of a ski: narrow in the middle, wide shoulders, round shovel and tail. (A boot is round all over.)
          float boot = clamp(1.6 * vHalf.y / vHalf.x, 0.0, 0.6);
          float front = max(0.16, boot), heel = max(0.07, boot);
          float shovel = clamp((s - 1.0 + front) / front, 0.0, 1.0), tail = clamp((-s - 1.0 + heel) / heel, 0.0, 1.0);
          float w = vHalf.y * (0.86 + 0.14 * s * s) * sqrt(max(0.0, 1.0 - shovel * shovel)) * sqrt(max(0.0, 1.0 - 0.8 * tail * tail));
          float x = q.y + (lumps - 0.5) * 0.022 * churn;
          float soft = 0.009 + 0.012 * churn + uTexel * 0.5;
          float ends = 1.0 - smoothstep(-soft, soft, abs(along) - vHalf.x);

          float side = vCut.y >= 0.0 ? 1.0 : -1.0;
          float slope = abs(vCut.y);
          float fromEdge = w - side * x; // from the edge that carries the weight towards the other one
          float width = min(2.0 * w, slope > 1e-3 ? vCut.x / slope : 9.0);
          width = mix(width, 2.0 * w, slid);
          // The tip and tail bend up and press less; thrown sideways, the scrape peters out towards them.
          float fadeFrom = mix(mix(0.62, 0.30 + 0.35 * lumps, slid), 0.74 + 0.16 * lumps, pivot);
          float press = 1.0 - mix(0.65, 1.0, max(slid, pivot)) * smoothstep(fadeFrom, 1.0, abs(s));
          float floorDepth = mix(max(0.0, vCut.x - slope * max(fromEdge, 0.0)), vCut.x, slid);
          float wall = smoothstep(-soft, soft, fromEdge) * (1.0 - smoothstep(-soft, soft, fromEdge - width)) * ends;
          // Thrown sideways, every nick along the edge draws its own line in the direction of travel.
          float lines = vnoise(vec2(along * 9.0, 3.0)) * 0.6 + vnoise(vec2(along * 23.0, 9.0)) * 0.4;
          float depth = floorDepth * press * wall * mix(1.0, 0.72 + 0.50 * lines, slid) * (1.0 - 0.30 * churn * lumps);

          // The snow that had to go somewhere: a rim along both sides, crumbly where much was moved.
          float engaged = side > 0.0 ? vRim.y : vRim.x, open = side > 0.0 ? vRim.x : vRim.y;
          bool edgeSide = fromEdge < width * 0.5;
          float o = edgeSide ? -fromEdge : fromEdge - width;
          float height = edgeSide ? engaged : open;
          // Pushed sideways, the ski shoves a pile of snow along in front of it.
          float ahead = (edgeSide ? side : -side) * move.y;
          height = max(height, vRim.z * smoothstep(0.0, 0.7, ahead / (widest + 1e-4)) * (1.0 - t));
          // Not at the very ends, where the next sweep would not clear it away: that would leave a comb of ridges.
          height *= 1.0 - max(slid, pivot) * smoothstep(0.45, 0.8, abs(s));
          float reach = 0.028 + uTexel * 0.5 + 2.4 * height;
          float slopeOut = clamp(1.0 - o / reach, 0.0, 1.0);
          float rim = height * smoothstep(-soft, soft, o) * slopeOut * slopeOut * ends * press * mix(1.0, 0.35 + 1.3 * lumps, 0.25 + 0.75 * churn);
          // Tips and tails swept round and round leave a low ring of crumbs at the end of their reach.
          float beyond = abs(along) - vHalf.x;
          float ring = vRim.z * 0.55 * pivot * smoothstep(-0.02, 0.04, beyond) * (0.3 + 1.4 * lumps);
          float ringOut = clamp(1.0 - beyond / (0.06 + 2.0 * vRim.z), 0.0, 1.0);
          rim = max(rim, ring * ringOut * ringOut * (1.0 - smoothstep(0.6, 1.6, abs(q.y) / vHalf.y)));
          float mark = churn * max(wall * (0.25 + 0.55 * slid), smoothstep(0.0, 0.004, rim));
          gl_FragColor = vec4(max(depth, 0.0), max(rim, 0.0), mark, step(1e-4, wall + rim));
        }
      `,
    });
    this.old = new Mesh(TrackField.allocate(1, false), this.material);
    this.old.visible = false;
    for (const m of [new Mesh(this.pool, this.material), this.old]) {
      m.frustumCulled = false;
      this.scene.add(m);
    }
  }

  private static allocate(count: number, dynamic: boolean): InstancedBufferGeometry {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]), 3));
    geometry.setIndex([0, 1, 2, 2, 1, 3]);
    for (const name of ATTRIBUTES) {
      const attr = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
      if (dynamic) attr.setUsage(DynamicDrawUsage);
      geometry.setAttribute(name, attr);
    }
    return geometry;
  }

  private static write(geometry: InstancedBufferGeometry, i: number, s: Stamp, birth: number): void {
    const values = [s.x, s.z, s.fx, s.fz, s.dx, s.dz, s.halfLength, s.halfWidth, s.depth, s.tilt, s.churn, birth, s.bermL, s.bermR, s.plough, s.turn];
    ATTRIBUTES.forEach((name, k) => {
      const attr = geometry.getAttribute(name) as InstancedBufferAttribute;
      attr.set(values.slice(k * 4, k * 4 + 4), i * 4);
      attr.addUpdateRange(i * 4, 4);
      attr.needsUpdate = true;
    });
  }

  /** Replace the tracks left by earlier skiers. */
  setOld(stamps: readonly Stamp[]): void {
    this.old.geometry.dispose();
    const geometry = TrackField.allocate(Math.max(1, stamps.length), false);
    stamps.forEach((s, i) => TrackField.write(geometry, i, s, FOREVER));
    for (const name of ATTRIBUTES) (geometry.getAttribute(name) as InstancedBufferAttribute).clearUpdateRanges();
    geometry.instanceCount = stamps.length;
    this.old.geometry = geometry;
    this.old.visible = stamps.length > 0;
  }

  /** Leave a stamp in the snow. */
  add(stamp: Stamp, now: number): void {
    TrackField.write(this.pool, LIVE + this.cursor, stamp, now);
    this.cursor = (this.cursor + 1) % MAX_STAMPS;
    this.used = Math.min(MAX_STAMPS, this.used + 1);
  }

  /** The dent directly under each ski, updated every frame. */
  setLive(ski: 0 | 1, stamp: Stamp, now: number): void {
    TrackField.write(this.pool, ski, stamp, now);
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
    this.pool.instanceCount = LIVE + this.used;
    const u = this.material.uniforms;
    u.uTime.value = now;
    for (const [target, rect] of [[this.near, this.nearRect], [this.far, this.farRect]] as const) {
      // Snap to whole texels so the relief does not crawl while moving.
      const texel = rect.z / target.width;
      rect.x = Math.round(centerX / texel) * texel;
      rect.y = Math.round(centerZ / texel) * texel;
      (u.uRect.value as Vector3).copy(rect);
      u.uTexel.value = texel;
      renderer.setRenderTarget(target);
      renderer.render(this.scene, this.camera);
    }
    renderer.setRenderTarget(prev);
    renderer.autoClear = autoClear;
    renderer.setClearAlpha(clearAlpha);
  }
}
