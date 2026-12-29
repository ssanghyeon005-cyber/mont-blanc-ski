import { Color } from 'three';
import { IS_MOBILE } from '../core/env';
import { approach, clamp, smoothstep, wrapAngle } from '../core/math';
import { SKI_STANCE, type PhysxWorld } from '../physx/world';
import { skiRoll } from '../skier/physics';
import type { SkierState } from '../skier/state';
import { SURFACE_PHYSICS } from '../skier/surfaces';
import type { SnowChunks, SnowSpray } from './particles';
import type { Stamp, TrackField } from './trackField';

export { SKI_STANCE };
export const SKI_TAIL = 0.86;
export const SKI_TIP = 0.92;
/** A little wider than the ski itself: the walls crumble. */
const SKI_HALF_WIDTH = 0.071;
const SKI_HALF_LENGTH = (SKI_TAIL + SKI_TIP) / 2;
/** A new stamp is due after the ski came this far (m) or turned this much (rad). */
const SAMPLE_DISTANCE = 0.35;
const SAMPLE_TURN = 0.09;
/** Below this share of the skier's weight a ski only brushes the snow and leaves nothing. */
const TOUCH = 0.12;
/** Skis working on one spot shave their way down: metres of scraping until they are at the bottom, and how much deeper that is. */
const DIG_LENGTH = 3.2;
const DIG = 1.3;
/** Share of the pressed snow that does not pack down but has to go somewhere else. */
const DISPLACED = 0.45;
const ROCK_TINT = new Color(0.3, 0.28, 0.27);

/** One ski on the snow. */
interface Print {
  x: number;
  z: number;
  yaw: number;
}

/** Height of a rim that holds `volume` (m² of cross-section), with the profile the track shader gives it. */
const rimHeight = (volume: number): number => (Math.sqrt(0.028 * 0.028 + 28.8 * volume) - 0.028) / 4.8;

const NOTHING: Stamp = { x: 0, z: 0, fx: 0, fz: 1, dx: 0, dz: 0, halfLength: 0.1, halfWidth: 0.1, depth: 0, tilt: 0, bermL: 0, bermR: 0, churn: 0, turn: 0, plough: 0 };

/** Turns skier motion into trenches, spray and clods. */
export class SnowFx {
  /** How deep the skis sit in the snow, in metres, smoothed over surface changes. */
  sink = 0.1;
  /** Left and right ski at their last stamp, and the last stamp that is still growing. */
  private readonly laid: [Print | null, Print | null] = [null, null];
  private readonly growing: [Stamp | null, Stamp | null] = [null, null];
  /** 0 fresh snow, 1 worked down as far as skis get by scraping about. */
  private dug = 0;
  /** Snow shoved along in front of the skis, m² of cross-section. */
  private shoved = 0;
  private lastYaw: number | null = null;
  /** Load on each ski as the snow under its whole length feels it. */
  private readonly weight: [number, number] = [1, 1];
  private onPhysx = false;

  constructor(
    private readonly skier: SkierState,
    readonly tracks: TrackField,
    readonly spray: SnowSpray,
    readonly chunks: SnowChunks,
  ) {}

  /** Clods and grains collide through PhysX from now on, or no longer. */
  useWorld(world: PhysxWorld | null): void {
    this.onPhysx = world !== null;
    this.chunks.useWorld(world);
    this.spray.useWorld(world);
  }

  reset(): void {
    this.laid.fill(null);
    this.growing.fill(null);
    this.dug = 0;
    this.shoved = 0;
    this.lastYaw = null;
    this.tracks.clear();
    this.sink = SURFACE_PHYSICS[this.skier.surface].sink;
  }

  update(dt: number, now: number): void {
    const s = this.skier;
    const surf = SURFACE_PHYSICS[s.surface];
    if (!s.grounded) {
      for (const i of [0, 1] as const) this.lift(i, now);
      this.dug = 0;
      this.shoved = 0;
      this.lastYaw = null;
      return;
    }
    const { yaw, slip } = this.pointing();
    const turn = this.lastYaw === null ? 0 : wrapAngle(yaw - this.lastYaw) / Math.max(dt, 1e-3);
    this.lastYaw = yaw;
    const speed = Math.hypot(s.vel.x, s.vel.z);
    // Sideways speed of the snow under the skis, averaged over their length.
    const scrape = Math.hypot(slip * speed, turn * SKI_HALF_LENGTH * 0.5);
    const smear = scrape / (scrape + 0.35 * speed + 0.15);
    this.dug = clamp(this.dug + (scrape * dt) / DIG_LENGTH - this.dug * speed * dt * 0.8, 0, 1);
    const soft = surf.sink * (1 - 0.35 * s.floatAmt) * (1 + DIG * this.dug);
    this.sink = approach(this.sink, soft * (1 - 0.3 * smear), dt * 9);

    // The slower the ski, the longer the snow under it has to even out every twitch of the legs.
    for (const i of [0, 1] as const) this.weight[i] = approach(this.weight[i], s.skiLoad[i], dt * clamp(speed * 1.3, 3, 22));
    const depths = [0, 1].map((i) => this.press(i as 0 | 1, yaw, soft, smear, now));
    const depth = (depths[0] + depths[1]) / 2;
    // What the skis scrape off piles up in front of them, and is left behind as they run on or spills over.
    const filled = this.shoved + depth * scrape * dt * DISPLACED;
    this.shoved = Math.min(filled * Math.exp(-(speed * (1 - smear) * 3 + scrape * 0.9) * dt), 0.0005 + surf.sink * 0.085);
    if (depth > 0) this.crumble(dt, yaw, turn, slip, scrape, depth);
    if (speed > 2.5) this.throwSnow(dt, speed);
  }

  /** The way the skis really slide: a carved ski bends and follows its own groove, up to a few degrees. */
  private pointing(): { yaw: number; slip: number } {
    const s = this.skier;
    const yaw = s.skiYaw + s.twist;
    const speed = Math.hypot(s.vel.x, s.vel.z);
    if (speed < 0.05) return { yaw, slip: 0 };
    const travel = Math.atan2(-s.vel.x, -s.vel.z);
    let off = wrapAngle(yaw - travel);
    const turned = Math.abs(off) > Math.PI / 2 ? Math.sign(off) * Math.PI : 0;
    off -= turned;
    const follow = 0.1 * smoothstep(0.8, 3, speed);
    off = Math.sign(off) * Math.max(0, Math.abs(off) - follow);
    return { yaw: travel + turned + off, slip: Math.sin(off) * (turned ? -1 : 1) };
  }

  /** The dent one ski makes right now. */
  private stamp(i: 0 | 1, yaw: number, soft: number, smear: number): Stamp {
    const s = this.skier;
    const surf = SURFACE_PHYSICS[s.surface];
    const speed = Math.hypot(s.vel.x, s.vel.z);
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const side = i ? SKI_STANCE : -SKI_STANCE;
    const roll = skiRoll(s);
    const bite = Math.abs(Math.sin(roll)) * clamp(speed / 10, 0.25, 1);
    const left = roll > 0; // turning left: both skis stand on their left edges
    // Snow gives way until it carries the load: twice the weight, or half the ski on the snow, goes much deeper.
    const load = this.weight[i] * (1 + 0.6 * bite);
    const depth = soft === 0 ? 0 : Math.min(0.2, (Math.max(soft, 0.016) * load ** 0.62) / (1 + 0.9 * smear));
    // However far it is rolled over, the edge leaves a cut one can see.
    const tilt = Math.min(Math.tan(Math.abs(roll)), depth / (0.75 * SKI_HALF_WIDTH)) * (left ? -1 : 1);
    const rim = depth * 0.14;
    const thrown = depth * 0.55 * bite;
    return {
      x: s.pos.x - fz * side, z: s.pos.z + fx * side, fx, fz, dx: 0, dz: 0, halfLength: SKI_HALF_LENGTH, halfWidth: SKI_HALF_WIDTH, depth, tilt,
      // Snow is thrown to the outside of the turn.
      bermL: rim + (left ? 0 : thrown), bermR: rim + (left ? thrown : 0),
      churn: surf.churn * clamp(0.1 + 0.5 * bite * bite + 0.75 * smear, 0, 1),
      turn: 0, plough: rimHeight(this.shoved),
    };
  }

  /** Presses one ski into the snow, all the way from its last stamp to where it is now. Returns how deep. */
  private press(i: 0 | 1, yaw: number, soft: number, smear: number, now: number): number {
    if (soft === 0 || this.skier.skiLoad[i] < TOUCH) {
      this.lift(i, now);
      return 0;
    }
    const stamp = this.stamp(i, yaw, soft, smear);
    const from = (this.laid[i] ??= { x: stamp.x, z: stamp.z, yaw });
    const dx = stamp.x - from.x;
    const dz = stamp.z - from.z;
    const turn = wrapAngle(yaw - from.yaw);
    // In small steps, each nearly straight, or a quick turn would cut the corners.
    const parts = Math.max(1, Math.ceil(Math.abs(turn) / (SAMPLE_TURN * 1.4)));
    const due = Math.hypot(dx, dz) >= SAMPLE_DISTANCE || Math.abs(turn) >= SAMPLE_TURN;
    for (let k = 1; k <= parts; k++) {
      const back = 1 - k / parts;
      const a = yaw - turn * back;
      const part: Stamp = {
        ...stamp, x: stamp.x - dx * back, z: stamp.z - dz * back, fx: -Math.sin(a), fz: -Math.cos(a), dx: dx / parts, dz: dz / parts, turn: turn / parts,
      };
      if (due) this.tracks.add(part, now);
      else if (k === parts) this.growing[i] = part;
    }
    if (due) {
      this.laid[i] = { x: stamp.x, z: stamp.z, yaw };
      this.growing[i] = null;
    }
    this.tracks.setLive(i, this.growing[i] ?? stamp, now);
    return stamp.depth;
  }

  /** The ski leaves the snow; what it has pressed so far stays. */
  private lift(i: 0 | 1, now: number): void {
    const last = this.growing[i];
    if (last) this.tracks.add(last, now);
    this.growing[i] = null;
    this.laid[i] = null;
    this.tracks.setLive(i, NOTHING, now);
  }

  /** Slow work with the edges breaks crumbs loose, which PhysX lets tumble over the rim. */
  private crumble(dt: number, yaw: number, turn: number, slip: number, scrape: number, depth: number): void {
    const s = this.skier;
    const surf = SURFACE_PHYSICS[s.surface];
    const speed = Math.hypot(s.vel.x, s.vel.z);
    const slow = 1 - smoothstep(4, 9, speed); // faster, `throwSnow` takes over
    const amount = slow * Math.min(1, scrape / 0.5) * clamp(depth / 0.06, 0.3, 1.5) * dt * 60;
    if (amount < 0.02) return;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    for (const ski of [-SKI_STANCE, SKI_STANCE]) {
      const along = (Math.random() ** 0.6) * (Math.random() < 0.5 ? -SKI_TAIL : SKI_TIP);
      // Speed of this part of the ski to its own right.
      const push = slip * speed - turn * along;
      const to = Math.sign(push) || 1;
      const x = s.pos.x + fx * along - fz * (ski + to * 0.08);
      const z = s.pos.z + fz * along + fx * (ski + to * 0.08);
      const vx = s.vel.x * 0.4 - fz * push * 0.7;
      const vz = s.vel.z * 0.4 + fx * push * 0.7;
      const swept = Math.min(1, Math.abs(push));
      this.spray.emit(x, s.pos.y + 0.01, z, [vx, 0, vz], [0, 0.35 + 0.35 * swept, 0], Math.floor(amount * swept * (IS_MOBILE ? 5 : 11) + Math.random()), {
        color: surf.sprayColor, sizeMin: 0.0015, sizeMax: 0.007, lifeMin: 0.2, lifeMax: 0.5, alpha: 0.9, spread: 0.12, jitter: 0.5,
      });
      if (Math.random() < amount * swept * surf.churn * (IS_MOBILE ? 0.06 : 0.1)) {
        this.chunks.emit(x, s.pos.y + 0.02, z, vx, 0.25 + 0.3 * swept, vz, 0.011, undefined, 0.3);
      }
    }
  }

  private throwSnow(dt: number, speed: number): void {
    const s = this.skier;
    const surf = SURFACE_PHYSICS[s.surface];
    const { spray, chunks } = this;
    const yaw = s.skiYaw + s.twist;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = -fz;
    const rz = fx;
    const { x: px, y, z: pz } = s.pos;
    const { vel } = s;
    const frames = dt * 60;
    const often = (n: number): number => Math.floor(n * frames + Math.random());
    const budget = IS_MOBILE ? 0.42 : 1;
    const color = surf.sprayColor;
    // Hard snow makes little dust, but an edge still planes plenty of ice crystals off it.
    const dust = Math.max(0.6, surf.sprayScale) * budget * (surf.sink > 0 ? 1 : 0.3);
    const grit = surf.sink > 0 ? Math.max(0.75, surf.sprayScale) * budget : 0;
    const run = clamp((speed - 3) / 18, 0, 1);

    for (const ski of [-SKI_STANCE, SKI_STANCE]) {
      // Fine smoke dragged along behind the tails.
      spray.emit(
        px - fx * 0.8 + rx * ski, y, pz - fz * 0.8 + rz * ski, [vel.x * 0.4, vel.y * 0.4, vel.z * 0.4], [0, 1 + run * 1.4, 0], often(run * dust * 0.9),
        { color, sizeMin: 0.16, sizeMax: 0.42, lifeMin: 0.6, lifeMax: 1.5, alpha: 0.2, jitter: 1.0 },
      );
      // The tips part the snow: a low bow wave that curls outwards and is overrun.
      const wave = run * (0.35 + this.sink * 6);
      const wing = Math.sign(ski) * (0.5 + run * 1.1);
      const tip = 0.35 + Math.random() * 0.5;
      const bx = px + fx * tip + rx * ski * 1.3;
      const bz = pz + fz * tip + rz * ski * 1.3;
      const carry = [vel.x * 0.8, vel.y * 0.8, vel.z * 0.8] as const;
      spray.emit(bx, y, bz, carry, [rx * wing, 1.1 + run * 1.5, rz * wing], often(wave * grit * 26), {
        color, sizeMin: 0.0015, sizeMax: 0.009, lifeMin: 0.25, lifeMax: 0.6, alpha: 0.9, spread: 0.16, jitter: 1.1,
      });
      spray.emit(bx, y, bz, carry, [rx * wing, 0.5 + run * 0.7, rz * wing], often(wave * dust * 0.5), {
        color, sizeMin: 0.1, sizeMax: 0.24, lifeMin: 0.25, lifeMax: 0.6, alpha: 0.13, spread: 0.16, jitter: 0.6,
      });
    }

    // Dry wind-blown powder never settles around the skis: a low cloud hugs the boots and trails behind.
    if (surf.sink > 0) {
      const back = Math.random() * 1.3 - 0.5;
      spray.emit(
        px - fx * back, y, pz - fz * back, [vel.x * 0.72, vel.y * 0.72, vel.z * 0.72], [0, 0.35 + run * 0.5, 0], often(run * budget * 1.1),
        { color, sizeMin: 0.12, sizeMax: 0.34, lifeMin: 0.5, lifeMax: 1.2, alpha: 0.2, spread: 0.32, jitter: 0.7 },
      );
    }

    // Sheets peeled off the edges while carving or skidding.
    const burst = Math.min(1.6, s.carveIntensity * 0.95 + s.skidIntensity * 1.4 + s.brakeAmt * run);
    if (burst < 0.12) return;
    const out = Math.abs(s.edgeAngle) > 0.05 ? Math.sign(s.edgeAngle) : 1;
    const side = 1.6 + speed * 0.2;
    const lift = 1.7 + burst * 1.6 + speed * 0.06;
    // A carve leaves its snow behind; skis thrown sideways plough it along and ahead.
    const slip = clamp(s.skidIntensity + s.brakeAmt, 0, 1);
    for (const ski of [-SKI_STANCE, SKI_STANCE]) {
      for (let n = 0; n < 3; n++) {
        const along = Math.random() * 1.65 - 0.75;
        const x = px + fx * along + rx * (ski + out * 0.08);
        const z = pz + fz * along + rz * (ski + out * 0.08);
        const hold = 0.72 + 0.26 * slip + Math.random() * 0.12;
        const carry = [vel.x * hold, vel.y * hold, vel.z * hold] as const;
        spray.emit(x, y, z, carry, [rx * out * side, lift, rz * out * side], often(burst * grit * 52), {
          color, sizeMin: 0.0015, sizeMax: 0.009, lifeMin: 0.35, lifeMax: 1.0, alpha: 0.95, spread: 0.14, jitter: 1.3,
        });
        spray.emit(x, y, z, carry, [rx * out * side * 0.75, lift * 0.75, rz * out * side * 0.75], often(burst * dust * 2.6), {
          color, sizeMin: 0.14, sizeMax: 0.5, lifeMin: 0.45, lifeMax: 1.25, alpha: 0.42, spread: 0.2, jitter: 0.9,
        });
        if (surf.churn > 0.2 && Math.random() < burst * (this.onPhysx ? 0.55 : 0.3) * frames) {
          chunks.emit(
            x, y + 0.03, z, vel.x * 0.6 + rx * out * side * 0.5, 0.5 + burst * 0.5, vel.z * 0.6 + rz * out * side * 0.5, s.surface === 'crust' ? 0.026 : 0.017,
          );
        }
      }
    }
  }

  land(impact: number): void {
    const s = this.skier;
    const surf = SURFACE_PHYSICS[s.surface];
    const power = clamp(impact / 9, 0.3, 1.4) * Math.max(0.5, surf.sprayScale);
    const carry = [s.vel.x * 0.85, 0, s.vel.z * 0.85] as const;
    const { x, y, z } = s.pos;
    this.spray.emit(x, y, z, carry, [0, 2.4 * power, 0], Math.round((IS_MOBILE ? 22 : 50) * power), {
      color: surf.sprayColor, sizeMin: 0.2, sizeMax: 0.6, lifeMin: 0.5, lifeMax: 1.4, alpha: 0.3, spread: 1.2, jitter: 4.6,
    });
    this.spray.emit(x, y, z, carry, [0, 4.2 * power, 0], Math.round((IS_MOBILE ? 900 : 2400) * power), {
      color: surf.sprayColor, sizeMin: 0.0015, sizeMax: 0.012, lifeMin: 0.4, lifeMax: 1.1, alpha: 0.95, spread: 1.2, jitter: 5.5,
    });
    this.breakLoose(impact, surf.churn > 0.2);
  }

  /** A hit knocks lumps out of the snow, or splinters off the rock. They leave with some of the skier's speed. */
  private breakLoose(impact: number, snow: boolean): void {
    if (!snow && !this.onPhysx) return;
    const { x, y, z } = this.skier.pos;
    const { vel } = this.skier;
    const count = this.onPhysx ? Math.round(clamp(impact * 2.2, 8, 34) * (IS_MOBILE ? 0.5 : 1)) : 14;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const out = 0.8 + Math.random() * 2.2;
      const share = this.onPhysx ? 0.45 + Math.random() * 0.5 : 0.4;
      const down = this.onPhysx ? vel.y * share : 0;
      this.chunks.emit(
        x + Math.cos(a) * 0.35, y + 0.05, z + Math.sin(a) * 0.35, Math.cos(a) * out + vel.x * share, 1.2 + Math.random() * 1.6 + down,
        Math.sin(a) * out + vel.z * share, snow ? 0.022 + Math.random() ** 3 * 0.04 : 0.012 + Math.random() ** 3 * 0.03, snow ? undefined : ROCK_TINT,
      );
    }
  }

  /** Diamond dust hanging in the cold air; dense snowfall in a storm. */
  ambient(x: number, y: number, z: number, yaw: number, storm: number, dt: number): void {
    const budget = IS_MOBILE ? 1 : 2.2;
    const flake = storm > 0.5;
    const look = {
      color: 0xf4f8ff, sizeMin: flake ? 0.008 : 0.002, sizeMax: flake ? 0.026 : 0.006, lifeMin: 0.9, lifeMax: 1.9, alpha: 0.9, spread: 1.5, jitter: 0.6,
    };
    const v = this.skier.vel;
    for (let i = Math.floor((3 + storm * 42) * budget * dt * 60 + Math.random()); i > 0; i--) {
      const d = 1.2 + Math.random() ** 1.5 * 13;
      const a = yaw + (Math.random() - 0.5) * 1.3;
      // Where the skier will be while the flake lives, or a fast run would outpace the snowfall.
      const lead = Math.random() * 1.3;
      this.spray.emit(
        x - Math.sin(a) * d + v.x * lead, y + (Math.random() - 0.3) * (1 + d * 0.45) + v.y * lead, z - Math.cos(a) * d + v.z * lead,
        [0.7 + storm * 5, 0.5 - storm, -0.4 - storm * 2], [0, 0, 0], 1, look,
      );
    }
    // Spawned in the path of travel, low enough to stream past on both sides: the strongest cue for speed.
    // In a fall there is no snow surface rushing by, so the air itself has to carry it.
    const { airTime, speedKmh, grounded } = this.skier;
    const fall = grounded ? 0 : smoothstep(0.15, 0.85, airTime) * clamp((speedKmh - 40) / 110, 0, 1);
    const rush = clamp((speedKmh - 12) / 70, 0, 1) * (6 + Math.max(fall * 26, clamp((speedKmh - 90) / 90, 0, 1) * 12)) * budget;
    const speed = v.length() || 1;
    const fx = v.x / speed;
    const fy = v.y / speed;
    const fz = v.z / speed;
    // Two axes across the flight path.
    const flat = Math.hypot(fx, fz) || 1;
    const rx = -fz / flat;
    const rz = fx / flat;
    const ux = -rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy;
    const streak = fall > 0 ? { ...look, sizeMin: 0.006, sizeMax: 0.02, lifeMin: 0.5, lifeMax: 1.0, spread: 0.6 } : look;
    for (let i = Math.floor(rush * dt * 60 + Math.random()); i > 0; i--) {
      const ahead = 6 + Math.random() * (16 + speed * 0.45 * fall);
      if (fall > 0) {
        // A tube around the flight path, clear in the middle, where the skier is looking.
        const a = Math.random() * Math.PI * 2;
        const r = 0.9 + Math.random() ** 1.6 * 6;
        const side = Math.cos(a) * r;
        const up = Math.sin(a) * r;
        this.spray.emit(
          x + fx * ahead + rx * side + ux * up, y + fy * ahead + uy * up, z + fz * ahead + rz * side + uz * up, [0.6, 0.4, -0.4], [0, 0, 0], 1, streak,
        );
      } else {
        const side = (Math.random() - 0.5) * 9;
        this.spray.emit(
          x + fx * ahead + rx * side, y + fy * ahead + Math.random() * 2.6 - 1.5, z + fz * ahead + rz * side, [0.6, 0.6, -0.4], [0, 0, 0], 1, look,
        );
      }
    }
    if (fall <= 0) return;
    // Shreds of blown snow hanging off the face, torn past by the fall.
    for (let i = Math.floor(fall * 0.42 * dt * 60 + Math.random()); i > 0; i--) {
      const a = Math.random() * Math.PI * 2;
      const r = 2.6 + Math.random() * 5;
      const ahead = 14 + speed * (0.25 + Math.random() * 0.5);
      this.spray.emit(
        x + fx * ahead + (rx * Math.cos(a) + ux * Math.sin(a)) * r, y + fy * ahead + uy * Math.sin(a) * r, z + fz * ahead + (rz * Math.cos(a) + uz * Math.sin(a)) * r,
        [0.8, 0.6, -0.5], [0, 0, 0], 1, { color: 0xf4f8ff, sizeMin: 0.9, sizeMax: 2.4, lifeMin: 0.9, lifeMax: 1.5, alpha: 0.2, spread: 1, jitter: 0.8 },
      );
    }
    // Loose snow streams off the skis for the first seconds.
    const shed = fall * Math.exp(-airTime * 0.45);
    for (const ski of [-SKI_STANCE, SKI_STANCE]) {
      this.spray.emit(
        this.skier.pos.x + rx * ski, this.skier.pos.y + 0.05, this.skier.pos.z + rz * ski, [v.x * 0.93, v.y * 0.93, v.z * 0.93], [0, 0.6, 0],
        Math.floor(shed * 9 * budget * dt * 60 + Math.random()), { ...look, sizeMin: 0.002, sizeMax: 0.009, lifeMin: 0.3, lifeMax: 0.7, spread: 0.9, jitter: 1.2 },
      );
    }
  }
}
