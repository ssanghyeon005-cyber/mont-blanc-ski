uniform sampler2D uCloudShadow;
in vec3 vWorldPos;

void main() {
  vec2 p = vWorldPos.xz;
  float edge = max(abs(p.x), abs(p.y));
  // The near sheet meets the detailed terrain, the far one the distant ranges; each ends where the other begins.
#ifdef FAR_SHEET
  if (edge < OUTER_SPAN * 0.5) discard;
  float ground = texture(uFarMap, farUV(p)).a;
  float lit = 1.0;
#else
  if (edge >= OUTER_SPAN * 0.5) discard;
  float w = outerWeight(p);
  float ground = w > 0.5 ? gridBilinear(uOuterHeight, p, OUTER_SPAN, 0) : gridBilinear(uInnerHeight, p, INNER_SPAN, 2);
  float lit = texture(uCloudShadow, p / OUTER_SPAN + 0.5).r;
#endif
  vec3 toEye = uCamPos - vWorldPos;
  float dist = length(toEye);
  vec3 V = toEye / dist;
  float blur = dist * 0.0016 / sqrt(max(abs(V.y), 0.02));
  vec3 shape = cloudShape(p, blur);
  float h = shape.x;
  vec3 N = normalize(vec3(-shape.y, 1.0, -shape.z));
  float crease = smoothstep(-420.0, 260.0, h);
#ifndef FAR_SHEET
  // Heads shade the ones behind them.
  vec2 sunward = normalize(uSunDir.xz);
  float rise = uSunDir.y / length(uSunDir.xz);
  float over = max(cloudShape(p + sunward * 280.0, blur + 40.0).x - h - rise * 280.0, cloudShape(p + sunward * 800.0, blur + 120.0).x - h - rise * 800.0);
  lit *= 1.0 - 0.72 * smoothstep(-60.0, 190.0, over);
#endif

  // Thin where it laps against a slope, torn into shreds at the very edge.
  float depth = uValleyCloudAlt + h - ground + (vnoise(p / 130.0 + uTime * 0.01) - 0.5) * 110.0;
  float path = max(depth, 0.0) / max(abs(V.y), 0.22);
  float alpha = (1.0 - exp(-path * 0.0085)) * smoothstep(0.0, 60.0, depth);
  // Here and there the sheet opens onto the valley.
  alpha *= smoothstep(-900.0, -700.0, h);
  alpha *= smoothstep(30.0, 260.0, dist) * uValleyCloudDensity;
  // Inside and below the layer the fog takes over.
  alpha *= 1.0 - underClouds();
  if (alpha < 0.004) discard;

  vec3 col = cloudLight(N, V, lit, crease);
  gl_FragColor = vec4(farHaze(col, vWorldPos), min(alpha, 1.0));
}
