// Sky and haze brightness relative to sunlit snow.
#define SKY_GAIN 1.42
uniform float uTime;
uniform vec3 uCamPos;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunIntensity;
uniform vec3 uShadowSky;
uniform float uShadowFill;
uniform vec3 uGroundBounce;
uniform vec3 uSSSColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uValleyCloudAlt;
uniform float uValleyCloudDensity;
uniform float uCloudShadowStrength;
uniform float uStorm;
uniform float uTwilight;

float cloudShadowAt(vec2 xz) {
  vec2 p = (xz - vec2(uTime * 20.0, uTime * 8.0)) * 0.00058;
  float n = vnoise(p) * 0.62 + vnoise(p * 2.15 + vec2(7.3, -4.1)) * 0.38;
  return smoothstep(0.50, 0.78, n) * uCloudShadowStrength * (1.0 - uStorm * 0.85);
}

/** Aerial perspective and the sea of clouds filling the valleys. */
vec3 applyAtmosphere(vec3 col, vec3 worldPos) {
  vec3 toPoint = worldPos - uCamPos;
  float dist = length(toPoint);
  vec3 dir = toPoint / max(dist, 1e-3);

  // Density falls off with height; integrate it between eye and point.
  float hEye = (uCamPos.y - 2900.0) / 2600.0;
  float hPt = (worldPos.y - 2900.0) / 2600.0;
  float dens = exp(-clamp(0.5 * (hEye + hPt), -0.8, 1.6));
  float fog = 1.0 - exp(-dist * uFogDensity * dens * mix(0.62, 1.0, uStorm));
  float sunAmount = pow(max(0.0, dot(dir, uSunDir)), 5.0) * (1.0 - uStorm * 0.9);
  vec3 fogCol = mix(uFogColor, uSunColor * 1.02, 0.45 * sunAmount);
  col = mix(col, fogCol * SKY_GAIN, min(fog, 0.965));

  float band = 1.0 - smoothstep(uValleyCloudAlt - 260.0, uValleyCloudAlt + 260.0,
    worldPos.y + (vnoise(worldPos.xz * 0.0016 + uTime * 0.004) - 0.5) * 260.0);
  if (band > 0.0) {
    float mist = 0.62 + 0.38 * vnoise(worldPos.xz * 0.0011 + vec2(uTime * 0.008, 0.0));
    float amount = band * uValleyCloudDensity * mist * mix(1.35, 0.8, uTwilight) * smoothstep(260.0, 2400.0, dist);
    vec3 cloudCol = mix(uShadowSky * 1.12, vec3(0.94, 0.96, 0.99) * (0.55 + 0.45 * uSunColor), 0.72);
    col = mix(col, cloudCol * mix(1.55, 1.15, uStorm), clamp(amount, 0.0, 0.97));
  }
  return col;
}
