in vec4 aPlace; // centre, size
in vec4 aLook; // seed, opacity, stretch, light
out vec3 vWorldPos;
out vec2 vUv;
flat out vec4 vLook;
flat out float vSize;
flat out vec2 vSun;
void main() {
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  // Stay upright: a bank of mist does not roll with the skier's head.
  right = normalize(vec3(right.x, 0.0, right.z));
  up = normalize(mix(vec3(0.0, 1.0, 0.0), up, 0.35));
  vUv = position.xy;
  vWorldPos = aPlace.xyz + (right * position.x * aLook.z + up * position.y) * aPlace.w;
  vLook = aLook;
  vSize = aPlace.w;
  vSun = vec2(dot(uSunDir, right), dot(uSunDir, up));
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
