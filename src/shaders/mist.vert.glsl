in vec4 aPlace; // centre, size
in vec4 aLook; // seed, opacity, stretch, 1 = small cloud
out vec3 vWorldPos;
out vec2 vUv;
flat out vec4 vLook;
flat out float vSize;
flat out vec2 vSun;
void main() {
  // Turned towards where the skier is, never towards where the skier looks, or the clouds would swing with the head.
  vec3 toEye = normalize(uCamPos - aPlace.xyz);
  vec3 right = normalize(vec3(toEye.z, 0.0, -toEye.x) + vec3(1e-4, 0.0, 0.0));
  vec3 up = normalize(mix(vec3(0.0, 1.0, 0.0), cross(toEye, right), 0.35));
  vUv = position.xy;
  vWorldPos = aPlace.xyz + (right * position.x * aLook.z + up * position.y) * aPlace.w;
  vLook = aLook;
  vSize = aPlace.w;
  vSun = vec2(dot(uSunDir, right), dot(uSunDir, up));
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
