import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import type { PhysxWorld, Stance } from '../src/physx/world';
import type { TerrainField } from '../src/terrain/terrainField';
import { physxInNode } from './physxInNode';

const slope = (deg: number): TerrainField =>
  ({ height: (_x: number, z: number) => z * Math.tan((deg * Math.PI) / 180) }) as unknown as TerrainField;

describe('PhysX world', () => {
  let world: PhysxWorld;
  beforeAll(async () => {
    world = await physxInNode(slope(0));
  });

  /** Drops a lump of snow and follows it for some seconds. */
  const drop = (deg: number, seconds: number): { pos: Vector3; moving: boolean; under: number; turned: number } => {
    const field = slope(deg);
    world.useField(field);
    world.place(0, 0.25, 5);
    const pos = new Vector3(0, 1, 0);
    const quat = new Quaternion();
    world.throwClod(0, pos, new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(0.04, 0.03, 0.05), 380);
    let moving = true;
    let under = 0;
    let turned = 0;
    const last = new Quaternion();
    for (let i = 0; i < seconds * 80 && moving; i++) {
      world.step(new Vector3(), 1 / 80, new Vector3());
      moving = world.readClod(0, pos, quat);
      turned += last.angleTo(quat);
      last.copy(quat);
      under = Math.max(under, field.height(pos.x, pos.z) - pos.y);
    }
    return { pos, moving, under, turned };
  };

  it('a lump of snow comes to rest on the flat, on top of the snow', () => {
    const r = drop(0, 6);
    expect(r.moving).toBe(false);
    expect(Math.abs(r.pos.z)).toBeLessThan(1);
    expect(r.pos.y).toBeGreaterThan(0.01);
    expect(r.pos.y).toBeLessThan(0.08);
  });

  it('on a steep slope it rolls on downhill without sinking in', () => {
    const r = drop(38, 2);
    expect(r.moving).toBe(true);
    expect(r.pos.z).toBeLessThan(-3);
    expect(r.turned).toBeGreaterThan(Math.PI);
    expect(r.under).toBeLessThan(0.04);
  });

  it('knows the ground around the skier, and says so where it does not', () => {
    const field = slope(20);
    world.useField(field);
    world.place(0, 0.25, 0);
    world.step(new Vector3(), 1 / 80, new Vector3());
    expect(world.groundAt(3.3, -7.7)).toBeCloseTo(field.height(3.3, -7.7), 2);
    expect(world.groundAt(900, 900)).toBeNaN();
  });

  it('a ski pressed into the snow is held by it, and one over a hollow is not', () => {
    const stance = (): Stance => ({
      fwd: new Vector3(0, 0, -1), right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0), roll: 0, turn: 0, down: true, press: [6, 12], load: [0, 0],
    });
    const settle = (field: TerrainField): Stance => {
      world.useField(field);
      world.place(0, 0.25, 0);
      const s = stance();
      for (let i = 0; i < 40; i++) world.step(new Vector3(), 1 / 80, new Vector3(), 9.81, s);
      return s;
    };
    const flat = settle(slope(0));
    expect(flat.load[0]).toBeCloseTo(6, 0);
    expect(flat.load[1]).toBeCloseTo(12, 0);
    // Ground only under the left ski.
    const ledge = settle({ height: (x: number) => (x > 0.05 ? -20 : 0) } as unknown as TerrainField);
    expect(ledge.load[1]).toBeLessThan(1);
  });

  it('a very fast skier neither falls through a wall nor trips on level ground', () => {
    const v = new Vector3(0, 0, -110);
    world.useField(slope(0));
    world.place(0, 0.25, 0);
    for (let i = 0; i < 400; i++) world.step(v, 1 / 80, new Vector3());
    expect(world.foot.y).toBeCloseTo(0.25, 1);
    expect(v.z).toBeLessThan(-109.5);
    const wall = { height: (_x: number, z: number) => Math.max(0, -z - 30) * 1.7 } as unknown as TerrainField;
    world.useField(wall);
    world.place(0, 0.25, 0);
    let deepest = 0;
    v.set(0, 0, -110);
    for (let i = 0; i < 160; i++) {
      world.step(v, 1 / 80, new Vector3());
      deepest = Math.max(deepest, wall.height(world.foot.x, world.foot.z) - world.foot.y);
    }
    expect(deepest).toBeLessThan(0.3);
  });
});
