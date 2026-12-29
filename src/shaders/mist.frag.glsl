in vec3 vWorldPos;
in vec2 vUv;
flat in vec4 vLook;
flat in float vSize;
flat in vec2 vSun;

/** Thickness of the bank: folded noise inside a soft, lopsided outline. */
float bank(vec2 uv) {
  vec2 q = uv * vec2(vLook.z, 1.0) * 1.7 + vLook.x * 61.0;
  float t = uTime * 0.035;
  vec2 bend = vec2(vnoise(q * 1.3 + t), vnoise(q * 1.3 + 19.0 - t)) - 0.5;
  q += bend * 0.35;
  float n = texture(uCloudTile, (q - vec2(t, -t * 0.6)) * 0.13).x * 0.55 + texture(uCloudTile, (q.yx + t) * 0.33).x * 0.32 + vnoise(q * 9.0) * 0.10;
  float r = length(uv + bend * 0.35);
  return smoothstep(0.26, 0.95, n + 0.10 - r * r * 0.62) * (1.0 - smoothstep(0.55, 1.0, length(uv)));
}

void main() {
  float d = bank(vUv);
  if (d < 0.01) discard;
  vec2 p = vWorldPos.xz;
  float w = outerWeight(p);
  float ground = w > 0.5 ? gridBilinear(uOuterHeight, p, OUTER_SPAN, 0) : gridBilinear(uInnerHeight, p, INNER_SPAN, 1);
  vec3 toEye = uCamPos - vWorldPos;
  float dist = length(toEye);
  float alpha = d * vLook.y * smoothstep(-10.0, 90.0, vWorldPos.y - ground) * smoothstep(1.0, 2.6, dist / vSize);
  if (alpha < 0.005) discard;
  float towardsSun = bank(vUv + normalize(vSun + 1e-4) * 0.09);
  float lit = clamp(0.62 + (d - towardsSun) * 1.5, 0.25, 1.0) * vLook.w;
  vec3 col = cloudLight(normalize(uSunDir + vec3(0.0, 0.8, 0.0)), toEye / dist, lit, 0.55 + 0.45 * lit);
  gl_FragColor = vec4(farHaze(col, vWorldPos), alpha);
}
