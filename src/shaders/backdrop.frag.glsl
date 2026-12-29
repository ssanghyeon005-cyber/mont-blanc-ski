in vec3 vWorldPos;

void main() {
  vec2 p = vWorldPos.xz;
  vec4 map = texture(uFarMap, farUV(p));
  float dist = length(uCamPos - vWorldPos);
  vec2 g = map.xy;
  float steep = length(g);
  // Ridges and flutings finer than the elevation data, running down the slope.
  vec2 down = g / max(steep, 1e-3);
  vec2 q = vec2(dot(p, vec2(-down.y, down.x)), dot(p, down));
  float keep = 1.0 - smoothstep(90000.0, 160000.0, dist);
  float ribs = (vnoise(p / 610.0 + 3.0) - 0.5) * 0.9 + (vnoise(p / 240.0 + 11.0) - 0.5) * 0.6;
  vec2 rough = vec2(vnoise(p / 330.0) - 0.5, vnoise(p / 330.0 + 40.0) - 0.5) * 0.9 + vec2(vnoise(p / 120.0 + 5.0) - 0.5, vnoise(p / 120.0 + 60.0) - 0.5) * 0.7;
  g = g * 1.25 + rough * smoothstep(0.15, 0.7, steep) * keep;
  vec3 N = normalize(vec3(-g.x, 1.0, -g.y));

  float rock = smoothstep(0.80, 1.25, length(g) + ribs * 0.4);
  vec3 alb = mix(vec3(0.88, 0.905, 0.94), vec3(0.20, 0.195, 0.20), rock * 0.85);
  // Bare brown hills below the snow line.
  float bare = 1.0 - smoothstep(4700.0, 5500.0, vWorldPos.y + ribs * 420.0);
  alb = mix(alb, vec3(0.16, 0.135, 0.11), bare);

  float sun = map.z * smoothstep(-0.05, 0.10, dot(N, uSunDir)) * mix(1.0, 0.3, uStorm);
  vec3 col = alb * (uSunColor * uSunIntensity * max(dot(N, uSunDir), 0.0) * sun + uShadowSky * uShadowFill * (0.75 + 0.45 * N.y));
  gl_FragColor = vec4(applyAtmosphere(col, vWorldPos), 1.0);
}
