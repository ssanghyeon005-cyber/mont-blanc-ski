/** Static game data and world dimensions. No Three.js here: this file is shared with the workers. */

/** Slippy-map tile block (AWS Terrarium encoding, 256 px tiles). */
export interface TileBlock {
  z: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export const DEM_CENTER = { lat: 45.8742, lon: 6.9214 } as const;

/** Playable massif: z13, ~13 m/px. Higher zooms are only upsampled copies of this data here. */
export const INNER_TILES: TileBlock = { z: 13, xMin: 4252, xMax: 4254, yMin: 2917, yMax: 2919 };
/** Surrounding Alps used as a backdrop: z11, ~53 m/px. */
export const OUTER_TILES: TileBlock = { z: 11, xMin: 1062, xMax: 1064, yMin: 728, yMax: 730 };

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
  altLabel: string;
}
export interface DropZone extends Place {
  id: string;
  /** Cliffs and steep faces: metres of height that go by, shown in the menu instead of the altitude. */
  plunge?: number;
}

export const ALPINE_PEAKS: readonly Peak[] = [
  { name: 'Mont Blanc', altLabel: '4808m', lat: 45.8326, lon: 6.8652, procX: -1650, procZ: -2150 },
  { name: 'Mont Blanc du Tacul', altLabel: '4248m', lat: 45.8565, lon: 6.8886, procX: -720, procZ: -1200 },
  { name: 'Grandes Jorasses', altLabel: '4208m', lat: 45.8692, lon: 6.9881, procX: 1820, procZ: -2100 },
  { name: 'Aiguille Verte', altLabel: '4122m', lat: 45.935, lon: 6.97, procX: 2150, procZ: -850 },
  { name: 'Dent du Géant', altLabel: '4013m', lat: 45.862, lon: 6.9508, procX: 1080, procZ: -1750 },
  { name: 'Aiguille du Midi', altLabel: '3842m', lat: 45.8788, lon: 6.8874, procX: -1380, procZ: -520 },
  { name: 'Les Drus', altLabel: '3754m', lat: 45.9325, lon: 6.9564, procX: 1520, procZ: -1320 },
];

export const DROP_ZONES: readonly DropZone[] = [
  { id: 'vallee_blanche', name: 'VALLÉE BLANCHE — COL DU MIDI', lat: 45.8758, lon: 6.8902, procX: 120, procZ: 1450 },
  { id: 'tacul_north', name: 'MONT BLANC DU TACUL — NORTH FACE', lat: 45.8618, lon: 6.8895, procX: -420, procZ: 1120 },
  { id: 'midi_north', name: 'AIGUILLE DU MIDI — NORTH WALL', lat: 45.8825, lon: 6.8885, procX: -640, procZ: 540 },
  { id: 'plan_aiguille', name: "PLAN DE L'AIGUILLE — GLACIER BOWL", lat: 45.8975, lon: 6.8915, procX: 160, procZ: -140 },
  { id: 'cosmiques', name: 'COSMIQUES COULOIR — GRANITE CHUTE', lat: 45.8736, lon: 6.8842, procX: 520, procZ: 860 },
  { id: 'glacier_geant', name: 'GLACIER DU GÉANT — HIGH POWDER', lat: 45.8678, lon: 6.9175, procX: -180, procZ: 1740 },
  // Found by simulating thousands of runs on the real terrain: big falls that stay big when steered off line.
  { id: 'midi_descent', name: 'MIDI 1400 — NORTH FACE DESCENT', lat: 45.879509, lon: 6.886950, procX: -640, procZ: 540, plunge: 1400 },
  { id: 'midi_cliff', name: 'MIDI CLIFF — WEST DROP', lat: 45.875190, lon: 6.881144, procX: -900, procZ: 300, plunge: 200 },
  { id: 'tacul_cliff', name: 'TACUL CLIFF — LONG AIR', lat: 45.858453, lon: 6.881918, procX: -420, procZ: 1120, plunge: 340 },
  { id: 'geant_cliff', name: 'GÉANT CLIFF — SOUTH DROP', lat: 45.857553, lon: 6.960623, procX: 520, procZ: 860, plunge: 200 },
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
