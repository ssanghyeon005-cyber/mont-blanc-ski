// Sky and haze brightness relative to sunlit snow.
#define SKY_GAIN 1.42
/** Thickness of the cloud layer in metres. */
#define CLOUD_DEPTH 420.0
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

/** Colour of thick haze in a given direction. */
vec3 hazeColor(vec3 dir) {
  float sunAmount = pow(max(0.0, dot(dir, uSunDir)), 5.0) * (1.0 - uStorm * 0.9);
  return mix(uFogColor, uSunColor * 1.02, 0.45 * sunAmount) * SKY_GAIN;
}

/** Fog of the cloud layer that fills the valleys, along the line of sight to a point. */
vec3 layerFog(vec3 col, vec3 worldPos, float share) {
  vec3 to = worldPos - uCamPos;
  float dist = length(to);
  // The ragged top matters only nearby; far off its bumps would smear into streaks.
  vec2 near = uCamPos.xz + to.xz * min(1.0, 1500.0 / max(dist, 1.0));
  float top = uValleyCloudAlt + (vnoise(near * 0.0016 + uTime * 0.004) - 0.5) * 160.0;
  float lo = min(uCamPos.y, worldPos.y), hi = max(uCamPos.y, worldPos.y);
  if (share <= 0.0 || hi <= top - CLOUD_DEPTH || lo >= top) return col;
  float inside = (clamp(hi, top - CLOUD_DEPTH, top) - clamp(lo, top - CLOUD_DEPTH, top) + 0.5) / (hi - lo + 0.5);
  float amount = 1.0 - exp(-inside * dist * uValleyCloudDensity * 0.0034);
  vec3 cloudCol = uSunColor * uSunIntensity * mix(0.58, 0.22, uStorm) + mix(uShadowSky, uSkyHorizon, 0.3) * uShadowFill * 0.8;
  // The deeper the skier is in it, the less light gets through.
  cloudCol *= mix(1.0, 0.42, smoothstep(60.0, CLOUD_DEPTH + 80.0, uValleyCloudAlt - uCamPos.y));
  return mix(col, cloudCol, min(amount, 0.985) * share);
}
/** 0 with the skier above the cloud layer, 1 once inside or below it. */
float underClouds() { return 1.0 - smoothstep(-30.0, 90.0, uCamPos.y - uValleyCloudAlt); }

/** Haze over tens of kilometres of thin, dry air: a peak 100 km away is pale blue but still there. */
vec3 farHaze(vec3 col, vec3 worldPos) {
  vec3 toPoint = worldPos - uCamPos;
  float dist = length(toPoint);
  float fog = 1.0 - exp(-dist * uFogDensity * mix(0.16, 1.0, uStorm));
  col = mix(col, hazeColor(toPoint / max(dist, 1e-3)), fog);
  return layerFog(col, worldPos, underClouds());
}

/** Aerial perspective, and the fog inside the cloud layer that fills the valleys. */
vec3 applyAtmosphere(vec3 col, vec3 worldPos) {
  vec3 toPoint = worldPos - uCamPos;
  float dist = length(toPoint);
  vec3 dir = toPoint / max(dist, 1e-3);

  // Density falls off with height; integrate it between eye and point.
  float hEye = (uCamPos.y - 6200.0) / 2600.0;
  float hPt = (worldPos.y - 6200.0) / 2600.0;
  float dens = exp(-clamp(0.5 * (hEye + hPt), -0.8, 1.6));
  float fog = 1.0 - exp(-dist * uFogDensity * dens * mix(0.5, 1.0, uStorm));
  col = mix(col, hazeColor(dir), min(fog, 0.965));
  return layerFog(col, worldPos, 1.0);
}
