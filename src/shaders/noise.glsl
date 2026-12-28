// Integer hashing: identical on every GPU, no sin() precision artefacts on mobile.
uint hashU(uvec2 p) {
  uint n = p.x * 374761393u + p.y * 668265263u;
  n = (n ^ (n >> 13u)) * 1274126177u;
  return n ^ (n >> 16u);
}
float hash21(vec2 p) {
  return float(hashU(uvec2(ivec2(floor(p)))) >> 8u) / 16777216.0;
}
vec3 hash23(vec2 p) {
  uint n = hashU(uvec2(ivec2(floor(p))));
  return vec3(uvec3(n, n >> 10u, n >> 20u) & 1023u) / 1023.0;
}
#ifdef NOISE_TEXTURE
/** Same value noise from a 256-cell lookup: one filtered fetch instead of four hashes. */
uniform highp sampler2D uNoiseTex;
float vnoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  return textureLod(uNoiseTex, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0, 0.0).r;
}
#else
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}
#endif
float fbm(vec2 p) {
  float v = 0.0, a = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = rot * p * 2.08 + vec2(4.7, -3.1);
    a *= 0.48;
  }
  return v;
}
