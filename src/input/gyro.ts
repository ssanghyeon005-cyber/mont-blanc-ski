import type { Tilt } from './tilt';

export type GyroResult = 'on' | 'denied' | 'unavailable' | 'tap-again';

type MotionPermission = 'granted' | 'denied' | 'prompt' | 'unavailable';
interface HostPermissions {
  request(names: string[]): Promise<unknown>;
  state(name: string): MotionPermission | Promise<MotionPermission>;
}
declare global {
  interface Window {
    /** Present when the game is served as a claude.ai page, where the host decides about motion first. */
    claude?: { use?(name: string): Promise<unknown> };
  }
}

/** Set while the host page asks for motion: allowing it reloads the game, which should then say what to do next. */
const PENDING = 'ski.gyroPending';
/** iOS answers within a frame or two; a second of silence means that no sensor is coming. */
const SILENCE_MS = 1200;

const remember = (on: boolean): void => {
  try {
    if (on) sessionStorage.setItem(PENDING, '1');
    else sessionStorage.removeItem(PENDING);
  } catch {
    // Storage may be blocked; only the hint after the reload is lost.
  }
};

export class Gyro {
  /** The last answer from the host page, kept because iOS only accepts a request made directly inside a tap. */
  private hostState: MotionPermission | null = null;
  private host: HostPermissions | null = null;
  private listening = false;
  private heard = false;
  private waiting: (() => void) | null = null;

  constructor(private readonly tilt: Tilt) {}

  /** True after the reload that follows allowing motion on the host page. */
  get resumed(): boolean {
    try {
      return sessionStorage.getItem(PENDING) === '1';
    } catch {
      return false;
    }
  }

  /** Ask the host page, in the background, whether motion can work here. */
  async probe(onState: (available: boolean) => void): Promise<void> {
    if (typeof DeviceOrientationEvent === 'undefined') return onState(false);
    try {
      this.host = ((await window.claude?.use?.('permissions')) as HostPermissions | null | undefined) ?? null;
      if (this.host) this.hostState = await this.host.state('motion');
    } catch {
      this.host = null;
    }
    onState(this.hostState !== 'unavailable');
  }

  /** Call straight from a tap. */
  async enable(): Promise<GyroResult> {
    if (typeof DeviceOrientationEvent === 'undefined' || this.hostState === 'unavailable') return 'unavailable';
    if (this.host && this.hostState !== 'granted') {
      remember(true);
      try {
        await this.host.request(['motion']); // allowing reloads the page
        this.hostState = await this.host.state('motion');
      } catch {
        this.hostState = 'denied';
      }
      if (this.hostState === 'granted') return 'tap-again';
      remember(false);
      return this.hostState === 'unavailable' ? 'unavailable' : 'denied';
    }
    remember(false);
    const ask = (globalThis.DeviceMotionEvent as unknown as { requestPermission?(): Promise<string> } | undefined)?.requestPermission;
    if (ask) {
      try {
        if ((await ask.call(DeviceMotionEvent)) !== 'granted') return 'denied';
      } catch {
        return 'unavailable';
      }
    }
    this.listen();
    if (!this.heard) {
      await new Promise<void>((done) => {
        this.waiting = done;
        setTimeout(done, SILENCE_MS);
      });
    }
    if (!this.heard) {
      this.disable();
      return 'unavailable';
    }
    this.tilt.enabled = true;
    this.tilt.recenter();
    return 'on';
  }

  disable(): void {
    window.removeEventListener('deviceorientation', this.onOrientation);
    this.listening = this.heard = false;
    this.tilt.enabled = false;
    this.tilt.release();
  }

  private listen(): void {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('deviceorientation', this.onOrientation);
  }

  private readonly onOrientation = (e: DeviceOrientationEvent): void => {
    if (e.beta === null || e.gamma === null) return; // desktop browsers send one empty event
    this.heard = true;
    this.waiting?.();
    this.tilt.read(e.beta, e.gamma, screenAngle());
  };
}

function screenAngle(): number {
  const legacy = (window as unknown as { orientation?: number }).orientation;
  return (((screen.orientation?.angle ?? legacy ?? 0) % 360) + 360) % 360;
}
