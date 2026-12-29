import type { SnowSurface } from '../terrain/surface';

export type SurfaceId = SnowSurface | 'air';

export interface SurfacePhysics {
  label: string;
  friction: number;
  grip: number;
  plowDrag: number;
  chatter: number;
  /** How deep a ski sinks, in metres. */
  sink: number;
  sprayScale: number;
  sprayColor: number;
  /** 0 = clean cut, 1 = loose and chunky. */
  churn: number;
}

export const SURFACE_PHYSICS: Record<SurfaceId, SurfacePhysics> = {
  powder: { label: 'COLD POWDER', friction: 0.045, grip: 0.92, plowDrag: 0.0075, chatter: 0.52, sink: 0.1, sprayScale: 1.4, sprayColor: 0xf4f9ff, churn: 0.75 },
  crust: { label: 'WIND CRUST', friction: 0.032, grip: 0.72, plowDrag: 0.0045, chatter: 1.38, sink: 0.045, sprayScale: 0.72, sprayColor: 0xe3ecf7, churn: 0.9 },
  ice: { label: 'GLACIAL ICE', friction: 0.014, grip: 0.36, plowDrag: 0.0024, chatter: 2.15, sink: 0.022, sprayScale: 0.38, sprayColor: 0xe2f0fb, churn: 0.3 },
  granite: { label: 'BARE ROCK', friction: 0.185, grip: 0.48, plowDrag: 0.016, chatter: 3.15, sink: 0, sprayScale: 0.28, sprayColor: 0x9aa4b0, churn: 0 },
  air: { label: 'AIRBORNE', friction: 0, grip: 0, plowDrag: 0, chatter: 0, sink: 0, sprayScale: 0, sprayColor: 0xffffff, churn: 0 },
};
