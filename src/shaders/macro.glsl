// Macro terrain lookups shared by the terrain vertex shader and the sun-shadow bake.
uniform highp sampler2D uInnerHeight;
uniform highp sampler2D uOuterHeight;

float outerWeight(vec2 p) {
  return smoothstep(BLEND_START, BLEND_END, max(abs(p.x), abs(p.y)));
}
float gridBilinear(highp sampler2D tex, vec2 p, float span, int lod) {
  ivec2 size = textureSize(tex, lod);
  vec2 f = (p / span + 0.5) * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(f));
  vec2 t = f - vec2(i);
  ivec2 hi = size - 1;
  float a = texelFetch(tex, clamp(i, ivec2(0), hi), lod).r;
  float b = texelFetch(tex, clamp(i + ivec2(1, 0), ivec2(0), hi), lod).r;
  float c = texelFetch(tex, clamp(i + ivec2(0, 1), ivec2(0), hi), lod).r;
  float d = texelFetch(tex, clamp(i + ivec2(1, 1), ivec2(0), hi), lod).r;
  return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
}
vec4 bspline(float t) {
  float s = 1.0 - t;
  return vec4(s * s * s, 3.0 * t * t * t - 6.0 * t * t + 4.0, 3.0 * s * s * s - 6.0 * s * s + 4.0, t * t * t) / 6.0;
}
float gridSpline(highp sampler2D tex, vec2 p, float span) {
  ivec2 size = textureSize(tex, 0);
  vec2 f = (p / span + 0.5) * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(f));
  vec4 wx = bspline(f.x - float(base.x));
  vec4 wz = bspline(f.y - float(base.y));
  float sum = 0.0;
  for (int j = 0; j < 4; j++) {
    float row = 0.0;
    for (int i = 0; i < 4; i++) {
      row += texelFetch(tex, clamp(base + ivec2(i - 1, j - 1), ivec2(0), size - 1), 0).r * wx[i];
    }
    sum += row * wz[j];
  }
  return sum;
}
/** Height filtered for a mesh whose cells are `spacing` metres wide. */
float gridHeight(highp sampler2D tex, vec2 p, float span, float spacing) {
  float lod = max(0.0, log2(spacing * float(textureSize(tex, 0).x) / span));
  int l = int(lod);
  float fine = l == 0 ? gridSpline(tex, p, span) : gridBilinear(tex, p, span, l);
  if (lod <= 0.0) return fine;
  return mix(fine, gridBilinear(tex, p, span, l + 1), lod - float(l));
}
float macroHeight(vec2 p, float spacing) {
  float w = outerWeight(p);
  if (w <= 0.0) return gridHeight(uInnerHeight, p, INNER_SPAN, spacing);
  float o = gridHeight(uOuterHeight, p, OUTER_SPAN, spacing);
  return w >= 1.0 ? o : mix(gridHeight(uInnerHeight, p, INNER_SPAN, spacing), o, w);
}
