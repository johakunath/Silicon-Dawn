import * as THREE from 'three';
import { BIOME, LEVEL_H, World } from '../sim/world';
import { valueNoise } from '../sim/rng';
import { worldMaterial } from './fx';
import { SEABED_Y } from './terrain';

/**
 * Sculpted land. Gameplay stays on flat terraces per tile; the picture is built from the smooth outline of
 * each terrace level (marching squares on a quarter-tile grid), with a rounded edge, layered cliffs and
 * beaches that slope into the water. Colour and relief come from the shader, so there are no tile patches.
 */
const R = 4; // grid cells per tile
const col = (hex: string) => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)},${c.g.toFixed(4)},${c.b.toFixed(4)})`; };

/** outline threshold per level (the beach reaches a little further out) */
const thr = (k: number) => (k === 1 ? 0.475 : 0.5);

export interface LandField {
  /** smooth 0..1 "is at least level k here" */
  f(k: number, px: number, pz: number): number;
}

export function landField(w: World): LandField {
  const S = w.size;
  const at = (x: number, z: number, k: number) => (x < 0 || z < 0 || x >= S || z >= S ? 0 : w.level[z * S + x] >= k ? 1 : 0);
  return {
    f(k, px, pz) {
      // wobble the outline so it does not follow the tile grid (tile centres never change level)
      const amp = k === 1 ? 0.3 : 0.2;
      const a = valueNoise(px * 0.85, pz * 0.85, w.seed + 501) - 0.5, b = valueNoise(px * 0.85 + 31.7, pz * 0.85, w.seed + 502) - 0.5;
      const c = valueNoise(px * 2.6, pz * 2.6, w.seed + 503) - 0.5, d = valueNoise(px * 2.6, pz * 2.6 + 17.3, w.seed + 504) - 0.5;
      const u = px - 0.5 + a * amp + c * 0.13, v = pz - 0.5 + b * amp + d * 0.13;
      const x0 = Math.floor(u), z0 = Math.floor(v), fx = u - x0, fz = v - z0;
      const q = at(x0, z0, k) * (1 - fx) + at(x0 + 1, z0, k) * fx, r = at(x0, z0 + 1, k) * (1 - fx) + at(x0 + 1, z0 + 1, k) * fx;
      const v0 = q * (1 - fz) + r * fz;
      if (k <= 2 || v0 <= 0) return v0;
      // where land drops several levels at once: mostly one tall cliff, in places broken up by ledges
      const ledge = valueNoise(px * 0.42 + 9.1, pz * 0.42, w.seed + 505);
      return Math.max(0, v0 - (k - 2) * 0.045 * Math.min(1, Math.max(0, (ledge - 0.5) * 5)));
    },
  };
}

class Buf {
  pos: number[] = []; nor: number[] = []; g: number[] = [];
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, top: number, kind: number, edge: number) {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz); this.g.push(top, kind, edge);
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('aG', new THREE.Float32BufferAttribute(this.g, 3));
    g.computeBoundingSphere();
    return g;
  }
}

/** cross-section of an edge, from the terrace top outward: [offset along the outward normal, height below the top] */
const CLIFF: [number, number][] = [[-0.09, 0], [-0.025, 0.03], [0.0, 0.1], [0.035, 0.32], [0.05, 0.62]];
const BEACH: [number, number][] = [[-0.16, 0], [-0.02, 0.05], [0.14, 0.2], [0.34, 0.47], [0.52, 0.76], [0.78, 1.25], [1.05, 1.6]];

/** up: how many higher terraces share this outline (one tall cliff) */
interface Pt { x: number; z: number; nx: number; nz: number; j: number; up: number }

/** the land comes in chunks of this many tiles, so the camera and the shadow pass skip what is out of view */
const CHUNK = 32;

function buildGeometry(w: World): { tops: THREE.BufferGeometry[]; walls: THREE.BufferGeometry[] } {
  const S = w.size, N = S * R, W = N + 1;
  const field = landField(w);
  const cache: (Float32Array | undefined)[] = [];
  const F = (k: number, i: number, j: number) => {
    const c = (cache[k] ??= new Float32Array(W * W).fill(-1));
    const id = j * W + i;
    if (c[id] < 0) c[id] = field.f(k, i / R, j / R);
    return c[id];
  };
  const lv = (x: number, z: number) => (x < 0 || z < 0 || x >= S || z >= S ? 0 : w.level[z * S + x]);
  const lo = new Uint8Array(S * S), hi = new Uint8Array(S * S);
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    let a = 9, b = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const l = lv(x + dx, z + dz); a = Math.min(a, l); b = Math.max(b, l); }
    lo[z * S + x] = a; hi[z * S + x] = b;
  }
  const mixed = (x: number, z: number) => x >= 0 && z >= 0 && x < S && z < S && lo[z * S + x] !== hi[z * S + x];
  const chunks: { tops: Buf; walls: Buf }[] = [];
  let tops!: Buf, walls!: Buf; // of the chunk being built

  const crossings = new Map<number, Pt>();
  /** point where level k's outline crosses the grid edge between two nodes */
  const cross = (k: number, i0: number, j0: number, i1: number, j1: number): Pt => {
    if (i1 < i0 || j1 < j0) { let t = i0; i0 = i1; i1 = t; t = j0; j0 = j1; j1 = t; }
    const key = (((j0 * W + i0) * 2 + (i1 > i0 ? 1 : 0)) * 8) + k;
    let p = crossings.get(key);
    if (!p) {
      const a = F(k, i0, j0) - thr(k), b = F(k, i1, j1) - thr(k);
      const t = Math.min(0.98, Math.max(0.02, a / (a - b)));
      const x = (i0 + (i1 - i0) * t) / R, z = (j0 + (j1 - j0) * t) / R, e = 0.1;
      let nx = field.f(k, x - e, z) - field.f(k, x + e, z), nz = field.f(k, x, z - e) - field.f(k, x, z + e);
      const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      let up = 0; const hx = x - nx * 0.12, hz = z - nz * 0.12;
      if (k > 1) while (k + up < 6 && field.f(k + up + 1, hx, hz) > thr(k + up + 1)) up++;
      p = { x, z, nx, nz, up, j: valueNoise(x * 3.1, z * 3.1, w.seed + 77 + k) - 0.5 };
      crossings.set(key, p);
    }
    return p;
  };

  const wall = (k: number, a: Pt, b: Pt) => {
    const h = k * LEVEL_H, beach = k === 1;
    const prof = beach ? BEACH : CLIFF, kind = beach ? 2 : 1;
    const row = (p: Pt, q: number) => {
      const [o, d] = prof[q];
      // chunky rock: the face moves in and out a little, more in the middle
      const jut = beach ? 0 : p.j * (q === 2 ? 0.07 : q === 3 ? 0.11 : q === 4 ? 0.05 : 0);
      // the foot of a tall cliff stands further out than its top
      const u = q === 0 ? 0 : Math.min(0.2, p.up * 0.05);
      return [p.x + p.nx * (o + jut + u), h - d, p.z + p.nz * (o + jut + u)] as const;
    };
    const nrm = (p: Pt, q: number) => {
      const s = (i: number) => { const [o0, d0] = prof[i], [o1, d1] = prof[i + 1]; const l = Math.hypot(o1 - o0, d1 - d0); return [(d1 - d0) / l, (o1 - o0) / l]; };
      const u = q > 0 ? s(q - 1) : [0, 1], v = q < prof.length - 1 ? s(q) : u;
      let out = u[0] + v[0], up = u[1] + v[1]; const l = Math.hypot(out, up); out /= l; up /= l;
      return [p.nx * out, up, p.nz * out] as const;
    };
    for (let q = 0; q < prof.length - 1; q++) {
      const at = row(a, q), bt = row(b, q), ab = row(a, q + 1), bb = row(b, q + 1);
      const nat = nrm(a, q), nbt = nrm(b, q), nab = nrm(a, q + 1), nbb = nrm(b, q + 1);
      // height of the ground above the rock: grass hangs over the top of a tall cliff only
      const ha = h + a.up * LEVEL_H, hb = h + b.up * LEVEL_H, ka = q === 0 && !a.up ? 0 : kind, kb = q === 0 && !b.up ? 0 : kind;
      const ea = q === 0 && !a.up ? 1 : 0, eb = q === 0 && !b.up ? 1 : 0;
      walls.v(...bt, ...nbt, hb, kb, 1); walls.v(...at, ...nat, ha, ka, 1); walls.v(...ab, ...nab, ha, kind, ea);
      walls.v(...bt, ...nbt, hb, kb, 1); walls.v(...ab, ...nab, ha, kind, ea); walls.v(...bb, ...nbb, hb, kind, eb);
    }
  };

  const inset = -CLIFF[0][0], insetB = -BEACH[0][0];
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    ({ tops, walls } = (chunks[Math.floor(z / CHUNK) * Math.ceil(S / CHUNK) + Math.floor(x / CHUNK)] ??= { tops: new Buf(), walls: new Buf() }));
    const a = lo[z * S + x], b = hi[z * S + x];
    if (a === b) {
      if (a === 0) continue;
      // flat all around: one fan, with extra border points where a neighbour is subdivided (no cracks)
      const h = a * LEVEL_H, pts: [number, number][] = [];
      const side = (nx: number, nz: number, x0: number, z0: number, x1: number, z1: number) => {
        pts.push([x0, z0]);
        if (mixed(nx, nz)) for (let q = 1; q < R; q++) pts.push([x0 + ((x1 - x0) * q) / R, z0 + ((z1 - z0) * q) / R]);
      };
      side(x - 1, z, x, z, x, z + 1); side(x, z + 1, x, z + 1, x + 1, z + 1); side(x + 1, z, x + 1, z + 1, x + 1, z); side(x, z - 1, x + 1, z, x, z);
      if (pts.length === 4) {
        for (const i of [0, 1, 2, 0, 2, 3]) tops.v(pts[i][0], h, pts[i][1], 0, 1, 0, h, 0, 0);
      } else for (let i = 0; i < pts.length; i++) {
        const p = pts[i], q = pts[(i + 1) % pts.length];
        tops.v(x + 0.5, h, z + 0.5, 0, 1, 0, h, 0, 0); tops.v(p[0], h, p[1], 0, 1, 0, h, 0, 0); tops.v(q[0], h, q[1], 0, 1, 0, h, 0, 0);
      }
      continue;
    }
    for (let cj = z * R; cj < z * R + R; cj++) for (let ci = x * R; ci < x * R + R; ci++) {
      const nodes: [number, number][] = [[ci, cj], [ci, cj + 1], [ci + 1, cj + 1], [ci + 1, cj]];
      for (let k = Math.max(1, a); k <= b; k++) {
        const v = nodes.map(([i, j]) => (k <= a ? 1 : F(k, i, j) - thr(k)));
        if (v.every((q) => q < 0)) continue; // the beach outline wobbles more, so higher levels can still cross this cell
        if (k < b && nodes.every(([i, j]) => F(k + 1, i, j) > thr(k + 1) + 0.2)) continue; // buried under the next terrace
        const h = k * LEVEL_H;
        // darker ground right below the next cliff
        const occ = (i: number, j: number) => (k < b ? -Math.min(1, F(k + 1, i, j) / thr(k + 1)) : 0);
        const poly: { x: number; z: number; e: number }[] = [];
        let exit: Pt | null = null, first: Pt | null = null;
        const segs: [Pt, Pt][] = [];
        const ins = k === 1 ? insetB : inset;
        for (let q = 0; q < 4; q++) {
          const [i0, j0] = nodes[q], [i1, j1] = nodes[(q + 1) % 4];
          const in0 = v[q] >= 0, in1 = v[(q + 1) % 4] >= 0;
          if (in0) poly.push({ x: i0 / R, z: j0 / R, e: occ(i0, j0) });
          if (in0 !== in1) {
            const p = cross(k, i0, j0, i1, j1);
            poly.push({ x: p.x - p.nx * ins, z: p.z - p.nz * ins, e: 1 });
            if (in0) exit = p;
            else if (exit) { segs.push([exit, p]); exit = null; }
            else first = p;
          }
        }
        if (exit && first) segs.push([exit, first]);
        for (let q = 1; q + 1 < poly.length; q++) for (const p of [poly[0], poly[q], poly[q + 1]]) tops.v(p.x, h, p.z, 0, 1, 0, h, 0, p.e);
        for (const [p, q] of segs) wall(k, p, q);
      }
    }
  }
  const all = chunks.filter(Boolean);
  return { tops: all.map((c) => c.tops).filter((b) => b.pos.length).map((b) => b.build()), walls: all.map((c) => c.walls).filter((b) => b.pos.length).map((b) => b.build()) };
}

/** biome weights per tile: forest, desert, tundra, rock (grass is the rest); water takes the nearest land's biome */
export function biomeTexture(w: World): THREE.DataTexture {
  const S = w.size, b = new Int8Array(S * S).fill(-1), q: number[] = [];
  for (let i = 0; i < S * S; i++) if (w.level[i] > 0) { b[i] = w.level[i] >= 6 ? BIOME.TUNDRA : w.biome[i]; q.push(i); }
  for (let h = 0; h < q.length; h++) {
    const i = q[h], x = i % S, y = (i / S) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const xx = x + dx, yy = y + dy, j = yy * S + xx;
      if (xx < 0 || yy < 0 || xx >= S || yy >= S || b[j] >= 0) continue;
      b[j] = b[i]; q.push(j);
    }
  }
  const d = new Uint8Array(S * S * 4);
  const ch: Record<number, number> = { [BIOME.FOREST]: 0, [BIOME.DESERT]: 1, [BIOME.TUNDRA]: 2, [BIOME.ROCK]: 3 };
  for (let i = 0; i < S * S; i++) if (ch[b[i]] !== undefined) d[i * 4 + ch[b[i]]] = 255;
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

/** Shared by the land and the grass on it (grass takes the colour of the ground it stands on). */
export const GROUND_FN = /* glsl */ `
uniform sampler2D uBiome;
vec4 sdBiome(vec2 p) {
  vec2 wv = (SDTEX(uNoise, p * 0.043).rg - 0.5) * 2.4 + (SDTEX(uNoise, p * 0.19 + 0.3).rg - 0.5) * 0.9;
  vec4 w = SDTEX(uBiome, (p + wv) / uSize);
  float g = SDTEX(uNoise, p * 0.29).r - 0.5;
  w = smoothstep(0.24, 0.76, w + g * 0.6 * w * (1.0 - w) * 4.0);
  float s = dot(w, vec4(1.0));
  return s > 1.0 ? w / s : w;
}
/* rb: roughness, relief strength */
vec3 sdGroundCol(vec2 p, vec4 w, out vec2 rb) {
  float n1 = SDTEX(uNoise, p * 0.017).r, n2 = SDTEX(uNoise, p * 0.071 + 0.2).r, n3 = SDTEX(uNoise, p * 0.23).g;
  float dry = smoothstep(0.52, 0.76, SDTEX(uNoise, p * 0.027 + 0.6).r);
  float teal = smoothstep(0.5, 0.74, SDTEX(uNoise, p * 0.0095 + 0.15).r);
  vec3 grass = mix(${col('#4a7f35')}, ${col('#7ba344')}, smoothstep(0.32, 0.68, n1 * 0.5 + n2 * 0.5));
  grass = mix(grass, ${col('#a89c55')}, dry * 0.55);
  grass = mix(grass, ${col('#35806a')}, teal * 0.55);
  grass *= 0.8 + 0.4 * n3;
  vec3 forest = mix(${col('#33622f')}, ${col('#4d7836')}, n2);
  forest = mix(forest, ${col('#6d5a36')}, smoothstep(0.55, 0.8, SDTEX(uNoise, p * 0.13 + 0.7).r) * 0.5);
  forest = mix(forest, ${col('#29685c')}, teal * 0.5) * (0.78 + 0.42 * n3);
  float ripple = sin(dot(p, vec2(2.6, 4.4)) + n2 * 13.0 + n1 * 21.0);
  vec3 sand = mix(${col('#e2ba72')}, ${col('#cf9654')}, smoothstep(0.3, 0.75, n1 * 0.6 + n2 * 0.4));
  sand *= 0.95 + 0.05 * ripple + 0.1 * (n3 - 0.5);
  float bare = smoothstep(0.56, 0.72, SDTEX(uNoise, p * 0.09 + 0.45).r * 0.7 + n3 * 0.3);
  vec3 snow = mix(${col('#f1f6fa')}, ${col('#d2e0ec')}, smoothstep(0.35, 0.7, n2)) * (0.95 + 0.07 * n3);
  snow = mix(snow, ${col('#8b8f72')} * (0.8 + 0.4 * n3), bare * 0.8);
  float crack = SDTEX(uNoise, p * 0.21 + 0.1).b;
  vec3 rock = mix(${col('#968b7f')}, ${col('#6f675f')}, smoothstep(0.3, 0.7, n2)) * (0.72 + 0.35 * n3 + 0.12 * crack);
  rock = mix(rock, ${col('#7d8a52')}, smoothstep(0.6, 0.78, SDTEX(uNoise, p * 0.11).r) * 0.45);
  float g = 1.0 - dot(w, vec4(1.0));
  rb = vec2(0.95 * g + 0.95 * w.x + 0.9 * w.y + (0.62 + 0.3 * bare) * w.z + 0.86 * w.w, 0.55 * g + 0.7 * w.x + 0.3 * w.y + 0.28 * w.z + 0.85 * w.w);
  return grass * g + forest * w.x + sand * w.y + snow * w.z + rock * w.w;
}
`;

export interface Ground {
  group: THREE.Group;
  material: THREE.MeshStandardMaterial;
  uniforms: { uOverlay: { value: THREE.Texture | null }; uOvGlow: { value: number }; uGrid: { value: THREE.Vector4 }; uBiome: { value: THREE.Texture } };
  dispose(): void;
}

export function buildGround(w: World): Ground {
  const { tops, walls } = buildGeometry(w);
  const uniforms = { uOverlay: { value: null as THREE.Texture | null }, uOvGlow: { value: 0.6 }, uGrid: { value: new THREE.Vector4(0, 0, 0, 0) }, uBiome: { value: biomeTexture(w) as THREE.Texture } };
  const material = worldMaterial({
    key: 'ground', uniforms, env: 0.35,
    vPars: 'attribute vec3 aG; varying vec3 vG; varying vec3 vWN;',
    vPos: 'vG = aG; vWN = normal;',
    fPars: `#define SDTEX texture2D
      varying vec3 vG; varying vec3 vWN; uniform sampler2D uOverlay; uniform float uOvGlow; uniform vec4 uGrid;
      ${GROUND_FN}`,
    fColor: /* glsl */ `
      vec2 gp = vWPos.xz; vec3 gN = normalize(vWN); vec2 rb; float kind = vG.y;
      vec4 gw = sdBiome(gp);
      vec3 gc = sdGroundCol(gp, gw, rb);
      float below = vG.x - vWPos.y;
      float cliff = 0.0;
      float ax = smoothstep(0.35, 0.65, abs(gN.x) / (abs(gN.x) + abs(gN.z) + 1e-4)); /* walls take texture from the side they face */
      if (kind > 0.02) {
        float na = texture2D(uNoise, gp * 0.19 + 0.31).r, nb = mix(texture2D(uNoise, vec2(gp.x * 0.27, vWPos.y * 0.5)).g, texture2D(uNoise, vec2(gp.y * 0.27, vWPos.y * 0.5)).g, ax);
        if (kind > 1.0 || vG.x < 0.6) {
          /* beach: grass thins out into sand, wet and dark at the waterline */
          float ns = texture2D(uNoise, gp * 0.31).r; nb = texture2D(uNoise, gp * 0.37).g;
          float s = smoothstep(0.13, 0.27, below + (ns - 0.5) * 0.34 + (nb - 0.5) * 0.12);
          vec3 sandC = mix(mix(${col('#e8d3a0')}, ${col('#cdb07a')}, na), mix(${col('#dfe9f0')}, ${col('#9aa6ab')}, smoothstep(0.2, 0.5, below)), clamp(gw.z, 0.0, 1.0));
          sandC = mix(sandC, ${col('#8c8276')} * (0.8 + 0.4 * nb), gw.w * 0.8) * (0.84 + 0.28 * nb);
          float wet = smoothstep(0.12, -0.12, vWPos.y + (na - 0.5) * 0.1);
          sandC *= 1.0 - 0.42 * wet;
          gc = mix(gc, sandC, s); rb = mix(rb, vec2(mix(0.95, 0.45, wet), 0.25), s);
        } else {
          /* cliff: rock strata, with the ground hanging over the edge */
          float hang = (texture2D(uNoise, gp * 0.37 + 0.7).r - 0.4) * 0.5 + (texture2D(uNoise, gp * 1.9).g - 0.45) * 0.34;
          float s = smoothstep(0.04, 0.09, below - hang * (1.0 - gw.y * 0.8) - 0.03);
          vec3 c0 = ${col('#8a6a50')}, c1 = ${col('#5d4738')};
          c0 = mix(c0, ${col('#cf9559')}, gw.y); c1 = mix(c1, ${col('#9c623d')}, gw.y);
          c0 = mix(c0, ${col('#9aa7b4')}, gw.z); c1 = mix(c1, ${col('#66727f')}, gw.z);
          c0 = mix(c0, ${col('#8e857b')}, gw.w); c1 = mix(c1, ${col('#5b554f')}, gw.w);
          float band = (vWPos.y + (na - 0.5) * 0.22 + (texture2D(uNoise, gp * 0.03).r - 0.5) * 0.7) * 5.2;
          float st = fract(band), layer = fract(sin(floor(band) * 12.9898) * 43758.5453);
          vec3 rk = mix(c0, c1, 0.15 + 0.6 * layer) * (0.74 + 0.5 * nb);
          rk *= 0.78 + 0.22 * smoothstep(0.0, 0.16, st) * smoothstep(1.0, 0.86, st);
          rk *= 1.0 - 0.32 * smoothstep(0.25, 0.6, below) * (1.0 - 0.6 * smoothstep(0.6, 1.4, below));
          /* upright fractures split tall faces into blocks */
          float fr = mix(texture2D(uNoise, vec2(gp.x * 0.34, vWPos.y * 0.05)).r, texture2D(uNoise, vec2(gp.y * 0.34, vWPos.y * 0.05)).r, ax);
          rk *= mix(1.0, 0.62 + 0.62 * smoothstep(0.34, 0.62, fr), smoothstep(0.5, 1.1, below));
          gc = mix(gc * 0.92, rk, s); rb = mix(rb, vec2(0.88, 0.9), s); cliff = s;
        }
      }
      if (kind < 0.5) {
        gc *= 1.0 + 0.13 * max(vG.z, 0.0);
        gc *= 1.0 - 0.38 * max(-vG.z, 0.0) * max(-vG.z, 0.0);
        /* trodden, paved ground around buildings */
        float site = texture2D(uOcc, gp / uSize).g;
        site = smoothstep(0.22, 0.5, site + (texture2D(uNoise, gp * 0.17).r - 0.5) * 0.55 * step(0.02, site));
        if (site > 0.0) {
          float gr = texture2D(uNoise, gp * 0.61).g, pebble = texture2D(uNoise, gp * 0.83 + 0.4).b;
          vec3 dirt = mix(${col('#8f7f66')}, ${col('#a89a80')}, gr);
          dirt = mix(dirt, ${col('#c9a066')}, gw.y * 0.6); dirt = mix(dirt, ${col('#a7afb6')}, gw.z * 0.65); dirt = mix(dirt, ${col('#7f7972')}, gw.w * 0.7);
          dirt *= 0.8 + 0.3 * smoothstep(0.3, 0.8, pebble) * gr + 0.12 * gr;
          gc = mix(gc, dirt, site * 0.88); rb = mix(rb, vec2(0.92, 0.35), site);
        }
      }
      diffuseColor.rgb = gc;
      vec4 ov = vec4(0.0); float ovG = 0.0;
      if (kind < 0.5) {
        ov = texture2D(uOverlay, (floor(gp - 0.001) + 0.5) / uSize);
        ovG = mod(floor(ov.a * 255.0 + 0.5), 2.0);
        vec2 tq = abs(fract(gp) - 0.5); float q = max(tq.x, tq.y);
        ov.a *= mix(1.0, 0.5, smoothstep(0.43, 0.47, q));
        /* building grid under the cursor */
        float gd = uGrid.z * smoothstep(uGrid.w, uGrid.w * 0.35, distance(gp, uGrid.xy));
        float ln = smoothstep(0.5 - 0.018 - fwidth(gp.x + gp.y) * 0.5, 0.5, q);
        diffuseColor.rgb = mix(diffuseColor.rgb, ov.rgb, ov.a);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.98, 1.0), ln * gd * 0.5);
      }`,
    fRough: 'roughnessFactor = rb.x;',
    fNormal: /* glsl */ `
      #ifndef SD_LOW
      if (cliff > 0.3) {
        vec2 t = mix(texture2D(uNoiseN, vec2(gp.x, vWPos.y * 1.2) * 0.36), texture2D(uNoiseN, vec2(gp.y, vWPos.y * 1.2) * 0.36), ax).ba * 2.0 - 1.0;
        vec3 tan_ = normalize(vec3(-gN.z, 0.0, gN.x));
        gN = normalize(gN + (tan_ * t.x + vec3(0.0, 1.0, 0.0) * t.y) * rb.y);
      } else
      #endif
      {
        vec2 t = texture2D(uNoiseN, gp * 0.11).rg * 2.0 - 1.0;
        #ifndef SD_LOW
        t += (texture2D(uNoiseN, gp * 0.47).rg * 2.0 - 1.0) * 0.8;
        #endif
        t = mix(t, (texture2D(uNoiseN, gp * 0.19).ba * 2.0 - 1.0) * 1.6, gw.w);
        gN = normalize(gN + vec3(t.x, 0.0, t.y) * rb.y * 0.62);
      }
      normal = normalize((viewMatrix * vec4(gN, 0.0)).xyz);`,
    fEmissive: /* glsl */ `
      totalEmissiveRadiance += ov.rgb * ov.a * uOvGlow * ovG;
      if (uFrontier.w > 0.0) {
        /* survey line around the buildable region: a thin dashed light on the ground */
        vec2 fd = gp - uFrontier.xy; float fr = length(fd) - uFrontier.z, fa = atan(fd.y, fd.x) * uFrontier.z;
        float dash = smoothstep(0.42, 0.5, abs(fract(fa * 0.5 - uTime * 0.12) - 0.5) + 0.16);
        float fw = fwidth(fr) * 0.8;
        float line_ = smoothstep(0.05 + fw, 0.05, abs(fr)) * dash;
        totalEmissiveRadiance += vec3(0.25, 0.9, 1.0) * (line_ * (0.7 + uNight * 0.9) + exp(-abs(fr) * 2.4) * (0.05 + uNight * 0.05));
      }`,
  });
  const group = new THREE.Group();
  for (const g of [...tops, ...walls]) {
    const m = new THREE.Mesh(g, material);
    m.receiveShadow = true; m.castShadow = walls.includes(g);
    group.add(m);
  }
  group.add(seabed(w));
  return {
    group, material, uniforms,
    dispose() { for (const g of [...tops, ...walls]) g.dispose(); material.dispose(); uniforms.uBiome.value.dispose(); group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.material !== material) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }); },
  };
}

/** lake and sea floor, seen through shallow water */
function seabed(w: World): THREE.Mesh {
  const S = w.size;
  const g = new THREE.PlaneGeometry(S + 40, S + 40, 1, 1).rotateX(-Math.PI / 2);
  g.translate(S / 2, SEABED_Y, S / 2);
  const m = worldMaterial({
    key: 'seabed', env: 0,
    fColor: `float sn = texture2D(uNoise, vWPos.xz * 0.12).r; diffuseColor.rgb = mix(${col('#b7a878')}, ${col('#6f8a78')}, smoothstep(0.35, 0.7, sn)) * (0.8 + 0.3 * texture2D(uNoise, vWPos.xz * 0.4).g);`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.receiveShadow = true;
  return mesh;
}

/** height of the land under a world point for decoration: the terrace, or −1 near an outline (keep props off edges) */
export function standAt(w: World, field: LandField, px: number, pz: number, margin = 0.16): number {
  const x = Math.floor(px), z = Math.floor(pz);
  if (x < 0 || z < 0 || x >= w.size || z >= w.size) return -1;
  let k = 0;
  while (k < 6 && field.f(k + 1, px, pz) > thr(k + 1)) k++;
  if (k === 0) return -1;
  if (field.f(k, px, pz) < thr(k) + margin && k > 0 && needsEdge(w, x, z)) return -1;
  if (k < 6 && field.f(k + 1, px, pz) > thr(k + 1) - margin * 0.7) return -1;
  return k * LEVEL_H;
}
function needsEdge(w: World, x: number, z: number) {
  const l = w.level[z * w.size + x];
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, zz = z + dz; if (xx < 0 || zz < 0 || xx >= w.size || zz >= w.size || w.level[zz * w.size + xx] !== l) return true; }
  return false;
}
export { thr as levelThreshold };
