import type PhysXModule from 'physx-js-webidl';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { TerrainField } from '../terrain/terrainField';

type Px = Awaited<ReturnType<typeof PhysXModule>>;
type Loader = (options?: { wasmBinary?: ArrayBufferView | ArrayBuffer }) => Promise<Px>;
type Body = InstanceType<Px['PxRigidDynamic']>;
type Shape = InstanceType<Px['PxShape']>;

export const GRAVITY = 9.81;
/** Heights of the mountain are worked out in square tiles: metres per cell, cells per side. */
const CELL = 1;
const CELLS = 16;
const SIDE = CELL * CELLS;
const NODES = CELLS + 1;
/** Most tiles kept at once; the ones left behind longest go first. */
const MAX_TILES = 90;
/**
 * PhysX gets the tiles around the skier as one height field, this many of them wide. One piece, because a ball
 * rolling fast over the seam between two height fields trips on it.
 */
const PATCH = 4;
const PATCH_NODES = PATCH * CELLS + 1;

/** The skier's feet are a ball this big, held upright by the legs. */
export const FOOT_RADIUS = 0.25;
const SKIER_MASS = 78;
/** How far ahead contacts are found, metres: with it nothing fast slips through the snow between two steps. */
const SKIER_REACH = 0.2;
const CLOD_REACH = 0.1;
const SKI_REACH = 0.05;

/** Collision groups: what a thing is, and what it runs into. */
const TERRAIN = 1;
const SKIER = 2;
const CLOD = 4;
const SKI = 8;

/** A ski as PhysX sees it: a thin board (half sizes in metres), with half of the skier standing on it. */
const BOARD = { across: 0.05, thick: 0.012, along: 0.82 };
/** Middle of a ski to the middle between both, metres. */
export const SKI_STANCE = 0.155;

/** How the skier stands on the snow in one step, and what the snow answers. */
export interface Stance {
  /** The skis' own axes: ahead, to the right, and square to the snow. */
  readonly fwd: Vector3;
  readonly right: Vector3;
  readonly up: Vector3;
  /** Sideways roll onto the edges, and turning speed on the snow (left positive). */
  roll: number;
  turn: number;
  /** False in the air: the skis just hang below the skier. */
  down: boolean;
  /** How hard each leg pushes its ski into the snow, left and right, m/s². */
  readonly press: [number, number];
  /** Filled in by the step: how hard the snow pushed back, m/s². 0 = that ski touches nothing. */
  readonly load: [number, number];
}

/** How far a ski gets away from the foot above it, metres. */
const LEG_REACH = 0.12;
const AHEAD = new Vector3(0, 0, 1);
const ROLLED = new Quaternion();

/**
 * NVIDIA PhysX, compiled to WebAssembly. It owns gravity, motion and collisions of the skier and of every clod of
 * snow; how skis glide, turn and brake is decided in `SkiPhysics` and handed over as a change of velocity.
 */
export class PhysxWorld {
  readonly version: string;
  /** Centre of the ball at the skier's feet, world space. */
  readonly foot = new Vector3();
  private readonly tiles = new Map<number, { heights: Float32Array; used: number }>();
  private last: Float32Array | null = null;
  private lastKey = NaN;
  private patch: { ix: number; iz: number; release(): void } | null = null;
  private clock = 0;
  /** PhysX works in single precision, so it counts from a point near the skier. */
  private readonly origin = new Vector3();
  private readonly top: Px['PxTopLevelFunctions'];
  private readonly scene: InstanceType<Px['PxScene']>;
  private readonly physics: InstanceType<Px['PxPhysics']>;
  private readonly ground: InstanceType<Px['PxMaterial']>;
  private readonly snow: InstanceType<Px['PxMaterial']>;
  private readonly skier: Body;
  private readonly shapeFlags: InstanceType<Px['PxShapeFlags']>;
  private readonly vec: InstanceType<Px['PxVec3']>;
  private readonly pose: InstanceType<Px['PxTransform']>;
  private readonly upright: InstanceType<Px['PxQuat']>;
  /** Left and right ski, with their speed square to the snow. */
  private readonly skis: { body: Body; sink: number }[] = [];
  private readonly turned: InstanceType<Px['PxQuat']>;
  private readonly basis = new Matrix4();
  private readonly attitude = new Quaternion();
  private readonly spot = new Vector3();
  private readonly back = new Vector3();
  private readonly clods: { body: Body; shape: Shape; inScene: boolean }[] = [];

  private static engine: Promise<Px> | null = null;

  /** Downloads and starts the engine (about 2 MB) ahead of `load`. `options` is for tests, which have no server to fetch from. */
  static fetchEngine(options?: Parameters<Loader>[0]): Promise<Px> {
    return (this.engine ??= import('physx-js-webidl').then((m) => (m as unknown as { default: Loader }).default(options)));
  }

  static async load(field: TerrainField, options?: Parameters<Loader>[0]): Promise<PhysxWorld> {
    return new PhysxWorld(await PhysxWorld.fetchEngine(options), field);
  }

  private constructor(private readonly px: Px, private field: TerrainField) {
    // The bindings keep C++ free functions on a prototype.
    const top = (px.PxTopLevelFunctions as unknown as { prototype: typeof px.PxTopLevelFunctions }).prototype;
    this.top = top;
    const v = top.PHYSICS_VERSION;
    this.version = `${v >>> 24}.${(v >> 16) & 255}`;
    const foundation = top.CreateFoundation(v, new px.PxDefaultAllocator(), new px.PxDefaultErrorCallback());
    const scale = new px.PxTolerancesScale();
    this.physics = top.CreatePhysics(v, foundation, scale);

    const desc = new px.PxSceneDesc(scale);
    desc.gravity = new px.PxVec3(0, -GRAVITY, 0);
    desc.cpuDispatcher = top.DefaultCpuDispatcherCreate(0); // no worker threads: they need headers a static host lacks
    desc.filterShader = top.DefaultFilterShader();
    desc.bounceThresholdVelocity = 1;
    desc.flags.raise(px.PxSceneFlagEnum.eENABLE_CCD);
    this.scene = this.physics.createScene(desc);
    px.destroy(desc);

    this.vec = new px.PxVec3(0, 0, 0);
    this.upright = new px.PxQuat(0, 0, 0, 1);
    this.turned = new px.PxQuat(0, 0, 0, 1);
    this.pose = new px.PxTransform(this.vec, this.upright);
    this.shapeFlags = new px.PxShapeFlags(px.PxShapeFlagEnum.eSIMULATION_SHAPE);
    // Gliding, edging and braking are the skis' business, so the skier's body itself slides freely.
    const slick = this.physics.createMaterial(0, 0, 0);
    slick.setFrictionCombineMode(px.PxCombineModeEnum.eMIN);
    this.ground = this.physics.createMaterial(0.6, 0.5, 0.1);
    this.snow = this.physics.createMaterial(0.55, 0.45, 0.22);

    this.skier = this.physics.createRigidDynamic(this.at(0, 0, 0));
    const ball = new px.PxSphereGeometry(FOOT_RADIUS);
    this.skier.attachShape(this.shape(ball, slick, SKIER, TERRAIN, SKIER_REACH));
    this.skier.setMass(SKIER_MASS);
    this.skier.setRigidBodyFlag(px.PxRigidBodyFlagEnum.eENABLE_CCD, true); // cliffs are hit at 300 km/h
    this.skier.setLinearDamping(0);
    this.skier.setMaxLinearVelocity(400);
    this.skier.setMaxDepenetrationVelocity(4);
    this.skier.setSleepThreshold(0);
    const lock = px.PxRigidDynamicLockFlagEnum;
    for (const axis of [lock.eLOCK_ANGULAR_X, lock.eLOCK_ANGULAR_Y, lock.eLOCK_ANGULAR_Z]) this.skier.setRigidDynamicLockFlag(axis, true);
    this.scene.addActor(this.skier);

    const board = new px.PxBoxGeometry(BOARD.across, BOARD.thick, BOARD.along);
    for (let i = 0; i < 2; i++) {
      const body = this.physics.createRigidDynamic(this.at(0, 0, 0));
      body.attachShape(this.shape(board, slick, SKI, TERRAIN | CLOD, SKI_REACH));
      body.setMass(SKIER_MASS / 2);
      // The legs hold the ski: a push at the tip lifts it without twisting it away.
      body.setMassSpaceInertiaTensor(this.xyz(1e5, 1e5, 1e5));
      body.setActorFlag(px.PxActorFlagEnum.eDISABLE_GRAVITY, true); // the skier's weight arrives through the legs
      body.setRigidBodyFlag(px.PxRigidBodyFlagEnum.eENABLE_SPECULATIVE_CCD, true);
      body.setLinearDamping(0);
      body.setAngularDamping(0);
      body.setMaxLinearVelocity(400);
      body.setMaxDepenetrationVelocity(3);
      body.setSleepThreshold(0);
      this.scene.addActor(body);
      this.skis.push({ body, sink: 0 });
    }
  }

  private shape(
    geometry: InstanceType<Px['PxGeometry']>, material: InstanceType<Px['PxMaterial']>, is: number, hits: number, reach: number,
  ): Shape {
    const shape = this.physics.createShape(geometry, material, true, this.shapeFlags);
    // The third word asks for extra checks between two bodies: here for hits that happen in between steps.
    const filter = new this.px.PxFilterData(is, hits, is === SKIER ? this.px.PxPairFlagEnum.eDETECT_CCD_CONTACT : 0, 0);
    shape.setSimulationFilterData(filter);
    this.px.destroy(filter);
    shape.setContactOffset(reach);
    return shape;
  }

  /** Scratch vector and pose; `at` takes world coordinates. */
  private xyz(x: number, y: number, z: number): InstanceType<Px['PxVec3']> {
    this.vec.x = x;
    this.vec.y = y;
    this.vec.z = z;
    return this.vec;
  }

  private at(x: number, y: number, z: number): InstanceType<Px['PxTransform']> {
    this.pose.p = this.xyz(x - this.origin.x, y - this.origin.y, z - this.origin.z);
    return this.pose;
  }

  // ---- Mountain ----------------------------------------------------------------------------

  private static key(ix: number, iz: number): number {
    return (ix + 4096) * 8192 + iz + 4096;
  }

  private tile(ix: number, iz: number): Float32Array {
    const key = PhysxWorld.key(ix, iz);
    let tile = this.tiles.get(key);
    if (!tile) {
      const wide = NODES + 2;
      const raw = new Float32Array(wide * wide);
      for (let i = 0; i < wide; i++) {
        for (let j = 0; j < wide; j++) raw[i * wide + j] = this.field.height(ix * SIDE + (i - 1) * CELL, iz * SIDE + (j - 1) * CELL);
      }
      // Averaged with its neighbours: ripples shorter than a ski must not turn into random bumps on a one-metre grid.
      const heights = new Float32Array(NODES * NODES);
      for (let i = 0; i < NODES; i++) {
        for (let j = 0; j < NODES; j++) {
          const p = (i + 1) * wide + j + 1;
          heights[i * NODES + j] = raw[p] * 0.5 + (raw[p - 1] + raw[p + 1] + raw[p - wide] + raw[p + wide]) * 0.125;
        }
      }
      this.tiles.set(key, (tile = { heights, used: 0 }));
      this.lastKey = NaN;
    }
    tile.used = this.clock;
    return tile.heights;
  }

  /** Works out one tile that will be needed soon, so that the next patch does not cost a whole frame. */
  private prepare(x: number, z: number): boolean {
    const cx = Math.round(x / SIDE) - PATCH / 2;
    const cz = Math.round(z / SIDE) - PATCH / 2;
    for (let ix = cx; ix < cx + PATCH; ix++) {
      for (let iz = cz; iz < cz + PATCH; iz++) {
        if (this.tiles.has(PhysxWorld.key(ix, iz))) continue;
        this.tile(ix, iz);
        return true;
      }
    }
    return false;
  }

  /**
   * Gets everything ready that the first step would otherwise do all at once, in the middle of a run: the ground
   * around `at` (which may move meanwhile), one tile after each `pause`, and a first go at every kind of collision,
   * because browsers compile WebAssembly when it is first called.
   */
  async warmUp(at: Vector3, pause: () => Promise<void>): Promise<void> {
    do await pause(); while (this.prepare(at.x, at.z));
    this.place(at.x, at.y + FOOT_RADIUS, at.z);
    const lump = at.clone().setY(at.y + 0.05);
    const still = new Vector3();
    this.throwClod(0, lump, still, still, new Vector3(0.05, 0.05, 0.05), 380);
    const stance: Stance = {
      fwd: new Vector3(0, 0, -1), right: new Vector3(1, 0, 0), up: new Vector3(0, 1, 0), roll: 0, turn: 0, down: true, press: [5, 5], load: [0, 0],
    };
    for (let i = 0; i < 3; i++) {
      await pause();
      this.step(new Vector3(0, -1, 0), 0.0125, still.set(0, 0, 0), GRAVITY, stance);
    }
    this.dropClod(0);
  }

  /** Lays a height field of `PATCH` x `PATCH` tiles under the skier, with its corner at tile (ix, iz). */
  private layPatch(ix: number, iz: number): void {
    const { px, physics, scene, top } = this;
    const heights = new Float32Array(PATCH_NODES * PATCH_NODES);
    let lo = Infinity;
    let hi = -Infinity;
    for (let a = 0; a < PATCH; a++) {
      for (let b = 0; b < PATCH; b++) {
        const tile = this.tile(ix + a, iz + b);
        for (let i = 0; i < NODES; i++) {
          const row = (a * CELLS + i) * PATCH_NODES + b * CELLS;
          for (let j = 0; j < NODES; j++) {
            const h = (heights[row + j] = tile[i * NODES + j]);
            if (h < lo) lo = h;
            if (h > hi) hi = h;
          }
        }
      }
    }
    const middle = (lo + hi) / 2;
    const step = Math.max((hi - lo) / 2 / 32000, 1e-4);
    const samples = new px.Vector_PxHeightFieldSample(heights.length);
    const start = (px as unknown as { getPointer(o: unknown): number }).getPointer(samples.data()) >> 1;
    const heap = new Int16Array(px.HEAPU8.buffer);
    for (let k = 0; k < heights.length; k++) {
      heap[start + k * 2] = Math.round((heights[k] - middle) / step);
      heap[start + k * 2 + 1] = 0;
    }
    const desc = new px.PxHeightFieldDesc();
    desc.nbRows = PATCH_NODES;
    desc.nbColumns = PATCH_NODES;
    desc.samples.stride = 4;
    desc.samples.data = samples.data();
    const heightField = top.CreateHeightField(desc);
    px.destroy(samples);
    px.destroy(desc);
    const meshFlags = new px.PxMeshGeometryFlags(0);
    const geometry = new px.PxHeightFieldGeometry(heightField, meshFlags, step, CELL, CELL);
    const actor = physics.createRigidStatic(this.at(ix * SIDE, middle, iz * SIDE));
    const shape = this.shape(geometry, this.ground, TERRAIN, SKIER | CLOD | SKI, 0.02);
    actor.attachShape(shape);
    shape.release();
    px.destroy(geometry);
    px.destroy(meshFlags);
    this.patch?.release();
    scene.addActor(actor);
    const release = (): void => {
      scene.removeActor(actor, false);
      actor.release();
      heightField.release();
    };
    this.patch = { ix, iz, release };
  }

  /** Keeps the skier near the middle of the patch. */
  private follow(vel: Vector3): void {
    const { foot, patch } = this;
    const off = patch ? Math.max(Math.abs(foot.x / SIDE - patch.ix - PATCH / 2), Math.abs(foot.z / SIDE - patch.iz - PATCH / 2)) : Infinity;
    if (off > 0.62) this.layPatch(Math.round(foot.x / SIDE) - PATCH / 2, Math.round(foot.z / SIDE) - PATCH / 2);
    for (const ahead of [0.1, 0.25, 0.45]) if (this.prepare(foot.x + vel.x * ahead, foot.z + vel.z * ahead)) break;
    if (this.tiles.size <= MAX_TILES) return;
    const old = [...this.tiles].sort((a, b) => a[1].used - b[1].used);
    for (const [key] of old.slice(0, this.tiles.size - Math.round(MAX_TILES * 0.8))) this.tiles.delete(key);
    this.lastKey = NaN;
  }

  /** Height of the collision surface, or NaN where PhysX has no ground. Fast enough to ask for every flake. */
  groundAt(x: number, z: number): number {
    const ix = Math.floor(x / SIDE);
    const iz = Math.floor(z / SIDE);
    const key = PhysxWorld.key(ix, iz);
    if (key !== this.lastKey) {
      this.last = this.tiles.get(key)?.heights ?? null;
      this.lastKey = key;
    }
    if (!this.last) return NaN;
    const h = this.last;
    const fx = (x - ix * SIDE) / CELL;
    const fz = (z - iz * SIDE) / CELL;
    const i = Math.min(CELLS - 1, Math.floor(fx));
    const j = Math.min(CELLS - 1, Math.floor(fz));
    const tx = fx - i;
    const tz = fz - j;
    const p = i * NODES + j;
    return (h[p] * (1 - tz) + h[p + 1] * tz) * (1 - tx) + (h[p + NODES] * (1 - tz) + h[p + NODES + 1] * tz) * tx;
  }

  // ---- Skier -------------------------------------------------------------------------------

  private forgetGround(): void {
    this.patch?.release();
    this.patch = null;
    this.tiles.clear();
    this.lastKey = NaN;
    this.clods.forEach((_, i) => this.dropClod(i));
  }

  /** Another mountain. */
  useField(field: TerrainField): void {
    if (field === this.field) return;
    this.forgetGround();
    this.field = field;
  }

  /** Puts the ball at the skier's feet somewhere else. */
  place(x: number, y: number, z: number): void {
    if (Math.abs(x - this.origin.x) + Math.abs(y - this.origin.y) + Math.abs(z - this.origin.z) > 4000) {
      this.forgetGround();
      this.origin.set(Math.round(x), Math.round(y), Math.round(z));
    }
    this.foot.set(x, y, z);
    this.skier.setGlobalPose(this.at(x, y, z), true);
    for (const ski of this.skis) {
      ski.sink = 0;
      ski.body.setGlobalPose(this.at(x, y, z), true);
    }
  }

  /**
   * Sets both skis under the skier and lets the legs push them down. Along the snow they go where the skier goes;
   * square to it PhysX decides, so a ski hangs over a hollow, rides up a bump and is hit hard by a landing.
   */
  private setSkis(vel: Vector3, dt: number, stance: Stance): void {
    const { fwd, right, up, press } = stance;
    const { spot, back, foot, pose, turned } = this;
    this.attitude.setFromRotationMatrix(this.basis.makeBasis(right, up, back.copy(fwd).negate()));
    this.attitude.multiply(ROLLED.setFromAxisAngle(AHEAD, stance.roll));
    const { x, y, z, w } = this.attitude;
    turned.x = x;
    turned.y = y;
    turned.z = z;
    turned.w = w;
    const flat = vel.dot(up);
    this.skis.forEach((ski, i) => {
      const { body } = ski;
      const side = (i ? 1 : -1) * SKI_STANCE;
      spot.copy(foot).addScaledVector(up, BOARD.thick - FOOT_RADIUS).addScaledVector(right, side);
      let off = 0;
      if (stance.down) {
        const { p } = body.getGlobalPose();
        off = (p.x + this.origin.x - spot.x) * up.x + (p.y + this.origin.y - spot.y) * up.y + (p.z + this.origin.z - spot.z) * up.z;
        off = Math.min(LEG_REACH, Math.max(-LEG_REACH, off));
      } else {
        ski.sink = flat;
      }
      spot.addScaledVector(up, off);
      pose.q = turned;
      body.setGlobalPose(this.at(spot.x, spot.y, spot.z), true);
      pose.q = this.upright;
      ski.sink = Math.min(Math.max(ski.sink, -90), 4) - (stance.down ? press[i] * dt : 0);
      const lift = ski.sink - flat;
      // Turning, each ski also swings around the point between the two.
      const swing = stance.turn * side;
      body.setLinearVelocity(
        this.xyz(vel.x + up.x * lift + fwd.x * swing, vel.y + up.y * lift + fwd.y * swing, vel.z + up.z * lift + fwd.z * swing), true,
      );
      body.setAngularVelocity(this.xyz(up.x * stance.turn, up.y * stance.turn, up.z * stance.turn), true);
    });
  }

  /** What the snow did to the skis in the last step. */
  private feelSkis(dt: number, stance: Stance): void {
    const { up, load } = stance;
    this.skis.forEach((ski, i) => {
      const v = ski.body.getLinearVelocity();
      const now = v.x * up.x + v.y * up.y + v.z * up.z;
      load[i] = Math.max(0, now - ski.sink) / dt;
      ski.sink = now;
    });
  }

  /**
   * Moves everything on by `dt`; `gravity` is what pulls the skier, the snow always feels the real one. `vel` goes in as the skier wants to move and comes out as PhysX lets them.
   * Returns how much speed the ground took up, m/s, with its direction in `push`; 0 when nothing was touched.
   * With a `stance` the skis are pressed into the snow as well. They only feel: nothing they do moves the skier.
   */
  step(vel: Vector3, dt: number, push: Vector3, gravity = GRAVITY, stance?: Stance): number {
    const { skier, scene, foot } = this;
    this.clock += dt;
    this.follow(vel);
    skier.setLinearVelocity(this.xyz(vel.x, vel.y, vel.z), true);
    if (gravity !== GRAVITY) skier.addForce(this.xyz(0, GRAVITY - gravity, 0), this.px.PxForceModeEnum.eACCELERATION, true);
    if (stance) this.setSkis(vel, dt, stance);
    scene.simulate(dt);
    scene.fetchResults(true);
    if (stance) this.feelSkis(dt, stance);
    const v = skier.getLinearVelocity();
    push.set(v.x - vel.x, v.y - vel.y + gravity * dt, v.z - vel.z);
    vel.set(v.x, v.y, v.z);
    const { p } = skier.getGlobalPose();
    foot.set(p.x, p.y, p.z).add(this.origin);
    const taken = push.length();
    if (taken < 0.005) return 0;
    push.divideScalar(taken);
    return taken;
  }

  // ---- Clods -------------------------------------------------------------------------------

  /** Throws a lump (half its size in metres, along each axis) into the world, reusing the body of that slot. */
  throwClod(slot: number, pos: Vector3, vel: Vector3, spin: Vector3, half: Vector3, density: number): void {
    const { px } = this;
    let clod = this.clods[slot];
    const box = new px.PxBoxGeometry(half.x, half.y, half.z);
    if (!clod) {
      const body = this.physics.createRigidDynamic(this.at(pos.x, pos.y, pos.z));
      const shape = this.shape(box, this.snow, CLOD, TERRAIN | SKIER | CLOD | SKI, CLOD_REACH);
      body.attachShape(shape);
      body.setLinearDamping(0.12);
      body.setAngularDamping(0.6);
      body.setMaxDepenetrationVelocity(2);
      body.setMaxAngularVelocity(45);
      body.setSleepThreshold(0.03);
      clod = this.clods[slot] = { body, shape, inScene: false };
    } else {
      if (clod.inScene) this.dropClod(slot);
      clod.shape.setGeometry(box);
      clod.body.setGlobalPose(this.at(pos.x, pos.y, pos.z), false);
    }
    px.destroy(box);
    (px.PxRigidBodyExt as unknown as { prototype: typeof px.PxRigidBodyExt }).prototype.updateMassAndInertia(clod.body, density);
    this.scene.addActor(clod.body);
    clod.inScene = true;
    clod.body.setLinearVelocity(this.xyz(vel.x, vel.y, vel.z), true);
    clod.body.setAngularVelocity(this.xyz(spin.x, spin.y, spin.z), true);
  }

  /** Where a lump is now. False once it has come to rest, or rolled out of the part of the mountain PhysX knows. */
  readClod(slot: number, pos: Vector3, quat: Quaternion): boolean {
    const clod = this.clods[slot];
    if (!clod?.inScene) return false;
    const { p, q } = clod.body.getGlobalPose();
    quat.set(q.x, q.y, q.z, q.w);
    pos.set(p.x, p.y, p.z).add(this.origin);
    const { patch } = this;
    const u = patch ? pos.x / SIDE - patch.ix : -1;
    const w = patch ? pos.z / SIDE - patch.iz : -1;
    const ground = this.groundAt(pos.x, pos.z);
    if (!(Math.min(u, w) > 0 && Math.max(u, w) < PATCH) || Number.isNaN(ground) || clod.body.isSleeping()) {
      this.dropClod(slot);
      return false;
    }
    if (pos.y < ground - 0.04) {
      // Shot through the surface: back on top, with most of the fall taken out.
      pos.y = ground + 0.02;
      const v = clod.body.getLinearVelocity();
      const { x, y, z } = v;
      this.pose.q = q;
      clod.body.setGlobalPose(this.at(pos.x, pos.y, pos.z), true);
      this.pose.q = this.upright;
      clod.body.setLinearVelocity(this.xyz(x * 0.7, Math.max(y * 0.3, 0), z * 0.7), true);
    }
    return true;
  }

  dropClod(slot: number): void {
    const clod = this.clods[slot];
    if (!clod?.inScene) return;
    this.scene.removeActor(clod.body, false);
    clod.inScene = false;
  }
}
