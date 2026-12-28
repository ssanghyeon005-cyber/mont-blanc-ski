import {
  BufferGeometry, CapsuleGeometry, CylinderGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial,
  SphereGeometry, TorusGeometry, Vector3,
} from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D } from '../core/noise';
import { SKI_STANCE, SKI_TAIL, SKI_TIP } from '../snow/snowFx';
import { skiSkin, weave } from './gearTextures';

/** Lofted freeride ski: sidecut, rockered tip and tail, crowned top sheet and steel edge. */
function skiGeometry(): BufferGeometry {
  const rows = 96;
  const cols = [-1, -0.9, -0.5, 0, 0.5, 0.9, 1];
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const ring = cols.length * 2;
  for (let r = 0; r <= rows; r++) {
    // Rows crowd together at both ends, where the outline is round.
    const t = 0.5 - 0.5 * Math.cos((r / rows) * Math.PI); // 0 = tail, 1 = tip
    const z = lerp(SKI_TAIL, -SKI_TIP, t);
    const waist = Math.abs(t - 0.44) / 0.56;
    let half = 0.061 + 0.014 * waist * waist * (t > 0.44 ? 1.15 : 0.9);
    half *= Math.sqrt(Math.max(0.0004, 1 - clamp((t - 0.925) / 0.075, 0, 1) ** 2));
    half *= Math.sqrt(Math.max(0.02, 1 - clamp((0.05 - t) / 0.05, 0, 1) ** 2));
    const y = 0.004 + 0.125 * smoothstep(0.76, 1.04, t) + 0.032 * (1 - smoothstep(-0.03, 0.1, t));
    const thick = 0.007 + 0.013 * (1 - Math.min(1, waist * 1.1) ** 2);
    for (const u of cols) {
      pos.push(u * half, y + thick * (Math.abs(u) > 0.95 ? 0.45 : 1 - 0.18 * u * u), z);
      uv.push(u * 0.5 + 0.5, t);
    }
    for (const u of cols) {
      pos.push(u * half, y, z);
      uv.push(0.01, t);
    }
  }
  const n = cols.length;
  for (let r = 0; r < rows; r++) {
    const a = r * ring;
    const b = a + ring;
    for (let k = 0; k < n - 1; k++) {
      index.push(a + k, a + k + 1, b + k, b + k, a + k + 1, b + k + 1);
      index.push(a + n + k, b + n + k, a + n + k + 1, b + n + k, b + n + k + 1, a + n + k + 1);
    }
    index.push(a, b, a + n, b, b + n, a + n);
    index.push(a + n - 1, a + 2 * n - 1, b + n - 1, b + n - 1, a + 2 * n - 1, b + 2 * n - 1);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

/** Folds of a jacket sleeve: soft rings that bunch up towards the wrist. */
function sleeveGeometry(): BufferGeometry {
  const geo = new CapsuleGeometry(0.047, 0.5, 8, 40, 48);
  const p = geo.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const a = Math.atan2(z, x);
    const fold = fbm2D(y * 26 + Math.sin(a) * 1.3, Math.cos(a) * 1.6 + 7, 3) - 0.5;
    const k = 1 + fold * 0.26 + 0.1 * smoothstep(-0.1, -0.24, y);
    p.setXYZ(i, x * k, y, z * k);
  }
  geo.computeVertexNormals();
  return geo;
}

export interface SkierRig {
  root: Group;
  skiPivot: Group;
  leftSki: Group;
  rightSki: Group;
  poleGroup: Group;
  leftPole: Group;
  rightPole: Group;
}

export function createSkierRig(): SkierRig {
  const mat = (color: number, roughness: number, metalness = 0): MeshStandardMaterial =>
    new MeshStandardMaterial({ color, roughness, metalness });
  const topSheet = (seed: number): MeshStandardMaterial => {
    const skin = skiSkin(seed);
    return new MeshStandardMaterial({ map: skin.color, roughnessMap: skin.surface, metalnessMap: skin.surface, roughness: 1, metalness: 1 });
  };
  const cloth = weave('ripstop');
  const leather = weave('leather');
  const shell = mat(0x1b2230, 0.36);
  const accent = mat(0xb8401c, 0.5);
  const metal = mat(0x6d747e, 0.38, 0.75);
  const shaft = mat(0x23272e, 0.32, 0.55);
  const rubber = mat(0x15181d, 0.78);
  const cuffFabric = mat(0x24485f, 0.72);
  cloth.repeat.set(5, 9);
  cuffFabric.bumpMap = cloth;
  cuffFabric.bumpScale = 1.6;
  const glove = mat(0x1d2026, 0.58);
  leather.repeat.set(2, 2);
  glove.bumpMap = leather;
  glove.bumpScale = 2.4;
  const ski = skiGeometry();
  const sleeve = sleeveGeometry();

  const add = (parent: Group, geo: BufferGeometry, m: MeshStandardMaterial, x: number, y: number, z: number, rx = 0): Mesh => {
    const mesh = new Mesh(geo, m);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    parent.add(mesh);
    return mesh;
  };

  const buildSki = (seed: number): Group => {
    const g = new Group();
    add(g, ski, topSheet(seed), 0, 0, 0);
    // Binding toe and heel pieces.
    add(g, new CylinderGeometry(0.026, 0.034, 0.045, 12), metal, 0, 0.042, -0.2);
    add(g, new CylinderGeometry(0.028, 0.036, 0.06, 12), metal, 0, 0.048, 0.19);
    // Boot: sole, instep, cuff and trouser leg.
    const foot = add(g, new CapsuleGeometry(0.052, 0.2, 6, 14), shell, 0, 0.085, -0.01, Math.PI / 2);
    foot.scale.set(0.94, 1, 0.92);
    add(g, new CapsuleGeometry(0.05, 0.13, 6, 14), shell, 0, 0.17, 0.035, -0.22).scale.set(1.05, 1, 1.2);
    for (const [y, z] of [[0.12, -0.075], [0.175, -0.01], [0.225, -0.022]]) {
      const buckle = add(g, new TorusGeometry(0.052, 0.006, 6, 18, Math.PI), accent, 0, y, z, -Math.PI / 2 + 0.35);
      buckle.scale.set(1.04, 1.05, 1);
    }
    // Trouser leg up to the knee, closed on top: in a fall the skier looks straight down at it.
    add(g, new CylinderGeometry(0.066, 0.075, 0.06, 24), cuffFabric, 0, 0.25, -0.004, -0.3);
    add(g, new CapsuleGeometry(0.062, 0.16, 12, 28), cuffFabric, 0, 0.335, -0.034, -0.3).scale.set(1, 1, 1.12);
    return g;
  };

  const buildPole = (): Group => {
    const g = new Group();
    add(g, new CylinderGeometry(0.0085, 0.006, 1.2, 14), shaft, 0, -0.58, 0);
    for (const y of [-0.2, -0.235, -0.62]) add(g, new CylinderGeometry(0.0088, 0.0087, 0.012, 14), accent, 0, y, 0);
    add(g, new CylinderGeometry(0.0165, 0.0145, 0.15, 12), accent, 0, 0.05, 0);
    add(g, new SphereGeometry(0.0165, 14, 10), accent, 0, 0.122, 0);
    // Powder basket: a moulded ring on four spokes, dished towards the tip.
    add(g, new TorusGeometry(0.046, 0.0048, 8, 28), rubber, 0, -1.116, 0, Math.PI / 2).scale.z = 1.5;
    add(g, new CylinderGeometry(0.012, 0.009, 0.03, 12), rubber, 0, -1.108, 0);
    for (let i = 0; i < 4; i++) {
      const spoke = add(g, new CylinderGeometry(0.0032, 0.0046, 0.042, 6), rubber, 0, -1.112, 0);
      const a = (i * Math.PI) / 2 + 0.4;
      spoke.position.set(Math.cos(a) * 0.026, -1.112, Math.sin(a) * 0.026);
      spoke.lookAt(new Vector3(Math.cos(a), -1.18, Math.sin(a)));
      spoke.rotateX(Math.PI / 2);
    }
    add(g, new CylinderGeometry(0.006, 0.001, 0.06, 8), metal, 0, -1.19, 0);
    // Gloved hand: palm, four fingers wrapped round the grip, thumb, then the sleeve.
    add(g, new CapsuleGeometry(0.028, 0.05, 8, 18), glove, 0, 0.045, 0.026).scale.set(1.15, 1, 0.9);
    for (let i = 0; i < 4; i++) {
      add(g, new TorusGeometry(0.0265, 0.0135, 10, 22), glove, 0, 0.006 + i * 0.0245, 0.002, Math.PI / 2).scale.set(1.08, 1.12, 1);
    }
    add(g, new CapsuleGeometry(0.0135, 0.045, 6, 14), glove, 0.012, 0.1, 0.014, 0.9);
    add(g, new CylinderGeometry(0.04, 0.036, 0.055, 20), glove, 0, 0.046, 0.072, Math.PI / 2 - 0.15);
    add(g, new TorusGeometry(0.041, 0.006, 8, 24), accent, 0, 0.051, 0.1, -0.15);
    add(g, sleeve, cuffFabric, 0, 0.086, 0.38, Math.PI / 2 - 0.15);
    return g;
  };

  const root = new Group();
  const skiPivot = new Group();
  const leftSki = buildSki(3);
  const rightSki = buildSki(17);
  leftSki.position.x = -SKI_STANCE;
  rightSki.position.x = SKI_STANCE;
  skiPivot.add(leftSki, rightSki);
  const poleGroup = new Group();
  const leftPole = buildPole();
  const rightPole = buildPole();
  poleGroup.add(leftPole, rightPole);
  root.add(skiPivot, poleGroup);
  return { root, skiPivot, leftSki, rightSki, poleGroup, leftPole, rightPole };
}
