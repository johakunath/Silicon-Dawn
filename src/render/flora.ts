import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BIOME, DEPOSIT, LEVEL_H, PROP, World, idx } from '../sim/world';
import { hashTile, valueNoise } from '../sim/rng';
import { isLowDetail, worldMaterial } from './fx';
import { GROUND_FN, landField, standAt } from './ground';

/** Trees, rocks, ore and crystals (cleared per tile when building there), plus grass and flowers (hidden under buildings by the shader). */
export interface PropLayer {
  group: THREE.Group;
  /** built with the light geometry of the Performance profile */
  low: boolean;
  /** hide props on a tile (when building there) */
  clear(x: number, y: number): void;
  restore(x: number, y: number): void;
  /** fade ground cover by zoom (half-height of the view) */
  setZoom(view: number): void;
  dispose(): void;
}

// ── geometry helpers ──
type RGB = [number, number, number];
const rgb = (h: string): RGB => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };
const lerp3 = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** colour every vertex from its position, and set how much it moves in the wind */
function paint(g: THREE.BufferGeometry, col: (x: number, y: number, z: number) => RGB, sway: (y: number) => number = () => 0): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  const p = geo.getAttribute('position'), n = p.count, c = new Float32Array(n * 3), s = new Float32Array(n);
  for (let i = 0; i < n; i++) { const k = col(p.getX(i), p.getY(i), p.getZ(i)); c.set(k, i * 3); s[i] = sway(p.getY(i)); }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  geo.setAttribute('aSway', new THREE.BufferAttribute(s, 1));
  for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'color', 'aSway'].includes(k)) geo.deleteAttribute(k);
  return geo;
}
/** lumpy sphere; normals point away from the blob centre, so foliage shades softly */
function blob(r: number, x: number, y: number, z: number, detail: number, seed: number, sy = 0.86, rough = 0.22): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize();
    const k = 1 + (valueNoise(v.x * 2.3 + v.z * 1.1 + 9, v.y * 2.3 + v.z * 1.7 + 5, seed) - 0.5) * rough * 2;
    p.setXYZ(i, x + v.x * r * k, y + v.y * r * sy * k, z + v.z * r * k);
    n.setXYZ(i, v.x, v.y * 1.1 + 0.12, v.z);
  }
  return g;
}
const tube = (r0: number, r1: number, h: number, x: number, y: number, z: number, seg = 6, rx = 0, rz = 0) => {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg, 1, true).translate(0, h / 2, 0);
  return g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)), new THREE.Vector3(1, 1, 1)));
};
/** boulder: a lumpy ball cut by random planes, so it has big flat faces with worn edges */
function rockGeo(r: number, seed: number, detail: number, a: RGB, b: RGB, sy = 0.72, cuts = 11): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail + 1);
  const p = g.getAttribute('position'), v = new THREE.Vector3();
  const planes = Array.from({ length: cuts }, (_, i) => {
    const z = 1 - 2 * ((i + 0.5) / cuts), t = i * 2.39996 + seed, q = Math.sqrt(1 - z * z), j = hashTile(i, seed, 41);
    return { n: new THREE.Vector3(Math.cos(t) * q + (j - 0.5) * 0.5, z, Math.sin(t) * q + (hashTile(i, seed, 42) - 0.5) * 0.5).normalize(), d: 0.62 + hashTile(i, seed, 43) * 0.28 };
  });
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i).normalize().multiplyScalar(0.95 + valueNoise(v.x * 1.6 + 7 + v.z, v.y * 1.6 + 3 - v.z, seed) * 0.2);
    for (const c of planes) { const e = v.dot(c.n) - c.d; if (e > 0) v.addScaledVector(c.n, -e * 0.94); }
    p.setXYZ(i, v.x * r * 1.25, Math.max(-0.2, v.y) * r * 1.25 * sy + r * 0.12, v.z * r * 1.25);
  }
  g = g.index ? g.toNonIndexed() : g;
  g.computeVertexNormals();
  return paint(g, (_x, y) => lerp3(a, b, Math.min(1, Math.max(0, y / (r * 0.8)))));
}

const BARK = rgb('#6b4d36'), BARK2 = rgb('#4d3829');

function foliage(blobs: [number, number, number, number, number?][], lo: RGB, hi: RGB, detail: number, seed: number, h0: number, h1: number, swayK = 1): THREE.BufferGeometry[] {
  return blobs.map(([r, x, y, z, sy], i) => paint(blob(r, x, y, z, i === 0 ? detail : detail - 1, seed + i * 13, sy ?? 0.84), (px, py, pz) => {
    const t = Math.min(1, Math.max(0, (py - h0) / (h1 - h0)));
    const inner = Math.hypot(px, pz) < r * 0.45 ? 0.85 : 1; // darker towards the trunk
    return lerp3(lo, hi, t * t * 0.6 + t * 0.4).map((v) => v * inner) as RGB;
  }, (y) => Math.max(0, y - 0.25) * swayK));
}

function broadleaf(detail: number): THREE.BufferGeometry {
  const lo = rgb('#2c5a2c'), hi = rgb('#7fb648');
  return mergeGeometries([
    paint(tube(0.075, 0.045, 0.5, 0, 0, 0), () => BARK), paint(tube(0.035, 0.02, 0.32, 0.02, 0.32, 0, 5, 0, -0.7), () => BARK2),
    ...foliage([[0.4, 0, 0.78, 0], [0.27, 0.27, 0.62, 0.1], [0.25, -0.24, 0.64, 0.14], [0.24, 0.02, 0.62, -0.28], [0.22, 0.06, 1.07, 0.02]], lo, hi, detail, 5, 0.4, 1.25),
  ])!;
}
function tallTree(detail: number): THREE.BufferGeometry {
  const lo = rgb('#27553a'), hi = rgb('#6aa94c');
  return mergeGeometries([
    paint(tube(0.06, 0.04, 0.5, 0, 0, 0), () => BARK),
    ...foliage([[0.3, 0, 0.72, 0, 1.15], [0.24, 0.05, 1.1, 0.03, 1.15], [0.16, 0, 1.42, 0, 1.25], [0.17, -0.17, 0.62, 0.12]], lo, hi, detail, 31, 0.35, 1.6),
  ])!;
}
/** the planet's own tree: a flat umbrella crown on a bent stem */
function umbrella(detail: number): THREE.BufferGeometry {
  const lo = rgb('#8c3a5a'), hi = rgb('#f0a08a');
  return mergeGeometries([
    paint(tube(0.06, 0.04, 0.55, 0, 0, 0, 6, 0, 0.12), () => rgb('#7a5a55')), paint(tube(0.04, 0.02, 0.5, -0.06, 0.5, 0, 5, 0, -0.5), () => rgb('#7a5a55')), paint(tube(0.035, 0.02, 0.45, -0.06, 0.5, 0, 5, 0.5, 0.35), () => rgb('#7a5a55')),
    ...foliage([[0.5, 0.03, 0.98, 0, 0.36], [0.33, 0.32, 0.88, 0.16, 0.36], [0.31, -0.3, 0.9, 0.12, 0.36], [0.27, 0, 1.12, -0.12, 0.4]], lo, hi, detail, 53, 0.78, 1.2, 0.7),
  ])!;
}
/** layered needle skirts with uneven tips; snow on the upper side */
function pine(snow: number, seg: number): THREE.BufferGeometry {
  const lo = rgb('#1f4a3c'), hi = rgb('#3f7f5a'), white = rgb('#f3f8fc');
  const parts = [paint(tube(0.055, 0.03, 0.4, 0, 0, 0), () => BARK2)];
  const tiers: [number, number, number][] = [[0.42, 0.2, 0.46], [0.34, 0.46, 0.44], [0.25, 0.72, 0.4], [0.15, 0.97, 0.36]];
  tiers.forEach(([r, y, h], t) => {
    let g: THREE.BufferGeometry = new THREE.ConeGeometry(r, h, seg, 2, true);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getZ(i), p.getX(i)), base = p.getY(i) < -h * 0.4 ? 1 : 0;
      const k = 1 + base * 0.16 * Math.cos(a * (seg / 2) + t);
      p.setXYZ(i, p.getX(i) * k, p.getY(i) + base * (0.05 * Math.cos(a * (seg / 2) + t) - 0.03), p.getZ(i) * k);
    }
    g.translate(0, y + h / 2, 0); g = g.toNonIndexed();
    // soften the normals upward so the skirts catch light like needles
    const n = g.getAttribute('normal');
    for (let i = 0; i < n.count; i++) { const v = new THREE.Vector3(n.getX(i), n.getY(i) + 0.35, n.getZ(i)).normalize(); n.setXYZ(i, v.x, v.y, v.z); }
    parts.push(paint(g, (x, py, z) => {
      const u = (py - y) / h, tip = Math.hypot(x, z) / r;
      const c = lerp3(lo, hi, 0.25 + 0.55 * u + 0.25 * tip);
      const s = snow * Math.min(1, Math.max(0, (u - 0.28 + 0.25 * Math.sin(x * 23 + z * 17 + t)) * 2.6));
      return lerp3(c, white, s);
    }, (py) => Math.max(0, py - 0.2) * 0.8));
  });
  return mergeGeometries(parts)!;
}
function cactus(): THREE.BufferGeometry {
  const a = rgb('#3f7a3f'), b = rgb('#86b35a');
  const col = (_x: number, y: number) => lerp3(a, b, Math.min(1, y / 0.75));
  const cap = (r: number, x: number, y: number, z: number) => paint(new THREE.SphereGeometry(r, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2).translate(x, y, z), col);
  return mergeGeometries([
    paint(tube(0.09, 0.085, 0.62, 0, 0, 0, 9), col), cap(0.085, 0, 0.62, 0),
    paint(tube(0.05, 0.05, 0.14, 0.06, 0.24, 0, 7, 0, -1.35), col), paint(tube(0.052, 0.05, 0.24, 0.2, 0.25, 0, 7), col), cap(0.05, 0.2, 0.49, 0),
    paint(tube(0.045, 0.045, 0.12, -0.06, 0.33, 0, 7, 0, 1.35), col), paint(tube(0.047, 0.045, 0.17, -0.18, 0.34, 0, 7), col), cap(0.045, -0.18, 0.51, 0),
    paint(blob(0.045, 0.02, 0.72, 0, 1, 3), () => rgb('#ff6f91')),
  ])!;
}
function bush(detail: number): THREE.BufferGeometry {
  return mergeGeometries(foliage([[0.21, 0, 0.13, 0, 0.8], [0.15, 0.17, 0.1, 0.07, 0.8], [0.14, -0.13, 0.1, 0.12, 0.8], [0.12, 0.02, 0.1, -0.17, 0.8]], rgb('#2f6433'), rgb('#8cbc52'), detail, 71, 0, 0.34, 0.6))!;
}
function rockPile(seed: number, d: number): THREE.BufferGeometry {
  const a = rgb('#5d5751'), b = rgb('#aaa196');
  const m = (g: THREE.BufferGeometry, x: number, z: number, ry: number) => g.rotateY(ry).translate(x, 0, z);
  return mergeGeometries([m(rockGeo(0.3, seed, d, a, b), 0, 0, 0.4), m(rockGeo(0.17, seed + 5, d, a, b), 0.3, 0.12, 1.8), m(rockGeo(0.11, seed + 9, 1, a, b), -0.24, 0.24, 2.7)])!;
}
/** cluster of six-sided crystals with cut tips, lighter towards the tip */
function crystals(seed: number, base: RGB, tip: RGB, n: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < n; i++) {
    const r1 = hashTile(i, seed, 3), r2 = hashTile(i, seed, 4), r3 = hashTile(i, seed, 5);
    const h = i === 0 ? 0.62 : 0.24 + r1 * 0.3, r = i === 0 ? 0.095 : 0.045 + r2 * 0.035, a = (i / Math.max(1, n - 1)) * 6.28 + r3, lean = i === 0 ? 0.08 : 0.35 + r1 * 0.4;
    const body = new THREE.CylinderGeometry(r, r * 0.8, h * 0.72, 6, 1, true).translate(0, h * 0.36, 0), top = new THREE.ConeGeometry(r, h * 0.3, 6, 1, true).translate(0, h * 0.72 + h * 0.15, 0);
    for (const g of [body, top]) {
      let q: THREE.BufferGeometry = g.toNonIndexed();
      q.computeVertexNormals();
      q = paint(q, (_x, y) => lerp3(base, tip, Math.min(1, Math.max(0, y / h))));
      q.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(i === 0 ? 0 : Math.cos(a) * 0.13, -0.04, i === 0 ? 0 : Math.sin(a) * 0.13), new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(a) * lean, r3 * 3, -Math.cos(a) * lean)), new THREE.Vector3(1, 1, 1)));
      parts.push(q);
    }
  }
  return mergeGeometries(parts)!;
}

const DEP_COL: Record<number, string> = { [DEPOSIT.QUARTZ]: '#b9e3ea', [DEPOSIT.ORE]: '#a4532c', [DEPOSIT.RARE]: '#7b5aa8' };
/** ground tint around deposits, one texel per tile */
export function depositTexture(w: World): THREE.DataTexture {
  const S = w.size, d = new Uint8Array(S * S * 4), c = new THREE.Color();
  for (let i = 0; i < S * S; i++) {
    const k = w.deposit[i];
    // colour also on neighbours, so the blend at the rim does not go through black
    let t = k;
    if (!t) for (const o of [1, -1, S, -S, S + 1, S - 1, -S + 1, -S - 1]) if (w.deposit[i + o]) { t = w.deposit[i + o]; break; }
    if (!t) continue;
    c.set(DEP_COL[t]);
    d[i * 4] = c.r * 255; d[i * 4 + 1] = c.g * 255; d[i * 4 + 2] = c.b * 255; d[i * 4 + 3] = k ? 255 : 0;
  }
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

const SWAY = `float sw = sin(uTime * 1.25 + sdW.x * 0.42 + sdW.z * 0.31) * 0.6 + sin(uTime * 2.9 + sdW.x * 1.3 + sdW.z * 0.9) * 0.25 + 0.35;
  sdW.xz += uWind.xy * uWind.z * sw * aSway * 0.055;`;
const V_UNI = 'uniform float uTime; uniform vec3 uWind;';

export function buildProps(w: World, biomes: THREE.Texture): PropLayer {
  const low = isLowDetail(), dt = low ? 1 : 2, S = w.size;
  const group = new THREE.Group(), field = landField(w);
  const garbage: { dispose(): void }[] = [], biome = { uBiome: { value: biomes } };
  const own = <T extends { dispose(): void }>(x: T): T => { garbage.push(x); return x; };

  const leafMat = own(worldMaterial({
    key: 'leaf', env: 0.25, params: { vertexColors: true, roughness: 0.9 },
    vPars: `attribute float aSway; ${V_UNI} varying float vSw; varying vec3 vWN;`, vWorld: `vSw = aSway; vWN = normalize(mat3(instanceMatrix) * normal); ${SWAY}`,
    fPars: 'varying float vSw; varying vec3 vWN;',
    fColor: /* glsl */ `
      float leaf = step(0.0001, vSw);
      #ifndef SD_LOW
      vec2 lu = vec2(vWPos.x - vWPos.z, vWPos.y * 1.3) * 0.62, lv = vWPos.xz * 0.62; float lk = smoothstep(0.35, 0.8, vWN.y);
      vec4 lt = mix(texture2D(uNoise, lu), texture2D(uNoise, lv), lk);
      float clump = 1.0 - smoothstep(0.1, 0.75, 1.0 - lt.b); /* bright middle, dark gaps between leaf clumps */
      diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.5, 0.62, 0.6), vec3(1.22, 1.16, 0.96), clump) * (0.84 + 0.32 * lt.g), leaf);
      #endif`,
    fNormal: /* glsl */ `
      #ifndef SD_LOW
      vec2 ln = (mix(texture2D(uNoiseN, lu * 0.9), texture2D(uNoiseN, lv * 0.9), lk).rg * 2.0 - 1.0) * leaf;
      normal = normalize(normal + vec3(ln, 0.0) * 1.1);
      #endif`,
    // light shining through the crown when the sun is behind it
    fEmissive: 'totalEmissiveRadiance += diffuseColor.rgb * uSunCol * 0.045 * leaf * (0.4 + 0.6 * smoothstep(0.1, 0.9, vSw));',
  }));
  const rockMat = own(worldMaterial({
    key: 'rock', env: 0.4, params: { vertexColors: true, roughness: 0.88 }, vPars: 'varying vec3 vWN;', vWorld: '#ifdef USE_INSTANCING\n vWN = normalize(mat3(instanceMatrix) * normal);\n#else\n vWN = normal;\n#endif',
    fPars: `#define SDTEX texture2D\n varying vec3 vWN;\n${GROUND_FN}`, uniforms: biome,
    fColor: /* glsl */ `
      float rn = texture2D(uNoise, vWPos.xz * 0.43 + vWPos.y * 0.6).g, rs = texture2D(uNoise, vec2(vWPos.x - vWPos.z, vWPos.y * 2.1) * 0.31).r;
      diffuseColor.rgb *= 0.72 + 0.34 * rn + 0.24 * rs;
      /* moss, sand or snow settles on top */
      vec2 rbx; vec4 rw = sdBiome(vWPos.xz);
      float cap = smoothstep(0.55, 0.85, vWN.y + (rn - 0.5) * 0.7);
      diffuseColor.rgb = mix(diffuseColor.rgb, sdGroundCol(vWPos.xz, rw, rbx), cap * (0.55 + 0.45 * rw.z) * (1.0 - rw.w));`,
  }));

  interface Kind { geo: THREE.BufferGeometry; mat: THREE.Material; shadow: 'tree' | 'yes' | 'no'; /** part of the geometry that casts the shadow: first vertex, count */ simple?: [number, number] }
  const kinds: Record<string, Kind> = {
    leafA: { geo: broadleaf(dt), mat: leafMat, shadow: 'tree' }, leafB: { geo: tallTree(dt), mat: leafMat, shadow: 'tree' }, leafC: { geo: umbrella(dt), mat: leafMat, shadow: 'tree' },
    pine: { geo: pine(0.25, low ? 8 : 12), mat: leafMat, shadow: 'tree' }, pineSnow: { geo: pine(1, low ? 8 : 12), mat: leafMat, shadow: 'tree' },
    cactus: { geo: cactus(), mat: leafMat, shadow: 'yes' }, bush: { geo: bush(low ? 1 : 2), mat: leafMat, shadow: 'yes' },
    rockA: { geo: rockPile(3, dt), mat: rockMat, shadow: 'yes' }, rockB: { geo: rockPile(19, dt), mat: rockMat, shadow: 'yes' },
  };
  const crystalMat = (glow: string, key: string) => own(worldMaterial({
    key: 'crystal-' + key, env: 1.6, params: { vertexColors: true, roughness: 0.12, metalness: 0 },
    fEmissive: /* glsl */ `
      float cf = 1.0 - abs(dot(normal, vec3(0.0, 0.0, 1.0)));
      float tw = texture2D(uNoise, vWPos.xz * 0.7 + vWPos.y + uTime * 0.02).b;
      totalEmissiveRadiance += ${glow} * (cf * cf * 0.55 + 0.1 + 0.5 * smoothstep(0.75, 0.95, tw)) * (0.32 + uNight * 0.85) * (0.4 + vColor.b);`,
  }));
  const oreMat = own(worldMaterial({
    key: 'ore', env: 0.9, params: { vertexColors: true, roughness: 0.7 },
    fColor: /* glsl */ `
      vec3 op = vWPos * 0.9; float og = texture2D(uNoise, op.zx + op.y).g;
      float o1 = texture2D(uNoise, op.xy * 0.7 + op.z * 0.31).r, o2 = texture2D(uNoise, op.zy * 0.9 + op.x * 0.27 + 0.4).r;
      float vein = 1.0 - smoothstep(0.012, 0.05, abs(o1 - o2 + (og - 0.5) * 0.06)); /* thin bands where two noises meet */
      diffuseColor.rgb *= 0.62 + 0.7 * og;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.36, 0.1), vein);`,
    fRough: 'roughnessFactor = mix(0.86, 0.3, vein); metalnessFactor = vein * 0.75;',
    fEmissive: 'totalEmissiveRadiance += vec3(1.0, 0.36, 0.08) * vein * (0.05 + uNight * 0.22);',
  }));
  const qB = rgb('#1f8fb4'), qT = rgb('#c4f4ff'), vB = rgb('#6b3fae'), vT = rgb('#e6d2ff');
  const quartzMat = crystalMat('vec3(0.22, 0.8, 1.0)', 'q'), rareMat = crystalMat('vec3(0.62, 0.28, 1.0)', 'r');
  Object.assign(kinds, {
    quartzA: { geo: crystals(1, qB, qT, 6), mat: quartzMat, shadow: 'yes' }, quartzB: { geo: crystals(8, qB, qT, 5), mat: quartzMat, shadow: 'yes' },
    rareA: { geo: crystals(4, vB, vT, 6), mat: rareMat, shadow: 'yes' }, rareB: { geo: crystals(12, vB, vT, 4), mat: rareMat, shadow: 'yes' },
    oreA: { geo: rockGeo(0.27, 101, dt, rgb('#3d2c2a'), rgb('#7c4a38'), 0.85), mat: oreMat, shadow: 'yes' }, oreB: { geo: rockGeo(0.2, 131, dt, rgb('#432f2b'), rgb('#86503a'), 0.95), mat: oreMat, shadow: 'yes' },
  } satisfies Record<string, Kind>);
  // tree shadows use a simpler crown: it sits at the end of the same geometry, outside the drawn range
  if (!low) for (const [k, make] of [['leafA', broadleaf], ['leafB', tallTree], ['leafC', umbrella]] as const) {
    const full = kinds[k].geo, simple = make(1), n = full.getAttribute('position').count, m = simple.getAttribute('position').count;
    kinds[k].geo = mergeGeometries([full, simple])!;
    kinds[k].geo.setDrawRange(0, n);
    kinds[k].simple = [n, m];
    full.dispose(); simple.dispose();
  }
  for (const k of Object.values(kinds)) { k.geo.computeBoundingSphere(); own(k.geo); }

  // ── collect instances per chunk (culled one by one by the camera and the shadow pass) ──
  const CH = 6, CS = S / CH;
  const lists = new Map<string, { m: THREE.Matrix4; c: THREE.Color; tile: number }[]>();
  const put = (kind: string, x: number, z: number, y: number, sc: number, rot: number, sy: number, c: THREE.Color, tile: number, tilt = 0) => {
    const key = `${kind}|${Math.min(CH - 1, Math.floor(x / CS))}|${Math.min(CH - 1, Math.floor(z / CS))}`;
    let l = lists.get(key); if (!l) lists.set(key, (l = []));
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, rot, tilt * 0.6)), new THREE.Vector3(sc, sc * sy, sc));
    l.push({ m, c, tile });
  };
  const hue = (r: number, warm: number) => new THREE.Color().setRGB(0.86 + r * 0.3 + warm * 0.22, 0.88 + r * 0.24, 0.84 + r * 0.22 - warm * 0.1);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = idx(w, x, y), p = w.prop[i], d = w.deposit[i], top = w.level[i] * LEVEL_H;
    if (p) {
      const grove = valueNoise(x / 13, y / 13, w.seed + 900), n = p === PROP.TREE ? (grove > 0.45 ? 3 : 2) : p === PROP.PINE ? 2 : 1;
      for (let k = 0; k < n; k++) {
        const r1 = hashTile(x, y, 50 + k), r2 = hashTile(x, y, 60 + k), r3 = hashTile(x, y, 70 + k), r4 = hashTile(x, y, 75 + k);
        let px = 0, pz = 0, h = -1;
        // try a few spots so nothing hangs over a cliff
        for (let q = 0; q < 4 && h < 0; q++) { px = x + 0.14 + hashTile(x + q * 57, y, 80 + k) * 0.72; pz = y + 0.14 + hashTile(x, y + q * 57, 85 + k) * 0.72; h = standAt(w, field, px, pz, 0.12); if (h !== top) h = -1; }
        if (h < 0) continue;
        const sc = 0.72 + r3 * 0.62, warm = valueNoise(x / 7, y / 7, w.seed + 911) > 0.72 ? r2 : 0;
        if (p === PROP.TREE) {
          const alien = valueNoise(x / 9, y / 9, w.seed + 921) > 0.74;
          put(alien ? 'leafC' : r4 < 0.7 ? 'leafA' : 'leafB', px, pz, h, sc * (alien ? 0.95 : 1), r1 * 6.28, 0.9 + r2 * 0.3, hue(r3, warm), i, (r4 - 0.5) * 0.12);
        } else if (p === PROP.PINE) put(r4 < 0.75 ? 'pineSnow' : 'pine', px, pz, h, sc * 1.05, r1 * 6.28, 0.95 + r2 * 0.35, hue(r3, 0), i);
        else if (p === PROP.CACTUS) put('cactus', px, pz, h, sc * 1.1, r1 * 6.28, 1, hue(r3, 0), i);
        else if (p === PROP.BUSH) put('bush', px, pz, h, sc * 1.1, r1 * 6.28, 1, hue(r3, warm), i);
        else put(r4 < 0.5 ? 'rockA' : 'rockB', px, pz, h, sc * 1.15, r1 * 6.28, 0.8 + r2 * 0.5, hue(r3, 0), i);
      }
    }
    if (d) for (let k = 0; k < 2; k++) {
      const r1 = hashTile(x, y, 180 + k), r2 = hashTile(x, y, 190 + k), r3 = hashTile(x, y, 199 + k);
      if (k === 1 && r3 < 0.25) continue;
      const px = x + 0.22 + ((k * 0.42 + r1 * 0.5) % 0.7), pz = y + 0.2 + r2 * 0.6, h = standAt(w, field, px, pz, 0.02);
      if (h !== top) continue;
      const kind = (d === DEPOSIT.QUARTZ ? 'quartz' : d === DEPOSIT.ORE ? 'ore' : 'rare') + (r3 < 0.55 ? 'A' : 'B');
      put(kind, px, pz, h, (k ? 0.62 : 0.92) + r3 * 0.35, r1 * 6.28, 0.85 + r2 * 0.4, hue(r3 * 0.8, 0), i, (r2 - 0.5) * 0.3);
    }
  }
  const tileInst = new Map<number, { mesh: THREE.InstancedMesh; i: number; m: THREE.Matrix4 }[]>();
  for (const [key, l] of lists) {
    const kd = kinds[key.split('|')[0]];
    const im = new THREE.InstancedMesh(kd.geo, kd.mat, l.length);
    im.castShadow = kd.shadow !== 'no'; im.userData.tree = kd.shadow === 'tree'; im.receiveShadow = true;
    if (kd.simple) {
      const [n, m] = kd.simple;
      im.onBeforeShadow = () => kd.geo.setDrawRange(n, m);
      im.onAfterShadow = () => kd.geo.setDrawRange(0, n);
    }
    l.forEach((e, i) => {
      im.setMatrixAt(i, e.m); im.setColorAt(i, e.c);
      let a = tileInst.get(e.tile); if (!a) tileInst.set(e.tile, (a = []));
      a.push({ mesh: im, i, m: e.m });
    });
    im.computeBoundingSphere();
    own(im); group.add(im);
  }

  const cover = buildCover(w, field, own, biome);
  group.add(cover);
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const set = (x: number, y: number, on: boolean) => { for (const e of tileInst.get(idx(w, x, y)) ?? []) { e.mesh.setMatrixAt(e.i, on ? e.m : zero); e.mesh.instanceMatrix.needsUpdate = true; } };
  return {
    group, low,
    clear: (x, y) => set(x, y, false),
    restore: (x, y) => set(x, y, true),
    setZoom(view) { cover.visible = view < 30; COVER.uFade.value = 1 - THREE.MathUtils.smoothstep(view, 17, 29); },
    dispose() { for (const g of garbage) g.dispose(); },
  };
}

// ── ground cover: grass tufts, flowers, reeds ──
const COVER = { uFade: { value: 1 } };
let coverShare = 1;
/** share of grass and flowers, from the quality profile; applies to the next world build and to existing chunks */
export function setCoverShare(v: number, group?: THREE.Object3D) {
  coverShare = v;
  group?.traverse((o) => { const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry | undefined; if (o.userData.cover && g) g.instanceCount = Math.floor(o.userData.cover * v); });
}

function tuftGeo(): THREE.BufferGeometry {
  // five blades, each one bent triangle pair; x = side, y = height, z = lean
  const pos: number[] = [], tip: number[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * 6.28 + hashTile(i, 2, 9), h = 0.13 + hashTile(i, 3, 9) * 0.11, l = 0.05 + hashTile(i, 4, 9) * 0.07, r = 0.02 + hashTile(i, 5, 9) * 0.035, wd = 0.014;
    const cx = Math.cos(a), cz = Math.sin(a), bx = cx * r, bz = cz * r;
    const A = [bx - cz * wd, 0, bz + cx * wd], B = [bx + cz * wd, 0, bz - cx * wd], T = [bx + cx * l, h, bz + cz * l];
    pos.push(...A, ...B, ...T); tip.push(0, 0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  return g;
}
function flowerGeo(): THREE.BufferGeometry {
  // three stems with a small four-petal head each
  const pos: number[] = [], tip: number[] = [];
  for (let i = 0; i < 3; i++) {
    const a = i * 2.1 + 0.4, x = Math.cos(a) * 0.07, z = Math.sin(a) * 0.07, h = 0.13 + i * 0.035, s = 0.034;
    pos.push(x - 0.007, 0, z, x + 0.007, 0, z, x, h, z); tip.push(0, 0, 0.4);
    for (let k = 0; k < 4; k++) { const b = k * 1.5708 + a, c = b + 0.9; pos.push(x, h, z, x + Math.cos(c) * s, h + 0.012, z + Math.sin(c) * s, x + Math.cos(b) * s, h + 0.012, z + Math.sin(b) * s); tip.push(1, 1, 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('aTip', new THREE.Float32BufferAttribute(tip, 1));
  return g;
}

function buildCover(w: World, field: ReturnType<typeof landField>, own: <T extends { dispose(): void }>(x: T) => T, biome: { uBiome: { value: THREE.Texture } }): THREE.Group {
  const S = w.size, C = 16, group = new THREE.Group();
  const V = /* glsl */ `
    attribute vec4 aI; attribute float aTip; ${V_UNI} uniform float uFade, uSize; uniform sampler2D uNoise, uOcc; varying vec3 vC; varying float vTip;
    #define SDTEX(t, p) textureLod(t, p, 2.0)
    ${GROUND_FN}
    float sdFree(vec2 p) { return 1.0 - smoothstep(0.12, 0.4, textureLod(uOcc, p / uSize, 0.0).g); }`;
  const POS = /* glsl */ `
    float rot = fract(aI.w) * 6.2831853; float sc = floor(aI.w) * 0.01 * uFade * sdFree(aI.xz);
    float cr = cos(rot), sr = sin(rot);
    transformed = vec3(transformed.x * cr - transformed.z * sr, transformed.y, transformed.x * sr + transformed.z * cr) * sc + aI.xyz;`;
  const grassMat = own(worldMaterial({
    key: 'grass', env: 0, uniforms: { ...COVER, ...biome }, params: { side: THREE.DoubleSide, roughness: 0.95 },
    vPars: V,
    vPos: POS + /* glsl */ `vec2 rbG; vec4 gwG = sdBiome(aI.xz); vec3 gcG = sdGroundCol(aI.xz, gwG, rbG); vTip = aTip;
      vC = mix(gcG * 0.82, gcG * 1.35 + vec3(0.045, 0.05, 0.0), aTip);`,
    vWorld: `sdW.xz += uWind.xy * uWind.z * (sin(uTime * 2.1 + sdW.x * 0.9 + sdW.z * 0.7) * 0.5 + 0.5 + 0.3 * sin(uTime * 5.3 + sdW.x * 3.1)) * aTip * 0.035;`,
    fPars: 'varying vec3 vC; varying float vTip;', fColor: 'diffuseColor.rgb = vC;',
    fNormal: 'normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);',
    fEmissive: 'totalEmissiveRadiance += vC * uSunCol * 0.05 * vTip;',
  }));
  const flowerMat = own(worldMaterial({
    key: 'flower', env: 0, uniforms: { ...COVER, ...biome }, params: { side: THREE.DoubleSide, roughness: 0.8 },
    vPars: V.replace('varying float vTip;', 'varying float vTip; attribute vec3 aC;'),
    vPos: POS + 'vTip = aTip; vC = mix(vec3(0.12, 0.3, 0.08), aC, smoothstep(0.5, 0.9, aTip));',
    vWorld: 'sdW.xz += uWind.xy * uWind.z * (sin(uTime * 1.9 + sdW.x * 0.9 + sdW.z * 0.7) * 0.5 + 0.5) * position.y * 0.14;',
    fPars: 'varying vec3 vC; varying float vTip;', fColor: 'diffuseColor.rgb = vC;',
    fNormal: 'normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);',
    // the planet's flowers glow after dark
    fEmissive: 'totalEmissiveRadiance += vC * smoothstep(0.7, 1.0, vTip) * uNight * (1.1 + 0.5 * sin(uTime * 1.3 + vWPos.x * 2.0 + vWPos.z));',
  }));
  const tuft = own(tuftGeo()), flower = own(flowerGeo());
  const FC = [rgb('#fff3c4'), rgb('#ffd34d'), rgb('#7fe6ff'), rgb('#d59bff'), rgb('#ff8fb0')];
  for (let cz = 0; cz < S / C; cz++) for (let cx = 0; cx < S / C; cx++) {
    const gi: number[] = [], fi: number[] = [], fc: number[] = [];
    for (let z = cz * C; z < cz * C + C; z++) for (let x = cx * C; x < cx * C + C; x++) {
      const i = z * S + x, b = w.biome[i], l = w.level[i];
      if (!l || w.deposit[i]) continue;
      const meadow = b === BIOME.GRASS ? 9 : b === BIOME.FOREST ? 6 : b === BIOME.TUNDRA ? 1.2 : b === BIOME.DESERT ? 0.7 : 0.6;
      const lush = 0.55 + valueNoise(x / 5, z / 5, w.seed + 611) * 0.9;
      const n = Math.floor(meadow * lush + hashTile(x, z, 612));
      for (let k = 0; k < n; k++) {
        const px = x + hashTile(x * 3 + k, z, 613), pz = z + hashTile(x, z * 3 + k, 614), h = standAt(w, field, px, pz, 0.07);
        if (h < 0) continue;
        const sc = 70 + hashTile(k, x + z * S, 615) * 75;
        gi.push(px, h, pz, Math.floor(sc) + hashTile(k, x * 7 + z, 616) * 0.98);
      }
      const patch = valueNoise(x / 3.2, z / 3.2, w.seed + 631);
      if ((b === BIOME.GRASS || b === BIOME.FOREST) && patch > 0.62) {
        const c = FC[Math.floor(valueNoise(x / 9, z / 9, w.seed + 641) * 4.999)];
        for (let k = 0; k < 3; k++) {
          const px = x + hashTile(x * 5 + k, z, 633), pz = z + hashTile(x, z * 5 + k, 634), h = standAt(w, field, px, pz, 0.08);
          if (h < 0 || hashTile(x + k, z, 635) < 0.3) continue;
          fi.push(px, h, pz, 80 + Math.floor(hashTile(k, x + z, 636) * 70) + hashTile(k, x, 637) * 0.98); fc.push(...c);
        }
      }
    }
    const mk = (base: THREE.BufferGeometry, inst: number[], mat: THREE.Material, colors?: number[]) => {
      const n = inst.length / 4;
      if (!n) return;
      // random order, so drawing only the first share of the list thins the cover evenly
      const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => hashTile(p, 1, 77) - hashTile(q, 1, 77));
      const a = new Float32Array(n * 4), cc = colors ? new Float32Array(n * 3) : null;
      order.forEach((o, i) => { for (let k = 0; k < 4; k++) a[i * 4 + k] = inst[o * 4 + k]; if (cc) for (let k = 0; k < 3; k++) cc[i * 3 + k] = colors![o * 3 + k]; });
      const g = own(new THREE.InstancedBufferGeometry());
      for (const k of ['position', 'normal', 'aTip']) g.setAttribute(k, base.getAttribute(k));
      g.setAttribute('aI', new THREE.InstancedBufferAttribute(a, 4));
      if (cc) g.setAttribute('aC', new THREE.InstancedBufferAttribute(cc, 3));
      g.instanceCount = Math.floor(n * coverShare);
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx * C + C / 2, 1.6, cz * C + C / 2), C * 0.75 + 2);
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true; m.userData.cover = n;
      group.add(m);
    };
    mk(tuft, gi, grassMat); mk(flower, fi, flowerMat, fc);
  }
  return group;
}
