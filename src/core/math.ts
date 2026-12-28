export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const RAD2DEG = 180 / Math.PI;
export const DEG2RAD = Math.PI / 180;
/** Exponential-ish smoothing used all over the game: lerp by rate*dt, capped at 1. */
export const approach = (cur: number, target: number, rateDt: number): number => lerp(cur, target, Math.min(1, rateDt));
/** Wrap an angle to [-PI, PI]. */
export const wrapAngle = (a: number): number => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
