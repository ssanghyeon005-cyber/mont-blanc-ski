import { CanvasTexture, DataTexture, LinearMipmapLinearFilter, LinearFilter, RGBAFormat, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { fbm2D, tilePerlin, valueNoise2D } from '../core/noise';

type Rgb = readonly [number, number, number];
const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

const RED: Rgb = [208, 78, 36];
const BLACK: Rgb = [17, 20, 27];
const GREY: Rgb = [196, 203, 212];
const SNOW: Rgb = [232, 238, 246];

export interface SkiSkin {
  color: Texture;
  /** G = roughness, B = metalness, as three expects. */
  surface: Texture;
}

/**
 * Printed top sheet of a used freeride ski: contour lines of an invented mountain, scratches from the other
 * ski, and snow frozen on where nothing knocks it off. u runs across the ski, v from tail to tip.
 */
export function skiSkin(seed: number): SkiSkin {
  const w = 128;
  const h = 1024;
  const color = new Uint8Array(w * h * 4);
  const surface = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const v = j / h;
    for (let i = 0; i < w; i++) {
      const u = (i / w) * 2 - 1;
      // Work in centimetres, so nothing stretches along the ski.
      const x = u * 6.5;
      const y = v * 178;
      const hill = fbm2D(x * 0.075 + seed, y * 0.05, 4) * 13;
      const f = hill - Math.floor(hill);
      const line = 1 - smoothstep(0.03, 0.09, Math.min(f, 1 - f));
      const split = smoothstep(-0.6, 0.6, y - 141 + x * 0.9 + (valueNoise2D(x * 0.4, y * 0.3 + seed) - 0.5) * 5);
      const tail = 1 - smoothstep(-0.6, 0.6, y - 20 + x * 0.9);
      const field = Math.max(split, tail);
      let c = mix3(BLACK, RED, field);
      c = mix3(c, field > 0.5 ? BLACK : GREY, line * (field > 0.5 ? 0.24 : 0.26));
      // A pale stripe with the ragged look of screen printing.
      const stripe = smoothstep(0.35, 0.0, Math.abs(Math.abs(x - 1.2) - 1.1) - 0.25) * smoothstep(86, 90, y) * (1 - smoothstep(134, 137, y));
      c = mix3(c, GREY, stripe * 0.85);

      let rough = 0.3 + 0.12 * valueNoise2D(x * 1.7, y * 1.3);
      // Scratches: long, nearly straight, mostly near the edges.
      const s1 = Math.abs(valueNoise2D(x * 7 + y * 0.55, y * 0.045 + seed) - 0.5);
      const s2 = Math.abs(valueNoise2D(x * 9 - y * 0.8, y * 0.06 + 31 + seed) - 0.5);
      const scratch = (1 - smoothstep(0, 0.012, Math.min(s1, s2))) * smoothstep(0.35, 0.9, Math.abs(u) + valueNoise2D(x, y * 0.2) * 0.4);
      c = mix3(c, [150, 156, 164], scratch * 0.55);
      rough += scratch * 0.25;
      // Steel edge.
      const steel = smoothstep(0.9, 0.93, Math.abs(u));
      c = mix3(c, [126, 134, 145], steel);
      rough = lerp(rough, 0.34, steel);
      // Frozen spray: thick around the bindings, scattered crumbs elsewhere.
      const near = Math.exp(-(((y - 82) / 26) ** 2)) * 0.3 + smoothstep(0.55, 1, Math.abs(u)) * 0.12 + smoothstep(168, 178, y) * 0.1;
      const crumbs = fbm2D(x * 0.55 + seed * 3, y * 0.4, 4) * 0.62 + valueNoise2D(x * 3.1, y * 3.1) * 0.2 + valueNoise2D(x * 7, y * 7) * 0.18;
      const snow = smoothstep(0.66, 0.74, crumbs + near);
      c = mix3(c, SNOW, snow * 0.94);
      rough = lerp(rough, 0.95, snow);

      const p = (j * w + i) * 4;
      color.set([c[0], c[1], c[2], 255], p);
      surface.set([0, clamp(rough, 0, 1) * 255, steel * (1 - snow) * 200, 255], p);
    }
  }
  const make = (data: Uint8Array): DataTexture => {
    const t = new DataTexture(data as Uint8Array<ArrayBuffer>, w, h, RGBAFormat);
    t.magFilter = LinearFilter;
    t.minFilter = LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  const skin = { color: make(color), surface: make(surface) };
  skin.color.colorSpace = SRGBColorSpace;
  return skin;
}

/** Tiling height map for cloth or leather. */
export function weave(kind: 'ripstop' | 'leather'): Texture {
  const n = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(n, n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const v = j / n;
      let h: number;
      if (kind === 'ripstop') {
        const thread = Math.sin(u * Math.PI * 64) * Math.sin(v * Math.PI * 64) * 0.16;
        const grid = Math.max(1 - smoothstep(0, 0.012, Math.abs(((u * 4) % 1) - 0.5) / 4), 1 - smoothstep(0, 0.012, Math.abs(((v * 4) % 1) - 0.5) / 4));
        h = 0.45 + thread + grid * 0.28 + tilePerlin(u * 5, v * 5, 5, 5, 81) * 0.3;
      } else {
        const wu = u + tilePerlin(u * 9, v * 9, 9, 9, 82) * 0.03;
        h = 0.62 - Math.abs(tilePerlin(wu * 17, v * 17, 17, 17, 83)) * 0.7 - Math.abs(tilePerlin(wu * 37, v * 37, 37, 37, 84)) * 0.35;
      }
      const c = clamp(h, 0, 1) * 255;
      img.data.set([c, c, c, 255], (j * n + i) * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new CanvasTexture(canvas);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.anisotropy = 4;
  return t;
}
