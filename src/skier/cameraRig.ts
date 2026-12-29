import { Euler, Matrix4, Vector3, type PerspectiveCamera, type Vector4 } from 'three';
import { CAM_MODES } from '../config';
import { approach, clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import { SKI_STANCE, brakeTwist } from '../snow/snowFx';
import type { TerrainField } from '../terrain/terrainField';
import type { SkierRig } from './equipment';
import type { SkierState } from './state';
import { SURFACE_PHYSICS } from './surfaces';

/** Head camera with body dynamics, plus posing of skis, poles and the cast shadow. */
export class CameraRig {
  /** 0..1 radial blur strength. */
  blur = 0;
  private fov = 66;
  private eye = 1.72;
  private roll = 0;
  private slopePitch = -0.18;
  /** 0 on the snow, 1 once a real fall is under way: hops off rollers barely count. */
  private flight = 0;
  /** Landing jolt as the head feels it: the legs take the sharp edge off. */
  private jolt = 0;
  private chatter = 0;
  /** Legs soak up small bumps: the camera follows them with a delay. */
  private legs = 0;
  private lastBump: number | null = null;

  /** Normal of the plane the skis lie on: the snow, or the skier's own attitude in the air. */
  private readonly up = new Vector3(0, 1, 0);
  private readonly fwd = new Vector3();
  private readonly right = new Vector3();
  private readonly back = new Vector3();
  private readonly basis = new Matrix4();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');

  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly rig: SkierRig,
    private readonly skier: SkierState,
    private readonly field: TerrainField,
  ) {}

  reset(): void {
    this.skier.viewYaw = this.skier.skiYaw;
    this.blur = 0;
    this.legs = 0;
    this.lastBump = null;
    this.flight = 0;
    this.jolt = 0;
  }

  update(dt: number, elapsed: number, storm: number, sink: number): void {
    const { camera, skier: s, fwd } = this;
    const cam = CAM_MODES[s.camModeIndex];
    const speed = s.vel.length();
    const speedNorm = clamp((s.speedKmh - 10) / 110, 0, 1);
    // Most of the widening happens early, where the change of speed is easiest to feel.
    const rush = Math.pow(speedNorm, 0.75);
    const surf = SURFACE_PHYSICS[s.surface];

    if (s.grounded) {
      // Relief as the skis feel it (averaged over their length), or the legs would add bumps of their own.
      const bump = s.pos.y - this.field.macroHeight(s.pos.x, s.pos.z);
      if (this.lastBump !== null) this.legs -= bump - this.lastBump;
      this.lastBump = bump;
    } else {
      this.lastBump = null;
    }
    this.legs = clamp(this.legs * Math.exp(-7 * dt), -0.28, 0.28);

    const falling = s.grounded ? 0 : smoothstep(0.2, 0.95, s.airTime);
    this.flight = approach(this.flight, falling, dt * (s.grounded ? 7 : 5.5));
    // On the snow the widening is spent by 120 km/h; a long fall goes on to twice that.
    // Landing at speed must not look like braking, so most of it stays on the snow too.
    const plunge = Math.max(this.flight * clamp((s.speedKmh - 70) / 150, 0, 1), 0.75 * clamp((s.speedKmh - 110) / 130, 0, 1));

    this.eye = approach(
      this.eye,
      lerp(cam.eyeStand, cam.eyeTuck, s.tuck) - s.popCharge * 0.24 - s.landingThump * 0.26 + s.floatAmt * 0.06,
      dt * 10,
    );
    this.fov = approach(this.fov, cam.baseFov + rush * cam.maxFovAdd + s.tuck * 3.8 + plunge * 11, dt * 6.5);
    if (Math.abs(camera.fov - this.fov) > 0.02) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }

    this.chatter += dt * (16 + speed * 1.35);
    const c = this.chatter;
    const shake = s.grounded
      ? Math.min(0.03, Math.pow(speed / 28, 1.32) * 0.017 * surf.chatter * (1 + s.skidIntensity * 0.85 + s.carveIntensity * 0.45))
      : 0;
    const buffet = Math.max(0, speedNorm - 0.35) * 0.012 * (1 + storm * 0.6);
    // Air tearing at the body: quick and irregular, growing with the square of the speed like the drag itself.
    const tear = this.flight * Math.min(1, (speed / 62) ** 2);
    const flutter = (f: number, o: number): number => Math.sin(elapsed * f + o) * 0.6 + Math.sin(elapsed * f * 1.73 + o * 2.1) * 0.4;
    const shakeY = (Math.sin(c) * 0.65 + Math.sin(c * 2.17 + 1.3) * 0.35) * shake + Math.sin(elapsed * 9.5) * buffet + flutter(41, 0.4) * tear * 0.011;
    const shakeX = Math.cos(c * 1.43) * shake * 0.55;
    this.jolt = approach(this.jolt, s.landingThump, dt * 18);
    const shakePitch = Math.sin(c * 0.92) * shake * 0.65 - this.jolt * 0.065 + flutter(33, 1.9) * tear * 0.0045;
    const shakeRoll = Math.cos(c * 0.78) * shake * 0.82 + Math.sin(elapsed * 7.2) * buffet * 0.8 + flutter(13, 3.1) * tear * 0.011;

    const fx = -Math.sin(s.skiYaw);
    const fz = -Math.cos(s.skiYaw);
    // In a fall the eyes go to where the body is heading, and the ground rushes up at the centre of the view.
    const heading = Math.atan2(s.vel.y, Math.hypot(s.vel.x, s.vel.z));
    this.up.copy(s.groundNormal);
    if (this.flight > 0.01) {
      const tips = clamp(heading * 0.42, -0.5, 0.2);
      this.up.multiplyScalar(1 - this.flight);
      this.up.x -= fx * Math.sin(tips) * this.flight;
      this.up.y += Math.cos(tips) * this.flight;
      this.up.z -= fz * Math.sin(tips) * this.flight;
      this.up.normalize();
    }
    fwd.set(fx, 0, fz);
    fwd.addScaledVector(this.up, -fwd.dot(this.up)).normalize();

    // The eyes follow the way the skier moves: down in a fall, up on a climb or a jump, sideways in a drift.
    const flat = Math.hypot(s.vel.x, s.vel.z);
    const moving = smoothstep(2, 7, speed);
    const path = lerp(Math.asin(clamp(fwd.y, -0.95, 0.95)), heading, moving);
    const pitch = s.grounded ? clamp(path * 0.8 - 0.06, -0.92, 0.42) : clamp(path * 0.86 - 0.04, -1.15, 0.6);
    this.slopePitch = approach(this.slopePitch, pitch, dt * (s.grounded ? lerp(5, 3, this.flight) : 4));
    let drift = flat > 0.5 ? wrapAngle(Math.atan2(-s.vel.x, -s.vel.z) - s.skiYaw) : 0;
    if (s.grounded && Math.abs(drift) > 1.9) drift = 0; // sliding backwards
    const aim = s.skiYaw + clamp(drift * smoothstep(2, 9, flat) * (s.grounded ? 0.65 : 0.8) + s.edgeAngle * 0.16 * speedNorm, -1.6, 1.6);
    const turn = wrapAngle(aim - s.viewYaw) * Math.min(1, dt * lerp(12, 4.5, this.flight));
    s.viewYaw += clamp(turn, -2.6 * dt, 2.6 * dt); // never faster than a head turns
    this.roll = approach(this.roll, s.edgeAngle * cam.rollScale * (0.45 + 0.55 * speedNorm), dt * 8.5);

    const lean = this.roll * 0.55 - shakeX;
    camera.position.set(
      s.pos.x + fx * cam.fwdOff + fz * lean,
      s.pos.y + this.eye + this.legs + shakeY,
      s.pos.z + fz * cam.fwdOff - fx * lean,
    );
    const totalPitch = clamp(this.slopePitch + s.headPitch + s.floatAmt * 0.05 + shakePitch, -1.32, 1.15);
    camera.quaternion.setFromEuler(this.euler.set(totalPitch, s.viewYaw + s.headYaw, this.roll + shakeRoll, 'YXZ'));

    const blur = Math.pow(clamp((s.speedKmh - 45) / 85, 0, 1), 1.35) * (0.5 + s.tuck * 0.2 + plunge * 0.4) + s.landingThump * 0.15;
    this.blur = approach(this.blur, clamp(blur, 0, 1), dt * 7);

    this.poseRig(sink);
  }

  private poseRig(sink: number): void {
    const { rig, skier: s, fwd, right, back } = this;
    const n = this.up;
    rig.root.position.copy(s.pos).addScaledVector(n, s.grounded ? -sink * 0.62 : 0);
    right.crossVectors(fwd, n).normalize();
    back.crossVectors(right, n).normalize();
    rig.skiPivot.quaternion.setFromRotationMatrix(this.basis.makeBasis(right, n, back));
    rig.skiPivot.rotateY(brakeTwist(s) + s.switchSpin);
    for (const ski of [rig.leftSki, rig.rightSki]) {
      ski.rotation.z = s.edgeAngle * 0.8;
      ski.rotation.x = s.floatAmt * 0.12;
      // Rolling onto the edge would push half the ski under the trench floor.
      ski.position.y = Math.abs(Math.sin(s.edgeAngle)) * 0.035;
    }

    // There is no torso, so over the shoulder the sleeves would end in mid-air.
    rig.poleGroup.visible = Math.abs(wrapAngle(s.viewYaw + s.headYaw - s.skiYaw)) < 1.25;
    rig.poleGroup.rotation.set(0, s.skiYaw, this.roll * 0.5);
    const pushL = s.poleAnim * (s.poleSide <= 0 ? 1 : 0.7);
    const pushR = s.poleAnim * (s.poleSide >= 0 ? 1 : 0.7);
    const y = 1.14 - s.tuck * 0.34 + this.legs;
    // Arms go out for balance and the poles rattle in the wind.
    const open = this.flight;
    const rattle = Math.sin(this.chatter * 1.9) * 0.022 * open * clamp(s.speedKmh / 180, 0, 1);
    rig.leftPole.rotation.set(-0.32 - pushL * 0.65 + s.tuck * 1.18 + rattle, 0.12, 0.18 - s.tuck * 0.16 - open * 0.3 + rattle);
    rig.rightPole.rotation.set(-0.32 - pushR * 0.65 + s.tuck * 1.18 - rattle, -0.12, -0.18 + s.tuck * 0.16 + open * 0.3 + rattle);
    rig.leftPole.position.set(-0.42 + s.tuck * 0.14, y, -0.34 - pushL * 0.28 + s.tuck * 0.18);
    rig.rightPole.position.set(0.42 - s.tuck * 0.14, y, -0.34 - pushR * 0.28 + s.tuck * 0.18);
  }

  /** Write the skier's silhouette as capsules for the terrain shader's cast shadow. */
  writeShadow(a: Vector4[], b: Vector3[]): void {
    const { skier: s, fwd, right } = this;
    const n = this.up;
    const base = this.rig.root.position;
    const at = (out: Vector3 | Vector4, side: number, up: number, ahead: number, alongNormal = false): void => {
      out.x = base.x + right.x * side + fwd.x * ahead + (alongNormal ? n.x * up : 0);
      out.y = base.y + right.y * side + fwd.y * ahead + (alongNormal ? n.y * up : up);
      out.z = base.z + right.z * side + fwd.z * ahead + (alongNormal ? n.z * up : 0);
    };
    const crouch = 1 - s.tuck * 0.3 - s.popCharge * 0.12 - s.landingThump * 0.1;
    const hip = 0.92 * crouch;
    const chest = this.eye - 0.32;
    const set = (i: number, r: number, p: [number, number, number], q: [number, number, number], onSnow = false): void => {
      at(a[i], ...p, onSnow);
      a[i].w = r;
      at(b[i], ...q, onSnow);
    };
    const lean = 0.12 + s.tuck * 0.3;
    set(0, 0.085, [-SKI_STANCE, 0.1, 0], [-0.1, hip, -0.08]);
    set(1, 0.085, [SKI_STANCE, 0.1, 0], [0.1, hip, -0.08]);
    set(2, 0.17, [0, hip, -0.06], [0, chest, lean]);
    set(3, 0.125, [0, this.eye - 0.16, lean + 0.02], [0, this.eye + 0.05, lean + 0.05]);
    const hand = 1.12 * crouch;
    const elbow = (chest + hand) / 2 - 0.1;
    set(4, 0.065, [-0.15, chest + 0.03, lean], [-0.36, elbow, lean]);
    set(5, 0.065, [0.15, chest + 0.03, lean], [0.36, elbow, lean]);
    set(8, 0.05, [-0.36, elbow, lean], [-0.42, hand, 0.36]);
    set(9, 0.05, [0.36, elbow, lean], [0.42, hand, 0.36]);
    // Poles, trailing behind the hands.
    set(10, 0.011, [-0.42, hand + 0.08, 0.38], [-0.52, 0.22, -0.42]);
    set(11, 0.011, [0.42, hand + 0.08, 0.38], [0.52, 0.22, -0.42]);
    set(6, 0.04, [-SKI_STANCE, 0.06, -0.75], [-SKI_STANCE, 0.06, 0.85], true);
    set(7, 0.04, [SKI_STANCE, 0.06, -0.75], [SKI_STANCE, 0.06, 0.85], true);
  }
}
