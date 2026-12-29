import { Vector3 } from 'three';
import type { SurfaceId } from './surfaces';

export type Stance = 'GLIDE' | 'HOLD' | 'POLE' | 'SKID' | 'UPHILL' | 'SLIP' | 'CARVE';

export function createSkierState() {
  return {
    zoneIndex: 0,
    /** False until the player drops in. */
    started: false,
    pos: new Vector3(),
    vel: new Vector3(),
    skiYaw: 0,
    /** Direction of travel as the body feels it, without the kicks of single ledges. */
    course: 0,
    edgeAngle: 0,
    grounded: true,
    airTime: 0,
    /** 0 riding, 1 well into a fall. Brushing the wall on the way down does not end it. */
    falling: 0,
    popCharge: 0,
    tuck: 0,
    floatAmt: 0,
    brakeAmt: 0,
    /** Extra yaw of the skis while they are thrown sideways to brake. */
    twist: 0,
    /** How hard the snow holds against the left and right ski: 1 = standing evenly on the flat, 0 = in the air. */
    skiLoad: [1, 1] as [number, number],
    poleCooldown: 0,
    poleAnim: 0,
    poleSide: 1,
    isSwitch: false,
    switchSpin: 0,
    startAlt: 8849,
    speedKmh: 0,
    slopeDeg: 22,
    fallRelDeg: 0,
    surface: 'powder' as SurfaceId,
    stance: 'GLIDE' as Stance,
    carveIntensity: 0,
    skidIntensity: 0,
    /** Forward / sideways speed relative to the skis, m/s. */
    vFwd: 0,
    vLat: 0,
    landingThump: 0,
    /** How hard the picture still shakes from hitting the ground, 0..1. */
    quake: 0,
    /** Where the eyes point by themselves: along the way the skier is moving. `headYaw` is added by the player. */
    viewYaw: 0,
    headYaw: 0,
    headPitch: 0,
    camModeIndex: 0,
    groundNormal: new Vector3(0, 1, 0),
  };
}
export type SkierState = ReturnType<typeof createSkierState>;
