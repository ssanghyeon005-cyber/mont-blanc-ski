import { PerspectiveCamera, Scene, Vector2, WebGLRenderer, type Object3D, type Vector3 } from 'three';
import { AudioEngine } from './audio/engine';
import { createAudioTelemetry, updateAudioTelemetry } from './audio/telemetry';
import { PEAKS, CAM_MODES, DROP_ZONES, type Place } from './config';
import { approach, clamp } from './core/math';
import { bindControls, type GameActions } from './input/bindings';
import { InputState } from './input/input';
import { PhysxWorld } from './physx/world';
import { Lighting } from './render/lighting';
import { RidgeMist, cloudTile } from './render/clouds';
import { RenderPipeline } from './render/pipeline';
import { CANVAS_DPR, LOAD_QUALITY, MIN_SCENE_DPR, QUALITY, type QualityId } from './render/quality';
import { createSky, SkyEnvironment } from './render/sky';
import { CameraRig } from './skier/cameraRig';
import { createSkierRig } from './skier/equipment';
import { SkiPhysics } from './skier/physics';
import { createSkierState } from './skier/state';
import { SnowChunks, SnowSpray } from './snow/particles';
import { layOldTracks } from './snow/oldTracks';
import { SnowFx } from './snow/snowFx';
import { TrackField } from './snow/trackField';
import { Backdrop } from './terrain/backdrop';
import { latLonToWorld } from './terrain/geo';
import type { TerrainField } from './terrain/terrainField';
import { TerrainRenderer } from './terrain/terrainRenderer';
import { dom, showToast } from './ui/dom';
import { Hud } from './ui/hud';
import { createSettings } from './ui/settings';

/** Resolution steps the frame-rate governor may drop to in AUTO. */

export class Game implements GameActions {
  readonly skier = createSkierState();
  readonly input = new InputState();
  readonly settings = createSettings();
  readonly lighting = new Lighting();
  readonly camera = new PerspectiveCamera(66, 1, 0.1, 45000);
  private readonly scene = new Scene();
  /** Sky and everything beyond the detailed terrain. */
  private readonly farScene = new Scene();
  private readonly farCamera = new PerspectiveCamera(66, 1, 4000, 400000);
  private readonly backdrop: Backdrop | null;
  private readonly mist: RidgeMist;
  private readonly audio = createAudioTelemetry();
  private readonly sound = new AudioEngine();
  private readonly pipeline: RenderPipeline;
  private readonly tracks = new TrackField(LOAD_QUALITY.trackSize);
  private readonly terrain: TerrainRenderer;
  private readonly sky: SkyEnvironment;
  private readonly fx: SnowFx;
  private readonly physics: SkiPhysics;
  private readonly rig = createSkierRig();
  private readonly cameraRig: CameraRig;
  private readonly hud: Hud;
  private readonly drops: { x: number; z: number }[];

  /** Null until PhysX has arrived, or for good where it cannot run. */
  private world: PhysxWorld | null = null;
  private onPhysx = false;

  private quality: QualityId = 'auto';
  private autoScale = 1;
  private slowFor = 0;
  /** Frame rate AUTO tries to hold; lowered once the display turns out to be capped. */
  private fpsGoal = 48;
  private sceneDpr = 1;
  private readonly canvasSize = new Vector2();
  private minDpr = MIN_SCENE_DPR;
  private probe: { fps: number; scale: number; wait: number } | null = null;
  private lastTime = 0;
  private elapsed = 0;
  private fpsFrames = 0;
  private fpsTime = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly field: TerrainField) {
    window.skiAudioTelemetry = this.audio;
    const uniforms = this.lighting.uniforms;
    this.pipeline = new RenderPipeline(renderer);
    this.sky = new SkyEnvironment(renderer, uniforms);
    this.terrain = new TerrainRenderer(field, uniforms, this.tracks, this.sky.texture);
    const spray = new SnowSpray(uniforms);
    const chunks = new SnowChunks(field);
    this.fx = new SnowFx(this.skier, this.tracks, spray, chunks);
    this.backdrop = field.far ? new Backdrop(field.far, uniforms, this.terrain.uniforms.uNoiseTex) : null;
    const cloudUniforms = { ...this.terrain.uniforms, uCloudTile: { value: cloudTile() } };
    this.mist = new RidgeMist(cloudUniforms, field);
    this.farScene.add(createSky(uniforms));
    if (this.backdrop) this.farScene.add(this.backdrop.group);
    this.scene.add(
      this.terrain.mesh, this.mist.mesh, this.rig.root, chunks.mesh, ...spray.points, this.lighting.sun, this.lighting.hemi,
    );

    this.physics = new SkiPhysics(this.skier, this.input, field, this.settings, this.audio, {
      onLand: (airTime, impact) => {
        if (airTime > 0.15 && impact > 2.5) this.fx.land(impact);
        if (airTime < 1) return; // knocks on the way down are no landings
        const heavy = impact > 13.5;
        showToast(`${heavy ? 'HEAVY LANDING' : 'STOMPED'} · ${airTime.toFixed(1)}s AIR`, heavy ? 'sketchy' : 'stomped');
      },
      onBoundary: () => showToast('MASSIF BOUNDARY · PRESS R OR 1-0 TO DROP IN'),
    });
    this.cameraRig = new CameraRig(this.camera, this.rig, this.skier, field);

    const place = (p: Place): { x: number; z: number } => (field.usingDem ? latLonToWorld(p.lat, p.lon) : { x: p.procX, z: p.procZ });
    this.drops = DROP_ZONES.map((z) => {
      const p = place(z);
      // The cliff starts are exact; anywhere else nearby may miss the edge.
      if (z.summit && field.usingDem) return field.summitNear(p.x, p.z);
      return z.plunge && field.usingDem ? p : field.findDropPoint(p.x, p.z);
    });
    this.hud = new Hud(this.skier, (i) => place(PEAKS[i]));
    this.hud.buildDropMenu((i) => field.macroHeight(this.drops[i].x, this.drops[i].z), (i) => this.spawn(i));

    this.relight();
    bindControls(this.input, this.skier, this.settings, this);
    this.setQuality('auto');
    this.spawn(0, true);
  }

  // ---- Actions -----------------------------------------------------------------------------

  start(): void {
    this.sound.start();
    if (this.skier.started) return;
    this.skier.started = true;
    dom.startOverlay.classList.add('hidden');
  }

  /** Fetches PhysX in the background. The game is playable all along and changes over whenever it is ready. */
  async bringPhysx(): Promise<void> {
    try {
      const world = await PhysxWorld.load(this.field);
      await world.warmUp(this.skier.pos, () => new Promise((resolve) => setTimeout(resolve, 16)));
      this.world = world;
      dom.setPhysxLabel.textContent = this.world.version;
    } catch (err) {
      console.warn('PhysX is not available here, the built-in physics stay on:', err);
      dom.setPhysxLabel.textContent = 'UNAVAILABLE';
    }
  }

  private switchEngine(): void {
    this.onPhysx = this.settings.physx;
    const world = this.onPhysx ? this.world : null;
    this.physics.useWorld(world);
    this.fx.useWorld(world);
  }

  spawn(index: number, silent = false): void {
    const s = this.skier;
    const { x, z } = this.drops[index];
    const t = this.field.sample(x, z);
    // Point the skis down the hill, judged over a few metres rather than one ripple.
    const e = 6;
    const gx = this.field.macroHeight(x + e, z) - this.field.macroHeight(x - e, z);
    const gz = this.field.macroHeight(x, z + e) - this.field.macroHeight(x, z - e);
    const yaw = Math.hypot(gx, gz) > 0.3 ? Math.atan2(gx, gz) : 0;
    Object.assign(s, createSkierState(), {
      started: s.started, camModeIndex: s.camModeIndex, zoneIndex: index,
      skiYaw: yaw, course: yaw, startAlt: t.y, slopeDeg: t.slopeDeg, surface: t.surface,
      // Keep the vectors other modules already hold.
      pos: s.pos.set(x, t.y, z),
      vel: s.vel.set(-Math.sin(yaw) * 1.6, 0, -Math.cos(yaw) * 1.6),
      groundNormal: s.groundNormal.set(t.nx, t.ny, t.nz),
    });
    this.physics.reset();
    this.fx.reset();
    layOldTracks(this.field, this.tracks, x, z, index);
    this.cameraRig.reset();
    this.hud.setZone(index);
    this.hud.setSwitch(false);
    if (!silent) showToast(`DROP IN · ${DROP_ZONES[index].name.split(' — ')[0]}`);
  }

  toggleSwitch(): void {
    this.skier.isSwitch = !this.skier.isSwitch;
    this.hud.setSwitch(this.skier.isSwitch);
    showToast(this.skier.isSwitch ? 'SWITCH STANCE' : 'REGULAR STANCE');
  }

  cycleLighting(): void {
    const { label } = this.lighting.next();
    this.relight();
    dom.lightName.textContent = label;
    showToast(`LIGHTING · ${label}`);
  }

  /** Redo everything that depends on the sun and the sky. */
  private relight(): void {
    this.terrain.bakeSunShadows(this.renderer);
    this.backdrop?.bakeShadows(this.lighting.uniforms.uSunDir.value);
    this.scene.environment = this.sky.update();
  }

  cycleCamera(): void {
    this.skier.camModeIndex = (this.skier.camModeIndex + 1) % CAM_MODES.length;
    const { label } = CAM_MODES[this.skier.camModeIndex];
    dom.camName.textContent = label;
    showToast(`CAMERA · ${label}`);
  }

  cycleHud(): void {
    this.hud.cycleMode();
  }

  setQuality(id: QualityId): void {
    this.quality = id;
    this.autoScale = 1;
    this.slowFor = 0;
    const q = QUALITY[id];
    this.terrain.setQuality(q);
    dom.setQualLabel.textContent = q.label;
    dom.setQualDetail.textContent = q.detail;
    dom.qualGroup.querySelectorAll<HTMLElement>('.seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.q === id));
    this.resize();
  }

  resize(): void {
    const q = QUALITY[this.quality];
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const native = window.devicePixelRatio || 1;
    const canvas = Math.min(native, Math.max(CANVAS_DPR, q.maxDpr));
    this.sceneDpr = Math.min(canvas, Math.max(Math.min(native, q.maxDpr) * this.autoScale, Math.min(q.maxDpr, this.minDpr)));
    // Setting the size makes the browser replace the canvas even if it stays the same, which costs a frame.
    const old = this.renderer.getSize(this.canvasSize);
    if (old.x !== w || old.y !== h || this.renderer.getPixelRatio() !== canvas) {
      this.renderer.setPixelRatio(canvas);
      this.renderer.setSize(w, h, false);
    }
    this.pipeline.resize(q, this.sceneDpr / canvas);
    this.fx.spray.setViewport(h * this.sceneDpr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Direct sun at a point: none behind a mountain. */
  private sunAt(p: Vector3): number {
    return this.field.sunVisibility(p.x, p.y + 1, p.z, this.lighting.uniforms.uSunDir.value);
  }

  // ---- Frame -------------------------------------------------------------------------------

  /**
   * The first picture, behind the loading screen. Skis, boots and gloves are drawn even where the camera does not see
   * them: their shaders and textures would otherwise be made when they first come into view, and stop the run for that.
   */
  firstFrame(): void {
    const culled: Object3D[] = [];
    this.rig.root.traverse((o) => {
      if (!o.frustumCulled) return;
      o.frustumCulled = false;
      culled.push(o);
    });
    this.frame(1 / 60);
    for (const o of culled) o.frustumCulled = true;
  }

  /** Advance the simulation and draw once. `dt` in seconds. */
  frame(dt: number): void {
    this.elapsed += dt;
    const { skier: s, camera, elapsed, lighting } = this;
    const u = lighting.uniforms;
    const storm = u.uStorm.value;

    this.input.pollGamepad(dt);
    this.input.tilt.update(dt);
    if (this.world && this.onPhysx !== this.settings.physx) this.switchEngine();
    const steps = Math.max(1, Math.ceil(dt / 0.0125));
    for (let i = 0; i < steps; i++) this.physics.step(dt / steps);

    this.fx.update(dt, elapsed);
    this.cameraRig.update(dt, elapsed, storm, this.fx.sink);
    this.cameraRig.writeShadow(this.terrain.bodyA, this.terrain.bodyB);
    this.fx.ambient(camera.position.x, camera.position.y, camera.position.z, s.viewYaw + s.headYaw, storm, dt);
    lighting.setLocalSun(approach(u.uLocalSun.value, this.sunAt(s.pos), dt * 8));
    this.scene.environmentIntensity = 0.62 + 0.38 * u.uLocalSun.value;
    this.fx.spray.update(dt, storm, s.vel);
    this.fx.chunks.update(dt, camera.position);
    updateAudioTelemetry(this.audio, s, this.settings, storm, elapsed);
    this.sound.update(this.audio);
    this.hud.update(elapsed, camera.fov);

    u.uTime.value = elapsed;
    u.uCamPos.value.copy(camera.position);
    this.terrain.update(camera);
    this.mist.update(camera.position, elapsed, 1 - storm * 0.6);
    this.farCamera.position.copy(camera.position);
    this.farCamera.quaternion.copy(camera.quaternion);
    this.farCamera.fov = camera.fov;
    this.farCamera.aspect = camera.aspect;
    this.farCamera.updateProjectionMatrix();
    this.tracks.render(this.renderer, s.pos.x, s.pos.z, elapsed);
    this.pipeline.meter(lighting.uniforms.uLocalSun.value, dt);
    this.pipeline.render(
      this.farScene, this.farCamera, this.scene, camera, this.settings.motionBlur ? this.cameraRig.blur : 0,
      clamp(0.5 - s.headYaw * 0.14, 0.25, 0.75), clamp(0.48 + s.headPitch * 0.14, 0.28, 0.72),
    );
  }

  /**
   * In AUTO, trade resolution for frame rate. Some browsers cap the frame rate (30 fps in low-power
   * mode or embedded pages); there a smaller image gains nothing, so a step that does not pay off is undone.
   */
  private govern(fps: number, period: number): void {
    if (this.quality !== 'auto' || document.hidden) return;
    if (this.probe) {
      this.probe.wait -= period;
      if (this.probe.wait > 0) return;
      if (fps < this.probe.fps * 1.12) {
        this.autoScale = this.probe.scale;
        this.fpsGoal = Math.min(this.fpsGoal, this.probe.fps - 5);
        this.resize();
      }
      this.probe = null;
      this.slowFor = 0;
      return;
    }
    this.slowFor = fps < this.fpsGoal ? this.slowFor + period : 0;
    if (this.slowFor < 1.5) return;
    // Really struggling: give up some more sharpness, the upscaler hides most of it.
    if (fps < 24) this.minDpr = MIN_SCENE_DPR * 0.75;
    if (this.sceneDpr <= this.minDpr) return;
    this.probe = { fps, scale: this.autoScale, wait: 1.5 };
    this.autoScale *= clamp(Math.sqrt(fps / 58), 0.75, 0.92);
    this.resize();
  }

  run(): void {
    this.lastTime = performance.now();
    this.renderer.setAnimationLoop((now) => {
      const real = Math.max(0, (now - this.lastTime) / 1000);
      this.lastTime = now;
      this.frame(Math.min(real, 0.05));
      this.fpsFrames++;
      this.fpsTime += real;
      if (this.fpsTime >= 0.5) {
        const fps = Math.round(this.fpsFrames / this.fpsTime);
        this.hud.setFps(fps);
        this.govern(fps, Math.min(this.fpsTime, 1));
        this.fpsFrames = 0;
        this.fpsTime = 0;
      }
    });
  }
}
