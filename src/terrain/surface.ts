import { clamp, smoothstep } from '../core/math';
import { valueNoise2D } from '../core/noise';

export type SnowSurface = 'powder' | 'crust' | 'ice' | 'granite';

export interface SurfaceMasks {
  crust: number;
  ice: number;
  rock: number;
  wind: number;
}

/**
 * Where each snow type lies. Baked once into a texture that both the shader and the physics read,
 * so what you see underfoot is always what you ski on.
 */
export function surfaceMasks(x: number, z: number, y: number, slopeDeg: number, curv: number): SurfaceMasks {
  const wind = clamp(
    valueNoise2D(x * 0.0045 + 3.1, z * 0.0045 - 5.7) * 0.72 + valueNoise2D(x * 0.019 - 8.3, z * 0.019 + 2.9) * 0.28,
    0,
    1,
  );
  const exposed = clamp(curv * 9, -0.5, 0.5);
  // The very top is a cap of hard snow.
  const cap = 1 - smoothstep(8670, 8760, y);
  const rock = cap * smoothstep(43, 49, slopeDeg + exposed * 7 + (wind - 0.5) * 6 + smoothstep(0.03, 0.12, curv) * smoothstep(24, 36, slopeDeg) * 10); // arêtes are blown bare
  const ice =
    smoothstep(32.5, 38, slopeDeg + (wind - 0.5) * 13 + exposed * 5 + smoothstep(7000, 7800, y) * 1.5) * (1 - rock);
  const lowAltitude = (1 - smoothstep(5300, 5550, y)) * smoothstep(9.5, 14, slopeDeg);
  const windScoured = smoothstep(17, 25, slopeDeg + exposed * 8) * smoothstep(0.36, 0.52, wind + exposed * 0.25);
  const crust = clamp(Math.max(lowAltitude, windScoured), 0, 1) * (1 - ice) * (1 - rock);
  return { crust, ice, rock, wind };
}

export function classifySurface(m: SurfaceMasks): SnowSurface {
  if (m.rock > 0.5) return 'granite';
  if (m.ice > 0.5) return 'ice';
  if (m.crust > 0.45) return 'crust';
  return 'powder';
}
