// Relief between the macro grid and the detail tiles (2-60 m), computed instead of sampled: distant
// slopes show hundreds of metres at once, where any tile would repeat.

/** Value noise with gradient: x = value in [0, 1], yz = derivative. */
vec3 noised(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0)), c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2(b - a + k * u.y, c - a + k * u.x));
}

/** Waves lined up with `grad`, `freq` of them per cell: more waves per cell make longer unbroken lines. */
vec3 alignedWaves(vec2 p, vec2 grad, float freq) {
  vec2 side = normalize(vec2(-grad.y, grad.x) + 1e-5);
  vec2 i = floor(p), f = p - i;
  vec3 acc = vec3(0.0, 0.0, 1e-5);
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(float(x), float(y));
      vec2 r = f - o - (0.15 + 0.7 * hash23(i + o).xy);
      float w = max(0.0, 1.0 - dot(r, r) / 1.44);
      w = w * w * w;
      float t = dot(r, side) * 6.28318 * freq;
      acc += w * vec3(cos(t), -sin(t), 1.0);
    }
  }
  acc.xy /= acc.z;
  return vec3(acc.x, side * acc.y * 6.28318 * freq);
}
/** Furrows along the fall line; mirrors gullies() in gullies.ts. Height, then gradient. */
vec3 gullies(vec2 p, vec2 grad) { return alignedWaves(p, grad, 1.0); }

/** `sharp` stays low: narrow crests would trace the noise contours as worm-like loops.
 * Drifts and wind lips: long along the wind, short across, steeper on one side. */
vec3 windDrift(vec2 p, vec2 size, float sharp) {
  const vec2 W = vec2(WIND_COS, WIND_SIN);
  vec2 q = vec2(dot(p, W), dot(p, vec2(-W.y, W.x))) / size;
  vec3 warp = noised(q * 0.37 + 5.3);
  vec3 n = noised(q + vec2(0.0, warp.x * 1.7));
  // Rounded crest: a sharp one flips the light in a single pixel and draws ragged outlines.
  float s = (n.x - 0.5) * sharp;
  float ridge = 1.0 / (1.0 + s * s);
  vec2 dq = -2.0 * s * sharp * ridge * ridge * n.yz / size;
  return vec3(ridge, W * dq.x + vec2(-W.y, W.x) * dq.y);
}

/**
 * Fractured rock as 3D cells: every cell is one flat face. xyz = its tilt, w = distance to the nearest
 * joint in cell units. `aa` widens the edge between two faces to about a pixel.
 */
vec4 facets(vec3 p, int octave, float aa) {
  // Joint sets lean differently at each size; blocks are a little taller than wide.
  float t = 0.5 + float(octave) * 1.9;
  float c = cos(t), s = sin(t);
  p.xz = mat2(c, -s, s, c) * p.xz;
  p.xy = mat2(0.94, -0.34, 0.34, 0.94) * p.xy;
  p.y *= 0.72;
  vec3 base = floor(p - 0.5);
  float d1 = 1e3, d2 = 1e3;
  vec3 r1 = vec3(0.0), r2 = vec3(1.0), t1 = vec3(0.0), t2 = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 cell = base + vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2));
    ivec3 k = ivec3(cell);
    uint n = hashU(uvec2(k.x + k.z * 7919, k.y + k.z * 104729));
    vec3 h = vec3(uvec3(n, n >> 10u, n >> 20u) & 1023u) / 1023.0;
    vec3 r = cell + 0.12 + 0.76 * h - p;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; r2 = r1; t2 = t1; d1 = d; r1 = r; t1 = h; }
    else if (d < d2) { d2 = d; r2 = r; t2 = h; }
  }
  float edge = dot(0.5 * (r1 + r2), normalize(r2 - r1));
  vec3 tilt = mix(0.5 * (t1 + t2), t1, smoothstep(0.0, max(aa, 0.02), edge));
  // Reuse the hash bits in another order: the tilt must not follow the position inside the cell.
  return vec4(tilt.yzx * 2.0 - 1.0, edge);
}
