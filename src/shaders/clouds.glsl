// Light on mist and small clouds.
uniform sampler2D uCloudTile; // height of cumulus heads, 0..1

/** Light on cloud: N = its rounded surface, lit = share of direct sun, V = towards the eye. */
vec3 cloudLight(vec3 N, vec3 V, float lit, float crease) {
  // Light bounces around inside a cloud, so it wraps far past the terminator; creases stay grey.
  float wrap = clamp((dot(N, uSunDir) + 0.40) / 1.40, 0.0, 1.0);
  float rim = pow(max(0.0, dot(-V, uSunDir)), 4.0);
  vec3 sun = mix(uSunColor, vec3(1.0), 0.45) * uSunIntensity * (1.15 * wrap * wrap + 0.22 * wrap + 0.45 * rim) * lit * mix(1.0, 0.45, uStorm);
  vec3 sky = mix(uShadowSky, uSkyHorizon, 0.35) * uShadowFill * (0.80 + 0.25 * N.y);
  return sun * mix(0.50, 1.0, crease) + sky * mix(0.66, 1.0, crease);
}
