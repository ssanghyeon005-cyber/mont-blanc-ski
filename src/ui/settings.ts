import { IS_MOBILE } from '../core/env';

export const defaultSettings = () => ({
  lookSens: 1,
  tiltSens: 1,
  invertY: false,
  smoothCarve: false,
  motionBlur: !IS_MOBILE,
  volume: 1,
});

export type Settings = ReturnType<typeof defaultSettings> & { muted: boolean; avalanches: boolean };

export const createSettings = (): Settings => ({ ...defaultSettings(), muted: false, avalanches: true });
