import { beforeAll, describe, expect, it } from 'vitest';
import { createAudioTelemetry } from '../src/audio/telemetry';
import { InputState } from '../src/input/input';
import { SkiPhysics } from '../src/skier/physics';
import { createSkierState } from '../src/skier/state';
import type { TerrainField } from '../src/terrain/terrainField';
import type { Settings } from '../src/ui/settings';
import { smallField } from './helpers';

const settings: Settings = {
  lookSens: 1, tiltSens: 1, invertY: false, smoothCarve: false, motionBlur: false, physx: true, volume: 1, muted: false, avalanches: true,
};

let field: TerrainField;
beforeAll(() => {
  field = smallField();
}, 30000);

function setup() {
  const skier = createSkierState();
  const input = new InputState();
  const landings: number[] = [];
  const physics = new SkiPhysics(skier, input, field, settings, createAudioTelemetry(), {
    onLand: (air) => landings.push(air),
    onBoundary: () => {},
  });
  const start = field.findDropPoint(0, 0);
  const t = field.sample(start.x, start.z);
  skier.pos.set(start.x, t.y, start.z);
  skier.skiYaw = Math.atan2(t.gx, t.gz);
  skier.started = true;
  const run = (seconds: number, each?: () => void): void => {
    for (let i = 0; i < seconds * 120; i++) {
      physics.step(1 / 120);
      each?.();
    }
  };
  return { skier, input, run, landings };
}

describe('ski physics', () => {
  it('drops the player somewhere skiable', () => {
    const p = field.findDropPoint(0, 0);
    expect(field.masks(p.x, p.z).rock).toBeLessThan(0.3);
    expect(field.macroSlopeDeg(p.x, p.z)).toBeLessThan(38);
  });

  it('picks up speed down the fall line and stops on the edges', () => {
    const { skier, input, run } = setup();
    const top = skier.pos.y;
    input.keys.add('KeyW');
    run(6);
    expect(skier.speedKmh).toBeGreaterThan(15);
    expect(skier.pos.y).toBeLessThan(top);
    input.keys.clear();
    input.keys.add('ShiftLeft');
    run(8);
    expect(skier.speedKmh).toBeLessThan(5);
  });

  it('stays finite and never sinks below the snow during a long, erratic run', () => {
    const { skier, input, run } = setup();
    const keys = ['KeyW', 'KeyA', 'KeyD', 'KeyS', 'ShiftLeft', 'Space'];
    let lowest = Infinity;
    for (let k = 0; k < 40; k++) {
      input.releaseAll();
      input.keys.add(keys[(k * 7) % 6]);
      if (k % 3) input.keys.add('KeyW');
      if (k % 5 === 0) input.popReleased = true;
      run(1.5, () => (lowest = Math.min(lowest, skier.pos.y - field.sample(skier.pos.x, skier.pos.z).y)));
    }
    expect(Number.isFinite(skier.pos.lengthSq() + skier.vel.lengthSq() + skier.skiYaw)).toBe(true);
    expect(lowest).toBeGreaterThan(-0.02);
    expect(skier.speedKmh).toBeLessThan(260);
  });

  it('pops into the air and lands again', () => {
    const { skier, input, run, landings } = setup();
    run(1);
    input.keys.add('Space');
    run(0.6);
    input.keys.delete('Space');
    input.popReleased = true;
    run(0.1);
    expect(skier.grounded).toBe(false);
    run(4);
    expect(skier.grounded).toBe(true);
    expect(Math.max(...landings)).toBeGreaterThan(0.5);
  });
});
