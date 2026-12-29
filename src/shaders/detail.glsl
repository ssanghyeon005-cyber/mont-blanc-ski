// Relief smaller than the macro grid. The layerUV_* / LAYER_* helpers are generated from
// src/terrain/detailLayers.ts so the GPU and the physics always agree.
uniform sampler2D uSoftTex;
uniform sampler2D uSastrugiTex;
uniform sampler2D uGrainTex;
uniform sampler2D uRockTex;
uniform sampler2D uInnerMasks;
uniform sampler2D uOuterMasks;
uniform sampler2D uTrackNear;
uniform sampler2D uTrackFar;
uniform vec3 uTrackNearRect; // centre xz, span
uniform vec3 uTrackFarRect;

struct LayerWeights { float soft; float carved; float rock; };

/** Mirrors layerWeights() in detailLayers.ts. */
LayerWeights layerWeights(vec4 m) {
  float snow = 1.0 - m.z;
  LayerWeights w;
  w.soft = snow * (1.05 - 0.6 * m.w) * (1.0 - 0.65 * m.x) * (1.0 - 0.8 * m.y);
  w.carved = snow * min(1.0, 0.03 + 0.14 * smoothstep(0.48, 0.7, m.w) + 0.26 * m.x) * (1.0 - 0.72 * m.y);
  w.rock = m.z;
  return w;
}

/** Mirrors rockRelief() in detailLayers.ts: no top-down blocks on steep walls. */
float rockRelief(vec2 grad) { return 1.0 - smoothstep(0.7, 1.9, length(grad)); }

/** Ski trench at a point: depth, berm height, disturbance, coverage. */
vec4 trackAt(vec2 p, float lod) {
  vec2 a = (p - uTrackNearRect.xy) / uTrackNearRect.z;
  float edge = max(abs(a.x), abs(a.y));
  float nearW = 1.0 - smoothstep(0.40, 0.48, edge);
  vec4 t = vec4(0.0);
  if (nearW > 0.0) t = textureLod(uTrackNear, a + 0.5, lod) * nearW;
  if (nearW < 1.0) {
    vec2 b = (p - uTrackFarRect.xy) / uTrackFarRect.z;
    float farW = (1.0 - nearW) * (1.0 - smoothstep(0.42, 0.5, max(abs(b.x), abs(b.y))));
    if (farW > 0.0) t += textureLod(uTrackFar, b + 0.5, max(0.0, lod - log2(TRACK_FAR_TEXEL / TRACK_TEXEL))) * farW;
  }
  return t;
}
/** Signed displacement of a trench sample; berms never fill a neighbouring trench. */
float trackHeight(vec4 t) {
  return t.y * (1.0 - smoothstep(0.0, 0.012, t.x)) - t.x;
}
