import {
  HalfFloatType, LinearFilter, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderTarget,
  type IUniform, type PerspectiveCamera, type WebGLRenderer,
} from 'three';
import type { Quality } from './quality';

const VERT = 'out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const DOWN = /* glsl */ `
  uniform sampler2D uTex;
  uniform vec2 uTexel;
  uniform float uThreshold;
  in vec2 vUv;
  vec3 tap(float x, float y) {
    vec3 c = min(texture(uTex, vUv + vec2(x, y) * uTexel).rgb, vec3(12.0));
    if (uThreshold <= 0.0) return c;
    float l = max(c.r, max(c.g, c.b));
    return c * smoothstep(uThreshold, uThreshold * 2.2, l);
  }
  void main() {
    vec3 c = tap(0.0, 0.0) * 0.25;
    c += (tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0)) * 0.125;
    c += (tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0) + tap(0.0, 2.0)) * 0.0625;
    gl_FragColor = vec4(c, 1.0);
  }
`;

const UP = /* glsl */ `
  uniform sampler2D uTex;
  uniform sampler2D uBase;
  uniform vec2 uTexel;
  in vec2 vUv;
  void main() {
    vec3 c = vec3(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      float w = (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0) / 16.0;
      c += texture(uTex, vUv + vec2(x, y) * uTexel).rgb * w;
    }
    gl_FragColor = vec4(texture(uBase, vUv).rgb + c * 0.85, 1.0);
  }
`;

const FINAL = /* glsl */ `
  uniform float uExposure;
  uniform vec2 uPixel;
  uniform float uSharpen;
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform float uBloomAmount;
  uniform float uBlur;
  uniform vec2 uFocus;
  uniform float uSaturation;
  uniform vec3 uWhite;
  in vec2 vUv;

  /** Khronos PBR Neutral: linear through the mid-tones, so gentle slopes in bright snow keep contrast. */
  vec3 toneMap(vec3 c) {
    const float start = 0.62, desat = 0.12;
    float x = min(c.r, min(c.g, c.b));
    c -= x < 0.08 ? x - 6.25 * x * x : 0.04;
    float peak = max(c.r, max(c.g, c.b));
    if (peak < start) return c;
    float d = 1.0 - start;
    float newPeak = 1.0 - d * d / (peak + d - start);
    c *= newPeak / peak;
    return mix(c, vec3(newPeak), 1.0 - 1.0 / (desat * (peak - newPeak) + 1.0));
  }
  void main() {
    vec2 toCenter = vUv - uFocus;
    float radial = length(toCenter);
    float mask = smoothstep(0.20, 0.92, radial) * uBlur;
    vec3 col = texture(uScene, vUv).rgb;
    if (uSharpen > 0.0) {
      // Action cameras sharpen in-camera. Working on ratios keeps halos off the bright skyline.
      vec3 around = (texture(uScene, vUv + vec2(uPixel.x, 0.0)).rgb + texture(uScene, vUv - vec2(uPixel.x, 0.0)).rgb
        + texture(uScene, vUv + vec2(0.0, uPixel.y)).rgb + texture(uScene, vUv - vec2(0.0, uPixel.y)).rgb) * 0.25;
      const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
      col *= clamp(1.0 + uSharpen * (1.0 - (dot(around, LUM) + 0.02) / (dot(col, LUM) + 0.02)), 0.82, 1.18);
    }
    if (mask > 0.002) {
      // Radial speed blur, kept off the centre so the line ahead stays crisp.
      vec2 dir = toCenter * (mask * 0.075);
      float j = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      vec3 acc = min(col, vec3(6.0));
      float sum = 1.0;
      for (int i = 0; i < 9; i++) {
        float t = (float(i) + j) / 9.0;
        float w = 1.0 - t * 0.58;
        acc += min(texture(uScene, clamp(vUv - dir * t, 0.001, 0.999)).rgb, vec3(6.0)) * w;
        sum += w;
      }
      col = acc / sum;
    }
    col += texture(uBloom, vUv).rgb * uBloomAmount;
    col *= 1.0 - smoothstep(0.45, 1.1, length(vUv - 0.5)) * (0.16 + 0.12 * uBlur);
    col *= uExposure * uWhite;
    // Gentle film contrast around mid-grey.
    col = mix(col, col * smoothstep(-0.12, 0.55, col), 0.30);
    col = toneMap(col);
    float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(vec3(luma), col, uSaturation);
    col = mix(col * 12.92, 1.055 * pow(max(col, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, col));
    // Dither: large snow and sky gradients band visibly in 8 bits.
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 17.0, vec2(0.06711056, 0.00583715))));
    gl_FragColor = vec4(col + (n - 0.5) / 255.0, 1.0);
  }
`;

/**
 * Edge-directed upscale after AMD FSR 1 (EASU, MIT licence): a 12-tap Lanczos-like kernel stretched
 * along the local edge, clamped to its neighbours. Plain stretching turns ridgelines into stairs
 * whenever a phone renders below its native resolution.
 */
const UPSCALE = /* glsl */ `
  uniform sampler2D uTex;
  uniform vec2 uSize;
  in vec2 vUv;
  float lumaOf(vec3 c) { return c.g + 0.5 * (c.r + c.b); }
  vec3 texel(ivec2 p) { return texelFetch(uTex, clamp(p, ivec2(0), ivec2(uSize) - 1), 0).rgb; }

  void edge(inout vec2 dir, inout float len, float w, float up, float left, float mid, float right, float down) {
    float dc = right - mid, cb = mid - left;
    float dirX = right - left;
    float lenX = clamp(abs(dirX) / max(max(abs(dc), abs(cb)), 1e-4), 0.0, 1.0);
    float ec = down - mid, ca = mid - up;
    float dirY = down - up;
    float lenY = clamp(abs(dirY) / max(max(abs(ec), abs(ca)), 1e-4), 0.0, 1.0);
    dir += vec2(dirX, dirY) * w;
    len += (lenX * lenX + lenY * lenY) * w;
  }
  void tap(inout vec4 acc, vec2 off, vec2 dir, vec2 stretch, float lobe, float clip, vec3 c) {
    vec2 v = vec2(dot(off, dir), dot(off, vec2(-dir.y, dir.x))) * stretch;
    float d2 = min(dot(v, v), clip);
    float wB = 0.4 * d2 - 1.0, wA = lobe * d2 - 1.0;
    wB *= wB;
    wA *= wA;
    float w = (1.5625 * wB - 0.5625) * wA;
    acc += vec4(c * w, w);
  }
  void main() {
    vec2 pp = vUv * uSize - 0.5;
    ivec2 i = ivec2(floor(pp));
    pp -= vec2(i);
    //    b c
    //  e f g h
    //  i j k l
    //    n o
    vec3 b = texel(i + ivec2(0, -1)), c = texel(i + ivec2(1, -1));
    vec3 e = texel(i + ivec2(-1, 0)), f = texel(i), g = texel(i + ivec2(1, 0)), h = texel(i + ivec2(2, 0));
    vec3 ii = texel(i + ivec2(-1, 1)), j = texel(i + ivec2(0, 1)), k = texel(i + ivec2(1, 1)), l = texel(i + ivec2(2, 1));
    vec3 n = texel(i + ivec2(0, 2)), o = texel(i + ivec2(1, 2));
    float bL = lumaOf(b), cL = lumaOf(c), eL = lumaOf(e), fL = lumaOf(f), gL = lumaOf(g), hL = lumaOf(h);
    float iL = lumaOf(ii), jL = lumaOf(j), kL = lumaOf(k), lL = lumaOf(l), nL = lumaOf(n), oL = lumaOf(o);
    vec2 dir = vec2(0.0);
    float len = 0.0;
    edge(dir, len, (1.0 - pp.x) * (1.0 - pp.y), bL, eL, fL, gL, jL);
    edge(dir, len, pp.x * (1.0 - pp.y), cL, fL, gL, hL, kL);
    edge(dir, len, (1.0 - pp.x) * pp.y, fL, iL, jL, kL, nL);
    edge(dir, len, pp.x * pp.y, gL, jL, kL, lL, oL);
    float dirR = dot(dir, dir);
    dir = dirR < 3e-5 ? vec2(1.0, 0.0) : dir / sqrt(dirR);
    len = len * 0.5;
    len *= len;
    float stretch = 1.0 / max(abs(dir.x), abs(dir.y));
    vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
    float lobe = 0.5 - 0.29 * len;
    float clip = 1.0 / lobe;
    vec4 acc = vec4(0.0);
    tap(acc, vec2(0.0, -1.0) - pp, dir, len2, lobe, clip, b);
    tap(acc, vec2(1.0, -1.0) - pp, dir, len2, lobe, clip, c);
    tap(acc, vec2(-1.0, 0.0) - pp, dir, len2, lobe, clip, e);
    tap(acc, -pp, dir, len2, lobe, clip, f);
    tap(acc, vec2(1.0, 0.0) - pp, dir, len2, lobe, clip, g);
    tap(acc, vec2(2.0, 0.0) - pp, dir, len2, lobe, clip, h);
    tap(acc, vec2(-1.0, 1.0) - pp, dir, len2, lobe, clip, ii);
    tap(acc, vec2(0.0, 1.0) - pp, dir, len2, lobe, clip, j);
    tap(acc, vec2(1.0, 1.0) - pp, dir, len2, lobe, clip, k);
    tap(acc, vec2(2.0, 1.0) - pp, dir, len2, lobe, clip, l);
    tap(acc, vec2(0.0, 2.0) - pp, dir, len2, lobe, clip, n);
    tap(acc, vec2(1.0, 2.0) - pp, dir, len2, lobe, clip, o);
    vec3 col = clamp(acc.rgb / acc.w, min(min(f, g), min(j, k)), max(max(f, g), max(j, k)));
    // Dither: large snow and sky gradients band visibly in 8 bits.
    float d = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    gl_FragColor = vec4(col + (d - 0.5) / 255.0, 1.0);
  }
`;

const BLOOM_LEVELS = 5;

/** HDR scene -> bloom -> speed blur -> tone mapping. Everything in the scene outputs linear light. */
export class RenderPipeline {
  private target: WebGLRenderTarget;
  private bloomDown: WebGLRenderTarget[] = [];
  private bloomUp: WebGLRenderTarget[] = [];
  private bloom = true;
  /** 0 in the sun, 1 in a mountain's shadow, with the camera's own delay. */
  private shade = 0;
  /** Tone-mapped image waiting to be upscaled; null when the scene is rendered at canvas resolution. */
  private graded: WebGLRenderTarget | null = null;
  private readonly size = new Vector2();
  private readonly quadScene = new Scene();
  private readonly quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;
  private readonly down = this.pass(DOWN, { uTex: { value: null }, uTexel: { value: new Vector2() }, uThreshold: { value: 0 } });
  private readonly up = this.pass(UP, { uTex: { value: null }, uBase: { value: null }, uTexel: { value: new Vector2() } });
  private readonly upscale = this.pass(UPSCALE, { uTex: { value: null }, uSize: { value: new Vector2() } });
  private readonly final = this.pass(FINAL, {
    uScene: { value: null }, uBloom: { value: null }, uBloomAmount: { value: 0 }, uBlur: { value: 0 },
    uFocus: { value: new Vector2(0.5, 0.48) }, uSaturation: { value: 0.98 },
    uExposure: { value: 0.37 }, uWhite: { value: new Vector3(1, 1, 1) }, uPixel: { value: new Vector2() }, uSharpen: { value: 0 },
  });

  /**
   * Meters like a helmet camera. In full sun, snow sits just below white so its relief stays readable;
   * inside a mountain's shadow the exposure opens up.
   */
  meter(localSun: number, dt: number): void {
    const target = 0.37 + 0.28 * (1 - localSun);
    const u = this.final.uniforms.uExposure;
    const k = 1 - Math.exp(-dt * 1.6);
    u.value += (target - u.value) * k;
    // Automatic white balance: skylit snow is deep blue, and cameras (like eyes) correct for most of it.
    this.shade += (1 - localSun - this.shade) * k;
    (this.final.uniforms.uWhite.value as Vector3).set(1 + 0.075 * this.shade, 1 + 0.012 * this.shade, 1 - 0.055 * this.shade);
  }

  constructor(private readonly renderer: WebGLRenderer) {
    this.target = this.makeTarget(1, 1, true, 0);
    this.quad = new Mesh(new PlaneGeometry(2, 2), this.final);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private pass(fragmentShader: string, uniforms: Record<string, IUniform>): ShaderMaterial {
    return new ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false });
  }

  private makeTarget(w: number, h: number, depthBuffer: boolean, samples: number): WebGLRenderTarget {
    return new WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
      type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer, samples,
    });
  }

  /** Match the drawing buffer; `scale` is the share of its resolution the scene is rendered at. */
  resize(q: Quality, scale: number): void {
    this.renderer.getDrawingBufferSize(this.size);
    const w = Math.round(this.size.x * scale);
    const h = Math.round(this.size.y * scale);
    this.graded?.dispose();
    this.graded = scale < 0.97
      ? new WebGLRenderTarget(w, h, { minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false })
      : null;
    for (const t of [this.target, ...this.bloomDown, ...this.bloomUp]) t.dispose();
    this.target = this.makeTarget(w, h, true, q.msaa);
    this.bloom = q.bloom;
    this.final.uniforms.uPixel.value.set(1 / w, 1 / h);
    this.final.uniforms.uSharpen.value = q.bloom ? 0.55 : 0.3;
    this.bloomDown = [];
    this.bloomUp = [];
    const levels = q.bloom ? BLOOM_LEVELS : 1;
    for (let i = 1; i <= levels; i++) {
      const s = q.bloom ? 2 ** i : 64;
      this.bloomDown.push(this.makeTarget(Math.floor(w / s), Math.floor(h / s), false, 0));
      if (i < levels) this.bloomUp.push(this.makeTarget(Math.floor(w / s), Math.floor(h / s), false, 0));
    }
  }

  private draw(material: ShaderMaterial, target: WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCamera);
  }

  private renderBloom(): void {
    let src = this.target;
    this.bloomDown.forEach((dst, i) => {
      this.down.uniforms.uTex.value = src.texture;
      this.down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.down.uniforms.uThreshold.value = i === 0 ? 2.6 : 0;
      this.draw(this.down, dst);
      src = dst;
    });
    for (let i = this.bloomUp.length - 1; i >= 0; i--) {
      this.up.uniforms.uTex.value = src.texture;
      this.up.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.up.uniforms.uBase.value = this.bloomDown[i].texture;
      this.draw(this.up, this.bloomUp[i]);
      src = this.bloomUp[i];
    }
    this.final.uniforms.uBloom.value = src.texture;
  }

  /** `far` is drawn first and on its own depth range: from ski tips to 160 km is too much for one depth buffer. */
  render(far: Scene, farCamera: PerspectiveCamera, scene: Scene, camera: PerspectiveCamera, blur: number, focusX: number, focusY: number): void {
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(far, farCamera);
    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.render(scene, camera);
    this.renderer.autoClear = true;
    if (this.bloom) this.renderBloom();
    const u = this.final.uniforms;
    if (!this.bloom) u.uBloom.value = this.bloomDown[0].texture;
    u.uScene.value = this.target.texture;
    u.uBloomAmount.value = this.bloom ? 0.17 : 0;
    u.uBlur.value = blur < 0.015 ? 0 : blur;
    u.uFocus.value.set(focusX, focusY);
    this.draw(this.final, this.graded);
    if (this.graded) {
      this.upscale.uniforms.uTex.value = this.graded.texture;
      this.upscale.uniforms.uSize.value.set(this.graded.width, this.graded.height);
      this.draw(this.upscale, null);
    }
  }
}
