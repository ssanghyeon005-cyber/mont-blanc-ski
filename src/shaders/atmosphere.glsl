// Sky and haze brightness relative to sunlit snow.
#define SKY_GAIN 1.42
/** Metres of climb over which the valley mist thins to a third. */
#define MIST_SCALE 430.0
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
uniform float uMistAlt;
uniform float uMistDensity;
uniform float uCloudShadowStrength;
uniform float uStorm;
uniform float uTwilight;

float cloudShadowAt(vec2 xz) {
  vec2 p = (xz - vec2(uTime * 20.0, uTime * 8.0)) * 0.00058;
  float n = vnoise(p) * 0.62 + vnoise(p * 2.15 + vec2(7.3, -4.1)) * 0.38;
  return smoothstep(0.50, 0.78, n) * uCloudShadowStrength * (1.0 - uStorm * 0.85);
}

/** Colour of air so deep that nothing shows through it: the pale rim of the sky. */
vec3 hazeColor(vec3 dir) {
  float sunAmount = pow(max(0.0, dot(dir, uSunDir)), 5.0) * (1.0 - uStorm * 0.9);
  return mix(uFogColor, uSunColor * 1.02, 0.45 * sunAmount) * SKY_GAIN;
}

/** Light inside the mist that lies in the valleys: nearly white, brighter towards the sun. */
vec3 mistColor(vec3 dir) {
  float sunAmount = pow(max(0.0, dot(dir, uSunDir)), 3.0) * (1.0 - uStorm);
  vec3 sun = mix(uSunColor, vec3(0.87, 0.97, 1.06), 0.80 * (1.0 - 0.7 * uTwilight));
  return sun * uSunIntensity * mix(0.94, 0.25, uStorm) * (1.0 + 0.30 * sunAmount) + mix(uShadowSky, uSkyHorizon, 0.5) * uShadowFill * 1.1;
}

/**
 * How much mist lies between the eye and a point. It pools in the valleys and thins out with height, so every
 * ridge fades downwards and the next one stands clear above it. No two valleys are filled alike.
 */
float mistAmount(vec3 worldPos) {
  vec3 to = worldPos - uCamPos;
  float dist = length(to);
  vec2 q = worldPos.xz + vec2(uTime * 3.0, -uTime * 1.4);
  float patches = vnoise(q / 9300.0 + 2.7) * 0.6 + vnoise(q / 3700.0 + 8.1) * 0.4;
  // It settles below the skier on the way down, so there is always a clear slope with misty valleys under it.
  float level = min(uMistAlt, uCamPos.y - 750.0);
  float top = level + (patches - 0.5) * 900.0;
  // The air around the eye is taken from the general level: a thick patch belongs to the valley it lies in.
  float a = max((uCamPos.y - level + 260.0) / MIST_SCALE, -1.4), b = max((worldPos.y - top) / MIST_SCALE, -1.4);
  // Mean density along the way, from the exponential profile.
  float mean = abs(b - a) < 0.01 ? exp(-a) : (exp(-a) - exp(-b)) / (b - a);
  // Someone standing in it still sees the slope ahead.
  return 1.0 - exp(-dist * dist / (dist + 2600.0) * uMistDensity * mean);
}

/** Aerial perspective: mist in the valleys, and blue air that pales with distance. */
vec3 applyAtmosphere(vec3 col, vec3 worldPos) {
  vec3 to = worldPos - uCamPos;
  float dist = length(to);
  vec3 dir = to / max(dist, 1e-3);
  col = mix(col, mistColor(dir), mistAmount(worldPos));

  // The air thins with height; take the mean between eye and point.
  float mid = (0.5 * (uCamPos.y + worldPos.y) - 6200.0) / 5200.0;
  float depth = dist * uFogDensity * exp(-clamp(mid, -0.8, 1.6));
  // Blue scatters most, so far shadows turn blue long before the far snow loses its white.
  vec3 through = exp(-depth * mix(vec3(0.62, 1.0, 1.55), vec3(1.0), uStorm));
  vec3 air = mix(uSkyHorizon * mix(vec3(0.72, 1.02, 1.42), vec3(1.0), uTwilight) * SKY_GAIN, hazeColor(dir), max(uStorm, 1.0 - exp(-depth * 0.75)));
  return col * through + air * (1.0 - through);
}
