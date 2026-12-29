import { IS_MOBILE } from '../core/env';

/** How a phone steers: the on-screen stick, or by leaning the phone. */
export type ControlMode = 'stick' | 'gyro';
const CONTROL_KEY = 'ski.control';

export function savedControl(): ControlMode {
  try {
    return localStorage.getItem(CONTROL_KEY) === 'gyro' ? 'gyro' : 'stick';
  } catch {
    return 'stick';
  }
}

export function saveControl(mode: ControlMode): void {
  try {
    localStorage.setItem(CONTROL_KEY, mode);
  } catch {
    // Storage may be blocked; the choice then lasts for this visit only.
  }
}

export const defaultSettings = () => ({
  lookSens: 1,
  tiltSens: 1,
  invertY: false,
  smoothCarve: false,
  motionBlur: !IS_MOBILE,
  /** PhysX moves the skier and the snow; off, or while it is not there, a simpler built-in engine does. */
  physx: true,
  volume: 1,
});

export type Settings = ReturnType<typeof defaultSettings> & { muted: boolean; avalanches: boolean };

export const createSettings = (): Settings => ({ ...defaultSettings(), muted: false, avalanches: true });
