const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);

/** Decode an IEEE 754 half float. */
export function fromHalf(h: number): number {
  const exp = (h >>> 10) & 0x1f;
  const mant = h & 0x3ff;
  const v = exp === 0 ? mant * 2 ** -24 : (1 + mant / 1024) * 2 ** (exp - 15);
  return h & 0x8000 ? -v : v;
}

/** Encode a number as IEEE 754 half float (enough precision for gradients and masks). */
export function toHalf(value: number): number {
  f32[0] = value;
  const bits = u32[0];
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 112;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const mant = (bits & 0x7fffff) | 0x800000;
    return sign | (mant >> (14 - exp));
  }
  if (exp >= 31) return sign | 0x7bff; // clamp to the largest finite half
  return sign | (exp << 10) | ((bits & 0x7fffff) >> 13);
}
