// Shape and light of the sea of clouds, shared by its vertex and fragment shaders.
uniform sampler2D uCloudTile; // x = height of the heads 0..1, yz = its slope per tile
#define TILE_BIG 15000.0
#define TILE_SMALL 4700.0

/** How strongly the heads tower here (x), and the slow swell of the whole layer in metres (y). */
vec2 cloudSwell(vec2 q) {
  float broad = vnoise(q / 11000.0) * 0.55 + vnoise(q / 4900.0 + 7.0) * 0.45;
  return vec2(0.28 + 1.0 * smoothstep(0.32, 0.66, broad), (broad - 0.5) * 760.0);
}
vec2 cloudDrift(vec2 p) { return p - vec2(uTime * 5.0, uTime * 2.2); }

/**
 * Cloud tops at a point: x = height above their mean level, yz = slope. `blur` is the size in metres of
 * the smallest detail worth drawing; anything finer would only flicker.
 */
vec3 cloudShape(vec2 p, float blur) {
  const mat2 TURN = mat2(0.80, -0.60, 0.60, 0.80);
  vec2 q = cloudDrift(p);
  vec2 swell = cloudSwell(q);
  // Between the high walls the layer lies quiet and flat; out over the plains it towers.
  swell *= mix(0.20, 1.0, smoothstep(4500.0, 15000.0, length(p)));
  vec3 a = textureLod(uCloudTile, q / TILE_BIG, max(0.0, log2(blur * CLOUD_TEXELS / TILE_BIG))).xyz;
  vec3 b = textureLod(uCloudTile, TURN * q / TILE_SMALL, max(0.0, log2(blur * CLOUD_TEXELS / TILE_SMALL))).xyz;
  float big = 1050.0 * swell.x, small = 330.0 * swell.x * (0.35 + a.x);
  return vec3(swell.y + (a.x - 0.45) * big + (b.x - 0.45) * small, a.yz * big / TILE_BIG + transpose(TURN) * b.yz * small / TILE_SMALL);
}

/** Light on cloud: N = its rounded surface, lit = share of direct sun, V = towards the eye. */
vec3 cloudLight(vec3 N, vec3 V, float lit, float crease) {
  // Light bounces around inside a cloud, so it wraps far past the terminator; creases stay grey.
  float wrap = clamp((dot(N, uSunDir) + 0.40) / 1.40, 0.0, 1.0);
  float rim = pow(max(0.0, dot(-V, uSunDir)), 4.0);
  vec3 sun = mix(uSunColor, vec3(1.0), 0.45) * uSunIntensity * (1.15 * wrap * wrap + 0.22 * wrap + 0.45 * rim) * lit * mix(1.0, 0.45, uStorm);
  vec3 sky = mix(uShadowSky, uSkyHorizon, 0.35) * uShadowFill * (0.80 + 0.25 * N.y);
  return sun * mix(0.50, 1.0, crease) + sky * mix(0.66, 1.0, crease);
}
