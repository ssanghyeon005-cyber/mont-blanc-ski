import { OUTER_SPAN } from '../config';

/** Cells along one side of an instanced patch. Four patches make a quadtree node. */
export const PATCH_CELLS = 16;

export interface LodSettings {
  /** Number of subdivisions below the root; 14 gives 7 cm cells underfoot. */
  maxDepth: number;
  /** LOD radius / node size for the finest level... */
  nearRatio: number;
  /** ...rising to this for kilometre-sized nodes, where silhouettes matter. */
  farRatio: number;
}

/** Vertices start sliding toward the next coarser grid at this fraction of a level's radius. */
export const MORPH_START = 0.78;

export interface HeightBounds {
  /** Conservative [min, max] height over a node; shared scratch array. */
  query(x: number, z: number, size: number): readonly [number, number];
}

export type BoxTest = (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) => boolean;

/**
 * Continuous-distance LOD quadtree (after Strugar's CDLOD). Selects patches around the viewer and
 * writes them, front to back, as instances: origin x, origin z, patch size, morph end distance.
 */
export class TerrainQuadtree {
  readonly instances: Float32Array;
  count = 0;
  /** Switch radius per level, level 0 = finest. */
  readonly ranges: number[];

  private vx = 0;
  private vz = 0;
  private visible: BoxTest = () => true;

  constructor(
    readonly settings: LodSettings,
    private readonly bounds: HeightBounds,
    readonly capacity = 12000,
  ) {
    this.instances = new Float32Array(capacity * 4);
    const { maxDepth, nearRatio, farRatio } = settings;
    this.ranges = Array.from({ length: maxDepth + 1 }, (_, level) => {
      const t = Math.min(1, Math.max(0, (level - 1) / 6));
      return this.nodeSize(level) * (nearRatio + (farRatio - nearRatio) * t);
    });
  }

  nodeSize(level: number): number {
    return OUTER_SPAN / 2 ** (this.settings.maxDepth - level);
  }

  update(viewX: number, viewZ: number, visible: BoxTest): void {
    this.vx = viewX;
    this.vz = viewZ;
    this.visible = visible;
    this.count = 0;
    this.visit(-OUTER_SPAN / 2, -OUTER_SPAN / 2, OUTER_SPAN, this.settings.maxDepth);
  }

  private distance(x: number, z: number, size: number): number {
    const dx = Math.max(x - this.vx, 0, this.vx - x - size);
    const dz = Math.max(z - this.vz, 0, this.vz - z - size);
    return Math.hypot(dx, dz);
  }

  private inView(x: number, z: number, size: number): boolean {
    const [lo, hi] = this.bounds.query(x, z, size);
    return this.visible(x, lo, z, x + size, hi, z + size);
  }

  private visit(x: number, z: number, size: number, level: number): void {
    if (!this.inView(x, z, size)) return;
    const half = size / 2;
    // Nearest quarter first, the one across from it last: what is drawn early hides what comes behind it, and the
    // GPU can skip shading that.
    const nearest = (this.vx > x + half ? 1 : 0) | (this.vz > z + half ? 2 : 0);
    for (let n = 0; n < 4; n++) {
      const q = n ^ nearest;
      const cx = x + (q & 1) * half;
      const cz = z + (q >> 1) * half;
      if (level > 0 && this.distance(cx, cz, half) < this.ranges[level - 1]) {
        this.visit(cx, cz, half, level - 1);
      } else if (this.count < this.capacity && (level < 2 || this.inView(cx, cz, half))) {
        const p = this.count++ * 4;
        this.instances[p] = cx;
        this.instances[p + 1] = cz;
        this.instances[p + 2] = half;
        this.instances[p + 3] = level === this.settings.maxDepth ? 1e9 : this.ranges[level];
      }
    }
  }
}
