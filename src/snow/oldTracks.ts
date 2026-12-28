import { hash2 } from '../core/noise';
import type { TerrainField } from '../terrain/terrainField';
import type { TrackField, TrenchPoint } from './trackField';

const SKIERS = 7;
const STEP = 1.4; // m between points
const MAX_POINTS = 760;
/** They came from above: metres climbed from the drop point before a line starts. */
const CLIMB = 70;
const HALF_STANCE = 0.17;

/**
 * Lines left by the skiers who dropped in earlier today. An untouched mountain looks like a render;
 * the Vallée Blanche is criss-crossed by linked turns that all drain into the same easy line.
 */
export function layOldTracks(field: TerrainField, tracks: TrackField, x0: number, z0: number, seed: number): void {
  const segments: [TrenchPoint, TrenchPoint][] = [];
  for (let k = 0; k < SKIERS; k++) {
    const rnd = (n: number): number => hash2(k * 31 + n, seed * 17 + 5);
    const angle = rnd(1) * Math.PI * 2;
    const away = 3 + 26 * rnd(2);
    let x = x0 + Math.cos(angle) * away;
    let z = z0 + Math.sin(angle) * away;
    for (let up = 0; up < CLIMB; up += 5) {
      const gx = field.macroHeight(x + 10, z) - field.macroHeight(x - 10, z);
      const gz = field.macroHeight(x, z + 10) - field.macroHeight(x, z - 10);
      const len = Math.hypot(gx, gz);
      if (len < 0.4 || len > 14) break;
      x += (gx / len) * 5;
      z += (gz / len) * 5;
    }
    let dx = 0;
    let dz = 0;
    let phase = rnd(3) * 6.28;
    const swing = 0.35 + 0.45 * rnd(4);
    const turnLength = 24 + 18 * rnd(5);
    let prev: [TrenchPoint, TrenchPoint] | null = null;
    for (let i = 0; i < MAX_POINTS; i++) {
      const e = 10;
      const gx = (field.macroHeight(x + e, z) - field.macroHeight(x - e, z)) / (2 * e);
      const gz = (field.macroHeight(x, z + e) - field.macroHeight(x, z - e)) / (2 * e);
      const steep = Math.hypot(gx, gz);
      // Skiers carry their line across flats and bend toward the fall line where it steepens.
      const pull = i === 0 ? 1 : Math.min(0.15, steep * 0.42);
      dx += (-gx / (steep || 1) - dx) * pull;
      dz += (-gz / (steep || 1) - dz) * pull;
      const len = Math.hypot(dx, dz);
      const surface = field.sample(x, z).surface;
      if (len < 0.05 || steep > 1 || surface === 'granite') break;
      dx /= len;
      dz /= len;
      phase += ((Math.PI * 2 * STEP) / turnLength) * (0.8 + 0.4 * hash2(i >> 4, k + seed));
      const carving = Math.min(1, steep / 0.22);
      const yaw = Math.sin(phase) * swing * carving;
      const hx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
      const hz = dz * Math.cos(yaw) + dx * Math.sin(yaw);
      const pressure = Math.abs(Math.sin(phase + 0.6)) * carving;
      const soft = surface === 'powder' ? 1 : surface === 'crust' ? 0.35 : 0.12;
      const depth = (0.03 + 0.045 * pressure) * soft * Math.min(1, i / 12);
      const outer = Math.cos(phase) > 0;
      const ski = (side: number): TrenchPoint => ({
        x: x - hz * side, z: z + hx * side, rx: -hz, rz: hx,
        halfWidth: 0.055 + 0.075 * pressure, depth,
        bermL: depth * (outer ? 0.1 : 0.45) * (0.3 + pressure), bermR: depth * (outer ? 0.45 : 0.1) * (0.3 + pressure),
        tilt: Math.cos(phase) * 0.6 * carving, churn: (0.15 + 0.4 * pressure) * soft,
      });
      const now: [TrenchPoint, TrenchPoint] = [ski(-HALF_STANCE), ski(HALF_STANCE)];
      if (prev) segments.push([prev[0], now[0]], [prev[1], now[1]]);
      prev = now;
      x += hx * STEP;
      z += hz * STEP;
    }
  }
  tracks.setOld(segments);
}
