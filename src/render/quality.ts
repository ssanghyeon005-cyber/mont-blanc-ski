import { IS_MOBILE } from '../core/env';

export type QualityId = 'auto' | 'high' | 'med' | 'low';

export interface Quality {
  label: string;
  detail: string;
  /** Upper bound for the pixel ratio the scene is rendered at; the screen itself is always fed sharp. */
  maxDpr: number;
  msaa: number;
  /** Terrain LOD radius / node size, for near snow and for distant mountains. */
  nearRatio: number;
  farRatio: number;
  /** Steps of the per-pixel shadow march through drifts and ski trenches. */
  microSteps: number;
  glints: number;
  /** Octaves of computed relief on distant snow. */
  relief: number;
  bloom: boolean;
}

const TIERS = {
  high: { label: 'HIGH', detail: 'Max 2.0x DPR · 4x MSAA · Full Relief', maxDpr: 2, msaa: 4, nearRatio: 4.5, farRatio: 9, microSteps: 12, glints: 1, relief: 3, bloom: true },
  med: { label: 'MED', detail: '1.35x Max DPR · 4x MSAA · Balanced', maxDpr: 1.35, msaa: 4, nearRatio: 3.6, farRatio: 6.5, microSteps: 5, glints: 1, relief: 3, bloom: true },
  low: { label: 'LOW', detail: '1.0x DPR · Max Frame Rate', maxDpr: 1, msaa: 0, nearRatio: 3, farRatio: 4, microSteps: 0, glints: 0, relief: 1, bloom: false },
} satisfies Record<string, Quality>;

export const QUALITY: Record<QualityId, Quality> = {
  ...TIERS,
  // Starts high and lets the frame-rate governor lower the resolution if the device struggles.
  auto: IS_MOBILE
    ? { ...TIERS.med, label: 'AUTO', detail: 'Mobile · Adaptive Resolution', maxDpr: 1.8 }
    : { ...TIERS.high, label: 'AUTO', detail: 'Adaptive Resolution · Full Relief' },
};

/** Pixel ratio of the canvas. Phones show the upscaled image at close to their native sharpness. */
export const CANVAS_DPR = IS_MOBILE ? 2.5 : 2;
/** AUTO never renders the scene below this pixel ratio: under it, rock and ridges break into blocks. */
export const MIN_SCENE_DPR = IS_MOBILE ? 1.2 : 0.8;

export const isQualityId = (v: string | null | undefined): v is QualityId => !!v && v in QUALITY;

/** Sizes fixed at load time. */
export const LOAD_QUALITY = {
  innerSize: IS_MOBILE ? 1536 : 2048,
  outerSize: 1024,
  shadowSize: IS_MOBILE ? 1024 : 2048,
  detailSize: IS_MOBILE ? 512 : 1024,
  trackSize: IS_MOBILE ? 1024 : 2048,
  anisotropy: IS_MOBILE ? 4 : 12,
};
