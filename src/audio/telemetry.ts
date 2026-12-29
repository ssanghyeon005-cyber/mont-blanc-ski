import { RAD2DEG, clamp } from '../core/math';
import type { SkierState } from '../skier/state';
import { SURFACE_PHYSICS, type SurfaceId } from '../skier/surfaces';
import type { Settings } from '../ui/settings';

/** Everything a sound engine needs, refreshed every frame and exposed as window.skiAudioTelemetry. */
export function createAudioTelemetry() {
  return {
    speedMs: 0, speedKmh: 0, speedNorm: 0, altitudeM: 8849,
    stormFactor: 0, windIntensity: 0, windFreqHz: 220, windGust: 0,
    surface: 'powder' as SurfaceId, grounded: true, airTime: 0,
    carveIntensity: 0, skidIntensity: 0, chatterIntensity: 0,
    tuck: 0, floatAmt: 0, edgeDeg: 0,
    polePulse: 0, landingPulse: 0, landingImpactMs: 0,
    masterVolume: 1, muted: false,
  };
}
export type AudioTelemetry = ReturnType<typeof createAudioTelemetry>;

declare global {
  interface Window {
    skiAudioTelemetry?: AudioTelemetry;
  }
}

export function updateAudioTelemetry(a: AudioTelemetry, s: SkierState, settings: Settings, storm: number, elapsed: number): void {
  const speedNorm = clamp(s.speedKmh / 130, 0, 1);
  const gust = 0.5 + 0.32 * Math.sin(elapsed * 0.47) + 0.18 * Math.sin(elapsed * 1.23 + 1.7);
  const altWind = clamp((s.pos.y - 2200) / 1800, 0, 1) * 0.14;
  const speedWind = Math.pow(speedNorm, 1.45) * 0.88;
  const stormWind = storm * (0.28 + 0.22 * gust);
  a.speedMs = s.vel.length();
  a.speedKmh = s.speedKmh;
  a.speedNorm = speedNorm;
  a.altitudeM = s.pos.y;
  a.stormFactor = storm;
  a.windGust = gust;
  a.windIntensity = clamp(speedWind + altWind * (0.5 + 0.5 * gust) + stormWind, 0, 1);
  a.windFreqHz = 185 + speedNorm * 980 + s.tuck * 240 + storm * 220 + gust * 90;
  a.surface = s.surface;
  a.grounded = s.grounded;
  a.airTime = s.airTime;
  a.carveIntensity = s.carveIntensity;
  a.skidIntensity = s.skidIntensity;
  a.chatterIntensity = s.grounded ? clamp(speedNorm * SURFACE_PHYSICS[s.surface].chatter * 0.62, 0, 1) : 0;
  a.tuck = s.tuck;
  a.floatAmt = s.floatAmt;
  a.edgeDeg = Math.abs(s.edgeAngle) * RAD2DEG;
  a.masterVolume = settings.volume;
  a.muted = settings.muted;
}
