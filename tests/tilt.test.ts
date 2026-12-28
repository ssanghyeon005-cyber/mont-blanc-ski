import { describe, expect, it } from 'vitest';
import { InputState } from '../src/input/input';
import { Tilt } from '../src/input/tilt';

/** beta/gamma for a phone whose screen is `pitch` degrees back from upright and then leaned right by `lean`. */
function pose(pitch: number, lean: number, angle: number): [number, number, number] {
  const r = Math.PI / 180;
  const ux = -Math.sin(lean * r);
  const uy = Math.cos(lean * r) * Math.cos(pitch * r);
  const uz = Math.cos(lean * r) * Math.sin(pitch * r);
  // Screen axes back to device axes.
  const dx = ux * Math.cos(angle * r) + uy * Math.sin(angle * r);
  const dy = -ux * Math.sin(angle * r) + uy * Math.cos(angle * r);
  let beta = Math.asin(dy) / r;
  let gamma = Math.atan2(-dx, uz) / r;
  if (Math.abs(gamma) > 90) {
    // The spec keeps gamma within ±90, so the rest of the turn goes to beta.
    beta = 180 - beta;
    gamma -= Math.sign(gamma) * 180;
  }
  return [beta, gamma, angle];
}

function hold(tilt: Tilt, p: [number, number, number], seconds = 1): void {
  for (let i = 0; i < seconds * 60; i++) {
    tilt.read(...p);
    tilt.update(1 / 60);
  }
}

function centred(pitch: number, angle: number): Tilt {
  const tilt = new Tilt();
  tilt.enabled = true;
  hold(tilt, pose(pitch, 0, angle));
  tilt.recenter();
  hold(tilt, pose(pitch, 0, angle));
  return tilt;
}

for (const [name, angle] of [['portrait', 0], ['landscape left', 90], ['landscape right', 270]] as const) {
  // Lying back on a sofa, normal, and almost upright (where gamma flips by 180 degrees).
  for (const pitch of [75, 40, 4]) {
    describe(`tilt in ${name}, held at ${pitch}°`, () => {
      it('goes straight at the neutral pose', () => {
        const t = centred(pitch, angle);
        expect([t.steer, t.tuck, t.float, t.brake].map(Math.abs)).toEqual([0, 0, 0, 0]);
      });
      it('leaning right steers right and left steers left', () => {
        const t = centred(pitch, angle);
        hold(t, pose(pitch, 30, angle));
        expect(t.steer).toBeLessThan(-0.95);
        hold(t, pose(pitch, -30, angle));
        expect(t.steer).toBeGreaterThan(0.95);
        expect(t.brake).toBeLessThan(0.05);
      });
      it('pushing the top away tucks, pulling it back brakes', () => {
        const t = centred(pitch, angle);
        hold(t, pose(pitch + 22, 0, angle));
        expect(t.tuck).toBeGreaterThan(0.95);
        expect(t.brake).toBe(0);
        hold(t, pose(pitch - 30, 0, angle));
        expect(t.brake).toBeGreaterThan(0.95);
        expect(t.tuck).toBeLessThan(0.05);
      });
    });
  }
}

describe('tilt handling', () => {
  it('ignores hand tremor', () => {
    const t = centred(40, 0);
    hold(t, pose(43, 2, 0));
    expect([t.steer, t.tuck, t.brake].map(Math.abs)).toEqual([0, 0, 0]);
  });
  it('recentres when the phone is turned to landscape', () => {
    const t = centred(40, 0);
    hold(t, pose(55, 6, 90));
    expect(Math.abs(t.steer)).toBeLessThan(0.02);
    expect(t.tuck).toBeLessThan(0.02);
  });
  it('survives a browser that reports the two landscapes swapped', () => {
    const swapped = (pitch: number, lean: number): [number, number, number] => {
      const [b, g] = pose(pitch, lean, 90);
      return [b, g, 270];
    };
    const t = new Tilt();
    t.enabled = true;
    hold(t, swapped(40, 0));
    t.recenter();
    hold(t, swapped(40, 0));
    hold(t, swapped(62, 30));
    expect(t.steer).toBeLessThan(-0.9);
    expect(t.tuck).toBeGreaterThan(0.9);
  });
  it('drives the same controls as touch and keyboard', () => {
    const input = new InputState();
    input.tilt.enabled = true;
    hold(input.tilt, pose(40, 0, 0));
    hold(input.tilt, pose(65, 30, 0));
    expect(input.steer).toBeLessThan(-0.9);
    expect(input.tuck).toBeGreaterThan(0.9);
    expect(input.wantsPole).toBe(true);
    input.releaseAll();
    expect(input.steer).toBeCloseTo(0);
  });
});
