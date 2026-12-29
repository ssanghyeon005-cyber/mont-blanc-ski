/** Static game data and world dimensions. No Three.js here: this file is shared with the workers. */

/** Slippy-map tile block (AWS Terrarium encoding, 256 px tiles). */
export interface TileBlock {
  z: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export const DEM_CENTER = { lat: 27.984, lon: 86.909 } as const;

/** Playable massif: z13, ~17 m/px. Higher zooms are only upsampled copies of this data here. */
export const INNER_TILES: TileBlock = { z: 13, xMin: 6072, xMax: 6074, yMin: 3431, yMax: 3433 };
/** Surrounding Himalaya used as a backdrop: z11, ~67 m/px. */
export const OUTER_TILES: TileBlock = { z: 11, xMin: 1517, xMax: 1519, yMin: 857, yMax: 859 };

/** The ranges out to the horizon, from Shishapangma to Kangchenjunga: z9, ~270 m/px. */
export const FAR_TILES: TileBlock = { z: 9, xMin: 378, xMax: 381, yMin: 213, yMax: 215 };

/** Side length in metres of the detailed (playable) height grid. */
export const INNER_SPAN = 9400;
/** Side length in metres of the whole rendered world (quadtree root). */
export const OUTER_SPAN = 36864;
/** The inner grid fades into the outer one between these distances from the centre. */
export const BLEND_START = 4350;
export const BLEND_END = 4680;

/** Dominant wind direction (radians, world XZ). Sastrugi are elongated along it. */
export const WIND_ANGLE = 0.62;

export interface Place {
  name: string;
  /** Real position, used with the DEM. */
  lat: number;
  lon: number;
  /** Position on the procedural fallback terrain. */
  procX: number;
  procZ: number;
}
export interface Peak extends Place {
  /** Surveyed altitude in metres. Elevation tiles cut sharp summits short, so the terrain is raised to it. */
  alt: number;
}
export interface DropZone extends Place {
  id: string;
  /** Cliffs and steep faces: metres of height lost in the first 40 seconds, shown in the menu instead of the altitude. */
  plunge?: number;
  /** Start on the highest point around instead of the nearest gentle slope. */
  summit?: boolean;
}

export const PEAKS: readonly Peak[] = [
  { name: 'Everest', alt: 8849, lat: 27.98806, lon: 86.92528, procX: -1650, procZ: -2150 },
  { name: 'Lhotse', alt: 8516, lat: 27.96173, lon: 86.93233, procX: -720, procZ: -1200 },
  { name: 'Lhotse Shar', alt: 8383, lat: 27.959, lon: 86.94366, procX: 1820, procZ: -2100 },
  { name: 'Nuptse', alt: 7861, lat: 27.96749, lon: 86.88701, procX: 2150, procZ: -850 },
  { name: 'Changtse', alt: 7543, lat: 28.0257, lon: 86.91087, procX: 1080, procZ: -1750 },
  { name: 'Pumori', alt: 7161, lat: 28.0147, lon: 86.8281, procX: -1380, procZ: -520 },
  { name: 'Makalu', alt: 8485, lat: 27.8897, lon: 87.0886, procX: 9000, procZ: 6000 },
  { name: 'Cho Oyu', alt: 8188, lat: 28.0942, lon: 86.6608, procX: -12000, procZ: -6000 },
  { name: 'Ama Dablam', alt: 6812, lat: 27.8614, lon: 86.8612, procX: -3000, procZ: 9000 },
  { name: 'Kangchenjunga', alt: 8586, lat: 27.7025, lon: 88.1475, procX: 60000, procZ: 15000 },
  { name: 'Shishapangma', alt: 8027, lat: 28.3533, lon: 85.7785, procX: -60000, procZ: -20000 },
];

export const DROP_ZONES: readonly DropZone[] = [
  { id: 'summit', name: 'EVEREST SUMMIT — ROOF OF THE WORLD', lat: 27.98932, lon: 86.92546, procX: 120, procZ: 1450, summit: true },
  { id: 'south_col', name: 'SOUTH COL — LHOTSE FACE', lat: 27.9735, lon: 86.93, procX: -420, procZ: 1120 },
  { id: 'north_col', name: 'NORTH COL — RONGBUK SIDE', lat: 28.0103, lon: 86.929, procX: -640, procZ: 540 },
  { id: 'western_cwm', name: 'WESTERN CWM — VALLEY OF SILENCE', lat: 27.98, lon: 86.9, procX: 160, procZ: -140 },
  { id: 'hornbein', name: 'HORNBEIN COULOIR — NORTH FACE', lat: 27.9905, lon: 86.9225, procX: 520, procZ: 860 },
  { id: 'icefall', name: 'KHUMBU ICEFALL — INTO THE CLOUDS', lat: 27.99, lon: 86.878, procX: -180, procZ: 1740 },
  { id: 'ridge_wall', name: 'NUPTSE–LHOTSE WALL — NON-STOP FALL LINE', lat: 27.95796, lon: 86.91598, procX: 520, procZ: 860, plunge: 1500 },
  { id: 'lhotse_south', name: 'LHOTSE SOUTH FACE — BIGGEST DROP', lat: 27.95885, lon: 86.92266, procX: 520, procZ: 860, plunge: 1500 },
  { id: 'west_ridge', name: 'EVEREST WEST RIDGE — INTO THE CWM', lat: 27.98975, lon: 86.92085, procX: 520, procZ: 860, plunge: 1200 },
  { id: 'kangshung', name: 'KANGSHUNG FACE — EAST WALL', lat: 27.98990, lon: 86.92690, procX: 520, procZ: 860, plunge: 1150 },
];

export interface CameraMode {
  id: string;
  label: string;
  eyeStand: number;
  eyeTuck: number;
  fwdOff: number;
  baseFov: number;
  maxFovAdd: number;
  rollScale: number;
}

export const CAM_MODES: readonly CameraMode[] = [
  { id: 'helmet', label: 'HELMET POV', eyeStand: 1.72, eyeTuck: 1.24, fwdOff: 0.08, baseFov: 66, maxFovAdd: 16, rollScale: 0.25 },
  { id: 'chesty', label: 'CHESTY POV', eyeStand: 1.28, eyeTuck: 0.96, fwdOff: 0.16, baseFov: 74, maxFovAdd: 17, rollScale: 0.34 },
  { id: 'visor', label: 'VISOR POV', eyeStand: 1.66, eyeTuck: 1.2, fwdOff: 0.24, baseFov: 62, maxFovAdd: 14, rollScale: 0.18 },
];
