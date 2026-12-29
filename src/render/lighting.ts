import { Color, DirectionalLight, HemisphereLight, Vector3 } from 'three';

export interface LightPreset {
  id: string;
  label: string;
  sunDir: Vector3;
  sunColor: Color;
  sunIntensity: number;
  shadowSky: Color;
  shadowFill: number;
  groundBounce: Color;
  sss: Color;
  skyZenith: Color;
  skyHorizon: Color;
  skyGlow: Color;
  fogColor: Color;
  fogDensity: number;
  valleyCloudAlt: number;
  valleyCloudDensity: number;
  cloudShadowStrength: number;
  storm: number;
  twilight: number;
}

const dir = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).normalize();
const rgb = (r: number, g: number, b: number): Color => new Color(r, g, b);

export const LIGHT_PRESETS: readonly LightPreset[] = [
  {
    id: 'afternoon', label: '15:30 HIMALAYAN SUN',
    sunDir: dir(-0.68, 0.36, -0.59), sunColor: rgb(1.0, 0.95, 0.88), sunIntensity: 2.35,
    shadowSky: rgb(0.27, 0.45, 0.72), shadowFill: 0.68, groundBounce: rgb(0.45, 0.56, 0.76), sss: rgb(0.14, 0.5, 0.94),
    skyZenith: rgb(0.024, 0.098, 0.25), skyHorizon: rgb(0.34, 0.54, 0.76), skyGlow: rgb(1.0, 0.86, 0.66),
    fogColor: rgb(0.50, 0.63, 0.78), fogDensity: 0.00005, valleyCloudAlt: 5850, valleyCloudDensity: 0.94,
    cloudShadowStrength: 0.34, storm: 0, twilight: 0,
  },
  {
    id: 'morning', label: '08:40 MORNING CRISP',
    sunDir: dir(0.74, 0.36, -0.56), sunColor: rgb(1.0, 0.96, 0.9), sunIntensity: 2.2,
    shadowSky: rgb(0.24, 0.46, 0.84), shadowFill: 0.62, groundBounce: rgb(0.42, 0.55, 0.78), sss: rgb(0.12, 0.54, 0.96),
    skyZenith: rgb(0.032, 0.12, 0.35), skyHorizon: rgb(0.42, 0.65, 0.95), skyGlow: rgb(1.0, 0.92, 0.78),
    fogColor: rgb(0.36, 0.55, 0.84), fogDensity: 0.00005, valleyCloudAlt: 5850, valleyCloudDensity: 0.96,
    cloudShadowStrength: 0.26, storm: 0, twilight: 0.16,
  },
  {
    id: 'alpenglow', label: '17:35 ALPENGLOW',
    sunDir: dir(-0.84, 0.17, -0.51), sunColor: rgb(1.0, 0.54, 0.32), sunIntensity: 2.55,
    shadowSky: rgb(0.18, 0.27, 0.56), shadowFill: 0.66, groundBounce: rgb(0.32, 0.3, 0.48), sss: rgb(0.86, 0.34, 0.42),
    skyZenith: rgb(0.035, 0.075, 0.24), skyHorizon: rgb(0.76, 0.48, 0.44), skyGlow: rgb(1.0, 0.52, 0.24),
    fogColor: rgb(0.46, 0.38, 0.54), fogDensity: 0.000078, valleyCloudAlt: 5850, valleyCloudDensity: 0.94,
    cloudShadowStrength: 0.22, storm: 0, twilight: 1,
  },
  {
    id: 'storm', label: 'JET STREAM SQUALL',
    sunDir: dir(-0.35, 0.62, -0.7), sunColor: rgb(0.78, 0.84, 0.92), sunIntensity: 0.95,
    shadowSky: rgb(0.46, 0.53, 0.63), shadowFill: 0.96, groundBounce: rgb(0.5, 0.56, 0.64), sss: rgb(0.38, 0.5, 0.64),
    skyZenith: rgb(0.28, 0.34, 0.43), skyHorizon: rgb(0.6, 0.67, 0.76), skyGlow: rgb(0.72, 0.78, 0.86),
    fogColor: rgb(0.58, 0.65, 0.74), fogDensity: 0.00058, valleyCloudAlt: 6400, valleyCloudDensity: 0.9,
    cloudShadowStrength: 0.1, storm: 1, twilight: 0,
  },
];

/** Uniform objects shared by reference between every material that reacts to the weather. */
export function createSharedUniforms() {
  return {
    uTime: { value: 0 },
    uCamPos: { value: new Vector3() },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uSunColor: { value: new Color() },
    uSunIntensity: { value: 1 },
    uShadowSky: { value: new Color() },
    uShadowFill: { value: 1 },
    uGroundBounce: { value: new Color() },
    uSSSColor: { value: new Color() },
    uSkyZenith: { value: new Color() },
    uSkyHorizon: { value: new Color() },
    uSkyGlow: { value: new Color() },
    uFogColor: { value: new Color() },
    uFogDensity: { value: 0 },
    uValleyCloudAlt: { value: 0 },
    uValleyCloudDensity: { value: 0 },
    uCloudShadowStrength: { value: 0 },
    uStorm: { value: 0 },
    uTwilight: { value: 0 },
    /** 0..1: is the skier in the sun? Lights spray, clods and gear, which are not in the baked shadow map. */
    uLocalSun: { value: 1 },
  };
}
export type SharedUniforms = ReturnType<typeof createSharedUniforms>;

export class Lighting {
  readonly uniforms = createSharedUniforms();
  /** Lights for the standard-material ski gear; the snow uses the uniforms directly. */
  readonly sun = new DirectionalLight(0xffffff, 2);
  readonly hemi = new HemisphereLight(0xffffff, 0xffffff, 1);
  private index = 0;

  get preset(): LightPreset {
    return LIGHT_PRESETS[this.index];
  }

  constructor() {
    this.apply(0);
  }

  next(): LightPreset {
    this.apply((this.index + 1) % LIGHT_PRESETS.length);
    return this.preset;
  }

  /** Dim direct light when the skier rides into the shadow of a mountain. */
  setLocalSun(visibility: number): void {
    this.uniforms.uLocalSun.value = visibility;
    this.sun.intensity = this.preset.sunIntensity * Math.PI * visibility;
  }

  private apply(index: number): void {
    this.index = index;
    const p = this.preset;
    const u = this.uniforms;
    u.uSunDir.value.copy(p.sunDir);
    u.uSunColor.value.copy(p.sunColor);
    u.uSunIntensity.value = p.sunIntensity;
    u.uShadowSky.value.copy(p.shadowSky);
    u.uShadowFill.value = p.shadowFill;
    u.uGroundBounce.value.copy(p.groundBounce);
    u.uSSSColor.value.copy(p.sss);
    u.uSkyZenith.value.copy(p.skyZenith);
    u.uSkyHorizon.value.copy(p.skyHorizon);
    u.uSkyGlow.value.copy(p.skyGlow);
    u.uFogColor.value.copy(p.fogColor);
    u.uFogDensity.value = p.fogDensity;
    u.uValleyCloudAlt.value = p.valleyCloudAlt;
    u.uValleyCloudDensity.value = p.valleyCloudDensity;
    u.uCloudShadowStrength.value = p.cloudShadowStrength;
    u.uStorm.value = p.storm;
    u.uTwilight.value = p.twilight;

    this.sun.position.copy(p.sunDir).multiplyScalar(100);
    this.sun.color.copy(p.sunColor);
    this.setLocalSun(this.uniforms.uLocalSun.value);
    // Three divides by PI in its Lambert BRDF; undo that so gear and clods match the snow shader.
    // Most of the skylight on them comes from the HDR sky map; this only lifts the undersides.
    this.hemi.intensity = p.shadowFill * Math.PI * 0.22;
    this.hemi.color.copy(p.skyHorizon);
    // Snow is a huge reflector: gear is lit from below almost as much as from the sky.
    this.hemi.groundColor.copy(p.groundBounce).lerp(p.sunColor, 0.35);
  }
}
