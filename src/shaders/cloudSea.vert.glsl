uniform vec2 uCenter;
out vec3 vWorldPos;
void main() {
  vec2 p = position.xz + uCenter;
  vWorldPos = vec3(p.x, uValleyCloudAlt + cloudShape(p, 50.0 + length(position.xz) * 0.022).x, p.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorldPos, 1.0);
}
