in vec4 aPatch; // origin x, origin z, size, morph end distance

uniform vec2 uLodCenter;
uniform sampler2D uInnerGrad;

out vec3 vWorldPos;
out float vMacroY; // height before relief: rock is textured on this undistorted surface

void main() {
  // `position.xz` holds integer grid indices 0..PATCH_CELLS.
  float cell = aPatch.z / PATCH_CELLS;
  vec2 idx = position.xz;
  vec2 xz = aPatch.xy + idx * cell;

  // Slide odd vertices onto their even neighbours before the next coarser level takes over.
  float morph = clamp((distance(xz, uLodCenter) / aPatch.w - MORPH_START) / (0.99 - MORPH_START), 0.0, 1.0);
  xz -= mod(idx, 2.0) * cell * morph;
  float spacing = cell * (1.0 + morph);

  float y = macroHeight(xz, spacing);
  vMacroY = y;

  if (spacing < 6.0) {
    vec4 m = textureLod(uInnerMasks, xz / INNER_SPAN + 0.5, 0.0);
    LayerWeights w = layerWeights(m);
    float inside = 1.0 - outerWeight(xz);
    float h = 0.0;
    if (w.rock < 0.999) {
      h += textureLod(uSoftTex, layerUV_softA(xz), layerLod_softA(spacing)).r * LAYER_AMP_softA * w.soft;
      h += textureLod(uSoftTex, layerUV_softB(xz), layerLod_softB(spacing)).r * LAYER_AMP_softB * w.soft;
      h += textureLod(uSastrugiTex, layerUV_sastA(xz), layerLod_sastA(spacing)).r * LAYER_AMP_sastA * w.carved;
      h += textureLod(uSastrugiTex, layerUV_sastB(xz), layerLod_sastB(spacing)).r * LAYER_AMP_sastB * w.carved;
    }
    if (w.rock > 0.001) {
      h += textureLod(uRockTex, layerUV_rockA(xz), layerLod_rockA(spacing)).r * LAYER_AMP_rockA * w.rock
         * rockRelief(textureLod(uInnerGrad, xz / INNER_SPAN + 0.5, 0.0).xy);
    }
    y += h * inside;
    if (spacing < 1.0) y += trackHeight(trackAt(xz, max(0.0, log2(spacing / TRACK_TEXEL))));
  }

  vWorldPos = vec3(xz.x, y, xz.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
