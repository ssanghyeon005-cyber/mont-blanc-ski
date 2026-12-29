import { WIND_ANGLE } from '../config';
import { smoothstep } from '../core/math';
import type { DetailName } from './detailBake';

export interface DetailLayer {
  id: string;
  tile: DetailName;
  /** Rotation in world XZ (radians). */
  angle: number;
  /** Texture frequency multiplier; < 1 enlarges the pattern. */
  scale: number;
  /** Height multiplier. */
  amp: number;
}

/**
 * Every tile is used at two unrelated scales and angles, which hides the repetition.
 * This table is the single source of truth: the GLSL and the CPU sampler are both built from it.
 */
export const DETAIL_LAYERS = {
  softA: { id: 'softA', tile: 'soft', angle: 0.31, scale: 1, amp: 1.7 },
  softB: { id: 'softB', tile: 'soft', angle: 1.27, scale: 0.29, amp: 5.2 },
  sastA: { id: 'sastA', tile: 'sastrugi', angle: WIND_ANGLE, scale: 1, amp: 1.7 },
  sastB: { id: 'sastB', tile: 'sastrugi', angle: WIND_ANGLE + 0.16, scale: 0.41, amp: 2.6 },
  rockA: { id: 'rockA', tile: 'rock', angle: 0.7, scale: 0.55, amp: 1.5 },
} as const satisfies Record<string, DetailLayer>;

export type LayerId = keyof typeof DETAIL_LAYERS;
export const LAYER_IDS = Object.keys(DETAIL_LAYERS) as LayerId[];

/** Blend weight of each layer for a given surface. Mirrors `layerWeights` in detail.glsl. */
export function layerWeights(crust: number, ice: number, rock: number, wind: number): Record<LayerId, number> {
  const snow = 1 - rock;
  // The wind map also varies the pillows from place to place, which breaks up the repeating tile.
  const softness = snow * (1.05 - 0.6 * wind) * (1 - 0.65 * crust) * (1 - 0.8 * ice);
  // Sheltered powder stays silky; only wind-exposed patches are carved.
  const carved = snow * Math.min(1, 0.03 + 0.14 * smoothstep(0.48, 0.7, wind) + 0.26 * crust) * (1 - 0.72 * ice);
  return { softA: softness, softB: softness, sastA: carved, sastB: carved, rockA: rock };
}

/**
 * How much of the rock blocks is real geometry. They are pushed up from above, which would stretch
 * into vertical streaks on a wall, so steep faces hand over to triplanar relief in the shader.
 * Mirrors `rockRelief` in detail.glsl.
 */
export function rockRelief(gradient: number): number {
  return 1 - smoothstep(0.7, 1.9, gradient);
}
