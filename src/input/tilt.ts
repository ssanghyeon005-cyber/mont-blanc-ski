import { clamp } from '../core/math';

const RAD = Math.PI / 180;
/** Seconds the pose is averaged for after a recentre, so one shaky sample cannot become "straight ahead". */
const SETTLE = 0.3;
/** Time constant of the smoothing: hides hand tremor without a noticeable delay. */
const SMOOTH = 0.07;

/** Degrees past `dead`, scaled so that `full` gives 1. */
const ramp = (deg: number, dead: number, full: number): number => clamp((deg - dead) / (full - dead), 0, 1);

/**
 * Turns the way the phone is held into steering, tuck and brake.
 *
 * Works from the direction of "up" in screen space, not from beta/gamma directly: those jump when the phone is
 * near upright, and swap meaning between portrait and landscape.
 */
export class Tilt {
  enabled = false;
  sensitivity = 1;
  /** -1 = right, +1 = left, like every other steering source. */
  steer = 0;
  tuck = 0;
  float = 0;
  brake = 0;

  private upX = 0;
  private upY = 1;
  private upZ = 0;
  private fresh = false;
  private screenAngle = 0;
  private zeroLean = 0;
  private zeroPitch = 0;
  private settling = 0;
  private samples = 0;
  /** -1 when the browser reports landscape the wrong way round, 0 until the first reading after a recentre. */
  private flip = 0;

  /** Make the current pose the neutral one. */
  recenter(): void {
    this.release();
    this.settling = SETTLE;
    this.samples = 0;
    this.zeroLean = this.zeroPitch = 0;
    this.fresh = false;
    this.flip = 0;
  }

  release(): void {
    this.steer = this.tuck = this.float = this.brake = 0;
  }

  /** Feed one `deviceorientation` reading, with the screen's rotation, all in degrees. */
  read(beta: number, gamma: number, screenAngle: number): void {
    const b = beta * RAD;
    const g = gamma * RAD;
    const dx = -Math.cos(b) * Math.sin(g);
    const dy = Math.sin(b);
    const s = Math.sin(screenAngle * RAD);
    const c = Math.cos(screenAngle * RAD);
    this.upZ = Math.cos(b) * Math.cos(g);
    // Turning the phone between portrait and landscape changes what "level" means.
    if (screenAngle !== this.screenAngle) {
      this.screenAngle = screenAngle;
      this.recenter();
    }
    const upX = dx * c - dy * s;
    const upY = dx * s + dy * c;
    // Browsers disagree on which landscape is 90 and which is 270, but the screen always turns to face gravity.
    if (this.flip === 0) this.flip = Math.abs(s) > 0.5 && upY < -0.2 ? -1 : 1;
    this.upX = upX * this.flip;
    this.upY = upY * this.flip;
    this.fresh = true;
  }

  update(dt: number): void {
    if (!this.enabled || !this.fresh) return;
    const lean = Math.asin(clamp(-this.upX, -1, 1)) / RAD; // + = right edge down
    const pitch = Math.atan2(this.upZ, this.upY) / RAD; // 0 = upright, 90 = flat, + = top edge pushed away
    if (this.settling > 0) {
      this.settling -= dt;
      this.samples++;
      this.zeroLean += (lean - this.zeroLean) / this.samples;
      this.zeroPitch += wrap(pitch - this.zeroPitch) / this.samples;
      return;
    }
    const right = (lean - this.zeroLean) * this.sensitivity;
    const ahead = wrap(pitch - this.zeroPitch) * this.sensitivity;
    const edge = ramp(Math.abs(right), 2.5, 28);
    const k = 1 - Math.exp(-dt / SMOOTH);
    // Slightly progressive, for fine corrections near straight ahead.
    this.steer += (-Math.sign(right) * edge ** 1.25 - this.steer) * k;
    this.tuck += (ramp(ahead, 7, 20) - this.tuck) * k;
    this.float += (ramp(-ahead, 9, 18) - this.float) * k;
    this.brake += (ramp(-ahead, 14, 28) - this.brake) * k;
  }
}

const wrap = (deg: number): number => ((((deg + 180) % 360) + 360) % 360) - 180;
