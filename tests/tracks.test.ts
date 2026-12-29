import { describe, expect, it, vi } from 'vitest';
import { wrapAngle } from '../src/core/math';
import { createSkierState } from '../src/skier/state';
import type { SnowChunks, SnowSpray } from '../src/snow/particles';
import { SnowFx } from '../src/snow/snowFx';
import type { Stamp, TrackField } from '../src/snow/trackField';

vi.mock('../src/core/env', () => ({ IS_MOBILE: false }));

function snow() {
  const stamps: Stamp[] = [];
  const skier = createSkierState();
  const tracks = { add: (s: Stamp) => stamps.push(s), setLive: () => {}, clear: () => {} } as unknown as TrackField;
  const fx = new SnowFx(skier, tracks, { emit: () => {} } as unknown as SnowSpray, { emit: () => {} } as unknown as SnowChunks);
  let now = 0;
  const run = (seconds: number, each: (dt: number) => void, fps = 60): void => {
    for (let i = 0; i < seconds * fps; i++) {
      each(1 / fps);
      skier.pos.addScaledVector(skier.vel, 1 / fps);
      fx.update(1 / fps, (now += 1 / fps));
    }
  };
  /** Stamps of one ski, in order. */
  const of = (ski: 0 | 1): Stamp[] => stamps.filter((_, i) => i % 2 === ski);
  return { skier, stamps, fx, run, of };
}
const yawOf = (s: Stamp): number => Math.atan2(-s.fx, -s.fz);
const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;

describe('tracks in the snow', () => {
  it.each([60, 12])('turning on the spot sweeps the snow without gaps, at %i frames per second', (fps) => {
    const { skier, stamps, run } = snow();
    run(2, (dt) => void (skier.skiYaw += 1.6 * dt), fps);
    expect(stamps.length).toBeGreaterThan(30);
    for (const s of stamps) expect(Math.abs(s.turn)).toBeLessThan(0.14); // a ski tip moves less than its own width
    // Each one starts where another one ended, but for the very first of either ski.
    const ends = stamps.map(yawOf);
    const loose = stamps.filter((s) => !ends.some((y) => Math.abs(wrapAngle(y - (yawOf(s) - s.turn))) < 1e-6));
    expect(loose.length).toBeLessThanOrEqual(2);
  });

  it('the longer the skis scrape about on one spot, the deeper the hollow and the higher the snow around it', () => {
    const { skier, stamps, run } = snow();
    run(3, (dt) => void (skier.skiYaw += 1.6 * dt));
    const early = stamps.slice(2, 12);
    const late = stamps.slice(-10);
    expect(mean(late.map((s) => s.depth))).toBeGreaterThan(mean(early.map((s) => s.depth)) * 1.2);
    expect(mean(late.map((s) => s.plough))).toBeGreaterThan(0.05);
    expect(Math.max(...stamps.map((s) => s.depth))).toBeLessThan(0.2);
  });

  it('a straight run leaves two even grooves and shoves nothing aside', () => {
    const { skier, stamps, run } = snow();
    skier.vel.set(0, 0, -10);
    run(2, () => {});
    for (const s of stamps.slice(4)) {
      expect(s.turn).toBeCloseTo(0, 5);
      expect(s.plough).toBeLessThan(0.01);
      expect(s.depth).toBeGreaterThan(0.05);
    }
  });

  it('the ski that carries more digs deeper, and one that carries nothing leaves no track', () => {
    const { skier, stamps, run, of } = snow();
    skier.vel.set(0, 0, -12);
    skier.skiLoad = [0.5, 2];
    run(2, () => {});
    expect(of(1).at(-1)!.depth).toBeGreaterThan(of(0).at(-1)!.depth * 1.5);
    const before = stamps.length;
    skier.skiLoad = [0, 0];
    run(1, () => {});
    const after = stamps.length;
    run(1, () => {});
    expect(after - before).toBeLessThan(12);
    expect(stamps.length).toBe(after);
  });
});
