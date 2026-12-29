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

/** Upright of Everest's beds: they dip gently to the north-north-east. */
const vec3 BED_UP = vec3(0.091, 0.966, -0.243);

/** One generation of slabs: how it leans the surface, how pale each slab is, open joints, hollows, and flat tops. */
struct Slabs { vec3 grad; float tone; float crack; float shade; float tread; };

float bedEdge(float k, float seed) { return k + 0.72 * hash21(vec2(k, seed)) - 0.36; }

/**
 * Bedded rock: layers of uneven thickness, each split by upright joints into slabs that jut out by different
 * amounts, so a face climbs in small steps. Computed in 3D from the rock itself: nothing stretches down a wall.
 * `b` is the height across the beds in metres, `n` the surface, `dx`/`dy` the pixel's footprint in 3D.
 */
Slabs slabs(vec3 q, float b, vec3 n, float size, float seed, vec3 dx, vec3 dy, float pxB) {
  Slabs o;
  float t = b / size + seed * 7.31, k = floor(t);
  float lo = bedEdge(k, seed), hi = bedEdge(k + 1.0, seed);
  if (t < lo) { k -= 1.0; hi = lo; lo = bedEdge(k, seed); }
  else if (t > hi) { k += 1.0; lo = hi; hi = bedEdge(k + 1.0, seed); }
  float thick = (hi - lo) * size, f = (t - lo) / (hi - lo);
  vec3 bed = hash23(vec2(k + 71.0, seed + 3.0));

  // Two joint sets, turned for every generation and shifted from bed to bed.
  float a = 0.4 + seed * 1.9;
  vec3 j1 = vec3(cos(a), 0.0, sin(a)), j2 = vec3(cos(a + 1.3), 0.0, sin(a + 1.3));
  vec2 len = size * vec2(1.6 + 3.2 * bed.x, 2.0 + 3.6 * bed.y);
  vec2 uv = vec2(dot(q, j1), dot(q, j2)) / len + bed.yz * 37.0;
  vec2 cell = floor(uv), fr = uv - cell;
  vec2 cut = vec2(hash21(vec2(cell.x + k * 57.0, seed + 5.0)), hash21(vec2(cell.y + k * 57.0, seed + 9.0))) * 0.44 + 0.28;
  vec2 upper = step(cut, fr);
  vec2 id = cell * 2.0 + upper;
  vec2 dLo = mix(fr, fr - cut, upper), dHi = mix(cut - fr, 1.0 - fr, upper);
  vec2 joint = id + step(dHi, dLo);
  // Distance to the joint as it lies on this face; a face that runs along a joint never meets it.
  vec2 along = sqrt(max(vec2(1e-3), 1.0 - vec2(dot(n, j1), dot(n, j2)) * vec2(dot(n, j1), dot(n, j2))));
  vec2 d = min(dLo, dHi) * len / along;
  vec2 px = vec2(abs(dot(dx, j1)) + abs(dot(dy, j1)), abs(dot(dx, j2)) + abs(dot(dy, j2))) / along;
  vec3 slab = hash23(vec2(id.x + k * 157.0, id.y + seed * 31.0));

  float width = 0.022 * size;
  vec2 w = max(vec2(width), px * 1.2);
  vec2 open = vec2(hash21(vec2(joint.x + k * 91.0, seed + 11.0)), hash21(vec2(joint.y + k * 91.0, seed + 13.0)));
  vec2 c = (1.0 - smoothstep(vec2(0.0), w, d)) * smoothstep(0.35, 0.75, open) * width / w;
  o.crack = max(c.x, c.y);

  // Riser below, tread on top. The tread turns up towards the sky, the riser makes up for it by standing steeper.
  float jut = 0.25 + 0.75 * slab.x;
  float top = 0.16 + 0.26 * bed.z;
  float soft = clamp(pxB / thick, 0.05, 0.5);
  float tread = smoothstep(1.0 - top - soft, 1.0 - top + soft, f) * (1.0 - smoothstep(1.0 - soft, 1.0, f) * 0.5);
  float facing = dot(n, BED_UP);
  vec3 upslope = BED_UP - n * facing;
  o.grad = upslope * jut * mix(top / (1.0 - top), -1.0 / max(facing, 0.42), tread) + (slab.zxy - 0.5) * 0.42;
  o.tread = tread * jut;
  o.shade = 1.0 - (1.0 - smoothstep(0.0, 0.30 + soft, f)) * jut * 0.60;
  o.tone = (bed.y - 0.5) * 0.36 + (slab.y - 0.5) * 0.26;
  return o;
}

/**
 * Frost-shattered stones lying on the rock: every 3D cell is one flat-faced, angular piece.
 * xyz = its lean, with edges rounding off towards the neighbour; w = distance to the gap around it, in cell
 * units; `id` is a random number per stone.
 */
vec4 stones(vec3 p, float turn, float aa, out float id) {
  float c = cos(turn), s = sin(turn);
  mat2 spin = mat2(c, -s, s, c);
  p.xz = spin * p.xz;
  p.x *= 0.58; // slivers and plates, longer than wide, wider than thick
  p.y = dot(p, vec3(0.2, 1.7, -0.3));
  vec3 base = floor(p - 0.5);
  float d1 = 1e3, d2 = 1e3;
  vec3 r1 = vec3(0.0), r2 = vec3(1.0), t1 = vec3(0.0), t2 = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 cell = base + vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2));
    ivec3 k = ivec3(cell);
    uint n = hashU(uvec2(k.x + k.z * 7919, k.y + k.z * 104729));
    vec3 h = vec3(uvec3(n, n >> 10u, n >> 20u) & 1023u) / 1023.0;
    vec3 r = cell + 0.08 + 0.84 * h - p;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; r2 = r1; t2 = t1; d1 = d; r1 = r; t1 = h; }
    else if (d < d2) { d2 = d; r2 = r; t2 = h; }
  }
  vec3 over = normalize(r2 - r1);
  float edge = dot(0.5 * (r1 + r2), over);
  // Reuse the hash bits in another order: the tilt must not follow the position inside the cell.
  vec3 tilt = mix(0.5 * (t1 + t2), t1, smoothstep(0.0, max(aa, 0.02), edge));
  id = fract(t1.x * 7.0 + t1.y * 3.0 + t1.z);
  // Some pieces lie on top of others: their rim drops off, the lower one runs in underneath.
  float drop = (1.0 - smoothstep(0.03, 0.05 + 0.16 * t1.y + aa, edge)) * (t1.x > t2.x ? 1.0 : 0.25) * (1.0 - min(aa * 2.0, 0.8));
  over.xz = (over.xz * vec2(0.58, 1.0)) * spin;
  return vec4((tilt.yzx * 2.0 - 1.0) - over * drop * 1.7, edge);
}
