uniform sampler2D uInnerGrad;
uniform sampler2D uOuterGrad;
uniform sampler2D uInnerShadow;
uniform sampler2D uOuterShadow;
uniform int uMicroSteps;
uniform float uGlints;
uniform int uRelief;
uniform samplerCube uSky; // HDR sky, one mip level per step of roughness
uniform vec4 uBodyA[BODY_CAPSULES]; // skier silhouette: capsule start + radius
uniform vec3 uBodyB[BODY_CAPSULES];

in vec3 vWorldPos;
in float vMacroY;

float microHeight(vec2 p, LayerWeights w, float lod) {
  float h = 0.0;
  if (w.soft + w.carved > 0.01) {
    h += textureLod(uSoftTex, layerUV_softA(p), lod).r * LAYER_AMP_softA * w.soft;
    h += textureLod(uSastrugiTex, layerUV_sastA(p), lod).r * LAYER_AMP_sastA * w.carved;
    h += textureLod(uSastrugiTex, layerUV_sastB(p), lod).r * LAYER_AMP_sastB * w.carved;
  }
  if (w.rock > 0.01) h += textureLod(uRockTex, layerUV_rockA(p), lod).r * LAYER_AMP_rockA * w.rock;
  return h;
}

/** What reaches a point: x = unshadowed share, yzw = colour of the light that seeps through the snow in between. */
struct SunThroughSnow { float vis; vec3 seep; };

/**
 * Short march toward the sun through drifts, sastrugi and ski trenches. Where the ray runs inside the
 * snow its length gives the thickness, and with it the subsurface light: a thin lip glows, a thick one is
 * dark. Ice absorbs red first, so what comes through is blue.
 */
SunThroughSnow microShadow(vec2 p, vec2 macroGrad, LayerWeights w, float dist) {
  SunThroughSnow o = SunThroughSnow(1.0, vec3(0.0));
  float fade = 1.0 - smoothstep(55.0, 110.0, dist);
  if (fade <= 0.0 || uMicroSteps == 0) return o;
  float horiz = max(length(uSunDir.xz), 1e-3);
  vec2 dir = uSunDir.xz / horiz;
  float rise = uSunDir.y / horiz - dot(macroGrad, dir);
  float lod = clamp(log2(dist * 0.06), 0.0, 5.0);
  float reach = mix(2.8, 16.0, w.rock);
  // One texel of this mip covers 8 m: empty, and there is no track anywhere the short march over snow can get to.
  bool tracks = reach > 3.8 || textureLod(uTrackFar, (p - uTrackFarRect.xy) / uTrackFarRect.z + 0.5, 6.0).a > 0.0;
  float h0 = microHeight(p, w, lod);
  if (tracks) h0 += trackHeight(trackAt(p, 0.5));
  // Once the ray is higher than any drift can be, nothing further out can be in its way.
  float highest = LAYER_MAX_softA * w.soft + (LAYER_MAX_sastA + LAYER_MAX_sastB) * w.carved + LAYER_MAX_rockA * w.rock - h0 + 0.005
    + (tracks ? 0.5 : 0.0); // the rims of ski tracks stay well below that
  float vis = 1.0, last = 0.0, inside = 0.0;
  for (int i = 0; i < uMicroSteps; i++) {
    float k = (float(i) + 1.0) / float(uMicroSteps);
    float t = 0.02 + reach * k * k;
    if (rise * t > highest) break;
    vec2 q = p + dir * t;
    float h = microHeight(q, w, lod + k * 1.5);
    if (tracks && dist < 40.0) h += trackHeight(trackAt(q, 0.5 + k * 2.0));
    float under = h - h0 - rise * t;
    vis = min(vis, 1.0 - under / (0.020 + 0.24 * t));
    inside += (t - last) * smoothstep(-0.004, 0.012, under);
    last = t;
  }
  o.vis = mix(1.0, smoothstep(0.0, 1.0, vis), fade);
  o.seep = exp(-inside * vec3(11.0, 6.2, 3.8)) * (1.0 - o.vis) * (1.0 - w.rock);
  return o;
}

/** GGX highlight in the same units as the diffuse light. */
float highlight(float NdotH, float NdotV, float NdotL, float rough) {
  float a = rough * rough, a2 = a * a;
  float d = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float vis = 0.5 / max(mix(2.0 * NdotL * NdotV, NdotL + NdotV, a), 1e-3);
  return a2 / (d * d) * vis * NdotL;
}
/** Share of the sky mirrored by a rough surface (Karis' fit for the environment BRDF). */
float skyMirror(float f0, float rough, float NdotV) {
  vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
  float a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  return f0 * (-1.04 * a004 + r.z) + 1.04 * a004 + r.w;
}

/** Wind leaves snow on hard ice in torn, irregular sheets. */
float snowCover(vec2 p) {
  vec2 q = p + (vec2(vnoise(p / 3.1), vnoise(p / 3.1 + 9.0)) - 0.5) * 2.6;
  float n = vnoise(q / vec2(9.0, 5.0)) * 0.50 + vnoise(q / 2.3 + 4.0) * 0.27 + vnoise(p / 0.61) * 0.15 + vnoise(p / 0.17) * 0.08;
  return smoothstep(0.30, 0.62, n);
}

/**
 * What a season of storm wind leaves behind, a few centimetres high: x = fine grain brushed along the wind,
 * y = sheets of wind-packed slab, broken off along torn edges.
 */
float windBrushed(vec2 q) {
  return vnoise(q / vec2(1.30, 0.075)) * 0.45 + vnoise(q / vec2(0.55, 0.034) + 7.0) * 0.33 + vnoise(q / vec2(0.21, 0.05) + 3.0) * 0.22;
}
vec2 alongWind(vec2 p) {
  const vec2 W = vec2(WIND_COS, WIND_SIN);
  vec2 q = vec2(dot(p, W), dot(p, vec2(-W.y, W.x)));
  q.y += (vnoise(q / vec2(5.0, 2.6)) - 0.5) * 0.9;
  return q;
}
/** Two sheets, one on the other. Ragged at every scale, so the edges read as breaks and not as contour lines. */
vec2 slabRagged(vec2 p, vec2 q) { return q + (vec2(vnoise(p / 0.62), vnoise(p / 0.62 + 9.0)) - 0.5) * 0.34; }
float slabBroad(vec2 r) { return vnoise(r / vec2(17.0, 9.0) + 40.0) * 0.80; }
float slabSheets(vec2 p, vec2 r, float broad, float blur) {
  float field = broad + vnoise(r / vec2(4.1, 2.6) + 3.0) * 0.13 + vnoise(r / vec2(0.9, 0.6)) * 0.05 + vnoise(p / 0.13) * 0.02;
  float w = 0.0035 + blur * 0.035;
  return smoothstep(0.50 - w, 0.50 + w, field) * 0.6 + smoothstep(0.64 - w, 0.64 + w, field) * 0.4;
}
/**
 * The wind skin at `p` and `e` metres further along x and z. Most of the snow lies well inside a sheet or well
 * outside of all of them, and there the sheets are flat: no need to look for their edges.
 */
void windSkin(vec2 p, float e, float blur, bool fine, out vec2 s0, out vec2 sx, out vec2 sy) {
  vec2 px = p + vec2(e, 0.0), py = p + vec2(0.0, e);
  s0 = sx = sy = vec2(0.5, 0.0);
  vec2 q = alongWind(p), r = slabRagged(p, q), qx = q, qy = q;
  float broad = slabBroad(r);
  // The finer noises add 0 to 0.2, and the neighbours are hardly different.
  float slack = 0.005 + blur * 0.035 + e * 0.6;
  bool edges = broad + 0.20 > 0.50 - slack && broad < 0.64 + slack;
  if (fine || edges) {
    qx = alongWind(px);
    qy = alongWind(py);
  }
  if (fine) {
    s0.x = windBrushed(q);
    sx.x = windBrushed(qx);
    sy.x = windBrushed(qy);
  }
  if (edges) {
    vec2 rx = slabRagged(px, qx), ry = slabRagged(py, qy);
    s0.y = slabSheets(p, r, broad, blur);
    sx.y = slabSheets(px, rx, slabBroad(rx), blur);
    sy.y = slabSheets(py, ry, slabBroad(ry), blur);
  }
}

/** Analytic soft shadow of the skier, cast onto the snow. */
float bodyShadow(vec3 p) {
  vec3 rel = p - uBodyA[0].xyz;
  if (dot(rel, rel) > 400.0) return 1.0;
  // Most of the snow around is nowhere near the line from the skier away from the sun.
  vec3 aside = rel - uSunDir * dot(rel, uSunDir);
  if (dot(aside, aside) > 16.0) return 1.0;
  float vis = 1.0;
  for (int i = 0; i < BODY_CAPSULES; i++) {
    vec3 a = uBodyA[i].xyz - p;
    vec3 ab = uBodyB[i] - uBodyA[i].xyz;
    // Closest approach between the sun ray and the capsule axis.
    float abab = dot(ab, ab), abl = dot(ab, uSunDir), aab = dot(a, ab), al = dot(a, uSunDir);
    float s = clamp((al * abl - aab) / max(abab - abl * abl, 1e-4), 0.0, 1.0);
    vec3 c = a + ab * s;
    float t = dot(c, uSunDir);
    if (t < 0.0) continue;
    float d = length(c - uSunDir * t);
    float r = uBodyA[i].w, pen = 0.006 + t * 0.0055;
    vis = min(vis, smoothstep(r - pen, r + pen, d));
  }
  return vis;
}

/** Loose grains lying at random: xy = tilt of the grain at this point, z = its brightness, all around zero. */
vec3 grains(vec2 q) {
  vec2 base = floor(q - 0.5);
  float best = 9.0;
  vec3 id = vec3(0.5);
  for (int i = 0; i < 4; i++) {
    vec2 cell = base + vec2(float(i & 1), float(i >> 1));
    vec3 h = hash23(cell);
    vec2 r = cell + 0.15 + 0.7 * h.xy - q;
    float d = dot(r, r);
    if (d < best) { best = d; id = h; }
  }
  // Bright on top, dark in the gaps.
  return vec3(id.yz - 0.5, (id.x - 0.5) * 0.7 + 0.22 - best * 1.1);
}

/**
 * Single snow crystals that happen to mirror the sun into the eye. In photographs of real snow they are
 * rare, no larger than a point, and mostly just a little brighter than the snow around them; only one in
 * a great many is dazzling. They gather where the slope itself faces halfway between sun and eye.
 */
float glintLayer(vec2 p, float cell, mat2 toPixels, vec3 N, vec3 H) {
  vec2 g = p / cell;
  vec3 r = hash23(g);
  vec2 r2 = hash23(g + 913.0).xy;
  float ang = r.x * 6.28318;
  float tilt = 0.50 * sqrt(-log(1.0 - 0.999 * r.y)); // most crystals lie flat, few stand up
  vec3 mn = normalize(N + vec3(cos(ang) * tilt, 0.0, sin(ang) * tilt));
  float facet = smoothstep(0.9975, 0.9995, dot(mn, H));
  if (facet <= 0.0) return 0.0;
  // Measured in pixels, so a crystal stays a round point however obliquely the slope is seen.
  vec2 px = toPixels * ((fract(g) - 0.3 - 0.4 * r2) * cell);
  float power = r.z * r.z;
  power *= power;
  return facet * exp(-dot(px, px) * 2.6) * (0.10 + 1.9 * power * power);
}
float glints(vec2 p, vec2 fx, vec2 fy, float footprint, vec3 N, vec3 H) {
  float det = fx.x * fy.y - fx.y * fy.x;
  if (abs(det) < 1e-12) return 0.0;
  mat2 toPixels = mat2(fy.y, -fx.y, -fy.x, fx.x) / det;
  float level = max(0.0, log2(footprint * 3.0 / 0.006));
  float l0 = floor(level);
  float c0 = 0.006 * exp2(l0);
  return mix(glintLayer(p, c0, toPixels, N, H), glintLayer(p + 37.7, c0 * 2.0, toPixels, N, H), level - l0);
}

/** Triplanar rock relief as a world-space surface gradient; no smearing on vertical walls. */
vec4 rockTriplanar(vec3 p, vec3 bw, float scale) {
  float k = scale / ROCK_SPAN;
  vec4 sx = texture(uRockTex, p.zy * k);
  vec4 sy = texture(uRockTex, p.xz * k + 0.37);
  vec4 sz = texture(uRockTex, p.xy * k + 0.71);
  vec3 g = bw.x * vec3(0.0, sx.z, sx.y) + bw.y * vec3(sy.y, 0.0, sy.z) + bw.z * vec3(sz.y, sz.z, 0.0);
  return vec4(g, dot(bw, vec3(sx.x, sy.x, sz.x)));
}

/** Rough, crystalline skin of the stone, projected the same way. */
vec4 stoneSkin(vec3 p, vec3 bw) {
  float k = 1.0 / GRAIN_SPAN;
  vec4 sx = texture(uGrainTex, p.zy * k);
  vec4 sy = texture(uGrainTex, p.xz * k + 0.37);
  vec4 sz = texture(uGrainTex, p.xy * k + 0.71);
  vec3 g = bw.x * vec3(0.0, sx.z, sx.y) + bw.y * vec3(sy.y, 0.0, sy.z) + bw.z * vec3(sz.y, sz.z, 0.0);
  return vec4(g, dot(bw, vec3(sx.x, sy.x, sz.x)));
}

void main() {
  vec2 p = vWorldPos.xz;
  vec3 toEye = uCamPos - vWorldPos;
  float dist = length(toEye);
  vec3 V = toEye / dist;
  vec3 L = uSunDir;
  vec2 fx = dFdx(p), fy = dFdy(p);
  float footprint = max(length(fx), length(fy));
  // At grazing angles a pixel is long but thin; judging by its length alone would blur whole hillsides.
  float pixel = sqrt(length(fx) * length(fy)) * 1.3;
  // On walls the plan view shrinks to nothing: rock needs the pixel size in 3D.
  float rockPixel = sqrt(length(dFdx(vWorldPos)) * length(dFdy(vWorldPos)));

  // ---- Macro terrain -------------------------------------------------------------------------
  float ow = outerWeight(p);
  vec2 iuv = p / INNER_SPAN + 0.5, ouv = p / OUTER_SPAN + 0.5;
  vec4 macro = mix(texture(uInnerGrad, iuv), texture(uOuterGrad, ouv), ow);
  vec4 masks = mix(texture(uInnerMasks, iuv), texture(uOuterMasks, ouv), ow);
  float macroSun = mix(texture(uInnerShadow, iuv).r, texture(uOuterShadow, ouv).r, ow);
  vec2 g = macro.xy;
  vec3 baseN = normalize(vec3(-g.x, 1.0, -g.y));

  // ---- Rock ----------------------------------------------------------------------------------
  float rockMask = 0.0;
  vec3 rockN = baseN;
  vec3 rockAlb = vec3(0.0);
  float rockAO = 1.0;
  if (masks.z > 0.01) {
    vec3 bw = pow(abs(baseN), vec3(4.0));
    bw /= bw.x + bw.y + bw.z;
    // Projecting the displaced surface would smear the pattern down every bump.
    vec3 q = vec3(p.x, vMacroY, p.y);
    vec4 r0 = rockTriplanar(q, bw, 0.9);
    vec4 r1 = rockTriplanar(q.zyx + 11.0, bw.zyx, 3.7);
    r1.xyz = r1.zyx;
    vec4 r2 = vec4(0.0);
    float fine = 1.0 - smoothstep(350.0, 1100.0, dist);
    // Painted relief has no silhouette. Seen almost edge-on it would only stretch into streaks.
    float facing = smoothstep(0.02, 0.42, dot(baseN, V));
    if (fine > 0.0) r2 = rockTriplanar(q + 5.0, bw, 16.0) * fine;
    // The big blocks are real geometry, so their slope comes from the displacement layer itself.
    float blocks = rockRelief(macro.xy);
    vec2 bg = g + layerGrad_rockA(texture(uRockTex, layerUV_rockA(p))) * masks.z * blocks * (1.0 - ow);
    vec3 blockN = normalize(vec3(-bg.x, 1.0, -bg.y));
    // Finer copies keep the slope of the pattern, so their height shrinks with their scale.
    vec3 sg = r0.xyz * mix(0.30, 0.18, blocks) + r1.xyz * 0.22 + r2.xyz * 0.32;
    float skinFade = 1.0 - smoothstep(50.0, 140.0, dist);
    float closeUp = 1.0 - smoothstep(4.0, 13.0, dist);
    vec4 skin = vec4(0.0), coarse = vec4(0.0);
    if (skinFade > 0.0) {
      skin = stoneSkin(q, bw) * skinFade;
      coarse = stoneSkin(q.zyx * 0.23 + 3.0, bw.zyx) * skinFade;
      sg += skin.xyz * mix(1.4, 3.0, closeUp) + coarse.zyx * mix(2.0, 3.8, closeUp);
    }
    sg *= facing;

    // Beds of every thickness, from bands as high as a house to plates as thin as a hand.
    vec3 qx = dFdx(q), qy = dFdy(q);
    float fold = (vnoise(q.xz / 430.0 + 3.0) - 0.5) * 110.0 + (vnoise(q.xz / 71.0 + q.y / 97.0) - 0.5) * 11.0;
    float ripple = (vnoise(vec2(q.x + q.z, q.y * 1.4) / 9.0) - 0.5) * 1.5 + (vnoise(vec2(q.x - q.z, q.y * 1.7) / 2.3 + 7.0) - 0.5) * 0.36;
    // Small faults: the beds break off and go on a few metres higher or lower.
    float fault = floor(vnoise(q.xz / 120.0 + q.y / 310.0 + 11.0) * 9.0) * 7.3 + floor(vnoise(q.zx / 31.0 + q.y / 90.0) * 7.0) * 0.8;
    float b = dot(q, BED_UP) + fold + ripple + fault;
    float pxB = abs(dot(qx, BED_UP)) + abs(dot(qy, BED_UP));
    float pxQ = max(length(qx), length(qy));
    vec3 lean = vec3(0.0), bigLean = vec3(0.0);
    float cracks = 0.0, patina = 0.0, hollow = 1.0, shelf = 0.0;
    float size = 52.0;
    for (int o = 0; o < BED_OCTAVES; o++) {
      float keep = 1.0 - smoothstep(0.16, 0.50, max(pxB, pxQ * 0.35) / size);
      if (keep <= 0.0) break;
      float seed = float(o);
      // Some stretches are massive and barely layered, others break into thin plates.
      float layered = 0.12 + 0.88 * smoothstep(0.34, 0.70, vnoise(q.xz / (size * 3.1) + q.y / (size * 2.3) + seed * 3.7));
      Slabs l = slabs(q, b, blockN, size, seed, qx, qy, pxB);
      layered *= keep;
      lean += l.grad * layered * (o == 0 ? 0.45 : 0.62);
      if (o < 2) bigLean += l.grad * layered * 0.62;
      cracks = max(cracks, l.crack * keep * (o < 2 ? 0.45 : 0.75));
      patina += l.tone * keep * (0.35 + 0.65 * layered) * (o == 0 ? 0.25 : o == 1 ? 0.55 : 0.8);
      hollow *= mix(1.0, l.shade, layered);
      shelf = max(shelf, l.tread * layered * (o == 0 ? 0.35 : 1.0));
      size *= 0.34;
    }
    // Where it is not too steep to lie, frost-shattered pieces cover the slabs.
    float litter = 0.0, nook = 0.0;
    float lies = smoothstep(0.42, 0.66, blockN.y);
    if (dist < 160.0) {
      float piece = 1.15, tint = 0.0;
      vec3 rough3 = q + (vec3(vnoise(q.xz / 0.9 + q.y), vnoise(q.zy / 0.8 + 5.0), vnoise(q.yx / 0.85 + 3.0)) - 0.5) * 0.30;
      vec3 bumps = vec3(0.0);
      float gaps = 0.0;
      for (int o = 0; o < STONE_OCTAVES; o++) {
        float keep = 1.0 - smoothstep(0.14, 0.42, max(pxQ * 0.5, rockPixel) / piece);
        if (keep <= 0.0) break;
        float spread = keep * mix(0.30, 1.0, lies) * smoothstep(0.30, 0.55, vnoise(q.xz / (piece * 6.0) + q.y / (piece * 7.0) + float(o) * 9.0) + 0.18 * lies);
        float aa = 1.3 * rockPixel / piece, id;
        vec4 st = stones(rough3 / piece + float(o) * 19.7, 0.5 + float(o) * 1.9, aa, id);
        bumps += st.xyz * spread * (0.52 + 0.06 * float(o));
        tint += (id - 0.5) * spread * 0.44;
        float gap = 0.035 + aa;
        gaps = max(gaps, (1.0 - smoothstep(0.0, gap, st.w)) * spread * (0.25 + 0.75 * fract(id * 5.0)) * 0.035 / gap);
        litter = max(litter, spread);
        if (o < 2) nook = max(nook, (1.0 - smoothstep(0.02, 0.24, st.w)) * spread);
        piece *= 0.38;
      }
      lean = lean * (1.0 - 0.5 * litter) + bumps;
      cracks = max(cracks * (1.0 - 0.7 * litter), gaps);
      patina = patina * (1.0 - 0.4 * litter) + tint;
    }
    sg += lean;
    sg -= blockN * dot(blockN, sg);
    sg *= min(1.0, 1.5 / max(length(sg), 1e-3)); // steps of several sizes may not add up to an overhang
    rockN = normalize(blockN - sg);

    // Snow lies on the treads and in hollows, so on a big face it draws thin lines along the beds.
    vec3 ledge = r0.xyz * mix(0.30, 0.18, blocks) * facing + bigLean;
    ledge = normalize(blockN - ledge + blockN * dot(blockN, ledge));
    float relief = (r0.w * 0.20 + r1.w * 0.20 + r2.w * 0.13) * mix(0.12, 1.0, facing);
    float drift = smoothstep(0.30, 0.70, vnoise(q.xz / 33.0 + q.y / 41.0) * 0.6 + vnoise(q.xz / 6.0 + q.y / 7.0) * 0.4);
    float exposure = masks.z + relief - smoothstep(0.50, 0.86, ledge.y) * mix(0.30, 0.56, drift) - shelf * drift * 0.42 * smoothstep(0.10, 0.45, blockN.y) + macro.w * 0.10 - cracks * 0.10;
    // As in photographs of the Lhotse Face: where stones can lie, blown snow fills the gaps and only tops stick out.
    float dusting = smoothstep(0.40, 0.66, vnoise(q.xz / 4.7 + q.y / 6.1) * 0.55 + vnoise(q.zx / 1.3 + q.y / 1.9) * 0.25 + drift * 0.25);
    exposure -= lies * dusting * (0.44 + 0.40 * nook) * smoothstep(0.45, 0.70, blockN.y);
    exposure += (vnoise(q.xz * 7.0 + q.y * 5.0) - 0.5) * 0.16 * (1.0 - smoothstep(0.03, 0.09, rockPixel)); // ragged, crumbly rims
    float soften = 0.05 + min(fwidth(exposure), 0.3);
    rockMask = smoothstep(0.40 - soften, 0.40 + soften, exposure) * smoothstep(0.02, 0.2, masks.z);

    if (rockMask > 0.0) { // under snow nobody sees its colour
      // What the mountain is made of, from the top down: grey limestone, the Yellow Band's tan marble, dark schist,
      // and gneiss shot through with pale granite. South of the summit everything lies lower, as on the Lhotse Face.
      vec2 off = p - vec2(1600.0, -451.0);
      float level = q.y + dot(off, vec2(0.35, -0.94)) * 0.12 + smoothstep(700.0, 2400.0, off.y) * 950.0 + fold * 0.6 + (vnoise(p / 210.0) - 0.5) * 60.0;
      float tone = clamp(0.5 + 1.1 * (fbm(vec2(p.x + p.y, q.y * 1.2) * 0.021) - 0.5) + (vnoise(vec2(b / 5.5, (p.x - p.y) / 60.0)) - 0.5) * 0.35, 0.0, 1.0);
      vec3 limestone = mix(vec3(0.250, 0.236, 0.222), vec3(0.420, 0.398, 0.368), tone);
      vec3 marble = mix(vec3(0.255, 0.220, 0.170), vec3(0.455, 0.398, 0.314), tone);
      vec3 schist = mix(vec3(0.140, 0.130, 0.124), vec3(0.285, 0.258, 0.232), tone);
      vec3 gneiss = mix(vec3(0.185, 0.164, 0.146), vec3(0.330, 0.298, 0.264), tone);
      float sill = smoothstep(0.60, 0.67, vnoise(vec2(b / 95.0 + (p.x + p.y) / 700.0, (p.x - p.y) / 520.0)) * 0.8 + vnoise(q.xz / 60.0 + q.y / 31.0) * 0.2);
      gneiss = mix(gneiss, vec3(0.470, 0.440, 0.410), sill * 0.75);
      rockAlb = mix(gneiss, schist, smoothstep(6900.0, 7300.0, level));
      float interbed = smoothstep(0.30, 0.55, vnoise(vec2(b / 14.0, (p.x + p.y) / 340.0)));
      rockAlb = mix(rockAlb, mix(schist * 1.35, marble, interbed), smoothstep(8185.0, 8215.0, level));
      rockAlb = mix(rockAlb, limestone, smoothstep(8560.0, 8600.0, level));
      rockAlb *= clamp(1.0 + patina, 0.55, 1.5) * (1.0 - 0.62 * cracks);
      rockAlb *= mix(1.0, 0.82 + 0.30 * smoothstep(-0.6, 0.6, r1.w) + 0.20 * r2.w, facing);
      rockAlb *= clamp(1.0 + (skin.w * 22.0 + coarse.w * mix(12.0, 24.0, closeUp)) * facing, 0.55, 1.55);
      float gritty = 1.0 - smoothstep(0.010, 0.030, rockPixel);
      if (gritty > 0.0) rockAlb *= 1.0 + ((vnoise(q.xz * 23.0 + q.y * vec2(17.0, 29.0)) - 0.5) * 0.42 + (vnoise(q.zx * 61.0 + q.y * vec2(47.0, 71.0)) - 0.5) * 0.46) * gritty;
      rockAO = (1.0 - 0.55 * cracks) * hollow * mix(0.9, smoothstep(-1.5, 0.35, r0.w) * 0.45 + smoothstep(-1.2, 0.3, r1.w) * 0.32 + smoothstep(-1.0, 0.3, r2.w) * 0.23, facing);
    }
  }

  // Where the rock is bare, only the broad relief of the snow still counts (for the light in the hollows).
  bool snowShows = rockMask < 1.0;

  // Bare ice is rare: most of it carries a thin, broken cover of blown snow.
  float cover = 0.0;
  vec2 coverG = vec2(0.0);
  float iceField = masks.y;
  if (masks.y > 0.02 && dist < 900.0) {
    cover = snowCover(p);
    if (snowShows && dist < 45.0) {
      float e = max(0.03, footprint);
      coverG = (vec2(snowCover(p + vec2(e, 0.0)), snowCover(p + vec2(0.0, e))) - cover) / e * 0.012 * masks.y * (1.0 - smoothstep(20.0, 45.0, dist));
    }
    masks.y *= 1.0 - 0.92 * cover;
  }

  // ---- Snow relief: every layer adds its gradient, so geometry and shading match --------------
  LayerWeights w = layerWeights(masks);
  float rockShare = w.rock;
  w.rock *= rockRelief(macro.xy);
  float inside = 1.0 - ow;
  g += coverG;
  float cavity = 0.0;
  float crystal = 0.0;
  float brokenEdge = 0.0;
  vec4 track = vec4(0.0);
  vec2 trackG = vec2(0.0);
  if (inside > 0.0 && dist < 3500.0) {
    vec4 a = texture(uSoftTex, layerUV_softA(p));
    // Distant slopes keep the swells of the large copy but not its ripples, which repeat in rows.
    vec4 b = texture(uSoftTex, layerUV_softB(p), 5.5 * smoothstep(60.0, 350.0, dist));
    vec4 c = texture(uSastrugiTex, layerUV_sastA(p));
    vec4 d = texture(uSastrugiTex, layerUV_sastB(p));
    // From afar only the broad swells read; small relief would show its repetition instead.
    float broad = mix(1.0, 0.08, smoothstep(110.0, 520.0, dist));
    vec2 soft = layerGrad_softA(a) * broad + layerGrad_softB(b) * mix(1.0, 0.4, smoothstep(150.0, 900.0, dist));
    vec2 carved = (layerGrad_sastA(c) + layerGrad_sastB(d)) * broad;
    float sw = max(w.soft, 0.35 * rockShare);
    g += (soft * sw + carved * max(w.carved, 0.2 * rockShare)) * inside;
    cavity = (a.x * 5.0 * sw + (c.x * 9.0 + d.x * 9.0) * w.carved) * broad;

    // Ski tracks. A blurred mip tells cheaply whether any are nearby.
    if (dist < 150.0 && trackAt(p, 5.0).a > 0.0) {
      float lod = max(0.0, log2(footprint / TRACK_TEXEL));
      track = trackAt(p, lod);
      float e = max(TRACK_TEXEL, footprint * 0.7);
      if (max(abs(p.x - uTrackNearRect.x), abs(p.y - uTrackNearRect.y)) > uTrackNearRect.z * 0.44) e = max(e, TRACK_FAR_TEXEL);
      trackG = vec2(
        trackHeight(trackAt(p + vec2(e, 0.0), lod)) - trackHeight(trackAt(p - vec2(e, 0.0), lod)),
        trackHeight(trackAt(p + vec2(0.0, e), lod)) - trackHeight(trackAt(p - vec2(0.0, e), lod))
      ) / (2.0 * e);
      g += trackG;
    }

    // Brushed grain and broken slabs: the texture between the big drifts and the single grains.
    float skinFade = (1.0 - smoothstep(0.05, 0.20, footprint)) * (1.0 - 0.8 * masks.y) * (1.0 - smoothstep(0.01, 0.05, track.x + track.y)) * (1.0 - masks.z);
    if (snowShows && skinFade > 0.01) {
      float windy = smoothstep(0.25, 0.65, masks.w + (vnoise(p / 6.3 + 17.0) - 0.5) * 0.5);
      vec2 height = vec2(mix(0.0012, 0.0034, windy) * (1.0 - smoothstep(0.008, 0.035, footprint)), mix(0.003, 0.008, max(masks.x, windy))) * skinFade;
      float e = max(0.011, footprint * 0.7);
      vec2 s0, sx, sy;
      windSkin(p, e, footprint, height.x > 0.0, s0, sx, sy);
      vec2 dx = sx - s0, dy = sy - s0;
      g += vec2(dot(dx, height), dot(dy, height)) / e;
      // Freshly broken edges are bright, coarse snow.
      brokenEdge = clamp((abs(dx.y) + abs(dy.y)) * 2.6, 0.0, 1.0) * skinFade * (0.40 + 0.60 * vnoise(p / 0.9 + 70.0));
      cavity += (s0.x - 0.5) * height.x * 8.0;
    }

    // Clods belong to churned snow. Settled snow is silky, with only a fine sugary grain up close.
    float grainFade = 1.0 - smoothstep(25.0, 70.0, dist);
    if (grainFade > 0.0) {
      vec2 q1 = mat2(0.940, 0.342, -0.342, 0.940) * p;
      vec2 q2 = mat2(0.326, 0.946, -0.946, 0.326) * p * 0.37;
      vec4 e1 = texture(uGrainTex, q1 / GRAIN_SPAN);
      vec4 e2 = texture(uGrainTex, q2 / GRAIN_SPAN);
      float pressed = smoothstep(0.02, 0.09, track.x);
      float settled = (1.0 - 0.85 * masks.y) * mix(1.0, 0.4, pressed);
      float amt = settled * mix(0.17, 0.22, masks.x) + track.z * 0.9;
      vec2 gg = transpose(mat2(0.940, 0.342, -0.342, 0.940)) * e1.yz * 1.1
              + transpose(mat2(0.326, 0.946, -0.946, 0.326)) * e2.yz * 1.0;
      g += gg * amt * grainFade;
      cavity += (e1.x * 26.0 + e2.x * 20.0) * amt * grainFade;
      float sugarFade = 1.0 - smoothstep(4.0, 18.0, dist);
      if (sugarFade > 0.0) {
        vec4 e3 = texture(uGrainTex, mat2(0.707, 0.707, -0.707, 0.707) * p * 6.3 / GRAIN_SPAN);
        g += transpose(mat2(0.707, 0.707, -0.707, 0.707)) * e3.yz * 0.30 * settled * sugarFade;
        // Single grains: some faces catch the light, others look into the dark between them.
        // They stay their true size, so they melt into an even white a few metres out.
        float near = 1.0 - smoothstep(0.0025, 0.011, footprint);
        vec2 turned = mat2(0.921, 0.390, -0.390, 0.921) * p;
        vec3 grainHash = near > 0.0 && snowShows ? mix(grains(p / 0.0046), grains(turned / 0.0105 + 51.0), 0.45) : vec3(0.0);
        float loose = settled * near * (1.0 - 0.6 * pressed);
        crystal = grainHash.z * loose;
        g += grainHash.xy * 0.34 * loose;
      }
    }
  }

  // Distant slopes: runnels down the fall line, drifts across the open snow. Close up the real
  // displacement takes over, so this fades out before the skier gets there.
  float farRelief = 0.0;
  float tone2 = 0.0;
  if (uRelief > 0 && dist > 25.0 && masks.z < 0.98) {
    float appear = smoothstep(25.0, 130.0, dist);
    float steep = length(macro.xy);
    float runnel = smoothstep(0.26, 0.80, steep);
    float open = (1.0 - smoothstep(0.35, 0.75, steep)) * (0.35 + 0.9 * smoothstep(0.3, 0.7, masks.w));
    float patchy = smoothstep(0.25, 0.75, vnoise(p / 170.0 + 3.1));
    vec2 rg = vec2(0.0);
    vec2 down = macro.xy;
    // Beyond the detailed grid the mesh is coarse, so the shading supplies the big gullies too.
    float wave = mix(17.0, 105.0, ow), amp = mix(0.050, 0.075, ow);
    for (int o = 0; o < uRelief; o++) {
      float keep = 1.0 - smoothstep(0.16, 0.45, pixel / wave);
      if (keep > 0.0) {
        if (runnel > 0.0) {
          vec3 r = gullies(p / wave + float(o) * 13.7, down);
          float a = amp * runnel * mix(0.06 + 0.8 * patchy, 0.25 + patchy, ow) * keep;
          rg += r.yz * a;
          down += r.yz * a;
          farRelief += r.x * a * 3.0;
        }
        if (open > 0.0) {
          vec3 w2 = windDrift(p + float(o) * 71.0, vec2(4.6, 1.0) * wave * 1.5, 2.3);
          float a = wave * 1.5 * (0.12 + 0.03 * float(o)) * open * keep;
          rg += w2.yz * a;
          farRelief += (w2.x - 0.4) * 0.16 * open * keep;
        }
      }
      wave *= 0.45;
      amp *= 0.9;
    }
    g += rg * appear * (1.0 - 0.7 * smoothstep(0.0, 0.5, masks.z));
    farRelief *= appear;
    tone2 = (patchy - 0.5) * appear;
  }
  // Hanging snow and ice settle in steps: a rolled lip, a short shaded face under it, broken along its length.
  float ledges = 0.0;
  if (uRelief > 0 && dist > 60.0 && masks.z < 0.5) {
    float steep = length(macro.xy);
    float zone = smoothstep(0.22, 0.42, steep) * smoothstep(60.0, 200.0, dist) * (1.0 - 2.0 * masks.z)
      * (1.0 - smoothstep(0.05, 0.16, pixel / 46.0));
    if (zone > 0.01) zone *= smoothstep(0.34, 0.54, vnoise(p / 190.0 + 33.0) * 0.65 + vnoise(p / 61.0 - 7.0) * 0.35);
    if (zone > 0.01) {
      vec2 bent = p + (vec2(vnoise(p / 29.0 + 3.0), vnoise(p / 29.0 + 15.0)) - 0.5) * 17.0 + (vec2(vnoise(p / 7.0), vnoise(p / 7.0 + 5.0)) - 0.5) * 3.5;
      vec3 step1 = alignedWaves(bent / 78.0 + 11.0, vec2(-macro.y, macro.x), 1.7);
      float broken = smoothstep(0.38, 0.66, vnoise(bent / 24.0 + 40.0));
      float face = smoothstep(0.62, 0.98, step1.x) * broken * zone;
      ledges = face;
      g += normalize(macro.xy) * (face * 1.25 - smoothstep(0.1, 0.7, step1.x) * (1.0 - face) * 0.16 * zone * broken);
      farRelief -= face * 0.35;
    }
  }

  vec3 snowN = normalize(vec3(-g.x, 1.0, -g.y));

  // ---- Material ------------------------------------------------------------------------------
  float iceMask = masks.y * (1.0 - smoothstep(0.0, 0.05, track.y));
  float mottled = 0.5; // matters for crust, ice and the forest line only
  if (masks.x > 0.0 || iceMask > 0.0 || vWorldPos.y < 4400.0) mottled = fbm(p * 0.021);
  // ---- Roughness map: loose crystals scatter, wind and skis polish, ice mirrors.
  float worn = vnoise(p / 7.3 + 13.0) * 0.6 + vnoise(p / 0.43) * 0.4;
  float rough = mix(0.88, 0.60, smoothstep(0.35, 0.75, masks.w));
  rough = mix(rough, 0.58, masks.x);
  rough = mix(rough, 0.40, smoothstep(0.02, 0.09, track.x) * (1.0 - clamp(track.z * 2.0, 0.0, 1.0)));
  rough = mix(rough, 0.16 + 0.22 * worn, iceMask);
  rough = clamp(rough + (worn - 0.5) * 0.10 + smoothstep(20.0, 400.0, dist) * 0.14, 0.10, 0.95);
  vec3 powder = vec3(0.900, 0.925, 0.955);
  // Wind-packed snow is hardly darker than fresh snow. Stronger differences read as stains, not as weather.
  vec3 crust = mix(vec3(0.878, 0.902, 0.932), vec3(0.900, 0.918, 0.942), mottled);
  vec3 ice = mix(vec3(0.66, 0.78, 0.86), vec3(0.79, 0.87, 0.93), smoothstep(0.15, 0.85, mottled + cavity * 0.1));
  vec3 snowAlb = mix(mix(powder, crust, masks.x), ice, iceMask * 0.55);
  // Fracture lines and trapped air in the ice.
  if (iceMask > 0.05 && dist < 40.0) {
    vec2 q = p + (vec2(vnoise(p / 0.8), vnoise(p / 0.8 + 5.0)) - 0.5) * 0.7;
    float line = min(abs(vnoise(q / 1.7) - 0.5), abs(vnoise(q.yx / 0.9 + 7.0) - 0.5) * 1.4);
    snowAlb = mix(snowAlb, vec3(0.86, 0.92, 0.96), (1.0 - smoothstep(0.0, 0.018 + footprint * 0.4, line)) * 0.55 * iceMask * (1.0 - smoothstep(15.0, 40.0, dist)));
  }
  snowAlb *= 1.0 + crystal * 0.13;
  snowAlb = mix(snowAlb, vec3(0.97), brokenEdge);

  // Wind-packed snow is duller than fresh snow; from afar that patchwork is most of what one sees.
  snowAlb *= 1.0 - 0.03 * smoothstep(0.30, 0.8, masks.w + tone2 * 0.25) - 0.03 * clamp(-farRelief, 0.0, 1.0);

  // Crevasses open where the glacier bends over a step, across the flow. Closer in they are snowed over.
  float crevasse = 0.0;
  if (uRelief > 1 && dist > 90.0 && masks.z < 0.3) {
    float steep = length(macro.xy);
    float zone = smoothstep(0.18, 0.34, steep) * (1.0 - smoothstep(0.62, 0.90, steep))
      * smoothstep(5000.0, 5250.0, vWorldPos.y) * (1.0 - smoothstep(7300.0, 7700.0, vWorldPos.y)) * smoothstep(90.0, 240.0, dist) * (1.0 - smoothstep(4.0, 16.0, footprint));
    if (zone > 0.01) zone *= smoothstep(0.62, 0.70, vnoise(p / 420.0 + 21.0) * 0.7 + vnoise(p / 130.0 + 4.0) * 0.3);
    if (zone > 0.01) {
      vec2 bent = p + (vec2(vnoise(p / 47.0), vnoise(p / 47.0 + 9.0)) - 0.5) * 26.0;
      float c1 = alignedWaves(bent / 150.0 + 5.0, vec2(-macro.y, macro.x), 2.7).x;
      // Widths change along each crack and most of them pinch out under snow bridges.
      float open = zone * smoothstep(0.30, 0.55, vnoise(bent / 75.0 + 60.0)) * (0.5 + vnoise(p / 9.0));
      float aa = clamp(footprint / 55.0 * 3.0, 0.008, 0.4);
      float width = 0.075 * open;
      crevasse = smoothstep(1.0 - width - aa, 1.0 - width * 0.5, c1 + 0.02) * smoothstep(0.30, 0.55, open) * (1.0 - masks.z * 3.0);
      snowAlb = mix(snowAlb, vec3(0.16, 0.33, 0.48), crevasse * 0.9);
    }
  }

  // Below the tree line the valley sides are dark forest with snow between the trees.
  float forest = (1.0 - smoothstep(3700.0, 4100.0, vWorldPos.y + (mottled - 0.5) * 320.0)) * smoothstep(4.0, 14.0, length(macro.xy) * 57.3);
  if (forest > 0.0) {
    float trees = smoothstep(0.30, 0.62, vnoise(p * 0.045) * 0.55 + vnoise(p * 0.17) * 0.45);
    snowAlb = mix(snowAlb, vec3(0.052, 0.075, 0.066), forest * mix(0.72, trees, 1.0 - smoothstep(900.0, 4000.0, dist)) * 0.92);
  }

  vec3 N = normalize(mix(snowN, rockN, rockMask));
  vec3 alb = mix(snowAlb, rockAlb, rockMask);
  float snow = 1.0 - rockMask;
  rough = mix(rough, 0.94, rockMask);
  float matt = 1.0 - 0.88 * rockMask; // dry stone has next to no sheen, least of all in its cracks

  // ---- Sunlight ------------------------------------------------------------------------------
  float sunVis = (1.0 - 0.85 * crevasse) * (1.0 - 0.6 * ledges) * clamp(1.0 + farRelief * 0.45, 0.8, 1.0) * macroSun * (1.0 - cloudShadowAt(p)) * mix(1.0, 0.32, uStorm);
  sunVis *= smoothstep(-0.10, 0.06, dot(baseN, L));
  vec3 seep = vec3(0.0);
  if (sunVis > 0.004 && dist < 110.0) {
    SunThroughSnow through = microShadow(p, macro.xy, w, dist);
    seep = through.seep * sunVis;
    float castVis = mix(1.0, through.vis, 0.80);
    castVis = min(castVis, bodyShadow(vWorldPos));
    sunVis *= mix(1.0, castVis, 1.0 - uStorm * 0.75);
  }
  // Snow scatters light sideways by centimetres, which washes out the finest relief.
  float NdotL = mix(dot(N, L), dot(baseN, L), 0.16 * snow);
  // Light diffuses inside snow; blue travels furthest, so terminators soften and cool.
  vec3 wrap = vec3(0.060, 0.095, 0.150) * snow * (1.0 - forest);
  vec3 diffuse = max(vec3(0.0), (NdotL + wrap) / (1.0 + wrap));
  // The same sideways travel bleeds light into the rim of every shadow, blue furthest.
  vec3 bled = mix(vec3(sunVis), pow(vec3(sunVis), vec3(1.25, 0.92, 0.70)), snow * (1.0 - forest));
  vec3 direct = uSunColor * uSunIntensity * (diffuse * bled + seep * 0.62 * snow);

  // ---- Sky and bounce light ------------------------------------------------------------------
  float ao = mix(0.35, 1.0, macro.z) * mix(1.0, 0.35 + 0.65 * rockAO, rockMask);
  float microAO = clamp(1.0 + min(cavity, 0.25) * 0.42, 0.72, 1.08);
  float inTrench = smoothstep(0.0, 0.16, track.x) * snow;
  microAO *= 1.0 - 0.36 * inTrench;
  microAO *= 1.0 - 0.6 * crevasse;
  microAO *= clamp(1.0 + farRelief * 1.5, 0.62, 1.16);
  float skyFacing = 0.5 + 0.5 * N.y;
  float awayFromSun = 0.5 - 0.5 * dot(N.xz, normalize(L.xz)) * (1.0 - uStorm);
  // In shade the open, sunward sky still outshines the rest, so relief never goes completely flat.
  float skyLean = dot(N - baseN, vec3(L.x, 0.35, L.z));
  vec3 zenithLight = mix(vec3(dot(uShadowSky, vec3(0.3, 0.5, 0.2))), uShadowSky, 0.68) * 1.12;
  vec3 skyLight = mix(zenithLight, uSkyHorizon * 0.80, (1.0 - awayFromSun) * 0.45 + (1.0 - skyFacing) * 0.3);
  // The HDR sky itself, blurred to a few texels: relief turned towards its bright side lights up.
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
  float dome = dot(textureLod(uSky, N, 4.0).rgb, LUM), domeFlat = dot(textureLod(uSky, baseN, 4.0).rgb, LUM);
  skyLight *= clamp(dome / max(domeFlat, 0.02), 0.72, 1.5);
  vec3 ambient = mix(uGroundBounce * 0.62, skyLight, skyFacing) * uShadowFill * 1.30 * ao * microAO
    * clamp(1.0 + 0.9 * skyLean * (1.0 - 0.7 * uStorm), 0.6, 1.4);
  // Sunlit snow around lights up hollows and shaded walls.
  ambient += uSunColor * uSunIntensity * (1.0 - macro.z * 0.8) * 0.10 * macroSun * (0.4 + 0.6 * microAO);

  // Snowfields all around throw light into shaded rock, so its dark sides stay grey instead of black.
  ambient += (uGroundBounce * 0.30 + skyLight * 0.22) * uShadowFill * rockMask * mix(0.45, 1.0, rockAO) * mix(0.6, 1.0, macro.z);

  vec3 col = alb * (direct + ambient);

  // ---- Subsurface glow -----------------------------------------------------------------------
  float throughLight = pow(max(0.0, dot(-V, normalize(L + N * 0.35))), 3.0);
  float thin = clamp(0.35 + cavity * 1.2 + track.y * 5.0, 0.0, 1.0);
  col += uSSSColor * snow * (1.0 - forest) * sunVis * (throughLight * thin * 0.20 + inTrench * 0.075);

  // ---- Specular ------------------------------------------------------------------------------
  vec3 H = normalize(L + V);
  float NdotH = max(0.0, dot(N, H)), NdotV = max(0.0, dot(N, V));
  float fres = 0.02 + 0.98 * pow(1.0 - max(0.0, dot(V, H)), 5.0);
  float gloss = 1.0 - forest * snow;
  col += uSunColor * uSunIntensity * highlight(NdotH, max(NdotV, 0.02), max(0.0, NdotL), rough) * fres * sunVis * gloss * matt * mix(3.0, 1.25, snow * (1.0 - iceMask));
  float mirror = skyMirror(0.02, rough, NdotV) * mix(0.55, 1.0, iceMask * snow);
  col += textureLod(uSky, reflect(-V, normalize(mix(baseN, N, 0.6))), rough * 5.0).rgb * mirror * ao * microAO * gloss * matt;

  if (uGlints > 0.0 && dist < 30.0 && rockMask < 0.5 && sunVis > 0.0) {
    float fade = (1.0 - smoothstep(9.0, 30.0, dist)) * (1.0 - uStorm) * (1.0 - 0.5 * inTrench);
    float sparkle = glints(p, fx, fy, footprint, normalize(mix(baseN, N, 0.35)), H);
    // Bare ice has no loose crystals.
    col += uSunColor * sparkle * fade * sunVis * snow * uGlints * 9.0 * (1.0 - iceMask);
  }

  // Spindrift: the wind drags thin veils of loose snow along the ground.
  if (dist < 260.0 && baseN.y > 0.48) { // it runs along the ground, it does not hang on walls
    const vec2 W = vec2(WIND_COS, WIND_SIN);
    vec2 q = vec2(dot(p, W), dot(p, vec2(-W.y, W.x)));
    q.y += (vnoise(q / 23.0 + 2.0) - 0.5) * 7.0;
    float gust = smoothstep(0.42, 0.78, vnoise(vec2(q.x - uTime * 9.0, q.y) / vec2(38.0, 17.0)) + 0.35 * uStorm);
    if (gust > 0.0) {
      float veil = vnoise(vec2(q.x - uTime * 7.5, q.y * 5.0) / vec2(5.2, 4.2)) * 0.6 + vnoise(vec2(q.x - uTime * 9.5, q.y * 7.0) / vec2(1.7, 2.1)) * 0.4;
      veil = smoothstep(0.44, 0.82, veil) * gust * smoothstep(1.5, 9.0, dist) * (1.0 - smoothstep(90.0, 260.0, dist));
      veil *= clamp(0.35 + 1.1 * (1.0 - NdotV), 0.0, 1.0) * (1.0 - 0.7 * inTrench);
      veil *= smoothstep(0.48, 0.76, baseN.y);
      vec3 blown = vec3(0.93, 0.95, 0.97) * (uSunColor * uSunIntensity * macroSun * 0.62 + skyLight * uShadowFill * 1.35);
      col = mix(col, blown, veil * 0.42);
    }
  }

  gl_FragColor = vec4(min(applyAtmosphere(col, vWorldPos), vec3(24.0)), 1.0);
}
