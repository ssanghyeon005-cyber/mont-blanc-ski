import { Vector3 } from 'three';
import type { AudioTelemetry } from '../audio/telemetry';
import { DEG2RAD, RAD2DEG, approach, clamp, lerp, smoothstep, wrapAngle } from '../core/math';
import type { InputState } from '../input/input';
import { FOOT_RADIUS, GRAVITY as G, type PhysxWorld } from '../physx/world';
import type { TerrainField } from '../terrain/terrainField';
import type { Settings } from '../ui/settings';
import type { SkierState } from './state';
import { SURFACE_PHYSICS } from './surfaces';

/** Share of gravity that pulls while riding, and once a real fall is well under way. */
const RIDE_PULL = 0.8;
const FALL_PULL = 1.25;
/** Nobody can steer at 300 km/h: towards this speed (m/s, 205 km/h) something holds back harder and harder. */
const TOP_SPEED = 57;
const TOP_HOLD = 18; // m/s², at top speed
/** Legs reach for the snow over rollers: how much harder than gravity a crest has to drop away before the skis leave it. */
const CREST_HOLD = 2.2;
/**
 * Someone falling down a face scrapes and knocks along it instead of sailing out over the valley. The path bends
 * towards the wall this fast (rad/s, gentle ground and steep face), until it runs into it at a shallow angle.
 */
const HUG_GENTLE = 0.4;
const HUG_STEEP = 1.3;
const HUG_ANGLE = 0.15;
const HUG_MAX = 80 * DEG2RAD;
/** Walls knock: share of the impact speed that pushes the skier off again, and the hardest knock in m/s. */
const KNOCK = 0.08;
const KNOCK_MAX = 1.4;
/** Fastest spin carried into the air, rad/s, and how quickly it dies down. */
const SPIN_MAX = 1.5;
const SPIN_DECAY = 1.1;
/** What little the arms and hips can do up there: turning, rad/s, and drifting sideways, m/s². */
const AIR_TURN = 0.55;
const AIR_DRIFT = 4;
const AIR_LEAN = 0.35;
/** With PhysX: hardest the legs press the skis back onto snow that falls away under them, m/s. */
const LEG_PRESS = 7;
const MAX_EDGE = 58 * DEG2RAD;

/** Poling and skating: strong from a standstill, limited by leg power, useless above a run. */
const POLE_ACCEL = 5.2; // m/s²
const POLE_POWER = 6.5; // W per kg
const POLE_TOP_SPEED = 8.5; // m/s
const STROKE_TIME = 0.62; // s
/** Climbing gives out between these grades (sine of the slope), about 28° to 34°. */
const CLIMB_FADE = 0.47;
const CLIMB_MAX = 0.56;
/** Sideways pull a skier can hold on a full edge, in g: more grip, tighter turns. */
const TURN_G = 1.1;
const TURN_G_GRIP = 1.45;
/** Above this speed (m/s) skis plane on top of the snow instead of ploughing through it, so its drag levels off. */
const PLANING_SPEED = 18;
/** After a real fall the speed is carried down the hill, not scrubbed off: seconds until that wears off. */
const CARRY_TIME = 2.6;
/** Bends in the snow up to this angle (per step) are ridden through without losing speed. */
const SMOOTH_BEND_COS = Math.cos(12 * DEG2RAD);

export interface PhysicsEvents {
  /** Fired on touchdown; `airTime` in seconds, `impact` in m/s along the snow normal. */
  onLand(airTime: number, impact: number): void;
  onBoundary(): void;
}

export class SkiPhysics {
  private readonly normal = new Vector3();
  private readonly fwd = new Vector3();
  private readonly right = new Vector3();
  private atBoundary = false;
  /** Swinging the tips back downhill after sliding backwards off a climb. */
  private turningRound = false;
  /** Seconds spent pushing against a slope without getting anywhere. */
  private stalled = 0;
  /** 1 right after landing a fall, fading to 0. */
  private carry = 0;
  /** Turning speed of the skis on the snow, which carries on in the air. */
  private spin = 0;
  /** Seconds since the player last looked around. */
  private lookIdle = 0;
  /** Seconds until the wall may knock again. */
  private knockPause = 0;
  /** 0 riding, 1 well into a fall. Brushing the wall on the way down does not end it. */
  private falling = 0;
  private physx: PhysxWorld | null = null;
  /** Where PhysX last left the skier: anywhere else means they were moved by hand. */
  private readonly left = new Vector3(NaN, 0, 0);
  private readonly push = new Vector3();
  private readonly free = new Vector3();
  /** Air between the PhysX body and the snow, metres. */
  private gap = 0;
  /** Drawn height minus simulated height, faded out so that nothing jumps. */
  private lag = 0;

  constructor(
    private readonly skier: SkierState,
    private readonly input: InputState,
    private readonly field: TerrainField,
    private readonly settings: Settings,
    private readonly audio: AudioTelemetry,
    private readonly events: PhysicsEvents,
  ) {}

  /** Hands gravity, motion and collisions to PhysX, or takes them back. Can happen in the middle of a run. */
  useWorld(world: PhysxWorld | null): void {
    this.physx = world;
    this.left.x = NaN;
  }

  /** Gravity as it acts right now, m/s²: gentle on the snow, plain for a jump, strong in a fall. */
  private pull(): number {
    return G * lerp(this.skier.grounded ? RIDE_PULL : 1, FALL_PULL, this.falling);
  }

  private updateFalling(dt: number): void {
    const s = this.skier;
    const down = s.grounded ? 0 : smoothstep(0.35, 0.7, -s.vel.y / Math.max(s.vel.length(), 4)) * smoothstep(0.7, 1.6, s.airTime + this.falling);
    this.falling = clamp(this.falling + clamp(down - this.falling, -2.2 * dt, 2.6 * dt), 0, 1);
  }

  /** Ski axes on the snow plane for the current yaw. */
  private updateAxes(): void {
    const { fwd, right, normal, skier } = this;
    fwd.set(-Math.sin(skier.skiYaw), 0, -Math.cos(skier.skiYaw));
    fwd.addScaledVector(normal, -fwd.dot(normal)).normalize();
    right.crossVectors(fwd, normal).normalize();
  }

  private updateHead(dt: number): void {
    const { skier: s, input, settings } = this;
    // Falling, there is little time to look around, so the head turns faster.
    const sens = 0.0022 * settings.lookSens * (s.grounded ? 1 : lerp(1, 1.7, smoothstep(0.1, 0.5, s.airTime)));
    this.lookIdle = input.lookHeld ? 0 : this.lookIdle + dt;
    if (input.lookDeltaX !== 0 || input.lookDeltaY !== 0) {
      s.headYaw = clamp(s.headYaw - input.lookDeltaX * sens, -2.15, 2.15);
      s.headPitch = clamp(s.headPitch + input.lookDeltaY * sens * (settings.invertY ? 1 : -1), -1.15, 1.05);
      input.lookDeltaX = 0;
      input.lookDeltaY = 0;
      this.lookIdle = 0;
    } else if (this.lookIdle > (s.grounded ? 1.6 : 0.8) && s.speedKmh > 18) {
      // Let go, and the eyes return to where the skier is going.
      const back = dt * (s.grounded ? 1.6 : 2.8);
      s.headYaw = approach(s.headYaw, 0, back);
      s.headPitch = approach(s.headPitch, 0, back);
    }
    if (input.centerHeadRequested) {
      s.headYaw = approach(s.headYaw, 0, dt * 14);
      s.headPitch = approach(s.headPitch, 0, dt * 14);
      if (Math.abs(s.headYaw) < 0.01 && Math.abs(s.headPitch) < 0.01) {
        s.headYaw = 0;
        s.headPitch = 0;
        input.centerHeadRequested = false;
      }
    }
  }

  step(dt: number): void {
    const { skier: s, input, field, audio } = this;
    this.updateHead(dt);
    s.landingThump = Math.max(0, s.landingThump - dt * 4.2);
    audio.polePulse = Math.max(0, audio.polePulse - dt * 3.8);
    audio.landingPulse = Math.max(0, audio.landingPulse - dt * 2.8);

    if (!s.started) {
      const t = field.sample(s.pos.x, s.pos.z);
      s.pos.y = t.y;
      s.slopeDeg = t.slopeDeg;
      s.surface = t.surface;
      s.speedKmh = 0;
      s.stance = 'HOLD';
      s.carveIntensity = 0;
      s.skidIntensity = 0;
      return;
    }

    const steer = input.steer;
    const brake = input.brake;
    const launch = this.updatePop(dt);

    const t = field.sample(s.pos.x, s.pos.z);
    this.normal.set(t.nx, t.ny, t.nz);
    s.groundNormal.lerp(this.normal, Math.min(1, dt * 14)).normalize();
    s.slopeDeg = t.slopeDeg;

    s.edgeAngle = approach(s.edgeAngle, (s.grounded ? steer : steer * AIR_LEAN) * MAX_EDGE * (1 - brake * 0.25), dt * (this.settings.smoothCarve ? 5.2 : 10.5));
    s.floatAmt = approach(s.floatAmt, input.float, dt * 9);
    s.brakeAmt = approach(s.brakeAmt, brake, dt * 10);
    s.poleCooldown = Math.max(0, s.poleCooldown - dt);
    s.poleAnim = Math.max(0, s.poleAnim - dt * 2.6);
    s.switchSpin = approach(s.switchSpin, s.isSwitch ? Math.PI : 0, dt * 10);
    this.updateAxes();

    if (launch > 0) {
      s.grounded = false;
      s.airTime = 0.01;
      s.vel.y += launch;
      s.vel.addScaledVector(this.normal, launch * 0.35);
    }

    if (s.grounded) {
      this.carry = Math.max(0, this.carry - dt / CARRY_TIME);
      s.surface = t.surface;
      const yaw = s.skiYaw;
      this.glide(dt, steer, t.slopeDeg);
      this.spin = approach(this.spin, clamp(wrapAngle(s.skiYaw - yaw) / dt, -SPIN_MAX, SPIN_MAX), dt * 9);
    } else {
      this.fly(dt, steer);
    }

    s.quake *= Math.exp(-4.2 * dt);
    this.updateFalling(dt);
    if (this.physx) this.simulate(dt, this.physx);
    else this.integrate(dt);
    this.settle();
  }

  /** Charge while held, return the launch impulse on release. */
  private updatePop(dt: number): number {
    const { skier: s, input } = this;
    if (s.grounded && input.popHeld) s.popCharge = Math.min(1, s.popCharge + dt * 1.85);
    else if (!input.popHeld && !input.popReleased) s.popCharge = Math.max(0, s.popCharge - dt * 4.5);
    if (!input.popReleased) return 0;
    const impulse = s.grounded ? 3.2 + s.popCharge * 4.4 : 0;
    s.popCharge = 0;
    input.popReleased = false;
    return impulse;
  }

  private glide(dt: number, steer: number, slopeDeg: number): void {
    const { skier: s, input, fwd, right, normal } = this;
    const surf = SURFACE_PHYSICS[s.surface];

    // Gravity along the slope. PhysX brings its own.
    if (!this.physx) {
      const g = this.pull();
      s.vel.y -= g * dt;
      s.vel.addScaledVector(normal, g * normal.y * dt);
    }

    let vFwd = s.vel.dot(fwd);
    let vLat = s.vel.dot(right);
    const speed = Math.hypot(vFwd, vLat);

    const canPole = vFwd < POLE_TOP_SPEED && input.brake < 0.25 && !this.turningRound;
    let poling = false;
    if (input.wantsPole && canPole && s.poleCooldown <= 0) {
      s.poleCooldown = STROKE_TIME;
      s.poleAnim = 1;
      s.poleSide = input.poleLeftPulse ? -1 : input.poleRightPulse ? 1 : -s.poleSide;
      this.audio.polePulse = 1;
      poling = true;
    }
    input.clearPolePulses();
    if (s.poleCooldown > 0 && canPole) {
      // Power-limited, so climbing is slow work and flats settle at a skating pace.
      const thrust = Math.min(POLE_ACCEL, POLE_POWER / Math.max(vFwd, 0.1)) * (1 - smoothstep(POLE_TOP_SPEED * 0.7, POLE_TOP_SPEED, vFwd)) *
        (1 - smoothstep(CLIMB_FADE, CLIMB_MAX, fwd.y)) *
        lerp(1, RIDE_PULL, clamp(fwd.y * 4, 0, 1)); // the gentler pull is no help uphill
      // Strokes surge on the flat; uphill the skis are stepped, which pushes evenly.
      const surge = 0.4 + 1.2 * Math.sin((s.poleCooldown / STROKE_TIME) * Math.PI) ** 2;
      vFwd += thrust * lerp(surge, 1, clamp(fwd.y * 6, 0, 1)) * dt;
    }

    const tuck = input.tuck;
    s.tuck = approach(s.tuck, tuck > 0.15 && speed > POLE_TOP_SPEED * 0.9 && input.brake < 0.2 && input.float < 0.3 ? tuck : 0, dt * 7.5);

    this.turnRound(dt, steer, vFwd);
    // Landed crooked and not steering: swing the skis into the direction of travel instead of skidding to a stop.
    const swing = this.carry * (1 - s.brakeAmt);
    if (swing > 0 && speed > 6 && Math.abs(steer) < 0.1) {
      const toTravel = wrapAngle(Math.atan2(-s.vel.x, -s.vel.z) - s.skiYaw);
      s.skiYaw += toTravel * Math.min(1, 7 * swing * dt);
      this.updateAxes();
      vFwd = s.vel.dot(fwd);
      vLat = s.vel.dot(right);
    }

    const absEdge = Math.abs(s.edgeAngle);
    const edgeSin = Math.sin(s.edgeAngle);
    const absEdgeSin = Math.abs(edgeSin);
    const grip = surf.grip * (1 - s.floatAmt * 0.18);

    if (speed > 0.35) {
      const speedFactor = clamp(speed / 13.5, 0.32, 1.55);
      const stepTurn = steer * 1.55 * (1 - smoothstep(1, 5, speed)); // shuffle the skis round when slow
      const wanted = (0.58 + 1.48 * grip) * speedFactor * (1 - s.tuck * 0.22);
      // Turning rate = sideways acceleration / speed, so the same edge draws a wider arc the faster you go.
      const holdable = ((TURN_G + TURN_G_GRIP * grip) * G) / speed;
      s.skiYaw += (edgeSin * Math.min(wanted, holdable) + stepTurn) * dt;
      this.updateAxes();

      const rail = Math.min(1, (2 + 9.6 * absEdgeSin * grip) * dt);
      const sharp = smoothstep(0.42, 0.98, absEdge);
      const scrub = (absEdgeSin * absEdgeSin * (0.75 + 0.65 * surf.grip) + sharp * 3.6 * (0.55 + 0.65 * surf.grip)) * dt;
      const railed = (vFwd >= 0 ? 1 : -1) * Math.max(0, Math.hypot(vFwd, vLat) - scrub * (0.45 + speed * 0.085));
      // Edges only redirect speed the skis already have along their length: a pure sideslip stays one.
      vFwd = lerp(vFwd, railed, rail * 0.65 * smoothstep(0, 0.5, Math.abs(vFwd) / speed));
      const before = Math.hypot(vFwd, vLat);
      vLat *= Math.exp(-(1.9 + 9.6 * grip * (0.25 + absEdgeSin)) * (1 - 0.85 * swing) * dt);
      // Coming out of a fall slightly crooked, the skis steer the momentum into their own direction.
      if (this.carry > 0 && vFwd > before * 0.3) {
        vFwd = lerp(vFwd, Math.sqrt(Math.max(vFwd * vFwd, before * before - vLat * vLat)), this.carry * (1 - s.brakeAmt));
      }
    } else if (Math.abs(steer) > 0.1) {
      s.skiYaw += steer * 1.55 * dt;
    }

    const cur = Math.hypot(vFwd, vLat);
    if (cur > 0.01) {
      const float =
        s.surface === 'powder' ? 1 - s.floatAmt * 0.38 : s.surface === 'crust' ? 1 - s.floatAmt * 0.12 : 1 + s.floatAmt * 0.16;
      const friction = surf.friction * this.pull() * normal.y * float;
      const planing = 1 + (cur / PLANING_SPEED) ** 2;
      const plow = ((surf.plowDrag * cur * cur) / planing) * float * (1 + absEdgeSin * 0.78) * (1 - 0.7 * this.carry);
      const aero = this.airDrag(cur);
      const braking = s.brakeAmt * (8.5 + 17.5 * grip + cur * (0.28 + 0.22 * grip));
      const scale = Math.max(0, (cur - (friction + plow + aero + braking) * dt) / cur);
      vFwd *= scale;
      vLat *= scale;
    }

    s.vel.copy(fwd).multiplyScalar(vFwd).addScaledVector(right, vLat);
    s.vFwd = vFwd;
    s.vLat = vLat;

    const carve = clamp((absEdgeSin * cur) / 17, 0, 1);
    const skid = clamp(Math.abs(vLat) * 0.12 + s.brakeAmt * clamp(cur / 9, 0, 1), 0, 1);
    s.carveIntensity = approach(s.carveIntensity, carve, dt * 10);
    s.skidIntensity = approach(s.skidIntensity, skid, dt * 12);

    if (cur < 0.65 && (s.brakeAmt > 0.2 || slopeDeg < 9)) s.stance = 'HOLD';
    else if (poling || s.poleAnim > 0.35) s.stance = 'POLE';
    else if (s.brakeAmt > 0.35) s.stance = 'SKID';
    else if (fwd.y > 0.08 && vFwd > 0.5) s.stance = 'UPHILL';
    else if (Math.abs(vLat) > Math.max(2.5, Math.abs(vFwd) * 0.32)) s.stance = 'SLIP';
    else if (absEdge > 0.28 && cur > 4.5) s.stance = 'CARVE';
    else s.stance = 'GLIDE';
  }

  /**
   * Nobody rides out a long slide backwards, or keeps pushing at a wall that is too steep to climb:
   * the skis swing round to face downhill.
   */
  private turnRound(dt: number, steer: number, vFwd: number): void {
    const { skier: s, normal } = this;
    const toFall = wrapAngle(Math.atan2(-normal.x, -normal.z) - s.skiYaw);
    const pushing = this.input.wantsPole && this.fwd.y > 0.35 && Math.abs(vFwd) < 0.45;
    this.stalled = pushing ? this.stalled + dt : 0;
    if (vFwd < -1.5 || this.stalled > 1) this.turningRound = true;
    else if (Math.abs(toFall) < 0.7 || vFwd > 6) this.turningRound = false;
    if (!this.turningRound || Math.hypot(normal.x, normal.z) < 0.05) return;
    const side = Math.abs(steer) > 0.1 ? Math.sign(steer) : Math.sign(toFall) || 1;
    s.skiYaw += side * 1.9 * dt;
    this.updateAxes();
  }

  /** Deceleration from air resistance at a given speed, m/s². */
  private airDrag(speed: number): number {
    const s = this.skier;
    const density = 1.225 * Math.exp(-s.pos.y / 8500);
    // Whoever has just landed a fall is folded up small, and stays so while the speed carries on.
    const small = Math.max(s.tuck, 0.85 * this.carry * (1 - s.brakeAmt));
    const cda = lerp(0.62, 0.25, small) + s.floatAmt * 0.08 + s.brakeAmt * 0.22;
    // After a landing the speed is let go gradually, not braked away.
    const hold = TOP_HOLD * (speed / TOP_SPEED) ** 8 * (1 - (s.grounded ? 0.5 * this.carry * (1 - smoothstep(0.95, 1.05, speed / TOP_SPEED)) : 0));
    return 0.5 * (density / 78) * cda * speed * speed + hold;
  }

  private fly(dt: number, steer: number): void {
    const s = this.skier;
    s.surface = 'air';
    s.stance = 'GLIDE';
    s.carveIntensity = approach(s.carveIntensity, 0, dt * 8);
    s.skidIntensity = approach(s.skidIntensity, 0, dt * 8);
    s.airTime += dt;
    if (!this.physx) s.vel.y -= this.pull() * dt;
    // The air slows a fall as well: without it a cliff drop never stops accelerating.
    const v = s.vel.length();
    if (v > 0.1) s.vel.multiplyScalar(Math.max(0, 1 - (this.airDrag(v) * dt) / v));
    // Little to push against up here: the turn begun on the snow carries on and dies away, and steering only nudges.
    s.skiYaw += (this.spin + steer * AIR_TURN) * dt;
    this.spin *= Math.exp(-SPIN_DECAY * dt);
    const flat = Math.hypot(s.vel.x, s.vel.z);
    if (flat < 1) return;
    const nudge = (steer * AIR_DRIFT * dt) / flat;
    const { x, z } = s.vel;
    s.vel.x += z * nudge;
    s.vel.z -= x * nudge;
    this.hugWall(dt, flat);
  }

  /** Bend a fall towards the face below, without touching its speed. */
  private hugWall(dt: number, flat: number): void {
    const { skier: s, field } = this;
    const angle = Math.atan2(-s.vel.y, flat);
    if (angle < 0) return; // still rising: a jump keeps its arc
    const ahead = clamp(flat * 0.4, 8, 40);
    const here = field.macroHeight(s.pos.x, s.pos.z);
    const wall = Math.atan2(here - field.macroHeight(s.pos.x + (s.vel.x / flat) * ahead, s.pos.z + (s.vel.z / flat) * ahead), ahead);
    const target = clamp(wall + HUG_ANGLE + Math.min(0.6, Math.max(0, s.pos.y - here) / 45), 0, HUG_MAX);
    if (angle >= target) return;
    const rate = lerp(HUG_GENTLE, HUG_STEEP, smoothstep(14 * DEG2RAD, 36 * DEG2RAD, wall)) * smoothstep(0.25, 1.3, s.airTime) * (1 + 0.5 * Math.max(0, s.airTime - 2.5));
    const bent = Math.min(target, angle + rate * dt);
    const speed = s.vel.length();
    s.vel.x *= (speed * Math.cos(bent)) / flat;
    s.vel.z *= (speed * Math.cos(bent)) / flat;
    s.vel.y = -speed * Math.sin(bent);
  }

  /** The hill drops away faster than gravity can pull the skier down (knees absorb a little more). */
  private rollsAway(horizSpeed: number): boolean {
    if (horizSpeed < 8) return false;
    const { pos, vel } = this.skier;
    const d = 5;
    const dx = (vel.x / horizSpeed) * d;
    const dz = (vel.z / horizSpeed) * d;
    const f = this.field;
    const curvature =
      (f.macroHeight(pos.x + dx, pos.z + dz) + f.macroHeight(pos.x - dx, pos.z - dz) - 2 * f.macroHeight(pos.x, pos.z)) / (d * d);
    return curvature * horizSpeed * horizSpeed < -G * CREST_HOLD;
  }

  /**
   * Share of the speed lost to an impact that the legs turn into speed along the snow: nearly all of it on a
   * descent, some on the flat, nothing when flying into a rising slope. `speed` is what is left of `vel`.
   */
  private keptOnImpact(speed: number): number {
    return 0.88 * smoothstep(-0.2, 0.3, -this.skier.vel.y / speed);
  }

  /** Body, ears and eyes notice an impact. */
  private knocked(airTime: number, impact: number): void {
    const { skier: s, audio } = this;
    this.knockPause = 0.16;
    // The whole picture shakes when the ground is hit, the more the harder and the longer the way down was.
    s.quake = Math.max(s.quake, clamp(impact / 11, airTime > 0.45 ? 0.4 : 0, 1) * lerp(0.3, 1, smoothstep(0.15, 0.7, airTime)));
    // Tiny hops off rollers should not kick the camera, and a rattle of short knocks must not shake it to pieces.
    s.landingThump = airTime < 0.15 ? s.landingThump : Math.max(s.landingThump, clamp(impact / (airTime < 0.8 ? 26 : 12), 0.12, airTime < 0.8 ? 0.5 : 1));
    audio.landingPulse = s.landingThump;
    audio.landingImpactMs = impact;
    this.events.onLand(airTime, impact);
  }

  /** The map ends somewhere: slide along its edge. */
  private stayInside(dt: number): void {
    const { skier: s, field } = this;
    const bound = field.playHalfBound;
    if (Math.abs(s.pos.x) > bound || Math.abs(s.pos.z) > bound) {
      // Only the outward part of the speed is lost.
      if (s.pos.x * s.vel.x > 0 && Math.abs(s.pos.x) > bound) s.vel.x = 0;
      if (s.pos.z * s.vel.z > 0 && Math.abs(s.pos.z) > bound) s.vel.z = 0;
      s.pos.x = clamp(s.pos.x, -bound, bound);
      s.pos.z = clamp(s.pos.z, -bound, bound);
      // Swing the skis along the edge too, or they would keep steering the speed back into it.
      if (Math.hypot(s.vel.x, s.vel.z) > 1) s.skiYaw -= wrapAngle(s.skiYaw - Math.atan2(-s.vel.x, -s.vel.z)) * Math.min(1, dt * 12);
      if (!this.atBoundary) this.events.onBoundary();
      this.atBoundary = true;
    } else if (Math.max(Math.abs(s.pos.x), Math.abs(s.pos.z)) < bound - 5) {
      this.atBoundary = false;
    }
  }

  /**
   * The snow only turns the velocity. Flattening it every step without giving the speed back would act as a
   * hidden brake on every dip and roller. `before` is the speed the skier would have on a perfectly smooth slope.
   */
  private follow(before: number, slopeDeg: number): void {
    const { skier: s, normal } = this;
    s.vel.addScaledVector(normal, -s.vel.dot(normal));
    const after = s.vel.length();
    if (after > before * SMOOTH_BEND_COS) s.vel.multiplyScalar(before / after);
    else if (after > 1) s.vel.multiplyScalar(lerp(1, before / after, this.carry * this.keptOnImpact(after)));
    // Sliding down a face, every ledge hits.
    const hit = Math.sqrt(Math.max(0, before * before - after * after));
    if (hit > 3 && slopeDeg > 38 && this.knockPause <= 0) this.knocked(0.2, hit);
  }

  /** Back on the snow with `vel` as it was before the impact; `normal` is the way the ground pushes back. */
  private touchDown(normal: Vector3, slopeDeg: number): void {
    const { skier: s } = this;
    const impact = -s.vel.dot(normal);
    const airTime = s.airTime;
    if (impact > 0) {
      const before = s.vel.length();
      s.vel.addScaledVector(normal, impact);
      const after = s.vel.length();
      if (after > 1) s.vel.multiplyScalar(lerp(1, before / after, this.keptOnImpact(after)));
    }
    this.carry = Math.max(this.carry, smoothstep(0.2, 0.8, airTime));
    // On a wall one does not simply land: it knocks the skier off again, but never far.
    const knock = Math.min(KNOCK_MAX, impact * KNOCK) * smoothstep(38, 52, slopeDeg);
    if (knock > 0.5) {
      s.vel.addScaledVector(normal, knock);
      s.airTime = 0.02;
    } else {
      s.grounded = true;
      s.airTime = 0;
    }
    this.knocked(airTime, impact);
  }

  /** What the instruments show after a step. */
  private settle(): void {
    const { skier: s, normal } = this;
    s.speedKmh = s.vel.length() * 3.6;
    const fallYaw = Math.hypot(normal.x, normal.z) > 0.02 * normal.y ? Math.atan2(-normal.x, -normal.z) : s.skiYaw;
    s.fallRelDeg = -wrapAngle(fallYaw - s.skiYaw) * RAD2DEG;
  }

  /** One step of the built-in engine, for browsers that cannot run PhysX. */
  private integrate(dt: number): void {
    const { skier: s, field, normal } = this;
    this.knockPause -= dt;
    const horizSpeed = Math.hypot(s.vel.x, s.vel.z);
    s.pos.addScaledVector(s.vel, dt);
    this.stayInside(dt);

    const t = field.sample(s.pos.x, s.pos.z);
    normal.set(t.nx, t.ny, t.nz);
    if (s.grounded) {
      if ((s.pos.y - t.y > 0.42 && horizSpeed > 6) || this.rollsAway(horizSpeed)) {
        s.grounded = false;
        s.airTime = 0.02;
      } else {
        s.pos.y = t.y;
        this.follow(s.vel.length(), t.slopeDeg);
      }
    } else if (s.pos.y <= t.y && s.vel.dot(normal) <= 0) {
      // Judged against the slope, not the horizon: flying into a rising hill is a landing too.
      s.pos.y = t.y;
      s.surface = t.surface;
      this.touchDown(normal, t.slopeDeg);
    } else if (s.pos.y < t.y) {
      s.pos.y = t.y; // skimming a roller while still moving away from it
    }
  }

  /**
   * One step of PhysX: it pulls the skier down, moves them, and pushes back where they touch the mountain.
   * What the legs do about that (reach into a hollow, ride through a bump, absorb a landing) is added here.
   */
  private simulate(dt: number, world: PhysxWorld): void {
    const { skier: s, field, normal, push, free, left } = this;
    this.knockPause -= dt;
    if (s.pos.x !== left.x || s.pos.y !== left.y || s.pos.z !== left.z) {
      world.place(s.pos.x + normal.x * FOOT_RADIUS, s.pos.y + normal.y * FOOT_RADIUS, s.pos.z + normal.z * FOOT_RADIUS);
      this.gap = 0;
      this.lag = 0;
    }
    const horizSpeed = Math.hypot(s.vel.x, s.vel.z);
    const rode = s.grounded;
    if (s.grounded && this.rollsAway(horizSpeed)) {
      s.grounded = false;
      s.airTime = 0.02;
    }
    const before = s.vel.length();
    const g = this.pull();
    const press = s.grounded ? clamp(((this.gap - 0.03) * 0.6) / dt, 0, LEG_PRESS) : 0;
    free.copy(s.vel);
    free.y -= g * dt;
    s.vel.addScaledVector(normal, -press);
    const pushed = world.step(s.vel, dt, push, g);
    // Pressing onto snow that lies a little crooked must not shove the skier sideways.
    if (press > 0) s.vel.copy(free).addScaledVector(push, pushed > 0 ? Math.max(0, -free.dot(push)) : 0);

    // The ball rolls on the snow; the skis are where it touches.
    const x = world.foot.x - s.groundNormal.x * FOOT_RADIUS;
    const z = world.foot.z - s.groundNormal.z * FOOT_RADIUS;
    const t = field.sample(x, z);
    normal.set(t.nx, t.ny, t.nz);
    // Distance of the ball from the slope below it, measured square to that slope.
    const middle = field.sample(world.foot.x, world.foot.z);
    this.gap = (world.foot.y - middle.y) * middle.ny - FOOT_RADIUS;

    if (this.gap < -0.35) {
      // Struck so hard that it went through: back to the surface, and count it as a hit.
      world.place(world.foot.x, middle.y + FOOT_RADIUS / middle.ny, world.foot.z);
      this.gap = 0;
      s.vel.copy(free);
      if (!s.grounded && free.dot(normal) < 0) this.touchDown(normal, t.slopeDeg);
      else this.follow(before, t.slopeDeg);
    } else if (s.grounded) {
      if (this.gap > 0.42 && horizSpeed > 6) {
        s.grounded = false;
        s.airTime = 0.02;
      } else {
        // Speed on a smooth slope: what there was, plus what gravity adds on the way down.
        const v = s.vel.length();
        this.follow(before > 0.3 && v > 0.1 ? Math.max(0, before - (g * dt * s.vel.y) / v) : v, t.slopeDeg);
      }
    } else if (pushed > 0.05 && free.dot(push) < (s.airTime < 0.08 ? -0.3 : 0)) {
      // (Just off the snow, the last brush with it is no landing.)
      s.vel.copy(free);
      s.surface = t.surface;
      this.touchDown(push, Math.acos(clamp(push.y, -1, 1)) * RAD2DEG);
    }

    // On the snow the skis lie on the drawn surface, which is finer than the one PhysX knows.
    const simulated = middle.y + this.gap / middle.ny + (t.y - middle.y);
    const base = s.grounded ? t.y : Math.max(simulated, t.y);
    this.lag = rode === s.grounded ? this.lag * Math.exp(-10 * dt) : clamp(s.pos.y + s.vel.y * dt - base, -0.4, 0.4);
    s.pos.set(x, base + this.lag, z);
    this.stayInside(dt);
    left.set(x, base + this.lag, z);
  }
}
