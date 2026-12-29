uniform vec3 uSkyGlow;
in vec3 vDir;

void main() {
  vec3 dir = normalize(vDir);
  float elev = clamp(dir.y, 0.0, 1.0);
  // With two thirds of the air below, the sky is dark blue almost down to the horizon, where a thin pale band glows.
  float horizonCurve = pow(1.0 - elev, 6.5);
  vec3 sky = mix(uSkyZenith, uSkyHorizon, horizonCurve * 0.85);

  float sunDot = max(0.0, dot(dir, uSunDir));
  float clear = 1.0 - uStorm;
  // Haze around the sun is nearly white; a warm glow on deep blue would turn purple.
  sky += mix(uSkyGlow, uSkyHorizon * 1.15, 0.62 * (1.0 - uTwilight)) * pow(sunDot, 5.0) * (0.16 + 0.22 * horizonCurve) * (0.15 + 0.85 * clear);
  sky += uSkyGlow * pow(sunDot, 42.0) * 0.6 * (0.08 + 0.92 * clear);
#ifndef ENVIRONMENT // the sun itself is a separate, sharp light
  sky += uSunColor * smoothstep(0.99985, 0.99994, sunDot) * 22.0 * clear;
#endif

  if (dir.y > 0.015) {
    vec2 uv = dir.xz / (dir.y + 0.16) * 0.55 + vec2(uTime * 0.0045, uTime * 0.0018);
    // Cirrus: domain-warped so the streaks curl instead of tiling.
    vec2 warp = vec2(fbm(uv * 1.3 + 5.0), fbm(uv * 1.3 - 9.0)) - 0.5;
    float c1 = fbm(uv * vec2(1.4, 0.85) + warp * 1.1);
    float c2 = fbm(uv * vec2(7.5, 3.1) + warp * 2.6);
    float cover = smoothstep(mix(0.50, 0.24, uStorm), mix(0.86, 0.68, uStorm), c1 * 0.70 + c2 * 0.30);
    float fade = smoothstep(0.015, 0.22, dir.y);
    vec3 lit = mix(vec3(0.96, 0.97, 1.0), uSunColor * 1.15, 0.42 + 0.45 * uTwilight);
    vec3 shade = mix(uSkyHorizon * 0.78, uFogColor * 0.85, uStorm);
    vec3 cloud = mix(shade, lit, clamp(0.45 + 0.55 * sunDot * sunDot, 0.0, 1.0));
    sky = mix(sky, cloud, cover * fade * mix(0.60, 0.92, uStorm));
  }

  // Meet the fogged horizon of the terrain without a seam.
  float sunSide = pow(sunDot, 5.0) * (1.0 - uStorm * 0.9);
  vec3 fogCol = mix(uFogColor, uSunColor * 1.02, 0.45 * sunSide);
  // Pale at the rim, and a soft veil of the same light some way up.
  float rim = max(dir.y + 0.01, 0.0);
  sky = mix(sky, fogCol, 0.84 * exp(-rim * 19.0) + 0.16 * exp(-rim * 6.0));
#ifdef ENVIRONMENT
  // Below the horizon there is snow: bright towards the sun's side of the valley, blue away from it.
  vec3 snowfield = uSunColor * uSunIntensity * max(uSunDir.y, 0.0) * 0.62 * mix(1.0, 0.45, uStorm) + uShadowSky * uShadowFill;
  sky = mix(sky, snowfield / SKY_GAIN, 1.0 - smoothstep(-0.10, 0.02, dir.y));
#endif
  sky *= SKY_GAIN;
#ifndef ENVIRONMENT
  if (dir.y < 0.0) sky = mix(sky, mistColor(dir), 0.5 * smoothstep(0.0, -0.05, dir.y));
#endif
  gl_FragColor = vec4(sky, 1.0);
}
