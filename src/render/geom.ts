import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Surface finish. `p` picks a pattern in the building shader (buildmat.ts).
 * Body: 0 paint, 1 concrete, 2 bare metal, 3 solar cells, 4 panelled cladding, 5 ribbed sheet, 6 glass, 11..14 ground pad of that size.
 * Glow: 0 plain, 1 LED rows, 2 windows, 3 molten metal, 4 energy flow, 5 screen.
 */
export interface Finish { c: string; r: number; m: number; p: number }
export type Paint = Finish | string;
export const fin = (c: string, r = 0.5, m = 0.1, p = 0): Finish => ({ c, r, m, p });

/** Performance profile: no bevels, fewer segments */
let coarse = false;
export function setCoarse(v: boolean) { coarse = v; }

const M4 = THREE.Matrix4;
const segs = (r: number) => { const n = r < 0.05 ? 6 : r < 0.12 ? 9 : r < 0.3 ? 14 : r < 0.7 ? 22 : 32; return coarse ? Math.max(5, Math.round(n * 0.55)) : n; };

/** triangle soup with normals and an edge flag (bevels get worn paint) */
class Soup {
  p: number[] = []; n: number[] = []; e: number[] = [];
  tri(a: number[], b: number[], c: number[], na: number[], nb: number[], nc: number[], edge = 0) {
    // keep the winding consistent with the normals
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-16) return;
    const s = cx * (na[0] + nb[0] + nc[0]) + cy * (na[1] + nb[1] + nc[1]) + cz * (na[2] + nb[2] + nc[2]);
    if (s < 0) { this.p.push(...a, ...c, ...b); this.n.push(...na, ...nc, ...nb); } else { this.p.push(...a, ...b, ...c); this.n.push(...na, ...nb, ...nc); }
    this.e.push(edge, edge, edge);
  }
  quad(a: number[], b: number[], c: number[], d: number[], na: number[], nb: number[], nc: number[], nd: number[], edge = 0) { this.tri(a, b, c, na, nb, nc, edge); this.tri(a, c, d, na, nc, nd, edge); }
  geo(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('edge', new THREE.Float32BufferAttribute(this.e, 1));
    return g;
  }
}

/** box with worn, rounded edges; big faces are split so baked shading has points to live on */
export function bevelBox(w: number, h: number, d: number, bevel?: number): THREE.BufferGeometry {
  const H = [w / 2, h / 2, d / 2], min = Math.min(w, h, d);
  const b = coarse || min < 0.045 ? 0 : Math.min(bevel ?? 0.028, min * 0.3);
  const I = H.map((v) => v - b), s = new Soup();
  const cell = coarse ? 0.8 : 0.42;
  for (let a = 0; a < 3; a++) {
    const u = (a + 1) % 3, v = (a + 2) % 3;
    const nu = Math.max(1, Math.min(9, Math.floor((I[u] * 2) / cell))), nv = Math.max(1, Math.min(9, Math.floor((I[v] * 2) / cell)));
    for (const sg of [1, -1]) {
      const n = [0, 0, 0]; n[a] = sg;
      const pt = (i: number, j: number) => { const q = [0, 0, 0]; q[a] = sg * H[a]; q[u] = -I[u] + (2 * I[u] * i) / nu; q[v] = -I[v] + (2 * I[v] * j) / nv; return q; };
      for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) s.quad(pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1), n, n, n, n);
    }
    if (!b) continue;
    for (const su of [1, -1]) for (const sv of [1, -1]) {
      const nU = [0, 0, 0], nV = [0, 0, 0]; nU[u] = su; nV[v] = sv;
      const q = (t: number, onU: boolean) => { const r = [0, 0, 0]; r[a] = t * I[a]; r[u] = su * (onU ? H[u] : I[u]); r[v] = sv * (onU ? I[v] : H[v]); return r; };
      s.quad(q(-1, true), q(1, true), q(1, false), q(-1, false), nU, nU, nV, nV, 1);
    }
  }
  if (b) for (const x of [1, -1]) for (const y of [1, -1]) for (const z of [1, -1]) s.tri([x * H[0], y * I[1], z * I[2]], [x * I[0], y * H[1], z * I[2]], [x * I[0], y * I[1], z * H[2]], [x, 0, 0], [0, y, 0], [0, 0, z], 1);
  return s.geo();
}

interface Ring { r: number; y: number; nr: number; ny: number }
/** surface of revolution from pairs of rings with their own normals */
function revolve(bands: [Ring, Ring, number?][], seg: number): THREE.BufferGeometry {
  const s = new Soup();
  for (const [A, B, e] of bands) for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
    const P = (R: Ring, c: number, z: number) => [R.r * c, R.y, R.r * z], N = (R: Ring, c: number, z: number) => [R.nr * c, R.ny, R.nr * z];
    s.quad(P(A, c0, s0), P(B, c0, s0), P(B, c1, s1), P(A, c1, s1), N(A, c0, s0), N(B, c0, s0), N(B, c1, s1), N(A, c1, s1), e ?? 0);
  }
  return s.geo();
}
/** cylinder or cone frustum, base at y = 0, bevelled rims */
export function tubeGeo(rt: number, rb: number, h: number, seg?: number, bottom = false): THREE.BufferGeometry {
  if (seg && seg <= 8) {
    // meant to be a polygon: flat faces
    const g = new THREE.CylinderGeometry(rt, rb, h, seg, 1).translate(0, h / 2, 0).toNonIndexed();
    g.computeVertexNormals();
    g.deleteAttribute('uv');
    return g;
  }
  const n = segs(Math.max(rt, rb)), b = coarse || Math.min(rt, h) < 0.06 ? 0 : Math.min(0.022, rt * 0.25, h * 0.25);
  const l = Math.hypot(rb - rt, h), nr = h / l, ny = (rb - rt) / l;
  const side = { r: rt, y: h - b, nr, ny };
  const bands: [Ring, Ring, number?][] = [[{ r: rb, y: 0, nr, ny }, side], [{ r: Math.max(0, rt - b), y: h, nr: 0, ny: 1 }, { r: 0, y: h, nr: 0, ny: 1 }]];
  if (b) bands.push([side, { r: rt - b, y: h, nr: 0, ny: 1 }, 1]);
  if (bottom) bands.push([{ r: 0, y: 0, nr: 0, ny: -1 }, { r: rb, y: 0, nr: 0, ny: -1 }]);
  return revolve(bands, n);
}
/** smooth lathe profile, points from bottom to top, sharp corners stay sharp */
export function latheGeo(pts: [number, number][], seg?: number): THREE.BufferGeometry {
  const N = pts.slice(1).map(([r, y], i) => { const dr = r - pts[i][0], dy = y - pts[i][1], l = Math.hypot(dr, dy) || 1; return [dy / l, -dr / l]; });
  const at = (k: number, i: number): [number, number] => {
    // normal of segment k at point i, averaged with the neighbour when the bend is soft
    const o = i === k ? k - 1 : k + 1;
    if (o < 0 || o >= N.length || N[k][0] * N[o][0] + N[k][1] * N[o][1] < 0.72) return N[k] as [number, number];
    const a = N[k][0] + N[o][0], b = N[k][1] + N[o][1], l = Math.hypot(a, b) || 1;
    return [a / l, b / l];
  };
  return revolve(N.map((_, k) => { const a = at(k, k), b = at(k, k + 1); return [{ r: pts[k][0], y: pts[k][1], nr: a[0], ny: a[1] }, { r: pts[k + 1][0], y: pts[k + 1][1], nr: b[0], ny: b[1] }] as [Ring, Ring]; }), seg ?? segs(Math.max(...pts.map((p) => p[0]))));
}

/** Tiny geometry builder: appends finished parts and merges them into one mesh. */
export class GB {
  private parts: THREE.BufferGeometry[] = [];
  private stack: THREE.Matrix4[] = [];

  /** run `f` in a local frame */
  at(x: number, y: number, z: number, ry: number, f: () => void): this {
    this.stack.push((this.stack.length ? this.stack[this.stack.length - 1].clone() : new M4()).multiply(GB.mat(x, y, z, 0, ry, 0)));
    f(); this.stack.pop();
    return this;
  }

  add(g: THREE.BufferGeometry, color: Paint, m?: THREE.Matrix4): this {
    const geo = g.index ? g.toNonIndexed() : g;
    if (m) geo.applyMatrix4(m);
    if (this.stack.length) geo.applyMatrix4(this.stack[this.stack.length - 1]);
    const f = typeof color === 'string' ? fin(color) : color, c = new THREE.Color(f.c);
    const n = geo.getAttribute('position').count, col = new Float32Array(n * 3), mat = new Float32Array(n * 4), e = geo.getAttribute('edge');
    for (let i = 0; i < n; i++) {
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
      mat[i * 4] = f.r; mat[i * 4 + 1] = f.m; mat[i * 4 + 2] = f.p + (e && e.getX(i) > 0.5 ? 0.5 : 0); mat[i * 4 + 3] = 1;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aMat', new THREE.BufferAttribute(mat, 4));
    for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'color', 'aMat'].includes(k)) geo.deleteAttribute(k);
    this.parts.push(geo);
    return this;
  }

  /** add finished geometry from another builder */
  append(g: THREE.BufferGeometry): this {
    if (this.stack.length) g.applyMatrix4(this.stack[this.stack.length - 1]);
    this.parts.push(g);
    return this;
  }

  static mat(x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    return new M4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz));
  }

  /** box with base at y */
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: Paint, ry = 0, rx = 0, rz = 0, bevel?: number) {
    return this.add(bevelBox(w, h, d, bevel), color, GB.mat(x, y + h / 2, z, rx, ry, rz));
  }
  /** cylinder or cone with base at y; seg ≤ 8 makes a flat-sided polygon */
  cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: Paint, seg?: number, ry = 0) {
    return this.add(tubeGeo(rt, rb, h, seg), color, GB.mat(x, y, z, 0, ry, 0));
  }
  /** cylinder along an axis, centred at (x,y,z) */
  rod(r: number, len: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z', color: Paint, r2 = r) {
    const m = GB.mat(x, y, z, axis === 'z' ? Math.PI / 2 : 0, 0, axis === 'x' ? -Math.PI / 2 : 0);
    return this.add(tubeGeo(r2, r, len, undefined, true).translate(0, -len / 2, 0), color, m);
  }
  sphere(r: number, x: number, y: number, z: number, color: Paint, sy = 1) {
    const n = segs(r);
    return this.add(new THREE.SphereGeometry(r, n, Math.max(4, Math.round(n * 0.6))), color, GB.mat(x, y, z, 0, 0, 0, 1, sy, 1));
  }
  dome(r: number, x: number, y: number, z: number, color: Paint, sy = 1) {
    const n = segs(r);
    return this.add(new THREE.SphereGeometry(r, n, Math.max(3, Math.round(n * 0.35)), 0, Math.PI * 2, 0, Math.PI / 2), color, GB.mat(x, y, z, 0, 0, 0, 1, sy, 1));
  }
  torus(r: number, t: number, x: number, y: number, z: number, color: Paint, rx = Math.PI / 2, ry = 0) {
    return this.add(new THREE.TorusGeometry(r, t, coarse ? 5 : t < 0.06 ? 7 : 12, segs(r) + (coarse ? 4 : 10)), color, GB.mat(x, y, z, rx, ry));
  }
  lathe(pts: [number, number][], x: number, y: number, z: number, color: Paint, seg?: number) {
    return this.add(latheGeo(pts, seg), color, GB.mat(x, y, z));
  }
  oct(r: number, x: number, y: number, z: number, color: Paint, sy = 1.6) {
    const g = new THREE.OctahedronGeometry(r).toNonIndexed(); g.computeVertexNormals();
    return this.add(g, color, GB.mat(x, y, z, 0, 0.4, 0, 1, sy, 1));
  }
  /** square bar between two points */
  bar(a: [number, number, number], b: [number, number, number], t: number, color: Paint) {
    const A = new THREE.Vector3(...a), d = new THREE.Vector3(...b).sub(A), l = d.length();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    return this.add(new THREE.BoxGeometry(t, l, t), color, new M4().compose(A.addScaledVector(d, 0.5), q, new THREE.Vector3(1, 1, 1)));
  }
  /** pipe through points with rounded elbows and flanges at both ends */
  pipe(pts: [number, number, number][], r: number, color: Paint, bend = 0.14, flange: Paint | null = null) {
    const P = pts.map((p) => new THREE.Vector3(...p)), path = new THREE.CurvePath<THREE.Vector3>();
    let from = P[0];
    for (let i = 1; i < P.length - 1; i++) {
      const a = P[i - 1].clone().sub(P[i]), c = P[i + 1].clone().sub(P[i]), k = Math.min(bend, a.length() * 0.49, c.length() * 0.49);
      const p = P[i].clone().addScaledVector(a.normalize(), k), q = P[i].clone().addScaledVector(c.normalize(), k);
      path.add(new THREE.LineCurve3(from, p)); path.add(new THREE.QuadraticBezierCurve3(p, P[i], q)); from = q;
    }
    path.add(new THREE.LineCurve3(from, P[P.length - 1]));
    // straight stretches need one step, elbows a few: build rings by hand
    const rings: { p: THREE.Vector3; t: THREE.Vector3 }[] = [];
    path.curves.forEach((c, i) => { const n = c instanceof THREE.LineCurve3 ? 1 : coarse ? 2 : 4; for (let k = i === 0 ? 0 : 1; k <= n; k++) rings.push({ p: c.getPoint(k / n), t: c.getTangent(Math.min(1, k / n)).normalize() }); });
    const s = new Soup(), m = segs(r), up = Math.abs(rings[0].t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    let u = new THREE.Vector3().crossVectors(up, rings[0].t).normalize();
    const loops = rings.map(({ p, t }) => { u = u.clone().addScaledVector(t, -u.dot(t)).normalize(); const v = new THREE.Vector3().crossVectors(t, u); return Array.from({ length: m }, (_, i) => { const a = (i / m) * Math.PI * 2, n = u.clone().multiplyScalar(Math.cos(a)).addScaledVector(v, Math.sin(a)); return { p: p.clone().addScaledVector(n, r).toArray(), n: n.toArray() }; }); });
    for (let i = 0; i + 1 < loops.length; i++) for (let k = 0; k < m; k++) { const a = loops[i][k], b = loops[i][(k + 1) % m], c = loops[i + 1][(k + 1) % m], d = loops[i + 1][k]; s.quad(a.p, b.p, c.p, d.p, a.n, b.n, c.n, d.n); }
    this.add(s.geo(), color);
    if (flange) for (const e of [rings[0], rings[rings.length - 1]]) {
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), e.t);
      this.add(tubeGeo(r * 1.45, r * 1.45, r * 0.7, undefined, true).translate(0, -r * 0.35, 0), flange, new M4().compose(e.p, q, new THREE.Vector3(1, 1, 1)));
    }
    return this;
  }
  /** lattice mast or beam with a square section between two points on a vertical axis or along x/z */
  truss(a: [number, number, number], b: [number, number, number], w0: number, w1: number, color: Paint, bays = 4, t = 0.03) {
    const A = new THREE.Vector3(...a), D = new THREE.Vector3(...b).sub(A), dir = D.clone().normalize();
    const u = Math.abs(dir.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0), v = new THREE.Vector3().crossVectors(dir, u).normalize(); u.crossVectors(v, dir).normalize();
    const pt = (k: number, i: number): [number, number, number] => { const f = k / bays, w = (w0 + (w1 - w0) * f) / 2, c = [[1, 1], [-1, 1], [-1, -1], [1, -1]][i % 4]; const p = A.clone().addScaledVector(D, f).addScaledVector(u, c[0] * w).addScaledVector(v, c[1] * w); return [p.x, p.y, p.z]; };
    for (let i = 0; i < 4; i++) {
      this.bar(pt(0, i), pt(bays, i), t, color);
      for (let k = 0; k < bays; k++) { this.bar(pt(k, i), pt(k + 1, i + 1), t * 0.6, color); if (k) this.bar(pt(k, i), pt(k, i + 1), t * 0.6, color); }
    }
    return this;
  }

  build(): THREE.BufferGeometry | null {
    if (!this.parts.length) return null;
    const g = mergeGeometries(this.parts, false)!;
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

const DIRS = (() => { const o: THREE.Vector3[] = [], n = 18; for (let i = 0; i < n; i++) { const z = 1 - (i + 0.5) / n, r = Math.sqrt(1 - z * z), a = i * 2.39996; o.push(new THREE.Vector3(Math.cos(a) * r, z, Math.sin(a) * r)); } return o; })();
/**
 * Baked ambient shading: marks the solid cells of a coarse grid, then every vertex looks outward for blockers.
 * Costs a few milliseconds per model once, and gives depth on devices that skip the screen-space pass.
 */
export function bakeAO(target: THREE.BufferGeometry, occluders: THREE.BufferGeometry[], strength = 1) {
  const box = new THREE.Box3();
  for (const g of occluders) { g.computeBoundingBox(); box.union(g.boundingBox!); }
  const size = box.getSize(new THREE.Vector3()), cell = Math.max(0.05, Math.max(size.x, size.y, size.z) / 52);
  const nx = Math.ceil(size.x / cell) + 2, ny = Math.ceil(size.y / cell) + 2, nz = Math.ceil(size.z / cell) + 2, ox = box.min.x - cell, oy = box.min.y - cell, oz = box.min.z - cell;
  const grid = new Uint8Array(nx * ny * nz);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), p = new THREE.Vector3();
  for (const g of occluders) {
    const P = g.getAttribute('position');
    for (let i = 0; i < P.count; i += 3) {
      a.fromBufferAttribute(P, i); b.fromBufferAttribute(P, i + 1).sub(a); c.fromBufferAttribute(P, i + 2).sub(a);
      const n = Math.max(1, Math.ceil(Math.max(b.length(), c.length(), b.distanceTo(c)) / (cell * 0.8)));
      for (let u = 0; u <= n; u++) for (let v = 0; u + v <= n; v++) {
        p.copy(a).addScaledVector(b, u / n).addScaledVector(c, v / n);
        grid[(((p.y - oy) / cell) | 0) * nx * nz + (((p.z - oz) / cell) | 0) * nx + (((p.x - ox) / cell) | 0)] = 1;
      }
    }
  }
  const T = target.getAttribute('position'), N = target.getAttribute('normal'), Mt = target.getAttribute('aMat') as THREE.BufferAttribute;
  const n = new THREE.Vector3(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3(), memo = new Map<string, number>();
  const steps = [1.7, 2.6, 3.8, 5.4, 7.6, 10.5];
  for (let i = 0; i < T.count; i++) {
    a.fromBufferAttribute(T, i); n.fromBufferAttribute(N, i).normalize();
    const key = `${Math.round(a.x * 100)},${Math.round(a.y * 100)},${Math.round(a.z * 100)},${Math.round(n.x * 5)},${Math.round(n.y * 5)},${Math.round(n.z * 5)}`;
    let v = memo.get(key);
    if (v === undefined) {
      q.setFromUnitVectors(up, n);
      let occ = 0, tot = 0;
      for (const D of DIRS) {
        d.copy(D).applyQuaternion(q);
        const w = D.y; tot += w;
        for (const s of steps) {
          const x = a.x + n.x * cell * 0.6 + d.x * s * cell, y = a.y + n.y * cell * 0.6 + d.y * s * cell, z = a.z + n.z * cell * 0.6 + d.z * s * cell;
          if (y < 0.02) { occ += w * (0.75 - 0.05 * s); break; } // the ground blocks too
          const gx = ((x - ox) / cell) | 0, gy = ((y - oy) / cell) | 0, gz = ((z - oz) / cell) | 0;
          if (gx < 0 || gy < 0 || gz < 0 || gx >= nx || gy >= ny || gz >= nz) break;
          if (grid[gy * nx * nz + gz * nx + gx]) { occ += w * (1 - s / 14); break; }
        }
      }
      v = Math.max(0, 1 - (occ / tot) * strength);
      memo.set(key, v);
    }
    Mt.setW(i, v);
  }
  Mt.needsUpdate = true;
}
