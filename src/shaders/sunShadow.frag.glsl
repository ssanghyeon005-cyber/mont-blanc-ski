// Marches the macro terrain toward the sun once per lighting preset.
// Output: 0 = in the shadow of a mountain, 1 = lit, with a penumbra that widens with distance.
uniform vec3 uSunDir;
uniform float uSpan;
uniform float uValleyCloudAlt;
in vec2 vUv;

float heightAt(vec2 p, float spacing) {
  float w = outerWeight(p);
  float lodI = max(0.0, floor(log2(spacing / (INNER_SPAN / float(textureSize(uInnerHeight, 0).x)))));
  float lodO = max(0.0, floor(log2(spacing / (OUTER_SPAN / float(textureSize(uOuterHeight, 0).x)))));
  if (w <= 0.0) return gridBilinear(uInnerHeight, p, INNER_SPAN, int(lodI));
  float o = gridBilinear(uOuterHeight, p, OUTER_SPAN, int(lodO));
  return w >= 1.0 ? o : mix(gridBilinear(uInnerHeight, p, INNER_SPAN, int(lodI)), o, w);
}

void main() {
  vec2 p = (vUv - 0.5) * uSpan;
  float texel = uSpan / float(SHADOW_SIZE);
  vec2 dir = normalize(uSunDir.xz);
  float slope = uSunDir.y / length(uSunDir.xz);
#ifdef ON_CLOUDS // shadows of the mountains on top of the cloud sea
  float h0 = max(uValleyCloudAlt, heightAt(p, texel) + texel * 0.12);
#else
  float h0 = heightAt(p, texel) + texel * 0.12;
#endif
  float vis = 1.0;
  float t = texel * 1.2;
  for (int i = 0; i < 110; i++) {
    float ray = h0 + slope * t;
    if (ray > 8950.0 || vis <= 0.0) break;
    float clearance = (ray - heightAt(p + dir * t, t * 0.02)) / t;
    vis = min(vis, 0.5 + clearance / 0.028);
    t += max(texel * 0.9, t * 0.045);
  }
  gl_FragColor = vec4(vec3(smoothstep(0.0, 1.0, vis)), 1.0);
}
