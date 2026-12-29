import { clamp } from '../core/math';
import { Tilt } from './tilt';

/** Raw input state, written by the event bindings and read by the physics each step. */
export class InputState {
  readonly keys = new Set<string>();
  touchSteer = 0;
  touchTuck = 0;
  touchFloat = 0;
  touchBrake = 0;
  touchPoleHeld = false;
  touchPolePulse = false;
  touchPopHeld = false;
  poleLeftPulse = false;
  poleRightPulse = false;
  popReleased = false;
  pointerLocked = false;
  lookDeltaX = 0;
  lookDeltaY = 0;
  /** A finger rests on the looking half of the screen. */
  lookHeld = false;
  centerHeadRequested = false;
  readonly tilt = new Tilt();
  private gpSteer = 0;
  private gpTuck = 0;
  private gpBrake = 0;
  private gpFloat = 0;

  private held(...codes: string[]): number {
    return codes.some((c) => this.keys.has(c)) ? 1 : 0;
  }
  /** -1 = right, +1 = left. */
  get steer(): number {
    return clamp(this.held('KeyA', 'ArrowLeft') - this.held('KeyD', 'ArrowRight') + this.touchSteer + this.gpSteer + this.tilt.steer, -1, 1);
  }
  get forwardHeld(): boolean {
    return this.held('KeyW', 'KeyF', 'ArrowUp') === 1;
  }
  get tuck(): number {
    return Math.max(this.forwardHeld ? 1 : 0, this.touchTuck, this.gpTuck, this.tilt.tuck, this.touchPoleHeld ? 0.65 : 0);
  }
  get float(): number {
    return Math.max(this.held('KeyS', 'ArrowDown'), this.touchFloat, this.gpFloat, this.tilt.float);
  }
  get brake(): number {
    return Math.max(this.held('ShiftLeft', 'ShiftRight'), this.touchBrake, this.gpBrake, this.tilt.brake);
  }
  get popHeld(): boolean {
    return this.keys.has('Space') || this.touchPopHeld;
  }
  get wantsPole(): boolean {
    return (
      this.forwardHeld ||
      this.touchPoleHeld ||
      this.touchPolePulse ||
      this.poleLeftPulse ||
      this.poleRightPulse ||
      this.touchTuck > 0.35 ||
      this.tilt.tuck > 0.35
    );
  }

  clearPolePulses(): void {
    this.touchPolePulse = false;
    this.poleLeftPulse = false;
    this.poleRightPulse = false;
  }
  releaseTouchStick(): void {
    this.touchSteer = this.touchTuck = this.touchFloat = this.touchBrake = 0;
  }
  releaseAll(): void {
    this.keys.clear();
    this.lookHeld = false;
    this.releaseTouchStick();
    this.touchPoleHeld = false;
    this.touchPopHeld = false;
    this.tilt.release();
  }

  pollGamepad(dt: number): void {
    this.gpSteer = this.gpTuck = this.gpBrake = this.gpFloat = 0;
    let gp: Gamepad | null | undefined;
    try {
      gp = navigator.getGamepads?.()[0];
    } catch {
      return; // blocked by permissions policy inside some iframes
    }
    if (!gp) return;
    const axis = (i: number, dead: number): number => {
      const v = gp.axes[i] ?? 0;
      return Math.abs(v) > dead ? v : 0;
    };
    const ly = axis(1, 0.14);
    this.gpSteer = -axis(0, 0.12);
    if (ly < -0.15) this.gpTuck = Math.min(1, -ly);
    if (ly > 0.15) this.gpFloat = Math.min(1, ly);
    const trigger = gp.buttons[6]?.value ?? 0;
    if (trigger > 0.1) this.gpBrake = trigger;
    this.lookDeltaX += axis(2, 0.14) * 520 * dt;
    this.lookDeltaY += axis(3, 0.14) * 360 * dt;
  }
}
