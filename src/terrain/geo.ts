import { DEM_CENTER } from '../config';

export const METERS_PER_DEG_LAT = 111132.92;
export const METERS_PER_DEG_LON = 111319.49 * Math.cos((DEM_CENTER.lat * Math.PI) / 180);

/** World axes: +X = east, -Z = north, +Y = up; origin at DEM_CENTER. Units are metres. */
export function latLonToWorld(lat: number, lon: number): { x: number; z: number } {
  return {
    x: (lon - DEM_CENTER.lon) * METERS_PER_DEG_LON,
    z: -(lat - DEM_CENTER.lat) * METERS_PER_DEG_LAT,
  };
}

/** Fractional slippy-map tile X for a world X (depends on X only). */
export function worldXToTile(x: number, zoom: number): number {
  const lon = DEM_CENTER.lon + x / METERS_PER_DEG_LON;
  return ((lon + 180) / 360) * 2 ** zoom;
}

/** Fractional slippy-map tile Y for a world Z (depends on Z only). */
export function worldZToTile(z: number, zoom: number): number {
  const latRad = ((DEM_CENTER.lat - z / METERS_PER_DEG_LAT) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * 2 ** zoom;
}
