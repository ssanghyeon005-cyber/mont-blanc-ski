import {
  BufferAttribute, BufferGeometry, Color, CustomBlending, DataTexture, DynamicDrawUsage, IcosahedronGeometry, InstancedMesh, LinearFilter,
  LinearMipmapLinearFilter, Matrix4, MeshStandardMaterial, OneFactor, OneMinusSrcAlphaFactor, Points, Quaternion, RGBAFormat, ShaderMaterial,
  Vector3, type IUniform,
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { IS_MOBILE } from '../core/env';
import { clamp, smoothstep } from '../core/math';
import { tilePerlin } from '../core/noise';
import type { PhysxWorld } from '../physx/world';
import type { SharedUniforms } from '../render/lighting';
import type { TerrainField } from '../terrain/terrainField';

export interface SprayOptions {
  color: number;
  sizeMin: number;
  sizeMax: number;
  lifeMin: number;
  lifeMax: number;
  alpha: number;
  spread?: number;
  jitter?: number;
}

const MAX_SMOKE = IS_MOBILE ? 460 : 1100;
const MAX_CRYSTALS = IS_MOBILE ? 9000 : 20000;
/** Anything larger than this is a cloud of snow dust, not a crystal. */
const SMOKE_SIZE = 0.08;
/** Exposure time of the virtual camera: what turns fast crystals into streaks. */
const SHUTTER = 1 / 240;

/**
 * Four puffs of snow dust, computed at load. RG = slope of the billows (for lighting), B = thickness,
 * A = the order in which the puff dissolves.
 */
function puffAtlas(): DataTexture {
  const cell = 128;
  const size = cell * 2;
  const height = new Float32Array(size * size);
  const order = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      const n = (f: number, seed: number, du = 0, dv = 0): number => tilePerlin((u + du) * f, (v + dv) * f, f, f, seed);
      // Domain warping curls the billows; ridged octaves give the torn, wispy rim of thrown powder.
      const wu = n(6, 61) * 0.05 + n(14, 62) * 0.018;
      const wv = n(6, 63) * 0.05 + n(14, 64) * 0.018;
      let billow = 0;
      let amp = 0.5;
      for (const [f, seed] of [[7, 65], [15, 66], [31, 67], [63, 68]]) {
        billow += (1 - Math.abs(n(f, seed, wu, wv)) * 2.1) * amp;
        amp *= 0.55;
      }
      const x = ((i % cell) + 0.5) / cell * 2 - 1;
      const y = ((j % cell) + 0.5) / cell * 2 - 1;
      const r = Math.hypot(x, y) + n(9, 69) * 0.22;
      const body = 1 - smoothstep(0.1, 0.94, r);
      const rim = 1 - smoothstep(0.8, 0.98, Math.hypot(x, y));
      const p = j * size + i;
      height[p] = body * (0.45 + 0.75 * billow) * rim;
      order[p] = clamp(0.5 + 0.42 * billow + n(90, 70) * 0.35, 0, 1);
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const p = j * size + i;
      const dx = (height[j * size + Math.min(size - 1, i + 2)] - height[j * size + Math.max(0, i - 2)]) * 6;
      const dy = (height[Math.min(size - 1, j + 2) * size + i] - height[Math.max(0, j - 2) * size + i]) * 6;
      data[p * 4] = clamp(0.5 - dx * 0.5, 0, 1) * 255;
      data[p * 4 + 1] = clamp(0.5 - dy * 0.5, 0, 1) * 255;
      data[p * 4 + 2] = clamp(height[p], 0, 1) * 255;
      data[p * 4 + 3] = order[p] * 255;
    }
  }
  const t = new DataTexture(data, size, size, RGBAFormat);
  t.magFilter = LinearFilter;
  t.minFilter = LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

const SUNLIGHT = /* glsl */ `
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform float uLocalSun;
  uniform vec3 uShadowSky;
  uniform vec3 uSkyHorizon;
  uniform float uStorm;
  /** Snow in the air scatters mostly forward: it blazes against the sun and is plain white away from it. */
  float phase(float c) { return 0.84 + 0.10 * c * c + 1.75 * pow(max(c, 0.0), 8.0); }
  vec3 sunLight() { return uSunColor * uSunIntensity * uLocalSun * mix(1.0, 0.45, uStorm); }
  // Airborne snow is lit from every side, by the sky above and the white slope below: brighter and less blue than the ground.
  vec3 skyLight() {
    vec3 c = mix(uShadowSky, uSkyHorizon, 0.5);
    return mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 0.36) * (1.22 + 0.55 * uStorm);
  }
`;

const SMOKE_VERT = /* glsl */ `
  in vec4 aInfo; // size, alpha, seed, age
  in vec3 aColor;
  uniform float uViewport;
  uniform vec3 uSunDir;
  out vec4 vInfo;
  out vec3 vColor;
  out float vForward;
  out vec3 vSun;
  void main() {
    vColor = aColor;
    vec4 mv = viewMatrix * vec4(position, 1.0);
    float d = max(0.05, -mv.z);
    float px = aInfo.x * projectionMatrix[1][1] * uViewport * 0.5 / d;
    // Puffs that drift into the lens fade out instead of whiting out the screen.
    float near = smoothstep(0.35, 1.5, d);
    float limit = uViewport * 0.42;
    vInfo = vec4(px, aInfo.y * near * clamp(px * 0.5, 0.0, 1.0), aInfo.zw);
    vForward = dot(normalize(position - cameraPosition), uSunDir);
    vSun = (viewMatrix * vec4(uSunDir, 0.0)).xyz;
    gl_PointSize = clamp(px, 1.0, limit);
    gl_Position = projectionMatrix * mv;
    // Depth-test puffs by their near side, or the slope slices them with a hard straight edge.
    vec4 front = projectionMatrix * vec4(mv.xy, mv.z + min(aInfo.x * 0.6, d * 0.6), 1.0);
    gl_Position.z = front.z / front.w * gl_Position.w;
  }
`;
const SMOKE_FRAG = /* glsl */ `
  ${SUNLIGHT}
  uniform sampler2D uAtlas;
  in vec4 vInfo;
  in vec3 vColor;
  in float vForward;
  in vec3 vSun;
  void main() {
    float seed = vInfo.z * 64.0;
    float turn = fract(seed) * 6.28318 + vInfo.w * (fract(seed * 7.3) - 0.5) * 1.2;
    float c = cos(turn), s = sin(turn);
    vec2 q = mat2(c, -s, s, c) * (gl_PointCoord * 2.0 - 1.0);
    if (dot(q, q) > 0.98) discard;
    vec2 tile = vec2(mod(floor(seed), 2.0), mod(floor(seed * 0.5), 2.0));
    vec4 t = texture(uAtlas, (tile + q * 0.49 + 0.5) * 0.5);
    // Thin parts vanish first, so a puff tears into wisps as it ages.
    float left = t.b * smoothstep(vInfo.w * 1.05 - 0.12, vInfo.w * 1.05 + 0.32, t.a);
    float alpha = left * vInfo.y;
    if (alpha < 0.003) discard;
    vec2 n2 = transpose(mat2(c, -s, s, c)) * (t.rg * 2.0 - 1.0);
    vec3 n = vec3(n2.x, -n2.y, 0.0);
    float lit = clamp(0.84 + 0.32 * dot(n, vSun), 0.4, 1.2);
    // Dense cores shade themselves; thin edges let the light through.
    float through = mix(1.0, 0.80, t.b);
    vec3 col = vColor * (sunLight() * lit * phase(vForward) * through + skyLight() * (0.92 + 0.14 * n.y));
    gl_FragColor = vec4(col * alpha, alpha);
  }
`;

const CRYSTAL_VERT = /* glsl */ `
  in vec4 aInfo;
  in vec3 aColor;
  in vec3 aVel;
  uniform float uViewport;
  uniform vec2 uAspect;
  uniform vec3 uSunDir;
  uniform vec3 uCamVel;
  uniform float uTime;
  out vec3 vShape; // radius, half length of the streak, half size of the sprite: all in pixels
  out vec2 vDir;
  out vec4 vTint;
  void main() {
    vec4 mv = viewMatrix * vec4(position, 1.0);
    float d = max(0.05, -mv.z);
    float scale = projectionMatrix[1][1] * uViewport * 0.5;
    gl_Position = projectionMatrix * mv;
    // How far the crystal travels across the frame while the shutter is open.
    vec3 vel = mat3(viewMatrix) * (aVel - uCamVel);
    vec2 path = (vel.xy + mv.xy / d * vel.z) / d * scale * ${SHUTTER.toFixed(5)};
    float len = length(path);
    float r = aInfo.x * 0.5 * scale / d;
    // Crystals right in front of the lens are out of focus.
    float defocus = max(0.0, 1.0 / d - 0.9) * scale * 0.0035;
    float drawn = max(0.6, r + defocus);
    float halfLen = min(len * 0.5, uViewport * 0.05);
    // Light is spread over the whole streak or bokeh disc, never multiplied by it.
    float area = 3.14159 * r * r + 0.12;
    float spread = 3.14159 * drawn * drawn + 4.0 * drawn * halfLen;
    float alpha = aInfo.y * clamp(area * 2.2 / spread, 0.03, 1.0) * smoothstep(0.12, 0.4, d);
    float forward = dot(normalize(position - cameraPosition), uSunDir);
    // Tumbling facets flash when they line up with the sun.
    float spin = sin(uTime * (7.0 + 19.0 * aInfo.z) + aInfo.z * 251.0);
    float flash = smoothstep(0.93, 1.0, spin);
    vTint = vec4(aColor, alpha);
    vShape = vec3(drawn, halfLen, drawn * 1.6 + halfLen + 1.0);
    vDir = len > 0.01 ? vec2(path.x, -path.y) / len : vec2(1.0, 0.0);
    vTint.rgb *= 1.0 + flash * 1.7 * step(0.0, uSunDir.y);
    vLight = vec2(forward, flash);
    gl_PointSize = min(vShape.z * 2.0, 255.0);
  }
`.replace('out vec4 vTint;', 'out vec4 vTint;\n  out vec2 vLight;').replace('  uniform vec2 uAspect;\n', '');
const CRYSTAL_FRAG = /* glsl */ `
  ${SUNLIGHT}
  in vec3 vShape;
  in vec2 vDir;
  in vec4 vTint;
  in vec2 vLight;
  void main() {
    vec2 q = (gl_PointCoord - 0.5) * 2.0 * vShape.z;
    q -= vDir * clamp(dot(q, vDir), -vShape.y, vShape.y);
    float r = length(q) / (vShape.x + 0.5);
    float a = vTint.a * exp(-2.6 * r * r) * (1.0 - smoothstep(0.8, 1.6, r));
    if (a < 0.004) discard;
    vec3 col = vTint.rgb * (sunLight() * phase(vLight.x) * 1.15 + skyLight());
    gl_FragColor = vec4(col * a, a);
  }
`;

/** One ring buffer of particles, drawn as point sprites. */
class Pool {
  readonly points: Points;
  readonly pos: Float32Array;
  readonly vel: Float32Array;
  readonly life: Float32Array;
  readonly maxLife: Float32Array;
  readonly baseSize: Float32Array;
  readonly baseAlpha: Float32Array;
  /** size, alpha, random seed, age 0..1 */
  readonly info: Float32Array;
  readonly color: Float32Array;
  readonly material: ShaderMaterial;
  private readonly attrs: BufferAttribute[];
  private cursor = 0;

  constructor(readonly max: number, uniforms: Record<string, IUniform>, vertexShader: string, fragmentShader: string, order: number) {
    this.pos = new Float32Array(max * 3).fill(-9999);
    this.vel = new Float32Array(max * 3);
    this.life = new Float32Array(max);
    this.maxLife = new Float32Array(max);
    this.baseSize = new Float32Array(max);
    this.baseAlpha = new Float32Array(max);
    this.info = new Float32Array(max * 4);
    this.color = new Float32Array(max * 3);
    const geo = new BufferGeometry();
    const named: [string, BufferAttribute][] = [
      ['position', new BufferAttribute(this.pos, 3)], ['aInfo', new BufferAttribute(this.info, 4)],
      ['aColor', new BufferAttribute(this.color, 3)], ['aVel', new BufferAttribute(this.vel, 3)],
    ];
    for (const [name, a] of named) geo.setAttribute(name, a.setUsage(DynamicDrawUsage) as BufferAttribute);
    this.attrs = named.map(([, a]) => a);
    // Premultiplied: overlapping dust brightens smoothly instead of darkening at its edges.
    this.material = new ShaderMaterial({
      uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false,
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    });
    this.points = new Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = order;
  }

  next(): number {
    const i = this.cursor;
    this.cursor = (i + 1) % this.max;
    return i;
  }

  upload(): void {
    for (const a of this.attrs) a.needsUpdate = true;
  }
}

/** Everything the skis and the wind put into the air: soft lit dust, and sharp crystals that streak and glitter. */
export class SnowSpray {
  readonly points: Points[];
  private readonly smoke: Pool;
  private readonly crystals: Pool;
  private readonly viewport = { value: 800 };
  private readonly camVel = { value: new Vector3() };
  private readonly tmp = new Color();
  /** With PhysX around, grains land on its ground and slide on down the slope. */
  private world: PhysxWorld | null = null;

  constructor(shared: SharedUniforms) {
    const uniforms = { ...shared, uViewport: this.viewport, uCamVel: this.camVel };
    this.smoke = new Pool(MAX_SMOKE, { ...uniforms, uAtlas: { value: puffAtlas() } }, SMOKE_VERT, SMOKE_FRAG, 3);
    this.crystals = new Pool(MAX_CRYSTALS, uniforms, CRYSTAL_VERT, CRYSTAL_FRAG, 4);
    this.points = [this.smoke.points, this.crystals.points];
  }

  useWorld(world: PhysxWorld | null): void {
    this.world = world;
  }

  setViewport(heightPx: number): void {
    this.viewport.value = heightPx;
  }

  /** `carry` is the motion shared by every particle, `thrown` the part that varies from one to the next. */
  emit(
    x: number, y: number, z: number, carry: readonly [number, number, number], thrown: readonly [number, number, number], count: number,
    o: SprayOptions,
  ): void {
    const spread = o.spread ?? 0.3;
    const jitter = o.jitter ?? 2.4;
    const pool = o.sizeMax > SMOKE_SIZE ? this.smoke : this.crystals;
    this.tmp.setHex(o.color);
    for (let n = 0; n < count; n++) {
      const i = pool.next();
      const p = i * 3;
      pool.pos[p] = x + (Math.random() - 0.5) * spread;
      pool.pos[p + 1] = y + Math.random() * 0.06;
      pool.pos[p + 2] = z + (Math.random() - 0.5) * spread;
      // Fast particles are few, slow ones many: gives the plume a dense root and thin edge.
      const k = 0.25 + Math.random() * Math.random() * 1.3;
      pool.vel[p] = carry[0] + thrown[0] * k + (Math.random() - 0.5) * jitter;
      pool.vel[p + 1] = carry[1] + thrown[1] * k + Math.random() * jitter * 0.4;
      pool.vel[p + 2] = carry[2] + thrown[2] * k + (Math.random() - 0.5) * jitter;
      pool.life[i] = pool.maxLife[i] = o.lifeMin + Math.random() * (o.lifeMax - o.lifeMin);
      pool.baseSize[i] = o.sizeMin + Math.random() ** 2 * (o.sizeMax - o.sizeMin);
      pool.baseAlpha[i] = o.alpha;
      pool.info[i * 4 + 2] = Math.random();
      pool.color[p] = this.tmp.r;
      pool.color[p + 1] = this.tmp.g;
      pool.color[p + 2] = this.tmp.b;
    }
  }

  update(dt: number, storm: number, camera: Vector3): void {
    this.camVel.value.copy(camera);
    this.step(this.smoke, dt, storm, 2.4, 1.3, 2.4);
    this.step(this.crystals, dt, storm, 0.5, 8.4, 0);
    if (this.world) this.land(this.crystals, this.world, dt);
  }

  /** Grains that reach the slope bounce off it and trickle on downhill, as sluff does, instead of vanishing into it. */
  private land(pool: Pool, world: PhysxWorld, dt: number): void {
    const { pos, vel, life } = pool;
    const rub = Math.exp(-2.4 * dt);
    for (let i = 0; i < pool.max; i++) {
      if (life[i] <= 0) continue;
      const p = i * 3;
      const ground = world.groundAt(pos[p], pos[p + 2]) + 0.004;
      if (!(pos[p + 1] < ground)) continue; // also when there is no ground there
      const e = 0.3;
      const gx = (world.groundAt(pos[p] + e, pos[p + 2]) + 0.004 - ground) / e;
      const gz = (world.groundAt(pos[p], pos[p + 2] + e) + 0.004 - ground) / e;
      pos[p + 1] = ground;
      if (Number.isNaN(gx + gz)) continue;
      const ny = 1 / Math.hypot(gx, 1, gz);
      const into = (vel[p + 1] - gx * vel[p] - gz * vel[p + 2]) * ny;
      if (into < 0) {
        const back = -into * 1.22 * ny;
        vel[p] -= gx * back;
        vel[p + 1] += back;
        vel[p + 2] -= gz * back;
      }
      vel[p] *= rub;
      vel[p + 1] *= rub;
      vel[p + 2] *= rub;
    }
  }

  /** `drag` pulls towards the wind, `fall` is the settling acceleration, `growth` how much a puff swells. */
  private step(pool: Pool, dt: number, storm: number, drag: number, fall: number, growth: number): void {
    const windX = (2.4 + storm * 9.5) * 0.35;
    const windZ = (-1.2 - storm * 4) * 0.35;
    const keep = Math.exp(-drag * dt);
    const { pos, vel, life, info } = pool;
    for (let i = 0; i < pool.max; i++) {
      if (life[i] <= 0) continue;
      life[i] -= dt;
      const p = i * 3;
      const q = i * 4;
      if (life[i] <= 0) {
        pos[p + 1] = -9999;
        info[q + 1] = 0;
        continue;
      }
      const t = 1 - life[i] / pool.maxLife[i];
      vel[p] = vel[p] * keep + windX * (1 - keep);
      vel[p + 1] = vel[p + 1] * keep - fall * dt;
      vel[p + 2] = vel[p + 2] * keep + windZ * (1 - keep);
      pos[p] += vel[p] * dt;
      pos[p + 1] += vel[p + 1] * dt;
      pos[p + 2] += vel[p + 2] * dt;
      info[q] = pool.baseSize[i] * (1 + growth * Math.sqrt(t));
      info[q + 1] = Math.min(1, t * 12) * (1 - t) * pool.baseAlpha[i];
      info[q + 3] = t;
    }
    pool.upload();
  }
}

const MAX_CHUNKS = IS_MOBILE ? 120 : 400;
const CHUNK_LIFE = 14;
/** Packed snow and rock, kg/m³. */
const SNOW_DENSITY = 380;
const ROCK_DENSITY = 2600;
const SNOW_TINT = new Color(1, 1, 1);

/**
 * Clods broken loose by the edges, and splinters of rock. With PhysX each one is a rigid body: it bounces, rolls on
 * down the slope, runs into the others and into the skier. Without it they tumble a little and settle.
 */
export class SnowChunks {
  readonly mesh: InstancedMesh;
  private readonly pos = Array.from({ length: MAX_CHUNKS }, () => new Vector3());
  private readonly vel = Array.from({ length: MAX_CHUNKS }, () => new Vector3());
  private readonly spin = Array.from({ length: MAX_CHUNKS }, () => new Vector3());
  private readonly quat = Array.from({ length: MAX_CHUNKS }, () => new Quaternion());
  private readonly shape = Array.from({ length: MAX_CHUNKS }, () => new Vector3());
  private readonly age = new Float32Array(MAX_CHUNKS).fill(1e9);
  private readonly resting = new Uint8Array(MAX_CHUNKS);
  private world: PhysxWorld | null = null;
  private cursor = 0;
  private readonly m = new Matrix4();
  private readonly dq = new Quaternion();
  private readonly v = new Vector3();
  private readonly s = new Vector3();

  constructor(private readonly field: TerrainField) {
    let geo: BufferGeometry = new IcosahedronGeometry(1, 2);
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      this.v.fromBufferAttribute(p, i);
      const { x, y, z } = this.v;
      const lump = 1 + 0.07 * Math.sin(x * 17 + z * 13) * Math.sin(y * 19 - x * 11) + 0.16 * Math.sin(x * 5.1 + y * 3.7) + 0.13 * Math.sin(y * 6.3 - z * 4.9 + 1.7) + 0.1 * Math.sin(z * 9.1 + x * 7.7);
      p.setXYZ(i, x * lump, y * lump, z * lump);
    }
    geo.deleteAttribute('normal');
    geo.deleteAttribute('uv');
    geo = mergeVertices(geo, 1e-3); // shared corners, or the clods would look cut from glass
    geo.computeVertexNormals();
    // Light passes through a lump of snow, so the side turned away from the sun glows instead of going dark.
    const material = new MeshStandardMaterial({ color: 0xf6f9fd, roughness: 1, envMapIntensity: 1.9, emissive: 0xb4c6dc, emissiveIntensity: 0.85 });
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance *= vColor.rgb * vColor.rgb;');
    };
    this.mesh = new InstancedMesh(geo, material, MAX_CHUNKS);
    this.mesh.frustumCulled = false;
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_CHUNKS; i++) {
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, SNOW_TINT);
    }
  }

  useWorld(world: PhysxWorld | null): void {
    if (this.world) this.pos.forEach((_, i) => this.world!.dropClod(i));
    this.world = world;
    this.resting.fill(1); // whatever lies around stays where it is
    // Making the bodies takes a moment, which must not fall into the first hard stop.
    this.s.setScalar(0.02);
    this.v.set(0, 0, 0);
    if (world) this.pos.forEach((_, i) => world.throwClod(i, this.v, this.v, this.v, this.s, SNOW_DENSITY));
    if (world) this.pos.forEach((_, i) => world.dropClod(i));
  }

  /** `size` in metres; `tint` for anything but snow; `wild` = how far the speeds scatter. */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, tint?: Color, wild = 1): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_CHUNKS;
    const r = (): number => Math.random() - 0.5;
    const pos = this.pos[i].set(x + r() * 0.1, y, z + r() * 0.1);
    const vel = this.vel[i].set(vx + r() * 1.6 * wild, vy + Math.random() * 0.9 * wild, vz + r() * 1.6 * wild);
    const spin = this.spin[i].set(r() * 24 * wild, r() * 24 * wild, r() * 24 * wild);
    const k = size * (0.45 + Math.random() ** 2 * 1.5);
    this.shape[i].set(k * (0.8 + Math.random() * 0.5), k * (0.6 + Math.random() * 0.4), k * (0.8 + Math.random() * 0.5));
    this.age[i] = 0;
    this.resting[i] = 0;
    this.quat[i].identity();
    this.mesh.setColorAt(i, tint ?? SNOW_TINT);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (!this.world) return;
    pos.y += this.shape[i].y;
    // A box a little smaller than the lump: it rolls over its corners the way a real one does.
    this.world.throwClod(i, pos, vel, spin, this.s.copy(this.shape[i]).multiplyScalar(0.82), tint ? ROCK_DENSITY : SNOW_DENSITY);
  }

  /** Flight and settling without PhysX. */
  private tumble(i: number, dt: number): void {
    const pos = this.pos[i];
    const vel = this.vel[i];
    const spin = this.spin[i];
    vel.y -= 9.81 * dt;
    pos.addScaledVector(vel, dt);
    const ground = this.field.height(pos.x, pos.z) + this.shape[i].y * 0.45;
    if (pos.y < ground) {
      pos.y = ground;
      vel.set(vel.x * 0.62, Math.abs(vel.y) * 0.18, vel.z * 0.62);
      spin.multiplyScalar(0.7);
      if (vel.length() < 0.35) this.resting[i] = 1;
    }
    const w = spin.length();
    if (w > 0.01) this.quat[i].premultiply(this.dq.setFromAxisAngle(this.v.copy(spin).divideScalar(w), w * dt));
  }

  update(dt: number, eye: Vector3): void {
    for (let i = 0; i < MAX_CHUNKS; i++) {
      if (this.age[i] > CHUNK_LIFE) continue;
      this.age[i] += dt;
      if (this.age[i] > CHUNK_LIFE) this.world?.dropClod(i);
      if (!this.resting[i]) {
        if (!this.world) this.tumble(i, dt);
        else if (!this.world.readClod(i, this.pos[i], this.quat[i])) this.resting[i] = 1;
      }
      const melt = clamp((CHUNK_LIFE - this.age[i]) / 3, 0, 1);
      // A clod flying into the lens would fill the picture like a boulder.
      const clear = smoothstep(0.7, 1.7, this.pos[i].distanceTo(eye));
      this.s.copy(this.shape[i]).multiplyScalar(melt * clear);
      this.mesh.setMatrixAt(i, this.m.compose(this.pos[i], this.quat[i], this.s));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
