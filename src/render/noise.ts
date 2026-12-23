import * as THREE from 'three';

/**
 * Tiling noise textures, generated once at start (no image files in the repo).
 * detail:  R soft clouds (fbm), G fine grain (fbm, high frequency), B cells (inverted Worley), A white noise
 * normals: RG normal of a soft bumpy surface, BA normal of a cracked rocky surface
 */
const N = 256;

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** periodic gradient noise with `period` cells across the texture */
function perlin(period: number, seed: number): (x: number, y: number) => number {
  const r = rng(seed);
  const gx = new Float32Array(period * period), gy = new Float32Array(period * period);
  for (let i = 0; i < period * period; i++) { const a = r() * Math.PI * 2; gx[i] = Math.cos(a); gy[i] = Math.sin(a); }
  const f = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (u, v) => {
    const x = u * period, y = v * period;
    const x0 = Math.floor(x), y0 = Math.floor(y), dx = x - x0, dy = y - y0;
    const g = (ix: number, iy: number, ex: number, ey: number) => { const i = ((iy % period + period) % period) * period + ((ix % period + period) % period); return gx[i] * ex + gy[i] * ey; };
    const sx = f(dx), sy = f(dy);
    const a = g(x0, y0, dx, dy), b = g(x0 + 1, y0, dx - 1, dy), c = g(x0, y0 + 1, dx, dy - 1), d = g(x0 + 1, y0 + 1, dx - 1, dy - 1);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
}

function fbmTile(base: number, octaves: number, seed: number, gain = 0.5): Float32Array {
  const out = new Float32Array(N * N);
  let amp = 1, p = base;
  for (let o = 0; o < octaves && p <= N / 2; o++) {
    const n = perlin(p, seed + o * 101);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) out[y * N + x] += n(x / N, y / N) * amp;
    amp *= gain; p *= 2;
  }
  return normalise(out);
}

function normalise(a: Float32Array): Float32Array {
  let lo = Infinity, hi = -Infinity;
  for (const v of a) { if (v < lo) lo = v; if (v > hi) hi = v; }
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - lo) / (hi - lo);
  return a;
}

/** periodic Worley noise: 1 at cell centres, 0 at cell borders (F2 − F1 when `edges`) */
function worley(cells: number, seed: number, edges = false): Float32Array {
  const r = rng(seed);
  const px = new Float32Array(cells * cells), py = new Float32Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) { px[i] = r(); py[i] = r(); }
  const out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = (x / N) * cells, v = (y / N) * cells, cx = Math.floor(u), cy = Math.floor(v);
    let f1 = 9, f2 = 9;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const k = ((cy + j + cells) % cells) * cells + ((cx + i + cells) % cells);
      const d = Math.hypot(cx + i + px[k] - u, cy + j + py[k] - v);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    out[y * N + x] = edges ? f2 - f1 : 1 - f1;
  }
  return normalise(out);
}

function normalsOf(h: Float32Array, k: number, out: Uint8Array, ch: number) {
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const l = h[y * N + ((x + N - 1) % N)], r = h[y * N + ((x + 1) % N)], u = h[((y + N - 1) % N) * N + x], d = h[((y + 1) % N) * N + x];
    let nx = (l - r) * k, ny = (u - d) * k;
    const len = Math.hypot(nx, ny, 1); nx /= len; ny /= len;
    out[(y * N + x) * 4 + ch] = Math.round((nx * 0.5 + 0.5) * 255);
    out[(y * N + x) * 4 + ch + 1] = Math.round((ny * 0.5 + 0.5) * 255);
  }
}

function tex(data: Uint8Array): THREE.DataTexture {
  const t = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
  return t;
}

let cached: { detail: THREE.DataTexture; normals: THREE.DataTexture } | null = null;
export function noiseTextures() {
  if (cached) return cached;
  const soft = fbmTile(4, 5, 11), grain = fbmTile(24, 3, 29, 0.6), cells = worley(9, 41), cracks = worley(7, 57, true), mid = fbmTile(8, 5, 71, 0.55);
  const white = rng(5);
  const d = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    d[i * 4] = soft[i] * 255; d[i * 4 + 1] = grain[i] * 255; d[i * 4 + 2] = cells[i] * 255; d[i * 4 + 3] = white() * 255;
  }
  const n = new Uint8Array(N * N * 4);
  const bumpy = new Float32Array(N * N), rock = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) { bumpy[i] = mid[i] * 0.75 + grain[i] * 0.25; rock[i] = Math.min(1, cracks[i] * 2.2) * 0.55 + mid[i] * 0.45; }
  normalsOf(bumpy, 7, n, 0); normalsOf(rock, 7, n, 2);
  cached = { detail: tex(d), normals: tex(n) };
  return cached;
}
