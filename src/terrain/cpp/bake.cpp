// The terrain bake of heightBake.ts in C++, compiled to WebAssembly (npm run build-wasm).
// Step for step the same arithmetic as the TypeScript, which stays as the fallback: change both together,
// tests/bakeWasm.test.ts compares them. Work is done in double, grids are stored in float, as in JavaScript.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>

namespace {

constexpr double PI = 3.14159265358979323846;
constexpr double RAD2DEG = 180.0 / PI;

/** Grid without the zero fill of std::vector; freed as soon as a step is done with it. */
using Grid = std::unique_ptr<float[]>;
Grid makeGrid(size_t n) { return Grid(new float[n]); }

inline double clamp(double v, double lo, double hi) { return v < lo ? lo : v > hi ? hi : v; }
inline double smoothstep(double e0, double e1, double x) {
  const double t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}
inline double length(double a, double b) { return std::sqrt(a * a + b * b); }

// ---- noise.ts ------------------------------------------------------------------------------

inline double hash2(int32_t ix, int32_t iz) {
  uint32_t n = uint32_t(ix) * 374761393u + uint32_t(iz) * 668265263u;
  n = (n ^ (n >> 13)) * 1274126177u;
  return (n ^ (n >> 16)) / 4294967296.0;
}

inline double valueNoise(double x, double z) {
  const double flx = std::floor(x), flz = std::floor(z);
  const int32_t ix = int32_t(flx), iz = int32_t(flz);
  const double fx = x - flx, fz = z - flz;
  const double ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const double a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

double fbm(double x, double z, int octaves) {
  double sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (int i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq * 0.8 - z * freq * 0.6, x * freq * 0.6 + z * freq * 0.8) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

double ridgedFbm(double x, double z, int octaves) {
  double sum = 0, amp = 0.52, freq = 1, weight = 1, norm = 0;
  for (int i = 0; i < octaves; i++) {
    const double rx = x * freq * 0.8 - z * freq * 0.6 + i * 19.7;
    const double rz = x * freq * 0.6 + z * freq * 0.8 - i * 13.3;
    double n = 1 - std::abs(valueNoise(rx, rz) * 2 - 1);
    n = n * n * weight;
    weight = clamp(n * 1.85, 0.25, 1);
    sum += n * amp;
    norm += amp;
    amp *= 0.48;
    freq *= 2.08;
  }
  return sum / norm;
}

// ---- gullies.ts ----------------------------------------------------------------------------

constexpr int STEPS = 1024, JITTER = 256;
float COS[STEPS + 1], SIN[STEPS + 1], JX[JITTER * JITTER], JZ[JITTER * JITTER];

void fillTables() {
  for (int i = 0; i <= STEPS; i++) {
    COS[i] = float(std::cos(double(i) / STEPS * PI * 2));
    SIN[i] = float(std::sin(double(i) / STEPS * PI * 2));
  }
  for (int j = 0; j < JITTER; j++) {
    for (int i = 0; i < JITTER; i++) {
      JX[j * JITTER + i] = float(0.15 + 0.7 * hash2(i + 701, j));
      JZ[j * JITTER + i] = float(0.15 + 0.7 * hash2(i, j + 907));
    }
  }
}

struct Gully { double h, dx, dz; };

inline Gully gullies(double x, double z, double gx, double gz) {
  double len = length(gx, gz);
  if (len == 0) len = 1;
  const double sx = -gz / len, sz = gx / len;
  const double flx = std::floor(x), flz = std::floor(z);
  const int ix = int(flx), iz = int(flz);
  const double fx = x - flx, fz = z - flz;
  double h = 0, d = 0, sum = 1e-6;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      const int k = ((iz + j) & (JITTER - 1)) * JITTER + ((ix + i) & (JITTER - 1));
      const double rx = fx - i - JX[k], rz = fz - j - JZ[k];
      const double r2 = rx * rx + rz * rz;
      if (r2 >= 1.44) continue;
      const double e = 1 - r2 / 1.44, w = e * e * e;
      double t = rx * sx + rz * sz;
      t = (t - std::floor(t)) * STEPS;
      h += w * COS[int(t)];
      d -= w * SIN[int(t)];
      sum += w;
    }
  }
  const double slope = d / sum * PI * 2;
  return {h / sum, slope * sx, slope * sz};
}

// ---- heightBake.ts -------------------------------------------------------------------------

Grid despeckle(const float* elev, int width, int height) {
  const size_t n = size_t(width) * height;
  int ring[16];
  for (int k = 0; k < 16; k++) {
    // floor(v + 0.5) is how JavaScript rounds
    ring[k] = int(std::floor(3 * std::sin(k * PI / 8) + 0.5)) * width + int(std::floor(3 * std::cos(k * PI / 8) + 0.5));
  }
  Grid calm = makeGrid(n);
  std::copy(elev, elev + n, calm.get());
  for (int y = 3; y < height - 3; y++) {
    for (int x = 3; x < width - 3; x++) {
      const int i = y * width + x;
      const double limit = double(elev[i]) - 2;
      bool clear = true;
      double around = -INFINITY;
      for (int k = 0; clear && k < 16; k++) {
        around = std::max(around, double(elev[i + ring[k]]));
        clear = around < limit;
      }
      if (clear) calm[i] = float(around + 2);
    }
  }
  const auto pass = [&](const float* src, int step, bool alongX) {
    Grid out = makeGrid(n);
    const int last = (alongX ? width : height) - 1;
    for (int y = 0; y < height; y++) {
      for (int x = 0; x < width; x++) {
        const int i = y * width + x, c = alongX ? x : y;
        const double h = src[i];
        out[i] = c < 2 || c > last - 2
          ? src[i]
          : float((double(src[i - 2 * step]) + src[i + 2 * step] + 4 * (double(src[i - step]) + src[i + step]) + 6 * h) / 16);
      }
    }
    return out;
  };
  return pass(pass(calm.get(), 1, true).get(), width, false);
}

void splineTable(const double* at, int size, int last, int* index, float* weight) {
  for (int i = 0; i < size; i++) {
    const double fl = std::floor(at[i]), t = at[i] - fl, s = 1 - t;
    const double w[4] = {
      (s * s * s) / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * s * s * s - 6 * s * s + 4) / 6, (t * t * t) / 6,
    };
    for (int k = 0; k < 4; k++) {
      index[i * 4 + k] = int(clamp(fl - 1 + k, 0, last));
      weight[i * 4 + k] = float(w[k]);
    }
  }
}

/** `px`, `py`: where each column and row of the grid lies in the mosaic, in pixels. */
Grid resample(const float* source, int width, int height, const double* px, const double* py, int size) {
  const Grid elev = despeckle(source, width, height);
  const auto cols = std::make_unique<int[]>(size * 4), rows = std::make_unique<int[]>(size * 4);
  const auto colW = std::make_unique<float[]>(size * 4), rowW = std::make_unique<float[]>(size * 4);
  splineTable(px, size, width - 1, cols.get(), colW.get());
  splineTable(py, size, height - 1, rows.get(), rowW.get());
  Grid tmp = makeGrid(size_t(size) * height);
  for (int y = 0; y < height; y++) {
    const float* line = &elev[y * width];
    for (int i = 0; i < size; i++) {
      double sum = 0;
      for (int k = 0; k < 4; k++) sum += double(line[cols[i * 4 + k]]) * colW[i * 4 + k];
      tmp[y * size + i] = float(sum);
    }
  }
  Grid out = makeGrid(size_t(size) * size);
  std::fill_n(out.get(), size_t(size) * size, 0.0f);
  for (int j = 0; j < size; j++) {
    for (int k = 0; k < 4; k++) {
      const float* src = &tmp[rows[j * 4 + k] * size];
      const double w = rowW[j * 4 + k];
      float* to = &out[j * size];
      for (int i = 0; i < size; i++) to[i] = float(to[i] + src[i] * w);
    }
  }
  return out;
}

Grid boxBlur(const float* src, int size, int r) {
  const auto pass = [&](const float* from, int step, int line) {
    Grid to = makeGrid(size_t(size) * size);
    for (int a = 0; a < size; a++) {
      const float* o = from + a * line;
      float* d = &to[a * line];
      double sum = double(o[0]) * (r + 1);
      for (int k = 1; k <= r; k++) sum += o[std::min(size - 1, k) * step];
      for (int b = 0; b < size; b++) {
        d[b * step] = float(sum / (2 * r + 1));
        sum += double(o[std::min(size - 1, b + r + 1) * step]) - o[std::max(0, b - r) * step];
      }
    }
    return to;
  };
  return pass(pass(src, 1, size).get(), size, 1);
}

Grid sharpenRidges(const float* h, int size, double span) {
  const double cell = span / size;
  const int r = std::max(1, int(std::floor(26 / cell + 0.5)));
  const Grid low = boxBlur(boxBlur(h, size, r).get(), size, r);
  Grid out = makeGrid(size_t(size) * size);
  for (int j = 0; j < size; j++) {
    const int row = j * size, jU = std::min(size - 1, j + r) * size, jD = std::max(0, j - r) * size;
    for (int i = 0; i < size; i++) {
      const double gx = double(h[row + std::min(size - 1, i + r)]) - h[row + std::max(0, i - r)];
      const double gz = double(h[jU + i]) - h[jD + i];
      const double d = double(h[row + i]) - low[row + i];
      const double steep = std::max(length(gx, gz) / (2 * r * cell), std::abs(d) / (r * cell * 0.33));
      out[row + i] = float(h[row + i] + clamp(d * (d > 0 ? 1.5 : 0.5), -12, 45) * smoothstep(0.5, 1.05, steep));
    }
  }
  return out;
}

inline double slopeDeg(double gx, double gz) { return std::atan(length(gx, gz)) * RAD2DEG; }

Grid addMidScaleRelief(const float* h, int size, double span, double strength, double wind) {
  Grid out = makeGrid(size_t(size) * size);
  const double cell = span / size, cw = std::cos(wind), sw = std::sin(wind);
  const int rockOctaves = int(clamp(std::floor(std::log2(210 / (cell * 3))), 2, 5));
  for (int j = 0; j < size; j++) {
    const double z = ((j + 0.5) / size - 0.5) * span;
    const int row = j * size, jU = std::min(size - 1, j + 1) * size, jD = std::max(0, j - 1) * size;
    for (int i = 0; i < size; i++) {
      const double x = ((i + 0.5) / size - 0.5) * span;
      const double gx = (double(h[row + std::min(size - 1, i + 1)]) - h[row + std::max(0, i - 1)]) / (2 * cell);
      const double gz = (double(h[jU + i]) - h[jD + i]) / (2 * cell);
      const double slope = slopeDeg(gx, gz);
      const double rock = smoothstep(33, 47, slope), snow = 1 - smoothstep(30, 42, slope);
      double d = 0;
      if (snow > 0) {
        const double swell = (fbm(x / 118 + 3.7, z / 118 - 9.2, 3) - 0.5) * 7.2;
        const double along = (x * cw + z * sw) / 96, across = (-x * sw + z * cw) / 31;
        const double n = valueNoise(along + 31.4, across + swell * 0.09 - 12.6);
        const double drift = (1 - std::abs(n * 2 - 1)) * 1.15;
        d += (swell + drift * smoothstep(0.3, 0.65, valueNoise(x / 210 + 5, z / 210 - 8))) * snow;
      }
      if (rock > 0) {
        const double wx = x + (valueNoise(x / 90 + 7, z / 90) - 0.5) * 60;
        const double wz = z + (valueNoise(x / 90, z / 90 + 7) - 0.5) * 60;
        d += (ridgedFbm(wx / 105, wz / 105, rockOctaves) - 0.36) * 46 * rock;
      }
      out[row + i] = float(h[row + i] + d * strength);
    }
  }
  return out;
}

constexpr double GULLY_SPACING = 132;

void carveGullies(const float* h, int size, double span, float* out) {
  const double cell = span / size;
  const int r = std::max(1, int(std::floor(12 / cell + 0.5)));
  const double spacing = std::max(GULLY_SPACING, cell * 14);
  const int octaves = int(clamp(std::floor(std::log2(spacing / (cell * 3.2))) + 1, 1, 4));
  for (int j = 0; j < size; j++) {
    const double z = ((j + 0.5) / size - 0.5) * span;
    const int row = j * size, jU = std::min(size - 1, j + r) * size, jD = std::max(0, j - r) * size;
    for (int i = 0; i < size; i++) {
      double gx = (double(h[row + std::min(size - 1, i + r)]) - h[row + std::max(0, i - r)]) / (2 * r * cell);
      double gz = (double(h[jU + i]) - h[jD + i]) / (2 * r * cell);
      const double steep = length(gx, gz);
      out[row + i] = h[row + i];
      const double strength = smoothstep(0.3, 0.95, steep);
      if (strength <= 0) continue;
      const double x = ((i + 0.5) / size - 0.5) * span;
      const double patch = 0.35 + 0.9 * smoothstep(0.25, 0.75, valueNoise(x / 340 + 11.3, z / 340 - 4.7));
      const double wall = smoothstep(0.8, 1.25, steep);
      double amp = (0.034 + 0.05 * wall) * strength * patch, wave = spacing, d = 0;
      for (int o = 0; o < octaves; o++) {
        const Gully g = gullies(x / wave + o * 17.3, z / wave - o * 9.1, gx, gz);
        const double rib = wall * (o == 0 ? 1 : o == 1 ? 0.45 : 0);
        const double k = 1 - wall - 2 * rib * (g.h > 0 ? 1 : g.h < 0 ? -1 : 0);
        d += ((1 - wall) * g.h + rib * (0.7 - 2 * std::abs(g.h))) * amp * wave;
        gx += g.dx * amp * k;
        gz += g.dz * amp * k;
        wave *= 0.5;
        amp *= 0.86;
      }
      out[row + i] = float(out[row + i] + d);
    }
  }
}

/** `peaks`: x, z, altitude of each. */
void restoreSummits(float* h, int size, double span, const double* peaks, int count) {
  const double cell = span / size;
  const int reach = int(std::ceil(600 / cell)), search = int(std::ceil(200 / cell));
  for (int n = 0; n < count; n++) {
    const double ci = std::floor((peaks[n * 3] / span + 0.5) * size - 0.5 + 0.5);
    const double cj = std::floor((peaks[n * 3 + 1] / span + 0.5) * size - 0.5 + 0.5);
    if (ci < reach || cj < reach || ci >= size - reach || cj >= size - reach) continue;
    int top = int(cj) * size + int(ci);
    for (int j = int(cj) - search; j <= int(cj) + search; j++) {
      for (int i = int(ci) - search; i <= int(ci) + search; i++) if (h[j * size + i] > h[top]) top = j * size + i;
    }
    const int ti = top % size, tj = top / size;
    const double missing = peaks[n * 3 + 2] - h[top];
    for (int j = std::max(0, tj - reach); j <= std::min(size - 1, tj + reach); j++) {
      for (int i = std::max(0, ti - reach); i <= std::min(size - 1, ti + reach); i++) {
        const double d = length(i - ti, j - tj) * cell, q = d / 260;
        h[j * size + i] = float(h[j * size + i] + missing * std::exp(-(q * q)) * (1 - smoothstep(450, 600, d)));
      }
    }
  }
}

/** Open sky on a half-resolution grid. */
Grid skyVisibility(const float* h, int size, double span) {
  constexpr double DIRS[8][2] = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {0.7, 0.7}, {-0.7, 0.7}, {0.7, -0.7}, {-0.7, -0.7}};
  constexpr int DISTS[5] = {3, 8, 20, 48, 110};
  const double cell = span / size;
  // The sample points lie at the same whole offsets everywhere (rounded as JavaScript does).
  int di[8][5], dj[8][5];
  for (int a = 0; a < 8; a++) {
    for (int b = 0; b < 5; b++) {
      di[a][b] = int(std::floor(DIRS[a][0] * DISTS[b] + 0.5));
      dj[a][b] = int(std::floor(DIRS[a][1] * DISTS[b] + 0.5));
    }
  }
  const int n = size / 2;
  Grid vis = makeGrid(size_t(n) * n);
  for (int j = 0; j < n; j++) {
    for (int i = 0; i < n; i++) {
      const int ci = i * 2, cj = j * 2;
      const double hc = h[cj * size + ci];
      double occ = 0;
      for (int a = 0; a < 8; a++) {
        double maxTan = 0;
        for (int b = 0; b < 5; b++) {
          const int si = ci + di[a][b], sj = cj + dj[a][b];
          if (si < 0 || sj < 0 || si >= size || sj >= size) break;
          maxTan = std::max(maxTan, (h[sj * size + si] - hc) / (DISTS[b] * cell));
        }
        occ += (maxTan * maxTan) / (1 + maxTan * maxTan);
      }
      vis[j * n + i] = float(1 - occ / 8);
    }
  }
  return vis;
}

// ---- surface.ts, half.ts -------------------------------------------------------------------

inline void surfaceMasks(double x, double z, double y, double slope, double curv, uint8_t* out) {
  const double wind = clamp(
    valueNoise(x * 0.0045 + 3.1, z * 0.0045 - 5.7) * 0.72 + valueNoise(x * 0.019 - 8.3, z * 0.019 + 2.9) * 0.28, 0, 1);
  const double exposed = clamp(curv * 9, -0.5, 0.5);
  const double cap = 1 - smoothstep(8670, 8760, y);
  const double rock = cap * smoothstep(43, 49,
    slope + exposed * 7 + (wind - 0.5) * 6 + smoothstep(0.03, 0.12, curv) * smoothstep(24, 36, slope) * 10);
  const double ice = smoothstep(32.5, 38, slope + (wind - 0.5) * 13 + exposed * 5 + smoothstep(7000, 7800, y) * 1.5) * (1 - rock);
  const double lowAltitude = (1 - smoothstep(5300, 5550, y)) * smoothstep(9.5, 14, slope);
  const double windScoured = smoothstep(17, 25, slope + exposed * 8) * smoothstep(0.36, 0.52, wind + exposed * 0.25);
  const double crust = clamp(std::max(lowAltitude, windScoured), 0, 1) * (1 - ice) * (1 - rock);
  out[0] = uint8_t(crust * 255);
  out[1] = uint8_t(ice * 255);
  out[2] = uint8_t(rock * 255);
  out[3] = uint8_t(wind * 255);
}

inline uint16_t toHalf(double value) {
  const float f = float(value);
  uint32_t bits;
  std::memcpy(&bits, &f, 4);
  const uint32_t sign = (bits >> 16) & 0x8000;
  const int exp = int((bits >> 23) & 0xff) - 112;
  if (exp <= 0) {
    if (exp < -10) return uint16_t(sign);
    return uint16_t(sign | (((bits & 0x7fffff) | 0x800000) >> (14 - exp)));
  }
  if (exp >= 31) return uint16_t(sign | 0x7bff);
  return uint16_t(sign | (uint32_t(exp) << 10) | ((bits & 0x7fffff) >> 13));
}

}  // namespace

extern "C" {

__attribute__((export_name("alloc"))) void* alloc(size_t bytes) { return std::malloc(bytes); }

__attribute__((export_name("bake"))) void bake(
  const float* elev, int width, int height, const double* px, const double* py, int size, double span, double strength,
  double wind, const double* peaks, int peakCount, float* heights, uint16_t* gradient, uint8_t* masks) {
  fillTables();
  {
    Grid h = resample(elev, width, height, px, py, size);
    h = sharpenRidges(h.get(), size, span);
    h = addMidScaleRelief(h.get(), size, span, strength, wind);
    if (strength > 0) carveGullies(h.get(), size, span, heights);
    else std::copy_n(h.get(), size_t(size) * size, heights);
  }
  restoreSummits(heights, size, span, peaks, peakCount);
  const Grid vis = skyVisibility(heights, size, span);

  const double cell = span / size;
  const int n = size / 2;
  for (int j = 0; j < size; j++) {
    const double z = ((j + 0.5) / size - 0.5) * span;
    const int jU = std::min(size - 1, j + 1), jD = std::max(0, j - 1);
    const double fj = std::min(j / 2.0, n - 1.001);
    const int j0 = int(fj);
    const double tz = fj - j0;
    for (int i = 0; i < size; i++) {
      const double x = ((i + 0.5) / size - 0.5) * span;
      const int iR = std::min(size - 1, i + 1), iL = std::max(0, i - 1);
      const double h = heights[j * size + i], hR = heights[j * size + iR], hL = heights[j * size + iL];
      const double hU = heights[jU * size + i], hD = heights[jD * size + i];
      const double gx = (hR - hL) / ((iR - iL) * cell), gz = (hU - hD) / ((jU - jD) * cell);
      const double curv = (4 * h - hL - hR - hU - hD) / (cell * cell);
      const double fi = std::min(i / 2.0, n - 1.001);
      const int i0 = int(fi), k = j0 * n + i0;
      const double tx = fi - i0;
      const double sky = (vis[k] * (1 - tx) + vis[k + 1] * tx) * (1 - tz) + (vis[k + n] * (1 - tx) + vis[k + n + 1] * tx) * tz;
      uint16_t* g = gradient + size_t(j * size + i) * 4;
      g[0] = toHalf(gx);
      g[1] = toHalf(gz);
      g[2] = toHalf(sky);
      g[3] = toHalf(clamp(curv * 14, -1, 1));
      surfaceMasks(x, z, h, slopeDeg(gx, gz), curv, masks + size_t(j * size + i) * 4);
    }
  }
}

}
