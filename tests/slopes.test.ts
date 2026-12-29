import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAudioTelemetry } from '../src/audio/telemetry';
import { InputState } from '../src/input/input';
import { SkiPhysics } from '../src/skier/physics';
import { createSkierState } from '../src/skier/state';
import type { TerrainField, TerrainSample } from '../src/terrain/terrainField';
import { DEG2RAD, RAD2DEG, wrapAngle } from '../src/core/math';
import type { Settings } from '../src/ui/settings';
import type { PhysxWorld } from '../src/physx/world';
import { physxInNode } from './physxInNode';

const settings: Settings = {
  lookSens: 1, tiltSens: 1, invertY: false, smoothCarve: false, motionBlur: false, physx: true, volume: 1, muted: false, avalanches: true,
};
const BOUND = 2000;

/** Every hill here is skied twice: with PhysX, and with the engine that stands in for it. */
let physx: PhysxWorld | null = null;

/** A hill given by a height function of z only; the skier starts at the origin facing -z. */
function hill(height: (z: number) => number) {
  const sample = (_x: number, z: number): TerrainSample => {
    const gz = (height(z + 0.05) - height(z - 0.05)) / 0.1;
    const ny = 1 / Math.hypot(1, gz);
    return { y: height(z), nx: 0, ny, nz: -gz * ny, gx: 0, gz, slopeDeg: Math.acos(ny) * RAD2DEG, surface: 'powder' };
  };
  const at = (_x: number, z: number): number => height(z);
  const field = { sample, macroHeight: at, height: at, playHalfBound: BOUND } as unknown as TerrainField;
  const skier = createSkierState();
  const input = new InputState();
  const events = { landings: 0, boundary: 0 };
  const physics = new SkiPhysics(skier, input, field, settings, createAudioTelemetry(), {
    onLand: () => events.landings++,
    onBoundary: () => events.boundary++,
  });
  skier.started = true;
  skier.pos.set(0, height(0), 0);
  const run = (seconds: number, each?: () => void): void => {
    physx?.useField(field);
    physics.useWorld(physx);
    for (let i = 0; i < seconds * 80; i++) {
      physics.step(1 / 80);
      each?.();
    }
  };
  return { skier, input, run, events };
}
/** Facing -z, so a positive angle climbs. */
const ramp = (deg: number) => (z: number): number => -z * Math.tan(deg * DEG2RAD);
const push = (h: ReturnType<typeof hill>, speed: number, deg: number): void => {
  h.skier.vel.set(0, Math.sin(deg * DEG2RAD), -Math.cos(deg * DEG2RAD)).multiplyScalar(speed);
};

describe.each(['PhysX', 'built-in engine'])('%s', (engine) => {
  beforeAll(async () => {
    physx = engine === 'PhysX' ? await physxInNode({} as TerrainField) : null;
  });

  describe('uphill and downhill', () => {
    let flat: number;
    beforeEach(() => {
      const h = hill(ramp(0));
      h.input.keys.add('KeyW');
      h.run(12);
      flat = h.skier.speedKmh;
    });

    it('poling on the flat is far slower than skiing downhill', () => {
      const down = hill(ramp(-25));
      down.input.keys.add('KeyW');
      down.run(12);
      expect(flat).toBeGreaterThan(12);
      expect(flat).toBeLessThan(32);
      expect(down.skier.speedKmh).toBeGreaterThan(flat * 2);
    });

    it('climbs slowly, and slower the steeper it gets', () => {
      const speeds = [5, 12, 20].map((deg) => {
        const h = hill(ramp(deg));
        h.input.keys.add('KeyW');
        h.run(10);
        return h.skier.vFwd * 3.6;
      });
      expect(speeds[0]).toBeLessThan(flat);
      expect(speeds[1]).toBeLessThan(speeds[0]);
      expect(speeds[2]).toBeLessThan(speeds[1]);
      expect(speeds[2]).toBeGreaterThan(2);
    });

    it('coasting uphill stops, then slides back and swings round to face downhill', () => {
      for (const deg of [6, 15, 25]) {
        const h = hill(ramp(deg));
        push(h, 12, deg);
        let top = 0;
        let backwards = 0;
        h.run(14, () => {
          top = Math.max(top, h.skier.pos.y);
          backwards = Math.min(backwards, h.skier.vFwd);
        });
        // Never higher than the speed can carry it.
        expect(top).toBeLessThan((12 * 12) / (2 * 9.81));
        expect(h.skier.pos.y).toBeLessThan(top - (deg > 10 ? 0.5 : 0.02));
        expect(backwards).toBeGreaterThan(-8);
        // The slope falls towards +z, so facing downhill is a yaw of half a turn.
        if (deg > 10) expect(Math.cos(h.skier.skiYaw)).toBeLessThan(-0.5);
      }
    });

    it('cannot hang on a slope too steep to climb', () => {
      for (const deg of [29, 31, 35]) {
        const h = hill(ramp(deg));
        h.input.keys.add('KeyW');
        h.run(12);
        expect(h.skier.pos.y).toBeLessThan(-10);
      }
    });

    it('reaches a higher speed on a steeper slope', () => {
      const v = [10, 20, 30].map((deg) => {
        const h = hill(ramp(-deg));
        h.run(15);
        return h.skier.speedKmh;
      });
      expect(v[1]).toBeGreaterThan(v[0] * 1.3);
      expect(v[2]).toBeGreaterThan(v[1] * 1.1);
    });

    it('levels off near 200 km/h, however long and steep the way down', () => {
      for (const deg of [30, 45, 62]) {
        const h = hill(ramp(-deg));
        h.input.keys.add('KeyW');
        let top = 0;
        h.run(40, () => { top = Math.max(top, h.skier.speedKmh); });
        expect(top).toBeGreaterThan(90);
        expect(top).toBeLessThan(212);
        // It settles there, it is not braked back down from a peak.
        expect(h.skier.speedKmh).toBeGreaterThan(top * 0.93);
      }
    });

    it('small bumps do not act as a hidden brake', () => {
      const smooth = hill(ramp(-15));
      const bumpy = hill((z) => ramp(-15)(z) + Math.sin(z * 1.2) * 0.04);
      smooth.run(10);
      bumpy.run(10);
      expect(bumpy.skier.speedKmh).toBeGreaterThan(smooth.skier.speedKmh * 0.93);
    });

    it('leaves the snow over a sharp crest and lands on the far side', () => {
      const h = hill((z) => (z > -20 ? 0 : (z + 20) * Math.tan(35 * DEG2RAD)));
      push(h, 16, 0);
      let air = 0;
      h.run(4, () => (air = Math.max(air, h.skier.airTime)));
      expect(air).toBeGreaterThan(0.3);
      expect(h.skier.grounded).toBe(true);
      expect(h.events.landings).toBeGreaterThan(0);
    });

    it('a fall onto a steep slope carries its speed on down the hill', () => {
      const h = hill(ramp(-38));
      h.skier.pos.y += 60;
      h.skier.grounded = false;
      h.skier.vel.set(0, 0, -12);
      let landed = 0;
      let before = 0;
      let after = 0;
      let later = 0;
      h.run(8, () => {
        if (!landed && h.skier.grounded) after = h.skier.speedKmh;
        if (h.skier.grounded) landed++;
        else if (!landed) before = h.skier.speedKmh;
        if (landed === 80) later = h.skier.speedKmh;
      });
      expect(before).toBeGreaterThan(90);
      expect(after).toBeGreaterThan(before * 0.9);
      expect(later).toBeGreaterThan(before * 0.85);
    });

    it('a crooked landing swings straight and keeps going, unless the player brakes', () => {
      const ride = (key: string): { speed: number; kept: number; aligned: number } => {
        const h = hill(ramp(-35));
        h.skier.pos.y += 40;
        h.skier.grounded = false;
        h.skier.skiYaw = 1.2;
        h.skier.vel.set(0, 0, -14);
        let before = 0;
        for (let i = 0; i < 800 && !h.skier.grounded; i++) {
          before = h.skier.vel.length();
          h.run(1 / 80);
        }
        if (key) h.input.keys.add(key);
        h.run(2);
        return { speed: h.skier.vel.length(), kept: h.skier.vel.length() / before, aligned: h.skier.vFwd / h.skier.vel.length() };
      };
      const free = ride('');
      expect(free.kept).toBeGreaterThan(0.75);
      expect(free.aligned).toBeGreaterThan(0.95);
      expect(ride('ShiftLeft').speed).toBeLessThan(free.speed * 0.5);
    });

    it('flying into a rising slope is a landing, not a free lift', () => {
      const h = hill((z) => (z > -8 ? 0 : -(z + 8) * Math.tan(30 * DEG2RAD)));
      h.skier.grounded = false;
      h.skier.vel.set(0, 3, -16);
      h.run(1.2);
      expect(h.skier.grounded).toBe(true);
      expect(h.skier.vel.length()).toBeLessThan(16);
    });
  });

  describe('in the air', () => {
    const launch = (h: ReturnType<typeof hill>): void => {
      h.skier.pos.y += 60;
      h.skier.grounded = false;
      h.skier.vel.set(0, 0, -20);
    };

    it('steering only nudges: far less turn than on the snow, and a slight drift to that side', () => {
      const h = hill(ramp(-30));
      launch(h);
      h.input.keys.add('KeyA');
      h.run(0.8);
      expect(h.skier.grounded).toBe(false);
      expect(h.skier.skiYaw).toBeGreaterThan(0.2);
      expect(h.skier.skiYaw).toBeLessThan(0.6);
      expect(h.skier.vel.x).toBeLessThan(-1);
      expect(h.skier.vel.x).toBeGreaterThan(-6);
    });

    it('a fall gains speed much faster than riding does, and hitting the ground shakes the picture', () => {
      const cliff = hill((z) => (z > -8 ? 0 : z > -9 ? (z + 8) * 90 : -90));
      push(cliff, 12, 0);
      let down = 0;
      let landed = false;
      let quake = 0;
      let longest = 0;
      cliff.run(6, () => {
        down = Math.max(down, -cliff.skier.vel.y);
        landed ||= cliff.skier.pos.y < -80 && cliff.skier.grounded;
        quake = Math.max(quake, cliff.skier.quake);
        longest = Math.max(longest, cliff.skier.airTime);
      });
      expect(landed).toBe(true);
      expect(down).toBeGreaterThan(35); // 126 km/h by the foot of a 90 m cliff
      expect(longest).toBeGreaterThan(2.5); // but there is time to feel it
      expect(quake).toBeGreaterThan(0.9);
      expect(cliff.skier.quake).toBeLessThan(0.05); // and it is over soon

      const ride = hill(ramp(-20));
      ride.run(3);
      expect(ride.skier.vel.length()).toBeLessThan(9.81 * Math.sin(20 * DEG2RAD) * 3 * 0.85);
    });

    it('landing crooked, the skis come round smoothly instead of snapping into the way of travel', () => {
      const h = hill((z) => (z > -1 ? 0 : z > -5 ? (z + 1) * 7 : -28 + (z + 5) * 0.7));
      push(h, 14, 0);
      h.skier.skiYaw = 1.3;
      let last = h.skier.skiYaw;
      let fastest = 0;
      h.run(6, () => {
        fastest = Math.max(fastest, Math.abs(wrapAngle(h.skier.skiYaw - last)) * 80);
        last = h.skier.skiYaw;
      });
      expect(fastest).toBeLessThan(2.4);
      expect(Math.abs(h.skier.skiYaw)).toBeLessThan(0.35);
      expect(h.skier.vel.length()).toBeGreaterThan(18);
    });

    it('the skis feel the weight: evenly on the flat, not at all in the air, hard in a landing', () => {
      const h = hill(ramp(0));
      h.run(1);
      for (const load of h.skier.skiLoad) expect(load).toBeCloseTo(1, 0);
      const jump = hill(ramp(-15));
      push(jump, 14, -15);
      jump.run(0.5);
      launch(jump);
      jump.run(0.4);
      for (const load of jump.skier.skiLoad) expect(load).toBeLessThan(0.1);
      let most = 0;
      jump.run(4, () => void (most = Math.max(most, ...jump.skier.skiLoad)));
      expect(most).toBeGreaterThan(1.6);
    });

    it('in a turn the outer ski carries more', () => {
      const h = hill(ramp(-15));
      push(h, 16, -15);
      h.input.keys.add('KeyA');
      let left = 0;
      let right = 0;
      h.run(1, () => {
        left += h.skier.skiLoad[0];
        right += h.skier.skiLoad[1];
      });
      expect(right).toBeGreaterThan(left * 1.3);
    });

    it('the turn begun on the snow carries on and dies away', () => {
      const h = hill(ramp(-15));
      push(h, 14, -15);
      h.input.keys.add('KeyA');
      h.run(0.8);
      h.input.keys.clear();
      const start = h.skier.skiYaw;
      launch(h);
      h.run(0.4);
      const early = h.skier.skiYaw - start;
      h.run(0.4);
      const late = h.skier.skiYaw - start - early;
      expect(h.skier.grounded).toBe(false);
      expect(early).toBeGreaterThan(0.1);
      expect(late).toBeGreaterThan(0);
      expect(late).toBeLessThan(early);
    });

    it('a fall down a face bends towards it and is never thrown far off again', () => {
      const face = ramp(-60);
      const h = hill((z) => (z > -10 ? 0 : face(z + 10)));
      push(h, 25, 0);
      let first = 0;
      let highest = 0;
      let t = 0;
      h.run(8, () => {
        t += 1 / 80;
        const above = h.skier.pos.y - (h.skier.pos.z > -10 ? 0 : face(h.skier.pos.z + 10));
        if (!first && h.skier.grounded && h.skier.pos.z < -20) first = t;
        if (first) highest = Math.max(highest, above);
      });
      expect(first).toBeGreaterThan(0);
      expect(first).toBeLessThan(5); // in free fall it would take over eight seconds
      expect(highest).toBeLessThan(2.5);
    });

    it('the eyes return to the direction of travel once the player stops looking around', () => {
      const h = hill(ramp(-20));
      push(h, 15, -20);
      h.input.lookDeltaX = 300;
      h.run(0.2);
      const turned = Math.abs(h.skier.headYaw);
      expect(turned).toBeGreaterThan(0.4);
      h.input.lookHeld = true;
      h.run(3);
      expect(Math.abs(h.skier.headYaw)).toBeCloseTo(turned, 3);
      h.input.lookHeld = false;
      h.run(5);
      expect(Math.abs(h.skier.headYaw)).toBeLessThan(0.1);
    });
  });

  describe('turning', () => {
    it('draws wider arcs at speed and never pulls more than a skier can hold', () => {
      const arc = (speed: number): { radius: number; g: number } => {
        const h = hill(ramp(0));
        push(h, speed, 0);
        h.input.keys.add('KeyA');
        h.run(0.6);
        const yaw = h.skier.skiYaw;
        h.run(0.1);
        const rate = Math.abs(h.skier.skiYaw - yaw) / 0.1;
        const v = h.skier.vel.length();
        return { radius: v / rate, g: (v * rate) / 9.81 };
      };
      const slow = arc(9);
      const fast = arc(24);
      expect(fast.radius).toBeGreaterThan(slow.radius * 2);
      expect(fast.g).toBeLessThan(2.3);
    });
  });

  describe('getting unstuck', () => {
    it('turns round quickly from a standstill on a climb', () => {
      const h = hill(ramp(8));
      h.input.keys.add('KeyA');
      h.run(3);
      expect(Math.abs(h.skier.skiYaw)).toBeGreaterThan(1.4);
    });

    it('slides along the edge of the map and warns once', () => {
      const h = hill(ramp(0));
      h.skier.pos.set(BOUND - 3, 0, 0);
      h.skier.skiYaw = -Math.PI / 4;
      h.skier.vel.set(10, 0, -10);
      h.run(1.5);
      expect(h.skier.pos.x).toBeLessThanOrEqual(BOUND);
      expect(h.skier.speedKmh).toBeGreaterThan(10);
      expect(h.events.boundary).toBe(1);
    });
  });
});
