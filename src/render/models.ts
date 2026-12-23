import * as THREE from 'three';
import { bakeAO, bevelBox, fin, GB, setCoarse, type Finish, type Paint } from './geom';

export interface Model {
  body: THREE.BufferGeometry;
  glow: THREE.BufferGeometry | null;
  spin?: { geo: THREE.BufferGeometry; pivot: THREE.Vector3; axis: 'x' | 'y' | 'z'; speed: number };
  /** a glowing level gauge built on the model (base at y = 0), drawn at baseY and scaled in height by a 0..1 level (battery charge) */
  fill?: { geo: THREE.BufferGeometry; baseY: number };
  height: number;
  emitters: { x: number; y: number; z: number; kind: 'steam' | 'smoke' | 'spark' | 'heat' }[];
  /** width of the foundation (retaining wall at terrace edges); default: the footprint */
  base?: number;
  /** height where power wires attach */
  wire?: number;
}

// ── palette: painted metal, concrete, glass. One accent colour per role, see docs/ART.md ──
const C = {
  white: fin('#e4e6e1', 0.42, 0.0, 4), whiteP: fin('#eceeea', 0.36, 0.0), cream: fin('#d8cdb4', 0.55, 0.0, 4), grey: fin('#8d969f', 0.5, 0.15, 4),
  dark: fin('#343b47', 0.42, 0.35, 4), darkP: fin('#2b313b', 0.45, 0.35), black: fin('#15181e', 0.5, 0.3), rubber: fin('#17191e', 0.9, 0),
  steel: fin('#a7b0ba', 0.36, 0.85, 2), steelD: fin('#5d6671', 0.46, 0.75, 2), copper: fin('#c56b35', 0.32, 0.95, 2), brass: fin('#cfa04a', 0.32, 0.95, 2),
  rib: fin('#aab2ba', 0.45, 0.35, 5), ribD: fin('#4a525e', 0.5, 0.4, 5), ribW: fin('#dcdedb', 0.5, 0.05, 5), ribO: fin('#b4552a', 0.55, 0.1, 5),
  concrete: fin('#a9a297', 0.92, 0, 1), concreteD: fin('#7d776e', 0.94, 0, 1),
  yellow: fin('#eda917', 0.42, 0.05), orange: fin('#dd6222', 0.42, 0.05), red: fin('#c03324', 0.4, 0.05), blue: fin('#2b6cb0', 0.38, 0.1), teal: fin('#1c9a91', 0.4, 0.05), green: fin('#3b8a55', 0.45, 0.05),
  rust: fin('#9a4c28', 0.62, 0.15), rock: fin('#4a3631', 0.9, 0), wood: fin('#8a6238', 0.8, 0), violet: fin('#5d4590', 0.42, 0.1), gold: fin('#e0aa4a', 0.26, 1.0, 2),
  glass: fin('#12283a', 0.06, 0.0, 6), solar: fin('#0c2456', 0.2, 0.0, 3), soil: fin('#3a2e29', 0.95, 0, 1),
};
const pad_ = (s: number): Finish => fin('#8f897f', 0.93, 0, 10 + s);
// glow: colour plus pattern (geom.ts, Finish.p)
const gl = (c: string, p = 0): Finish => fin(c, 0.25, 0, p);
const G = {
  cyan: '#5fe3ff', ice: '#b8f4ff', amber: '#ffae42', green: '#50f590', magenta: '#ff45d2', violet: '#a97bff',
  yellow: '#ffd94f', orange: '#ff7426', white: '#ffffff', blue: '#46a8ff', gold: '#ffcb68', red: '#ff3030', teal: '#2fe6cf', warm: '#ffc98a',
};
const LED = 1, WIN = 2, MOLTEN = 3, FLOW = 4, SCREEN = 5;

type V3 = [number, number, number];

// ── kit ──
/** ground slab with a painted safety line (shader), a kerb and corner bollards */
function pad(b: GB, s: number, h = 0.1) {
  b.add(slab(s - 0.06, h), pad_(s), GB.mat(0, 0, 0));
  if (s >= 2) { const e = s / 2 - 0.11; for (const [x, z] of [[e, e], [-e, e], [e, -e], [-e, -e]]) { b.cyl(0.028, 0.032, 0.17, x, h, z, C.yellow); b.cyl(0.031, 0.031, 0.035, x, h + 0.08, z, C.black); } }
}
/** slab with a finely split top, so the baked shading shows contact shadows around everything on it */
function slab(w: number, h: number) {
  const g = bevelBox(w, h, w, 0.025), n = Math.round(w * 5), t = new THREE.PlaneGeometry(w - 0.05, w - 0.05, n, n).toNonIndexed().rotateX(-Math.PI / 2).translate(0, h / 2 + 0.0006, 0);
  const P = g.getAttribute('position'), N = g.getAttribute('normal'), E = g.getAttribute('edge');
  const p: number[] = [], no: number[] = [], e: number[] = [];
  for (let i = 0; i < P.count; i += 3) { if (N.getY(i) > 0.99 && N.getY(i + 1) > 0.99 && N.getY(i + 2) > 0.99) continue; if (N.getY(i) < -0.99 && N.getY(i + 1) < -0.99) continue; for (let k = 0; k < 3; k++) { p.push(P.getX(i + k), P.getY(i + k), P.getZ(i + k)); no.push(N.getX(i + k), N.getY(i + k), N.getZ(i + k)); e.push(E.getX(i + k)); } }
  const T = t.getAttribute('position');
  for (let i = 0; i < T.count; i++) { p.push(T.getX(i), T.getY(i), T.getZ(i)); no.push(0, 1, 0); e.push(0); }
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); o.setAttribute('normal', new THREE.Float32BufferAttribute(no, 3)); o.setAttribute('edge', new THREE.Float32BufferAttribute(e, 1));
  return o.translate(0, h / 2, 0);
}
function ladder(b: GB, x: number, y: number, z: number, h: number, ry = 0) {
  b.at(x, y, z, ry, () => { for (const s of [-0.06, 0.06]) b.box(0.016, h, 0.016, s, 0, 0, C.steelD); for (let k = 0.08; k < h; k += 0.09) b.box(0.12, 0.012, 0.012, 0, k, 0, C.steel); });
}
/** handrail around a rectangle centred at (x, z) */
function rail(b: GB, w: number, d: number, y: number, x = 0, z = 0, c: Paint = C.yellow) {
  for (const s of [-1, 1]) {
    for (const h of [0.07, 0.14]) { b.box(w, 0.012, 0.012, x, y + h, z + (s * d) / 2, c); b.box(0.012, 0.012, d, x + (s * w) / 2, y + h, z, c); }
    const nx = Math.max(1, Math.round(w / 0.35)), nz = Math.max(1, Math.round(d / 0.35));
    for (let i = 0; i <= nx; i++) b.box(0.014, 0.15, 0.014, x - w / 2 + (w * i) / nx, y, z + (s * d) / 2, c);
    for (let i = 1; i < nz; i++) b.box(0.014, 0.15, 0.014, x + (s * w) / 2, y, z - d / 2 + (d * i) / nz, c);
  }
}
function vent(b: GB, x: number, y: number, z: number, r = 0.09) { b.cyl(r, r, 0.1, x, y, z, C.steel); b.cyl(r * 0.4, r * 1.35, 0.05, x, y + 0.12, z, C.steelD); }
/** roof unit with a round fan opening */
function acUnit(b: GB, x: number, y: number, z: number, w = 0.42, d = 0.42, c: Paint = C.rib) {
  b.box(w, 0.2, d, x, y + 0.03, z, c); b.box(w + 0.03, 0.03, d + 0.03, x, y, z, C.steelD);
  const r = Math.min(w, d) * 0.38;
  b.cyl(r, r, 0.035, x, y + 0.23, z, C.steelD); b.cyl(r * 0.86, r * 0.86, 0.008, x, y + 0.265, z, C.black);
  for (let i = 0; i < 4; i++) b.box(r * 1.6, 0.006, 0.05, x, y + 0.272, z, C.steel, (i * Math.PI) / 4);
}
function chimney(b: GB, x: number, y: number, z: number, h: number, r = 0.13, c: Paint = C.concrete, bands = 2) {
  b.cyl(r * 0.78, r, h, x, y, z, c); b.cyl(r * 1.25, r * 1.35, 0.08, x, y, z, C.steelD);
  for (let i = 0; i < bands; i++) { const k = 1 - 0.12 - i * 0.16; b.cyl(r * 0.79 + (1 - k) * r * 0.2, r * 0.79 + (1 - k) * r * 0.22, h * 0.07, x, y + h * k, z, i % 2 ? C.whiteP : C.red); }
  b.cyl(r * 0.9, r * 0.86, 0.05, x, y + h - 0.02, z, C.steelD); b.cyl(r * 0.62, r * 0.62, 0.01, x, y + h + 0.026, z, C.black);
}
/** upright storage tank with bands and a domed cap */
function tank(b: GB, x: number, y: number, z: number, r: number, h: number, c: Paint = C.whiteP) {
  b.cyl(r, r, h, x, y, z, c); b.dome(r, x, y + h, z, c, 0.4);
  for (const k of [0.12, 0.5, 0.88]) b.torus(r + 0.004, 0.012, x, y + h * k, z, C.steelD);
  b.cyl(0.03, 0.03, 0.05, x, y + h + r * 0.38, z, C.steelD);
}
function cabinet(b: GB, g: GB, x: number, y: number, z: number, ry = 0, c: Paint = C.grey) {
  b.at(x, y, z, ry, () => { b.box(0.2, 0.28, 0.13, 0, 0, 0, c); b.box(0.16, 0.2, 0.01, 0, 0.04, 0.066, C.darkP); });
  g.at(x, y, z, ry, () => { g.box(0.03, 0.02, 0.008, -0.04, 0.2, 0.073, G.green); g.box(0.03, 0.02, 0.008, 0.02, 0.2, 0.073, G.amber); });
}
function crate(b: GB, x: number, y: number, z: number, s = 0.22, ry = 0.2, c: Paint = C.wood) { b.at(x, y, z, ry, () => { b.box(s, s, s, 0, 0, 0, c); for (const k of [-1, 1]) { b.box(s + 0.014, 0.03, 0.03, 0, s - 0.035, (k * s) / 2, C.steelD); b.box(s + 0.014, 0.03, 0.03, 0, 0.005, (k * s) / 2, C.steelD); } }); }
function barrel(b: GB, x: number, y: number, z: number, c: Paint = C.blue) { b.cyl(0.07, 0.07, 0.2, x, y, z, c); for (const k of [0.06, 0.13]) b.torus(0.071, 0.007, x, y + k, z, C.steelD); }
/** lamp on a short post: gives the yard its light at night */
function lamp(b: GB, g: GB, x: number, y: number, z: number, h = 0.62, dx = -0.12, dz = 0, c = G.warm) {
  b.cyl(0.012, 0.018, h, x, y, z, C.darkP); b.bar([x, y + h - 0.01, z], [x + dx, y + h + 0.02, z + dz], 0.016, C.darkP);
  b.box(0.08, 0.02, 0.08, x + dx, y + h + 0.012, z + dz, C.darkP); g.box(0.055, 0.012, 0.055, x + dx, y + h, z + dz, c);
}
/** door in a frame, facing +z in its local frame */
function door(b: GB, g: GB | null, x: number, y: number, z: number, ry = 0, w = 0.24, h = 0.4, c: Paint = C.darkP) {
  b.at(x, y, z, ry, () => { b.box(w + 0.05, h + 0.03, 0.03, 0, 0, 0, C.steelD); b.box(w, h, 0.02, 0, 0, 0.012, c); b.box(w + 0.1, 0.02, 0.1, 0, h + 0.03, 0.04, C.steelD); });
  if (g) g.at(x, y, z, ry, () => { g.box(w * 0.5, 0.018, 0.012, 0, h + 0.012, 0.03, G.warm); });
}
/** roller gate with ribs */
function gate(b: GB, x: number, y: number, z: number, ry: number, w: number, h: number, c: Paint = C.ribD) { b.at(x, y, z, ry, () => { b.box(w + 0.08, h + 0.05, 0.03, 0, 0, 0, C.yellow); b.box(w, h, 0.03, 0, 0, 0.01, c); }); }
/** strip of lit windows facing +z in its local frame */
function strip(b: GB | null, g: GB, x: number, y: number, z: number, ry: number, w: number, h: number, c: Finish) {
  if (b) b.at(x, y, z, ry, () => { b.box(w + 0.04, h + 0.04, 0.02, 0, -0.02, 0, C.black); });
  g.at(x, y, z, ry, () => { g.box(w, h, 0.012, 0, 0, 0.008, c, 0, 0, 0, 0); });
}
const around = (n: number, r: number, f: (x: number, z: number, a: number, i: number) => void, a0 = 0) => { for (let i = 0; i < n; i++) { const a = a0 + (i / n) * Math.PI * 2; f(Math.cos(a) * r, Math.sin(a) * r, a, i); } };
/** put a part on each of the four sides of a square block with half width r; local +z points outward */
const sides = (r: number, f: (x: number, z: number, ry: number, i: number) => void) => { for (let i = 0; i < 4; i++) { const ry = (i * Math.PI) / 2; f(Math.sin(ry) * r, Math.cos(ry) * r, ry, i); } };
function dish(b: GB, x: number, y: number, z: number, r: number, tilt = 0.7, ry = 0.6, c: Paint = C.whiteP) {
  const m = GB.mat(x, y, z, tilt, ry, 0), k = r * 0.38;
  const d = new GB();
  d.lathe([[0.02, 0], [r * 0.45, k * 0.22], [r * 0.8, k * 0.66], [r, k]], 0, 0, 0, c); d.lathe([[r, k], [r * 0.97, k * 0.99], [r * 0.78, k * 0.7], [r * 0.43, k * 0.27], [0.0, 0.03]], 0, 0, 0, C.grey);
  for (let i = 0; i < 3; i++) { const a = (i / 3) * 6.283; d.bar([Math.cos(a) * r * 0.8, k * 0.66, Math.sin(a) * r * 0.8], [0, k * 2, 0], 0.012, C.steelD); }
  d.cyl(0.03, 0.02, 0.06, 0, k * 1.85, 0, C.darkP);
  const g = d.build()!;
  // keep finishes: append the finished geometry as is
  b.append(g.applyMatrix4(m));
}
const out = (b: GB, g: GB, m: Omit<Model, 'body' | 'glow'>): Model => ({ body: b.build()!, glow: g.build(), ...m });
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

type Builder = () => Model;

const builders: Record<string, Builder> = {
  // ───────── core ─────────
  hq() {
    const b = new GB(), g = new GB(), O = Math.PI / 8;
    b.cyl(1.42, 1.47, 0.16, 0, 0, 0, C.concrete, 8, O); b.cyl(1.27, 1.33, 0.1, 0, 0.16, 0, C.concreteD, 8, O);
    g.torus(1.36, 0.018, 0, 0.17, 0, gl(G.cyan, FLOW));
    // ground floor with lit window band
    b.cyl(0.98, 1.06, 0.42, 0, 0.26, 0, C.white, 8, O); b.cyl(1.05, 1.02, 0.07, 0, 0.68, 0, C.darkP, 8, O);
    around(8, 0.955, (x, z, a) => strip(b, g, x, 0.42, z, Math.PI / 2 - a, 0.52, 0.13, gl(G.warm, WIN)));
    // four habitat pods on the diagonals, joined by tubes
    around(4, 1.12, (x, z, a) => {
      b.cyl(0.3, 0.32, 0.26, x, 0.26, z, C.whiteP); b.dome(0.3, x, 0.52, z, C.whiteP, 0.8); b.torus(0.305, 0.022, x, 0.52, z, C.darkP);
      b.cyl(0.07, 0.09, 0.06, x, 0.75, z, C.steelD);
      g.torus(0.314, 0.012, x, 0.45, z, G.cyan);
      b.at(x * 1.27, 0.27, z * 1.27, Math.PI / 2 - a, () => b.box(0.16, 0.2, 0.05, 0, 0, 0, C.darkP));
      g.at(x * 1.27, 0.27, z * 1.27, Math.PI / 2 - a, () => g.box(0.09, 0.1, 0.012, 0, 0.05, 0.026, G.warm));
    }, Math.PI / 4);
    // tower: tapered hull with fins
    b.lathe([[0.7, 0.74], [0.6, 0.95], [0.5, 1.4], [0.45, 1.95], [0.47, 2.05]], 0, 0, 0, C.whiteP);
    around(8, 0.0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); b.bar([c * 0.71, 0.76, s * 0.71], [c * 0.5, 1.45, s * 0.5], 0.06, C.darkP); b.bar([c * 0.5, 1.45, s * 0.5], [c * 0.47, 2.03, s * 0.47], 0.045, C.darkP); }, O);
    around(4, 0.0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); g.at(c * 0.545, 1.2, s * 0.545, Math.PI / 2 - a, () => { for (let i = 0; i < 5; i++) g.box(0.12, 0.035, 0.012, 0, i * 0.12, -i * 0.018, i % 2 ? G.warm : G.ice); }); });
    // observation deck
    b.cyl(0.72, 0.5, 0.16, 0, 2.03, 0, C.darkP); b.cyl(0.6, 0.6, 0.22, 0, 2.19, 0, C.glass); g.cyl(0.585, 0.585, 0.14, 0, 2.23, 0, gl(G.warm, WIN));
    g.torus(0.725, 0.022, 0, 2.18, 0, G.cyan); around(12, 0.615, (x, z) => b.box(0.022, 0.22, 0.022, x, 2.19, z, C.darkP));
    b.cyl(0.6, 0.7, 0.09, 0, 2.41, 0, C.whiteP);
    b.dome(0.42, 0, 2.5, 0, C.whiteP); b.torus(0.425, 0.02, 0, 2.51, 0, C.steelD);
    dish(b, 0.33, 2.72, 0.33, 0.2, 0.75, 0.8);
    // mast
    b.truss([0, 2.86, 0], [0, 3.75, 0], 0.13, 0.05, C.steel, 6, 0.018); b.cyl(0.01, 0.016, 0.55, 0, 3.75, 0, C.steel);
    for (const y of [3.2, 3.5]) { b.box(0.34, 0.016, 0.016, 0, y, 0, C.steelD); b.box(0.016, 0.016, 0.34, 0, y, 0, C.steelD); }
    g.sphere(0.045, 0, 4.32, 0, G.red); g.sphere(0.022, 0.17, 3.21, 0, G.cyan); g.sphere(0.022, -0.17, 3.21, 0, G.cyan);
    // entrance steps and landing lights on the front
    b.box(0.5, 0.09, 0.24, 0, 0.17, 1.13, C.concrete); b.box(0.5, 0.05, 0.36, 0, 0.12, 1.26, C.concrete); door(b, g, 0, 0.27, 0.97, 0, 0.26, 0.34);
    for (const s of [-1, 1]) g.box(0.03, 0.02, 0.3, s * 0.28, 0.17, 1.3, G.cyan);
    ladder(b, -0.52, 1.0, -0.28, 1.05, Math.PI / 2 + 0.5);
    return out(b, g, { height: 4.4, emitters: [], wire: 2.24 });
  },

  // ───────── power ─────────
  solar() {
    const b = new GB(), g = new GB();
    b.box(1.9, 0.035, 0.34, 0, 0, -0.5, C.concreteD); b.box(1.9, 0.035, 0.34, 0, 0, 0.5, C.concreteD);
    for (const z of [-0.5, 0.5]) {
      b.rod(0.028, 1.8, 0, 0.4, z, 'x', C.steelD);
      for (const x of [-0.78, 0, 0.78]) { b.cyl(0.026, 0.034, 0.38, x, 0.03, z, C.steel); b.box(0.1, 0.04, 0.14, x, 0.36, z, C.steelD); }
      const m = (y: number) => GB.mat(0, 0.43, z, 0.5).multiply(GB.mat(0, y, 0));
      b.add(bevelBox(1.86, 0.035, 0.84, 0.012), C.steel, m(0));
      for (const x of [-0.62, 0, 0.62]) b.add(new THREE.PlaneGeometry(0.585, 0.79, 1, 2).rotateX(-Math.PI / 2), C.solar, m(0.0185).multiply(GB.mat(x, 0, 0)));
      for (const x of [-0.45, 0.45]) b.add(bevelBox(0.05, 0.05, 0.7), C.steelD, m(-0.045).multiply(GB.mat(x, 0, 0)));
    }
    b.box(0.2, 0.26, 0.12, -0.82, 0.02, 0.0, C.whiteP); g.box(0.05, 0.025, 0.012, -0.82, 0.2, 0.062, G.green);
    b.pipe([[-0.72, 0.03, 0], [0.7, 0.03, 0]], 0.018, C.rubber); b.pipe([[0.0, 0.03, -0.4], [0.0, 0.03, 0.4]], 0.018, C.rubber);
    return out(b, g, { height: 0.95, emitters: [], wire: 0.55 });
  },
  pole() {
    const b = new GB(), g = new GB();
    b.box(0.3, 0.1, 0.3, 0, 0, 0, C.concrete); b.cyl(0.034, 0.062, 2.02, 0, 0.08, 0, C.steelD);
    b.box(0.74, 0.05, 0.05, 0, 1.86, 0, C.steelD); b.box(0.46, 0.04, 0.04, 0, 1.6, 0, C.steelD);
    b.bar([0, 1.55, 0], [0.26, 1.86, 0], 0.02, C.steelD); b.bar([0, 1.55, 0], [-0.26, 1.86, 0], 0.02, C.steelD);
    for (const x of [-0.32, 0, 0.32]) { b.cyl(0.02, 0.02, 0.15, x, 1.91, 0, C.whiteP); for (const k of [0.03, 0.075, 0.12]) b.cyl(0.036, 0.04, 0.018, x, 1.91 + k, 0, C.whiteP); }
    b.cyl(0.085, 0.085, 0.24, 0.13, 1.18, 0, C.grey); b.box(0.1, 0.03, 0.03, 0.06, 1.3, 0, C.steelD); b.cyl(0.02, 0.02, 0.05, 0.13, 1.42, 0, C.whiteP);
    b.bar([0, 1.02, 0], [-0.22, 1.12, 0], 0.018, C.steelD); b.box(0.1, 0.022, 0.07, -0.25, 1.115, 0, C.darkP); g.box(0.075, 0.014, 0.05, -0.25, 1.102, 0, G.warm);
    return out(b, g, { height: 2.15, emitters: [], base: 0.36, wire: 2.05 });
  },
  battery() {
    const b = new GB(), g = new GB(), f = new GB();
    pad(b, 2); b.box(1.66, 0.09, 0.8, 0, 0.1, 0, C.darkP);
    for (const x of [-0.55, 0, 0.55]) {
      b.cyl(0.225, 0.225, 0.98, x, 0.19, 0, C.whiteP); b.dome(0.225, x, 1.17, 0, C.whiteP, 0.35);
      b.torus(0.228, 0.022, x, 0.24, 0, C.yellow); b.torus(0.228, 0.022, x, 1.14, 0, C.darkP);
      // level window on the front of each cell: dark when empty, the glowing fill rises with the charge
      b.box(0.18, 0.84, 0.05, x, 0.24, 0.205, C.black); f.box(0.12, 0.78, 0.02, x, 0, 0.228, G.white, 0, 0, 0, 0);
      b.cyl(0.035, 0.045, 0.1, x - 0.07, 1.23, 0, C.copper); b.cyl(0.035, 0.045, 0.1, x + 0.07, 1.23, 0, C.steelD);
    }
    b.pipe([[-0.62, 1.31, 0], [-0.62, 1.4, 0], [0.62, 1.4, 0], [0.62, 1.31, 0]], 0.022, C.rubber, 0.08);
    b.box(0.3, 0.62, 0.34, 0, 0.1, -0.62, C.grey); g.box(0.2, 0.04, 0.012, 0, 0.6, -0.445, gl(G.green, LED)); cabinet(b, g, 0.72, 0.1, -0.6);
    for (const x of [-0.55, 0.55]) b.pipe([[x, 0.35, -0.2], [x, 0.35, -0.6], [0.14 * Math.sign(x), 0.35, -0.6]], 0.03, C.orange, 0.12);
    return out(b, g, { fill: { geo: f.build()!, baseY: 0.27 }, height: 1.5, emitters: [], wire: 1.42 });
  },
  substation() {
    const b = new GB(), g = new GB();
    pad(b, 2, 0.07);
    for (const z of [-0.78, 0.78]) {
      for (const x of [-0.8, 0.8]) { b.truss([x, 0.07, z], [x, 1.78, z], 0.16, 0.1, C.steel, 6, 0.02); b.box(0.2, 0.05, 0.2, x, 0.06, z, C.concrete); }
      b.truss([-0.8, 1.72, z], [0.8, 1.72, z], 0.11, 0.11, C.steel, 9, 0.017);
      for (const x of [-0.45, 0, 0.45]) { for (let k = 0; k < 4; k++) b.cyl(0.036, 0.04, 0.022, x, 1.6 - k * 0.045, z, C.whiteP); b.cyl(0.012, 0.012, 0.2, x, 1.44, z, C.steelD); }
    }
    for (const x of [-0.45, 0, 0.45]) {
      b.box(0.34, 0.42, 0.5, x, 0.14, 0, C.green); b.box(0.36, 0.04, 0.52, x, 0.55, 0, C.steelD);
      for (const s of [-1, 1]) for (let k = -2; k <= 2; k++) b.box(0.05, 0.34, 0.012, x + k * 0.062, 0.18, s * 0.275, C.steelD);
      for (const z of [-0.14, 0.14]) { b.cyl(0.022, 0.03, 0.32, x, 0.59, z, C.brass); for (let k = 0; k < 4; k++) b.cyl(0.042, 0.048, 0.026, x, 0.62 + k * 0.055, z, C.whiteP); }
      b.bar([x, 0.9, 0.14], [x, 1.45, 0.78], 0.012, C.copper); b.bar([x, 0.9, -0.14], [x, 1.45, -0.78], 0.012, C.copper);
      b.rod(0.075, 0.3, x, 0.7, 0, 'x', C.green);
    }
    cabinet(b, g, 0.0, 0.07, 0.62, 0, C.whiteP); g.box(0.5, 0.03, 0.012, 0, 0.42, 0.262, gl(G.yellow, LED));
    for (const x of [-0.8, 0.8]) { b.cyl(0.01, 0.014, 0.22, x, 1.78, 0.78, C.steel); g.sphere(0.035, x, 2.02, 0.78, G.yellow); }
    lamp(b, g, -0.86, 0.07, 0.0, 0.7, 0.14, 0);
    return out(b, g, { height: 2.1, emitters: [], wire: 1.8 });
  },
  gridbat() {
    const b = new GB(), g = new GB(), f = new GB();
    pad(b, 2);
    for (const z of [-0.46, 0.46]) {
      b.box(1.7, 0.7, 0.66, 0, 0.16, z, C.ribW); b.box(1.74, 0.05, 0.7, 0, 0.12, z, C.darkP); b.box(1.74, 0.045, 0.7, 0, 0.83, z, C.darkP);
      for (const x of [-0.85, 0.85]) for (const s of [-1, 1]) b.box(0.06, 0.74, 0.06, x, 0.13, z + s * 0.325, C.darkP);
      b.box(1.44, 0.52, 0.04, 0, 0.23, z + 0.33, C.black); f.box(1.38, 0.46, 0.012, 0, 0, z + 0.352, G.white, 0, 0, 0, 0);
      for (let i = -2; i <= 2; i++) b.box(0.02, 0.5, 0.02, i * 0.275, 0.24, z + 0.355, C.darkP);
      for (const x of [-0.5, 0.15]) acUnit(b, x, 0.875, z, 0.44, 0.4, C.grey);
      b.pipe([[0.55, 0.92, z], [0.78, 0.92, z], [0.78, 0.92, 0]], 0.03, C.orange, 0.08); g.box(0.012, 0.04, 0.4, 0.856, 0.62, z, gl(G.green, LED));
      b.box(0.02, 0.5, 0.26, 0.852, 0.2, z, C.grey);
    }
    return out(b, g, { fill: { geo: f.build()!, baseY: 0.26 }, height: 1.3, emitters: [], wire: 1.0 });
  },
  gas() {
    const b = new GB(), g = new GB();
    pad(b, 2);
    // turbine hall: horizontal machine on a skid
    b.box(1.56, 0.12, 0.72, -0.08, 0.1, 0.34, C.darkP);
    b.rod(0.3, 0.72, -0.28, 0.58, 0.34, 'x', C.whiteP); b.rod(0.22, 0.34, 0.24, 0.58, 0.34, 'x', C.steel, 0.3); b.rod(0.34, 0.1, 0.12, 0.58, 0.34, 'x', C.orange); b.rod(0.34, 0.08, -0.62, 0.58, 0.34, 'x', C.orange);
    for (const x of [-0.5, -0.36, -0.22, -0.08]) b.torus(0.302, 0.014, x, 0.58, 0.34, C.steelD, 0, Math.PI / 2);
    b.rod(0.25, 0.26, 0.54, 0.58, 0.34, 'x', C.steelD); g.torus(0.262, 0.03, 0.44, 0.58, 0.34, gl(G.orange, FLOW), 0, Math.PI / 2);
    b.box(0.26, 0.5, 0.54, -0.84, 0.16, 0.34, C.ribD); b.box(0.04, 0.42, 0.46, -0.98, 0.2, 0.34, C.black);
    // exhaust stack and silencer
    b.pipe([[0.62, 0.58, 0.34], [0.78, 0.58, 0.34], [0.78, 0.58, -0.46], [0.52, 0.58, -0.46]], 0.12, C.steel, 0.2);
    chimney(b, 0.45, 0.1, -0.5, 2.25, 0.21, C.concrete, 3); ladder(b, 0.45, 0.4, -0.28, 1.8);
    // fuel skid
    b.rod(0.15, 0.74, -0.42, 0.36, -0.6, 'x', C.red); for (const x of [-0.78, -0.06]) b.sphere(0.15, x, 0.36, -0.6, C.red); for (const x of [-0.65, -0.2]) b.box(0.08, 0.2, 0.28, x, 0.1, -0.6, C.steelD);
    b.pipe([[-0.42, 0.5, -0.6], [-0.42, 0.68, -0.6], [-0.42, 0.68, -0.2], [-0.42, 0.86, 0.1], [-0.42, 0.86, 0.34]], 0.028, C.yellow, 0.08);
    cabinet(b, g, 0.2, 0.1, 0.82); g.box(0.6, 0.025, 0.012, -0.1, 0.17, 0.705, gl(G.orange, LED)); lamp(b, g, 0.86, 0.1, 0.8, 0.7, -0.12, -0.04);
    return out(b, g, { height: 2.5, emitters: [{ x: 0.45, y: 2.45, z: -0.5, kind: 'smoke' }], wire: 1.0 });
  },
  wind() {
    const b = new GB(), g = new GB(), s = new GB();
    b.cyl(0.42, 0.5, 0.12, 0, 0, 0, C.concrete); b.cyl(0.2, 0.22, 0.06, 0, 0.12, 0, C.steelD); around(10, 0.3, (x, z) => b.cyl(0.018, 0.018, 0.05, x, 0.12, z, C.steelD));
    b.cyl(0.075, 0.15, 3.95, 0, 0.16, 0, C.whiteP); for (const y of [1.4, 2.7]) b.torus(0.155 - y * 0.018, 0.006, 0, y, 0, C.grey); b.cyl(0.083, 0.087, 0.12, 0, 3.4, 0, C.red);
    door(b, g, 0, 0.16, 0.145, 0, 0.12, 0.26); b.box(0.32, 0.3, 0.22, 0.5, 0.0, -0.32, C.grey); g.box(0.12, 0.025, 0.012, 0.5, 0.22, -0.205, gl(G.green, LED));
    b.box(0.24, 0.25, 0.62, 0, 4.1, 0.02, C.whiteP, 0, 0, 0, 0.07); b.rod(0.1, 0.12, 0, 4.22, 0.36, 'z', C.grey); b.box(0.16, 0.06, 0.2, 0, 4.34, -0.16, C.grey);
    b.cyl(0.008, 0.01, 0.16, 0.05, 4.4, -0.2, C.steelD); g.sphere(0.032, -0.05, 4.44, -0.2, G.red);
    // blades: twisted, tapered, with red tips
    const blade = (): THREE.BufferGeometry => {
      const n = 10, L = 1.78, p: number[] = [];
      const ring = (k: number) => { const t = k / n, y = 0.08 + t * L, ch = (t < 0.18 ? 0.06 + t * 0.7 : 0.186 * (1 - (t - 0.18) * 0.92)) * 0.95, th = 0.05 * (1 - t) + 0.008, tw = 0.55 * (1 - t) ** 2 + 0.06, c = Math.cos(tw), q = Math.sin(tw); return ([[-0.35, 0], [0.1, 1], [0.65, 0], [0.1, -1]] as const).map(([u, v]) => { const x = u * ch, z = (v * th) / 2; return [x * c - z * q, y, x * q + z * c]; }); };
      for (let k = 0; k < n; k++) { const A = ring(k), B = ring(k + 1); for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; p.push(...A[i], ...B[i], ...B[j], ...A[i], ...B[j], ...A[j]); } }
      const o = new THREE.BufferGeometry(); o.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); o.computeVertexNormals(); return o;
    };
    for (let i = 0; i < 3; i++) s.add(blade(), C.whiteP, GB.mat(0, 0, 0, 0, 0, (i / 3) * Math.PI * 2));
    s.rod(0.1, 0.16, 0, 0, 0.0, 'z', C.whiteP); s.sphere(0.1, 0, 0, 0.08, C.whiteP, 1);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 4.22, 0.46), axis: 'z', speed: 1.4 }, height: 5.2, emitters: [], base: 1.05, wire: 0.5 });
  },
  fusion() {
    const b = new GB(), g = new GB();
    pad(b, 3); b.cyl(1.32, 1.38, 0.26, 0, 0.1, 0, C.concrete); g.torus(1.35, 0.022, 0, 0.33, 0, gl(G.violet, FLOW)); b.cyl(1.05, 1.1, 0.12, 0, 0.36, 0, C.darkP);
    b.torus(0.82, 0.29, 0, 0.92, 0, C.steel); // vessel
    g.torus(0.82, 0.298, 0, 0.92, 0, gl(G.violet, FLOW)); // plasma shows between the coils
    around(12, 0.82, (x, z, a) => {
      b.add(new THREE.TorusGeometry(0.335, 0.055, 8, 22), C.copper, GB.mat(x, 0.92, z, 0, -a, 0)); b.add(new THREE.TorusGeometry(0.4, 0.02, 6, 22), C.darkP, GB.mat(x, 0.92, z, 0, -a, 0));
      b.box(0.2, 0.44, 0.1, Math.cos(a) * 1.18, 0.4, Math.sin(a) * 1.18, C.grey, -a);
    });
    b.cyl(0.3, 0.36, 0.95, 0, 0.44, 0, C.whiteP); b.dome(0.3, 0, 1.39, 0, C.whiteP, 0.7); g.torus(0.315, 0.025, 0, 1.24, 0, gl(G.violet, FLOW)); g.sphere(0.07, 0, 1.64, 0, G.white);
    around(4, 0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); b.pipe([[c * 0.3, 1.18, s * 0.3], [c * 0.62, 1.42, s * 0.62], [c * 1.28, 1.42, s * 1.28], [c * 1.28, 0.3, s * 1.28]], 0.05, C.blue, 0.16, C.steelD); }, 0.4);
    around(4, 1.72, (x, z, a) => { b.at(x, 0.1, z, -a, () => { b.cyl(0.14, 0.14, 0.5, 0, 0, 0, C.whiteP); b.dome(0.14, 0, 0.5, 0, C.whiteP, 0.5); }); b.pipe([[x, 0.45, z], [x * 0.78, 0.45, z * 0.78]], 0.04, C.blue); }, Math.PI / 4);
    b.at(1.02, 0.1, 1.28, 0.0, () => { b.box(0.62, 0.36, 0.26, 0, 0, 0, C.white); }); strip(b, g, 1.02, 0.24, 1.412, 0, 0.5, 0.1, gl(G.violet, WIN)); cabinet(b, g, -1.3, 0.1, 0.5, -Math.PI / 2);
    lamp(b, g, -1.32, 0.1, -0.55, 0.8, 0.15, 0); rail(b, 0.7, 0.32, 0.46, 1.02, 1.28);
    return out(b, g, { height: 1.9, emitters: [{ x: 1.2, y: 0.7, z: 1.2, kind: 'steam' }], wire: 1.6 });
  },

  // ───────── extraction ─────────
  quarry() {
    const b = new GB(), g = new GB(), s = new GB();
    pad(b, 2);
    // working pit with crystal seams
    for (const [w, d, x, z] of [[1.24, 0.2, 0, -0.52], [1.24, 0.2, 0, 0.52], [0.2, 0.86, -0.52, 0], [0.2, 0.86, 0.52, 0]] as const) b.box(w, 0.26, d, x, 0.1, z, C.yellow);
    b.box(0.86, 0.04, 0.86, 0, 0.1, 0, C.soil); for (const [x, z, h, a] of [[-0.26, 0.2, 0.2, 0.3], [0.24, -0.26, 0.16, 1.2], [-0.2, -0.24, 0.13, 2.1], [0.28, 0.24, 0.12, 0.8]]) { const q = new THREE.CylinderGeometry(0.0, 0.055, h * 1.3, 6).toNonIndexed(); q.computeVertexNormals(); g.add(q, G.ice, GB.mat(x, 0.14 + h * 0.6, z, 0.2, a, 0.15)); }
    // derrick
    const leg = 0.5, top = 0.13;
    for (const [x, z] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) b.bar([x * leg, 0.34, z * leg], [x * top, 2.02, z * top], 0.06, C.darkP);
    for (let k = 1; k <= 3; k++) { const f = k / 4, w = leg + (top - leg) * f, y = 0.34 + 1.68 * f; for (const s2 of [-1, 1]) { b.box(w * 2, 0.03, 0.03, 0, y, s2 * w, C.steelD); b.box(0.03, 0.03, w * 2, s2 * w, y, 0, C.steelD); } }
    for (const s2 of [-1, 1]) { b.bar([-leg * 0.98, 0.36, s2 * leg], [0.4 * 0.98, 0.78, s2 * 0.41], 0.022, C.steelD); b.bar([s2 * leg, 0.36, -leg], [s2 * 0.41, 0.78, 0.41], 0.022, C.steelD); }
    b.box(0.42, 0.24, 0.36, 0, 2.02, 0, C.yellow); b.rod(0.09, 0.2, 0.28, 2.15, 0, 'x', C.steelD); b.cyl(0.1, 0.12, 0.08, 0, 2.26, 0, C.darkP); g.sphere(0.03, 0, 2.38, 0, G.red);
    // hopper with the haul
    b.at(0.68, 0.1, 0.68, 0, () => { for (const [x, z] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) b.bar([x * 0.17, 0, z * 0.17], [x * 0.17, 0.3, z * 0.17], 0.03, C.steelD); });
    b.cyl(0.25, 0.12, 0.28, 0.68, 0.38, 0.68, C.steel, 4, Math.PI / 4); g.oct(0.09, 0.64, 0.7, 0.66, G.ice); g.oct(0.07, 0.75, 0.68, 0.74, G.ice);
    b.pipe([[0.12, 1.9, 0.05], [0.4, 1.5, 0.4], [0.62, 0.72, 0.62]], 0.03, C.rubber, 0.3);
    b.box(0.34, 0.4, 0.34, -0.72, 0.1, 0.7, C.whiteP); b.box(0.38, 0.03, 0.38, -0.72, 0.5, 0.7, C.darkP); strip(b, g, -0.72, 0.3, 0.872, 0, 0.24, 0.12, gl(G.warm, WIN)); strip(null, g, -0.546, 0.3, 0.7, Math.PI / 2, 0.24, 0.12, gl(G.warm, WIN));
    cabinet(b, g, -0.75, 0.1, -0.7); barrel(b, 0.76, 0.1, -0.74, C.red); barrel(b, 0.6, 0.1, -0.8, C.blue);
    s.cyl(0.045, 0.045, 1.5, 0, -1.6, 0, C.steel); s.cyl(0.0, 0.13, 0.22, 0, -1.72, 0, C.steelD); s.cyl(0.13, 0.13, 0.08, 0, -1.52, 0, C.yellow);
    for (let i = 0; i < 9; i++) s.box(0.26, 0.025, 0.07, 0, -1.4 + i * 0.09, 0, C.steelD, (i * Math.PI) / 4.5, 0.25);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 2.0, 0), axis: 'y', speed: 3 }, height: 2.5, emitters: [{ x: 0, y: 0.45, z: 0, kind: 'spark' }] });
  },
  drill() {
    const b = new GB(), g = new GB(), s = new GB();
    pad(b, 2);
    // tracked machine with a bucket wheel
    for (const z of [-0.2, 0.52]) { b.box(1.18, 0.2, 0.22, -0.22, 0.1, z, C.rubber, 0, 0, 0, 0.08); for (const x of [-0.62, -0.36, -0.08, 0.18]) b.rod(0.07, 0.23, x, 0.2, z, 'z', C.steelD); }
    b.box(1.08, 0.12, 0.66, -0.24, 0.28, 0.16, C.darkP); b.box(0.92, 0.46, 0.62, -0.36, 0.4, 0.16, C.orange); b.box(0.5, 0.2, 0.56, -0.52, 0.86, 0.16, C.orange); b.box(0.52, 0.03, 0.58, -0.52, 1.06, 0.16, C.darkP);
    for (let i = 0; i < 4; i++) b.box(0.3, 0.025, 0.012, -0.5, 0.52 + i * 0.07, 0.474, C.black);
    // cab
    b.box(0.3, 0.42, 0.34, -0.02, 0.4, 0.3, C.orange); b.box(0.26, 0.2, 0.36, 0.0, 0.58, 0.3, C.glass); g.box(0.06, 0.05, 0.02, 0.14, 0.46, 0.42, G.warm); g.box(0.06, 0.05, 0.02, 0.14, 0.46, 0.18, G.warm); strip(null, g, 0.135, 0.62, 0.3, Math.PI / 2, 0.24, 0.1, gl(G.warm, WIN));
    g.box(0.36, 0.03, 0.012, -0.5, 0.94, 0.446, gl(G.amber, LED)); g.sphere(0.04, -0.3, 1.11, 0.3, G.amber); b.cyl(0.035, 0.045, 0.34, -0.7, 1.06, 0.0, C.steelD); b.cyl(0.04, 0.04, 0.03, -0.7, 1.4, 0.0, C.black);
    // boom
    b.truss([0.0, 0.72, -0.1], [0.62, 1.12, -0.42], 0.2, 0.13, C.yellow, 5, 0.03); b.bar([-0.3, 1.08, 0.0], [0.55, 1.18, -0.38], 0.022, C.steelD); b.rod(0.045, 0.5, 0.2, 0.7, -0.22, 'x', C.steel);
    b.box(0.09, 0.09, 0.34, 0.5, 1.08, -0.52, C.darkP);
    // ore heap and chute
    for (const [x, z, r] of [[0.66, 0.6, 0.18], [0.8, 0.44, 0.12], [0.54, 0.74, 0.12], [0.7, 0.8, 0.1], [0.46, 0.58, 0.09]]) { const o = new THREE.IcosahedronGeometry(r, 0); o.computeVertexNormals(); b.add(o, C.rock, GB.mat(x, 0.1 + r * 0.55, z, x * 5, z * 7, 0, 1, 0.85, 1)); }
    b.box(0.5, 0.04, 0.24, 0.3, 0.44, 0.56, C.steelD, -0.25, 0, -0.5); cabinet(b, g, -0.76, 0.1, -0.74); barrel(b, -0.5, 0.1, -0.78, C.red); crate(b, -0.2, 0.1, -0.76, 0.2);
    for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; s.add(bevelBox(0.17, 0.13, 0.16), C.yellow, GB.mat(0, Math.sin(a) * 0.45, Math.cos(a) * 0.45, -a, 0, 0)); s.add(bevelBox(0.18, 0.04, 0.05), C.steel, GB.mat(0, Math.sin(a + 0.16) * 0.52, Math.cos(a + 0.16) * 0.52, -a, 0, 0)); }
    s.torus(0.4, 0.035, 0, 0, 0, C.darkP, 0, Math.PI / 2); for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; s.bar([0, 0, 0], [0, Math.sin(a) * 0.4, Math.cos(a) * 0.4], 0.04, C.steelD); } s.rod(0.1, 0.16, 0, 0, 0, 'x', C.steelD);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0.62, 0.92, -0.52), axis: 'x', speed: 1.6 }, height: 1.6, emitters: [] });
  },
  raremine() {
    const b = new GB(), g = new GB();
    pad(b, 2); b.cyl(0.62, 0.68, 0.16, 0, 0.1, 0, C.concrete, 6); b.cyl(0.5, 0.5, 0.02, 0, 0.255, 0, C.black, 6); g.cyl(0.4, 0.4, 0.012, 0, 0.27, 0, gl(G.violet, MOLTEN), 6);
    around(6, 0.5, (x, z, a) => g.at(x, 0.2, z, -a, () => g.box(0.02, 0.08, 0.22, 0.13, 0, 0, G.violet)));
    // head frame with winding wheel
    for (const sg of [-1, 1]) { b.bar([-0.52, 0.18, sg * 0.4], [0.0, 1.62, sg * 0.13], 0.065, C.violet); b.bar([0.52, 0.18, sg * 0.4], [0.0, 1.62, sg * 0.13], 0.065, C.violet); b.bar([-0.34, 0.7, sg * 0.31], [0.34, 0.7, sg * 0.31], 0.035, C.steelD); b.bar([-0.2, 1.08, sg * 0.24], [0.2, 1.08, sg * 0.24], 0.03, C.steelD); }
    for (const x of [-0.34, 0.34]) b.bar([x, 0.7, -0.31], [x, 0.7, 0.31], 0.035, C.steelD);
    b.box(0.32, 0.05, 0.42, 0, 1.6, 0, C.darkP); for (const z of [-0.15, 0.15]) b.box(0.08, 0.24, 0.04, 0, 1.64, z, C.steelD);
    b.cyl(0.014, 0.014, 1.2, 0, 0.55, 0.0, C.steelD); b.box(0.24, 0.24, 0.24, 0, 0.42, 0, C.yellow); g.oct(0.11, 0, 0.75, 0, G.violet);
    b.box(0.5, 0.42, 0.44, -0.66, 0.1, -0.66, C.dark); b.box(0.54, 0.04, 0.48, -0.66, 0.52, -0.66, C.steelD); strip(b, g, -0.66, 0.32, -0.435, 0, 0.34, 0.1, gl(G.warm, WIN)); vent(b, -0.7, 0.56, -0.7, 0.07);
    b.bar([0.04, 1.78, 0], [-0.62, 0.5, -0.5], 0.014, C.steelD); tank(b, 0.7, 0.1, -0.68, 0.17, 0.46, C.grey);
    crate(b, 0.72, 0.1, 0.66, 0.22, 0.3, C.violet); crate(b, 0.5, 0.1, 0.78, 0.17, 0.9, C.violet); g.oct(0.06, 0.72, 0.37, 0.66, G.violet, 1.2); cabinet(b, g, -0.76, 0.1, 0.7); lamp(b, g, 0.88, 0.1, 0.1, 0.7, -0.13, 0);
    const s = new GB(); s.torus(0.19, 0.028, 0, 0, 0, C.yellow, 0); for (let i = 0; i < 3; i++) { const a = (i / 3) * Math.PI; s.bar([Math.cos(a) * 0.19, Math.sin(a) * 0.19, 0], [-Math.cos(a) * 0.19, -Math.sin(a) * 0.19, 0], 0.024, C.yellow); } s.rod(0.04, 0.3, 0, 0, 0, 'z', C.steelD);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 1.86, 0), axis: 'z', speed: 2.2 }, height: 2.1, emitters: [{ x: 0, y: 0.4, z: 0, kind: 'spark' }] });
  },

  // ───────── refining ─────────
  furnace() {
    const b = new GB(), g = new GB();
    pad(b, 2);
    // hall with pitched roof
    b.box(0.86, 0.86, 1.5, -0.44, 0.1, 0.02, C.cream); b.box(0.9, 0.06, 1.54, -0.44, 0.1, 0.02, C.darkP);
    for (const s of [-1, 1]) b.add(bevelBox(0.56, 0.045, 1.62, 0.012), C.ribD, GB.mat(-0.44 + s * 0.235, 1.07, 0.02, 0, 0, -s * 0.52));
    { const t = new THREE.CylinderGeometry(0.29, 0.29, 1.49, 3).toNonIndexed(); t.computeVertexNormals(); b.add(t, C.cream, GB.mat(-0.44, 1.02, 0.02, Math.PI / 2, 0, 0, 1.5, 1, 0.75)); }
    b.box(0.2, 0.1, 1.0, -0.44, 1.17, 0.02, C.steelD); gate(b, -0.44, 0.1, 0.775, 0, 0.42, 0.52); strip(b, g, -0.44, 0.74, 0.775, 0, 0.5, 0.1, gl(G.warm, WIN));
    // arc furnace: lined vessel, three graphite electrodes, glowing hearth
    b.cyl(0.42, 0.46, 0.2, 0.44, 0.1, 0.3, C.concrete); b.cyl(0.4, 0.42, 0.5, 0.44, 0.3, 0.3, C.steelD); for (const y of [0.4, 0.62]) b.torus(0.415, 0.022, 0.44, y, 0.3, C.darkP);
    b.lathe([[0.42, 0], [0.4, 0.06], [0.26, 0.17], [0.24, 0.2]], 0.44, 0.8, 0.3, C.steel); g.cyl(0.25, 0.25, 0.012, 0.44, 0.965, 0.3, gl(G.orange, MOLTEN)); g.torus(0.415, 0.016, 0.44, 0.8, 0.3, G.orange);
    around(3, 0.12, (x, z) => { b.cyl(0.045, 0.045, 0.72, 0.44 + x, 0.96, 0.3 + z, C.rubber); b.cyl(0.062, 0.062, 0.06, 0.44 + x, 1.42, 0.3 + z, C.copper); b.bar([0.44 + x, 1.45, 0.3 + z], [0.02, 1.5, 0.3 + z * 1.4], 0.03, C.copper); });
    b.box(0.12, 1.36, 0.12, 0.0, 0.3, 0.3, C.yellow); g.at(0.44, 0.36, 0.72, 0, () => { g.box(0.2, 0.16, 0.02, 0, 0, 0.0, gl(G.orange, MOLTEN)); }); b.box(0.28, 0.24, 0.05, 0.44, 0.32, 0.7, C.darkP); b.box(0.16, 0.05, 0.22, 0.44, 0.3, 0.82, C.steelD, 0, 0.25);
    chimney(b, 0.6, 0.1, -0.56, 2.45, 0.17, C.concrete, 3); chimney(b, 0.16, 0.1, -0.64, 1.95, 0.13, C.steel, 1);
    b.pipe([[0.44, 0.9, 0.0], [0.44, 0.9, -0.2], [0.6, 0.9, -0.42]], 0.07, C.steel, 0.1); ladder(b, 0.6, 0.3, -0.38, 2.0);
    // silicon ingots
    for (const [x, z, k] of [[0.72, 0.82, 0], [0.86, 0.74, 0], [0.79, 0.78, 1]]) b.box(0.1, 0.07, 0.2, x, 0.1 + k * 0.07, z, C.steel, 0.2);
    cabinet(b, g, 0.84, 0.1, -0.2, Math.PI / 2);
    return out(b, g, { height: 2.7, emitters: [{ x: 0.6, y: 2.6, z: -0.56, kind: 'smoke' }, { x: 0.16, y: 2.1, z: -0.64, kind: 'smoke' }] });
  },
  smelter() {
    const b = new GB(), g = new GB();
    pad(b, 2);
    // blast furnace body
    b.cyl(0.6, 0.62, 0.14, -0.26, 0.1, 0.16, C.concrete); b.lathe([[0.5, 0], [0.56, 0.22], [0.54, 0.42], [0.42, 0.86], [0.4, 1.02], [0.44, 1.08]], -0.26, 0.24, 0.16, C.rust);
    for (const [y, r] of [[0.32, 0.545], [0.62, 0.545], [0.92, 0.46], [1.24, 0.43]]) b.torus(r, 0.022, -0.26, y, 0.16, C.darkP);
    around(8, 0.0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); b.bar([-0.26 + c * 0.57, 0.3, 0.16 + s * 0.57], [-0.26 + c * 0.44, 1.2, 0.16 + s * 0.44], 0.03, C.darkP); });
    b.torus(0.4, 0.04, -0.26, 1.32, 0.16, C.steelD); g.cyl(0.38, 0.38, 0.012, -0.26, 1.29, 0.16, gl(G.orange, MOLTEN)); rail(b, 1.0, 1.0, 1.02, -0.26, 0.16); b.box(1.04, 0.025, 0.12, -0.26, 1.0, 0.66, C.ribD); b.box(0.12, 0.025, 1.04, 0.24, 1.0, 0.16, C.ribD); b.box(1.04, 0.025, 0.12, -0.26, 1.0, -0.34, C.ribD); b.box(0.12, 0.025, 1.04, -0.76, 1.0, 0.16, C.ribD);
    for (const [x, z] of [[0.24, 0.66], [-0.76, 0.66], [0.24, -0.34], [-0.76, -0.34]]) b.box(0.04, 0.92, 0.04, x, 0.1, z, C.steelD); ladder(b, -0.1, 0.1, 0.74, 1.05);
    // tap: molten stream into the mould
    b.box(0.34, 0.05, 0.16, 0.42, 0.42, 0.36, C.darkP, 0, 0, -0.3); g.box(0.34, 0.02, 0.08, 0.42, 0.47, 0.36, gl(G.orange, MOLTEN), 0, 0, -0.3, 0); g.cyl(0.022, 0.03, 0.22, 0.6, 0.2, 0.36, gl(G.orange, MOLTEN));
    b.box(0.42, 0.14, 0.62, 0.66, 0.1, 0.42, C.steelD); g.box(0.3, 0.012, 0.5, 0.66, 0.235, 0.42, gl(G.orange, MOLTEN), 0, 0, 0, 0); for (const z of [0.3, 0.54]) b.box(0.32, 0.04, 0.03, 0.66, 0.22, z, C.steelD);
    // off-gas duct, scrubber and stack
    b.pipe([[-0.26, 1.5, 0.16], [-0.26, 1.66, 0.16], [-0.26, 1.66, -0.62], [0.1, 1.66, -0.62], [0.1, 0.8, -0.62]], 0.085, C.steel, 0.16); b.cyl(0.05, 0.18, 0.18, -0.26, 1.35, 0.16, C.steelD);
    b.cyl(0.2, 0.2, 0.62, 0.1, 0.24, -0.62, C.grey); b.cyl(0.2, 0.06, 0.14, 0.1, 0.1, -0.62, C.steelD); chimney(b, 0.62, 0.1, -0.6, 2.1, 0.15, C.concrete, 2); b.pipe([[0.28, 0.6, -0.62], [0.56, 0.6, -0.6]], 0.06, C.steel);
    for (const [x, k] of [[-0.8, 0], [-0.66, 0], [-0.73, 1]]) b.box(0.12, 0.08, 0.3, x, 0.1 + k * 0.08, -0.72, C.copper);
    cabinet(b, g, 0.86, 0.1, -0.12, Math.PI / 2); lamp(b, g, 0.88, 0.1, 0.86, 0.66, -0.1, -0.06);
    return out(b, g, { height: 2.4, emitters: [{ x: 0.62, y: 2.25, z: -0.6, kind: 'smoke' }] });
  },
  fab() {
    const b = new GB(), g = new GB();
    pad(b, 3);
    // cleanroom hall
    b.box(2.3, 0.92, 1.7, -0.12, 0.1, 0.38, C.white); b.box(2.34, 0.1, 1.74, -0.12, 0.1, 0.38, C.darkP); b.box(2.36, 0.06, 1.76, -0.12, 1.0, 0.38, C.grey);
    // saw-tooth roof with north light
    for (let i = 0; i < 4; i++) {
      const x = -1.0 + i * 0.585; const sh = new THREE.Shape([new THREE.Vector2(-0.28, 0), new THREE.Vector2(0.28, 0), new THREE.Vector2(0.28, 0.3)]);
      const t = new THREE.ExtrudeGeometry(sh, { depth: 1.6, bevelEnabled: false }).translate(0, 0, -0.8); b.add(t, C.whiteP, GB.mat(x, 1.06, 0.38));
      b.add(bevelBox(0.66, 0.02, 1.62, 0.006), C.ribW, GB.mat(x, 1.22, 0.38, 0, 0, 0.492)); strip(b, g, x + 0.288, 1.11, 0.38, Math.PI / 2, 1.46, 0.17, gl('#bfffe0', WIN));
    }
    g.box(2.32, 0.035, 0.015, -0.12, 0.86, 1.235, G.green); g.box(0.015, 0.035, 1.72, 1.038, 0.86, 0.38, G.green);
    strip(b, g, -0.55, 0.42, 1.235, 0, 1.2, 0.2, gl('#c8ffe6', WIN)); gate(b, 0.62, 0.1, 1.235, 0, 0.46, 0.5, C.ribW); b.box(0.6, 0.03, 0.26, 0.62, 0.66, 1.35, C.green); door(b, g, -1.27 + 2.31, 0.1, 0.85, Math.PI / 2, 0.2, 0.36);
    // gas tanks, pipe rack, air handling
    for (const x of [-1.12, -0.66]) tank(b, x, 0.1, -0.98, 0.2, 0.92, C.whiteP); tank(b, -0.24, 0.1, -1.02, 0.16, 0.7, C.green);
    b.pipe([[-1.12, 1.16, -0.98], [-1.12, 1.34, -0.98], [0.3, 1.34, -0.98], [0.3, 0.9, -0.98], [0.3, 0.9, -0.46]], 0.035, C.green, 0.12); b.pipe([[-0.66, 1.16, -0.98], [-0.66, 1.26, -0.98], [0.42, 1.26, -0.98], [0.42, 0.7, -0.98], [0.42, 0.7, -0.46]], 0.03, C.blue, 0.12);
    b.box(0.6, 0.62, 0.6, 1.02, 0.1, -0.86, C.grey); acUnit(b, 1.02, 0.72, -0.86, 0.52, 0.52); chimney(b, 0.48, 0.1, -1.16, 2.5, 0.15, C.whiteP, 0); for (const y of [1.5, 2.2]) g.torus(0.145, 0.018, 0.48, y, -1.16, G.green);
    ladder(b, 1.05, 0.1, -0.35, 1.0, Math.PI / 2); cabinet(b, g, 1.3, 0.1, 0.1, Math.PI / 2); crate(b, 1.2, 0.1, 1.26, 0.2, 0.3, C.green); lamp(b, g, -1.32, 0.1, 1.34, 0.72, 0.12, -0.04); lamp(b, g, 1.34, 0.1, -0.4, 0.72, -0.12, 0);
    return out(b, g, { height: 2.7, emitters: [{ x: 0.48, y: 2.65, z: -1.16, kind: 'steam' }] });
  },
  accfab() {
    const b = new GB(), g = new GB(), H = Math.PI / 6;
    pad(b, 3); b.cyl(1.24, 1.28, 0.1, 0, 0.1, 0, C.black, 6, H); b.cyl(1.16, 1.2, 0.86, 0, 0.18, 0, C.dark, 6, H); b.cyl(1.24, 1.2, 0.08, 0, 1.04, 0, C.steelD, 6, H);
    around(6, 1.19, (x, z, a) => { b.box(0.13, 1.0, 0.13, x, 0.1, z, C.grey, -a); g.at(x, 0.2, z, -a, () => g.box(0.012, 0.8, 0.045, 0.07, 0, 0, gl(G.magenta, FLOW), 0, 0, 0, 0)); }, H + Math.PI / 6);
    around(6, 1.0, (x, z, a) => strip(b, g, x * 1.015, 0.62, z * 1.015, Math.PI / 2 - a, 0.78, 0.13, gl('#ffb6ee', WIN)), H + Math.PI / 6 + Math.PI / 6);
    // stepped roof with a clean dome
    b.cyl(0.84, 0.98, 0.22, 0, 1.12, 0, C.grey, 6, H); g.torus(0.62, 0.024, 0, 1.36, 0, gl(G.magenta, FLOW)); b.cyl(0.56, 0.6, 0.06, 0, 1.34, 0, C.darkP); b.dome(0.5, 0, 1.4, 0, C.glass, 0.8); around(6, 0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); for (let k = 0; k < 4; k++) { const p = (k / 4) * Math.PI * 0.5, q = ((k + 1) / 4) * Math.PI * 0.5; b.bar([c * 0.505 * Math.cos(p), 1.4 + 0.405 * Math.sin(p), s * 0.505 * Math.cos(p)], [c * 0.505 * Math.cos(q), 1.4 + 0.405 * Math.sin(q), s * 0.505 * Math.cos(q)], 0.022, C.steel); } });
    g.dome(0.34, 0, 1.4, 0, gl(G.magenta, FLOW), 0.7);
    around(3, 0.78, (x, z) => vent(b, x, 1.34, z, 0.07), 0.3);
    chimney(b, 1.12, 0.1, -1.1, 1.9, 0.15, C.steel, 0); g.torus(0.135, 0.016, 1.12, 1.6, -1.1, G.magenta); b.pipe([[1.12, 0.5, -1.1], [0.8, 0.5, -0.78]], 0.06, C.steel);
    tank(b, -1.14, 0.1, -1.12, 0.18, 0.7, C.whiteP); tank(b, -1.2, 0.1, 1.14, 0.16, 0.55, C.violet); b.pipe([[-1.14, 0.9, -1.12], [-1.14, 1.0, -1.12], [-0.72, 1.0, -0.7]], 0.03, C.violet, 0.1);
    gate(b, 0, 0.1, 1.03, 0, 0.42, 0.42); cabinet(b, g, 1.24, 0.1, 1.14, 0.5); crate(b, 0.86, 0.1, 1.28, 0.2, 0.4, C.violet); lamp(b, g, -0.62, 0.1, 1.36, 0.7, 0.13, 0);
    return out(b, g, { height: 2.1, emitters: [{ x: 1.12, y: 2.05, z: -1.1, kind: 'steam' }] });
  },
  robofab() {
    const b = new GB(), g = new GB(), s = new GB();
    pad(b, 2); b.box(1.7, 0.74, 0.94, 0, 0.1, -0.38, C.white); b.box(1.74, 0.08, 0.98, 0, 0.1, -0.38, C.darkP); b.box(1.76, 0.06, 1.0, 0, 0.82, -0.38, C.yellow);
    strip(b, g, -0.36, 0.44, 0.096, 0, 0.8, 0.2, gl(G.yellow, WIN)); gate(b, 0.5, 0.1, 0.096, 0, 0.46, 0.5); acUnit(b, -0.5, 0.88, -0.44, 0.46, 0.46); vent(b, 0.05, 0.88, -0.6); vent(b, 0.05, 0.88, -0.22);
    // work line in front with parts on it
    b.box(1.6, 0.1, 0.3, -0.04, 0.24, 0.62, C.darkP); b.box(1.6, 0.012, 0.22, -0.04, 0.34, 0.62, C.rubber); for (const x of [-0.7, -0.05, 0.62]) b.box(0.08, 0.16, 0.24, x, 0.1, 0.62, C.steelD);
    for (const x of [-0.6, -0.14, 0.34]) { b.box(0.13, 0.1, 0.13, x, 0.35, 0.62, C.yellow, 0.3); g.box(0.05, 0.02, 0.012, x + 0.02, 0.4, 0.69, G.cyan, 0.3); }
    // parking robot arm base (the arm spins)
    b.cyl(0.13, 0.16, 0.16, 0.02, 0.1, 0.32, C.darkP);
    s.cyl(0.1, 0.12, 0.1, 0, 0, 0, C.yellow); s.bar([0, 0.08, 0], [0.12, 0.5, 0], 0.085, C.yellow); s.rod(0.065, 0.14, 0.12, 0.5, 0, 'z', C.darkP); s.bar([0.12, 0.5, 0], [0.44, 0.42, 0], 0.06, C.yellow); s.rod(0.045, 0.1, 0.44, 0.42, 0, 'z', C.darkP); s.bar([0.44, 0.42, 0], [0.46, 0.24, 0], 0.035, C.steel);
    cabinet(b, g, 0.84, 0.1, 0.3, Math.PI / 2); lamp(b, g, -0.87, 0.1, 0.86, 0.62, 0.12, 0);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0.02, 0.26, 0.32), axis: 'y', speed: 1.1 }, height: 1.5, emitters: [{ x: 0.2, y: 0.5, z: 0.65, kind: 'spark' }] });
  },

  // ───────── cooling ─────────
  pump() {
    const b = new GB(), g = new GB();
    b.box(0.92, 0.1, 0.92, 0, 0, 0, pad_(1)); b.box(0.48, 0.36, 0.42, -0.16, 0.1, -0.2, C.white); b.box(0.54, 0.05, 0.48, -0.16, 0.46, -0.2, C.blue); vent(b, -0.24, 0.51, -0.2, 0.05); g.box(0.24, 0.05, 0.012, -0.16, 0.32, 0.014, gl(G.blue, LED));
    // pump body, motor and risers
    b.rod(0.12, 0.3, 0.2, 0.26, 0.22, 'x', C.blue); b.rod(0.09, 0.2, -0.06, 0.26, 0.22, 'x', C.steelD); for (const x of [0.06, 0.34]) b.rod(0.145, 0.03, x, 0.26, 0.22, 'x', C.steelD);
    b.pipe([[0.24, 0.3, 0.22], [0.24, 0.66, 0.22], [0.24, 0.66, -0.28], [0.24, 0.1, -0.28]], 0.055, C.blue, 0.12, C.steelD); b.pipe([[0.34, 0.26, 0.22], [0.42, 0.26, 0.22], [0.42, 0.0, 0.22]], 0.06, C.blue, 0.08);
    b.torus(0.075, 0.012, 0.24, 0.76, -0.02, C.red, Math.PI / 2); b.cyl(0.012, 0.012, 0.1, 0.24, 0.67, -0.02, C.steelD); g.torus(0.062, 0.014, 0.24, 0.5, 0.22, G.blue);
    return out(b, g, { height: 0.95, emitters: [] });
  },
  cooler() {
    const b = new GB(), g = new GB();
    pad(b, 2); b.cyl(0.86, 0.9, 0.12, 0, 0.1, 0, C.concreteD); g.torus(0.84, 0.016, 0, 0.225, 0, gl(G.blue, FLOW)); b.cyl(0.8, 0.8, 0.01, 0, 0.215, 0, fin('#1d5d86', 0.08, 0, 6));
    around(14, 0, (_x, _z, a) => { const n = 0.224, c = Math.cos(a), s = Math.sin(a), c1 = Math.cos(a + n), s1 = Math.sin(a + n), c2 = Math.cos(a - n), s2 = Math.sin(a - n); b.bar([c * 0.8, 0.2, s * 0.8], [c1 * 0.73, 0.52, s1 * 0.73], 0.035, C.concrete); b.bar([c * 0.8, 0.2, s * 0.8], [c2 * 0.73, 0.52, s2 * 0.73], 0.035, C.concrete); });
    // hyperbolic shell, open at the top
    const P: [number, number][] = []; for (let i = 0; i <= 12; i++) { const t = i / 12, y = 0.5 + t * 1.86; P.push([Math.sqrt(0.225 + (t - 0.72) ** 2 * 0.63), y]); }
    b.lathe(P, 0, 0, 0, C.concrete); const R = P[12][0]; b.lathe([[R, 2.36], [R + 0.03, 2.38], [R + 0.03, 2.44], [R - 0.03, 2.44], [R - 0.05, 2.3], [P[9][0] - 0.05, P[9][1]]], 0, 0, 0, C.concreteD); b.cyl(P[9][0], P[9][0], 0.01, 0, P[9][1], 0, C.black);
    for (const i of [1, 5]) b.torus(P[i][0] + 0.004, 0.014, 0, P[i][1], 0, C.concreteD); b.torus(P[11][0] + 0.004, 0.02, 0, P[11][1], 0, C.red); b.torus(P[10][0] + 0.004, 0.02, 0, P[10][1] + 0.04, 0, C.whiteP);
    b.pipe([[0.86, 0.24, 0.6], [0.6, 0.24, 0.78], [-0.4, 0.24, 0.86], [-0.88, 0.24, 0.62]], 0.06, C.blue, 0.3, C.steelD); b.box(0.26, 0.24, 0.24, 0.76, 0.1, -0.76, C.blue); cabinet(b, g, -0.78, 0.1, -0.76); g.sphere(0.03, R + 0.03, 2.47, 0, G.red);
    return out(b, g, { height: 2.6, emitters: [{ x: 0, y: 2.35, z: 0, kind: 'steam' }] });
  },
  chiller() {
    const b = new GB(), g = new GB(), s = new GB();
    pad(b, 2); b.box(1.76, 0.08, 1.4, 0, 0.1, 0, C.darkP); b.box(1.7, 0.56, 1.34, 0, 0.18, 0, C.ribD); b.box(1.76, 0.06, 1.4, 0, 0.74, 0, C.whiteP); for (const x of [-0.86, 0.86]) for (const z of [-0.68, 0.68]) b.box(0.07, 0.62, 0.07, x, 0.14, z, C.whiteP); b.box(0.07, 0.6, 1.36, 0, 0.16, 0, C.whiteP);
    for (const x of [-0.43, 0.43]) for (const z of [-0.34, 0.34]) { b.cyl(0.3, 0.31, 0.12, x, 0.8, z, C.whiteP); b.cyl(0.27, 0.27, 0.01, x, 0.905, z, C.black); if (!(x < 0 && z > 0)) for (let i = 0; i < 5; i++) b.box(0.25, 0.014, 0.075, x + Math.cos(i * 1.2566) * 0.13, 0.91, z - Math.sin(i * 1.2566) * 0.13, C.steel, i * 1.2566, 0.3); b.cyl(0.05, 0.05, 0.03, x, 0.915, z, C.steelD); for (const a of [0, Math.PI / 2]) b.box(0.6, 0.01, 0.012, x, 0.935, z, C.steelD, a); }
    for (let i = 0; i < 5; i++) s.box(0.25, 0.014, 0.075, Math.cos(i * 1.2566) * 0.13, 0, -Math.sin(i * 1.2566) * 0.13, C.steel, i * 1.2566, 0.3); s.cyl(0.05, 0.05, 0.03, 0, -0.01, 0, C.steelD);
    b.pipe([[-0.92, 0.3, 0.8], [0.92, 0.3, 0.8]], 0.055, C.blue, 0.1, C.steelD); b.pipe([[-0.6, 0.3, 0.8], [-0.6, 0.3, 0.66]], 0.045, C.blue); b.pipe([[0.6, 0.3, 0.8], [0.6, 0.3, 0.66]], 0.045, C.blue); g.box(1.6, 0.03, 0.012, 0, 0.66, 0.68, gl(G.cyan, LED)); g.box(0.012, 0.03, 1.2, 0.858, 0.66, 0, gl(G.cyan, LED)); cabinet(b, g, 0.0, 0.1, 0.78);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(-0.43, 0.92, 0.34), axis: 'y', speed: 9 }, height: 1.1, emitters: [] });
  },

  // ───────── compute ─────────
  rack() {
    const b = new GB(), g = new GB(), s = new GB();
    b.box(0.92, 0.09, 0.92, 0, 0, 0, pad_(1)); b.box(0.7, 0.05, 0.7, 0, 0.09, 0, C.steelD); b.box(0.64, 1.34, 0.64, 0, 0.14, 0, C.black);
    for (const x of [-1, 1]) for (const z of [-1, 1]) b.box(0.06, 1.38, 0.06, x * 0.31, 0.12, z * 0.31, C.darkP);
    b.box(0.72, 0.06, 0.72, 0, 1.48, 0, C.darkP);
    // server faces on all four sides: units with LEDs behind a mesh door
    sides(0.322, (x, z, ry, i) => { for (let k = 0; k < 6; k++) b.at(x, 0.2 + k * 0.21, z, ry, () => b.box(0.52, 0.16, 0.015, 0, 0, 0, C.dark, 0, 0, 0, 0.008)); if (i < 2) for (let k = 0; k < 6; k++) g.at(x, 0.2 + k * 0.21, z, ry, () => { g.box(0.44, 0.044, 0.01, 0, 0.085, 0.01, gl(k % 3 === 1 ? G.blue : G.cyan, LED), 0, 0, 0, 0); }); else g.at(x, 0.2, z, ry, () => { for (let k = 0; k < 3; k++) g.box(0.03, 0.9, 0.01, -0.12 + k * 0.12, 0.1, 0.01, gl(G.blue, LED), 0, 0, 0, 0); }); });
    b.cyl(0.25, 0.27, 0.07, 0, 1.54, 0, C.steelD); b.cyl(0.22, 0.22, 0.01, 0, 1.6, 0, C.black); b.box(0.12, 0.08, 0.5, -0.27, 1.54, 0, C.yellow); g.torus(0.262, 0.012, 0, 1.565, 0, G.cyan);
    for (let i = 0; i < 5; i++) s.box(0.19, 0.012, 0.06, Math.cos(i * 1.2566) * 0.11, 0, -Math.sin(i * 1.2566) * 0.11, C.steel, i * 1.2566, 0.35); s.cyl(0.04, 0.04, 0.03, 0, -0.01, 0, C.steelD);
    b.pipe([[0.36, 0.09, -0.36], [0.36, 1.3, -0.36], [0.2, 1.3, -0.36]], 0.024, C.blue, 0.08);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 1.625, 0), axis: 'y', speed: 9 }, height: 1.75, emitters: [{ x: 0, y: 1.7, z: 0, kind: 'heat' }] });
  },
  hall() {
    const b = new GB(), g = new GB();
    pad(b, 3); b.box(2.56, 0.12, 2.36, 0, 0.1, 0, C.steelD); b.box(2.44, 1.2, 2.24, 0, 0.2, 0, C.dark); b.box(2.56, 0.1, 2.36, 0, 1.38, 0, C.grey); b.box(2.3, 0.02, 2.1, 0, 1.47, 0, C.concreteD);
    for (const x of [-1, 1]) for (const z of [-1, 1]) b.box(0.14, 1.22, 0.14, x * 1.2, 0.2, z * 1.1, C.grey);
    // glazed machine rooms: rows of LEDs behind glass on the long sides
    for (const [x, z, ry, w] of [[0, 1.125, 0, 2.1], [1.225, 0, Math.PI / 2, 1.9], [0, -1.125, Math.PI, 2.1], [-1.225, 0, -Math.PI / 2, 1.9]] as const) {
      b.at(x, 0.62, z, ry, () => { b.box(w + 0.08, 0.66, 0.02, 0, 0, 0, C.black); for (let k = 0; k <= 6; k++) b.box(0.03, 0.68, 0.04, -w / 2 + (w * k) / 6, 0, 0.012, C.steelD); });
      g.at(x, 0.62, z, ry, () => { for (let r = 0; r < 4; r++) g.box(w - 0.04, 0.085, 0.01, 0, 0.07 + r * 0.15, 0.014, gl(r % 2 ? G.cyan : G.blue, LED), 0, 0, 0, 0); });
    }
    g.box(2.58, 0.022, 0.014, 0, 1.4, 1.19, G.cyan); g.box(0.014, 0.022, 2.38, 1.29, 1.4, 0, G.cyan);
    door(b, g, -0.8, 0.2, 1.13, 0, 0.26, 0.36); gate(b, 0.6, 0.2, 1.13, 0, 0.6, 0.36); b.box(0.8, 0.1, 0.24, 0.6, 0.1, 1.3, C.concrete); door(b, g, 1.232, 0.2, 0.6, Math.PI / 2, 0.24, 0.36);
    for (const x of [-0.78, 0, 0.78]) for (const z of [-0.5, 0.5]) acUnit(b, x, 1.49, z, 0.56, 0.62, C.ribW);
    b.pipe([[-1.05, 1.56, -0.95], [-1.05, 1.56, 0.95], [1.05, 1.56, 0.95]], 0.045, C.blue, 0.12, C.steelD); b.pipe([[-1.05, 1.66, 0], [1.05, 1.66, 0]], 0.045, C.blue, 0.1, C.steelD); b.pipe([[1.05, 1.56, 0.95], [1.05, 1.56, -0.95], [-0.2, 1.56, -0.95]], 0.045, C.blue, 0.12); rail(b, 2.4, 2.2, 1.48, 0, 0, C.steel);
    b.cyl(0.012, 0.016, 0.7, -1.08, 1.48, -1.0, C.steelD); g.sphere(0.03, -1.08, 2.2, -1.0, G.red); ladder(b, -0.3, 0.2, -1.2, 1.25, Math.PI);
    cabinet(b, g, 1.36, 0.1, -0.7, Math.PI / 2); cabinet(b, g, 1.36, 0.1, -0.42, Math.PI / 2);
    return out(b, g, { height: 2.0, emitters: [{ x: 0, y: 1.9, z: 0, kind: 'heat' }] });
  },
  pod() {
    const b = new GB(), g = new GB();
    pad(b, 2); b.box(1.6, 0.1, 1.6, 0, 0.1, 0, C.steelD); b.box(1.36, 1.0, 1.36, 0, 0.2, 0, C.black);
    // immersion tanks: glowing coolant columns between dark fins
    for (const x of [-1, 1]) for (const z of [-1, 1]) { b.box(0.2, 1.14, 0.2, x * 0.68, 0.16, z * 0.68, C.dark); b.dome(0.05, x * 0.68, 1.3, z * 0.68, C.steel); }
    sides(0.685, (x, z, ry) => { g.at(x, 0.28, z, ry, () => { for (let k = -2; k <= 2; k++) g.box(0.1, 0.84, 0.02, k * 0.215, 0, 0, gl(G.magenta, k % 2 ? LED : FLOW), 0, 0, 0, 0); }); b.at(x, 0.2, z, ry, () => { for (let k = -2; k <= 3; k++) b.box(0.05, 1.0, 0.07, (k - 0.5) * 0.215, 0, 0.0, C.darkP); b.box(1.16, 0.05, 0.05, 0, 0.5, 0.03, C.steelD); }); });
    b.box(1.56, 0.08, 1.56, 0, 1.2, 0, C.grey); b.box(1.2, 0.06, 1.2, 0, 1.28, 0, C.darkP); g.box(0.62, 0.02, 0.62, 0, 1.34, 0, gl(G.magenta, SCREEN), Math.PI / 4, 0, 0, 0); b.torus(0.5, 0.03, 0, 1.36, 0, C.steel);
    // coolant manifold
    for (const s of [-1, 1]) { b.pipe([[-0.72, 1.5, s * 0.62], [0.72, 1.5, s * 0.62], [0.88, 1.5, s * 0.62], [0.88, 0.12, s * 0.62]], 0.045, C.blue, 0.12, C.steelD); for (const x of [-0.45, 0, 0.45]) b.pipe([[x, 1.5, s * 0.62], [x, 1.3, s * 0.62]], 0.03, C.blue); }
    cabinet(b, g, -0.86, 0.1, 0.0, -Math.PI / 2, C.violet); g.sphere(0.03, 0.68, 1.37, 0.68, G.magenta); g.sphere(0.03, -0.68, 1.37, -0.68, G.magenta);
    return out(b, g, { height: 1.8, emitters: [{ x: 0, y: 1.6, z: 0, kind: 'heat' }] });
  },
  switch() {
    const b = new GB(), g = new GB();
    b.box(0.92, 0.09, 0.92, 0, 0, 0, pad_(1)); b.cyl(0.34, 0.38, 0.12, 0, 0.09, 0, C.steelD, 6); b.cyl(0.24, 0.3, 1.3, 0, 0.2, 0, C.dark, 6); around(6, 0.262, (x, z, a) => { g.at(x, 0.32, z, Math.PI / 2 - a, () => { g.box(0.05, 1.02, 0.01, 0, 0, 0, gl(G.ice, FLOW), 0, 0, 0, 0); for (let k = 0; k < 4; k++) g.box(0.14, 0.03, 0.01, 0, 0.12 + k * 0.24, 0.004, gl(G.cyan, LED), 0, 0, 0, 0); }); }, Math.PI / 6);
    b.cyl(0.34, 0.26, 0.1, 0, 1.5, 0, C.grey, 6); g.torus(0.3, 0.018, 0, 1.6, 0, gl(G.cyan, FLOW)); b.cyl(0.05, 0.2, 0.22, 0, 1.6, 0, C.darkP, 6); g.sphere(0.06, 0, 1.87, 0, G.white);
    around(3, 0.36, (x, z) => { b.pipe([[x, 0.09, z], [x, 0.5, z], [x * 0.6, 0.62, z * 0.6]], 0.03, C.rubber, 0.12); }, 0.5);
    return out(b, g, { height: 2.1, emitters: [] });
  },

  // ───────── workloads ─────────
  lab() {
    const b = new GB(), g = new GB();
    pad(b, 2); b.box(1.6, 0.6, 0.86, 0.02, 0.1, 0.42, C.white); b.box(1.64, 0.08, 0.9, 0.02, 0.1, 0.42, C.darkP); b.box(1.68, 0.06, 0.94, 0.02, 0.68, 0.42, C.grey); strip(b, g, -0.2, 0.34, 0.856, 0, 0.9, 0.18, gl('#d9c4ff', WIN)); strip(b, g, 0.826, 0.34, 0.42, Math.PI / 2, 0.56, 0.18, gl('#d9c4ff', WIN)); g.box(1.6, 0.025, 0.014, 0.02, 0.6, 0.858, G.violet); door(b, g, 0.55, 0.1, 0.856, 0, 0.2, 0.36);
    // observatory
    b.cyl(0.5, 0.54, 0.62, -0.34, 0.1, -0.4, C.whiteP); b.torus(0.505, 0.03, -0.34, 0.72, -0.4, C.darkP); b.dome(0.49, -0.34, 0.73, -0.4, C.whiteP); g.torus(0.512, 0.014, -0.34, 0.66, -0.4, gl(G.violet, FLOW));
    { const m = new THREE.Matrix4().multiplyMatrices(GB.mat(-0.34, 0.73, -0.4, 0, 0.9, 0), GB.mat(0, 0, 0)); for (let k = 0; k < 7; k++) { const a = 0.25 + (k / 7) * 1.25; g.add(bevelBox(0.14, 0.012, 0.1), k === 3 ? G.white : G.violet, m.clone().multiply(GB.mat(0, Math.sin(a) * 0.492, Math.cos(a) * 0.492, Math.PI / 2 - a, 0, 0))); } b.add(tubeGeoRod(0.07, 0.42), C.darkP, m.clone().multiply(GB.mat(0, 0.4, 0.42, 0.75, 0, 0))); }
    b.cyl(0.03, 0.04, 0.26, 0.5, 0.74, 0.3, C.steelD); dish(b, 0.5, 1.0, 0.3, 0.27, 0.85, 0.7); acUnit(b, -0.3, 0.74, 0.5, 0.4, 0.4); b.cyl(0.01, 0.014, 0.62, 0.72, 0.74, 0.7, C.steel); g.sphere(0.028, 0.72, 1.38, 0.7, G.red);
    b.pipe([[0.12, 0.3, -0.4], [0.5, 0.3, -0.4], [0.5, 0.3, 0.0]], 0.07, C.whiteP, 0.14); tank(b, 0.66, 0.1, -0.7, 0.14, 0.4, C.violet); cabinet(b, g, 0.3, 0.1, -0.8);
    // a little garden
    b.box(0.34, 0.08, 0.2, -0.78, 0.1, 0.96 - 0.12 - 0.0, C.wood); for (const x of [-0.87, -0.78, -0.69]) b.sphere(0.06, x, 0.2, 0.84, fin('#4c8a3a', 0.9, 0));
    return out(b, g, { height: 1.7, emitters: [] });
  },
  gateway() {
    const b = new GB(), g = new GB();
    pad(b, 2); b.box(1.36, 0.46, 1.36, 0, 0.1, 0, C.white); b.box(1.4, 0.08, 1.4, 0, 0.1, 0, C.darkP); b.box(1.42, 0.05, 1.42, 0, 0.55, 0, C.grey); sides(0.684, (x, z, ry, i) => { if (i === 0) door(b, g, x + 0.36, 0.1, z, ry, 0.2, 0.32); strip(b, g, x - (i === 0 ? 0.18 : 0), 0.28, z, ry, i === 0 ? 0.7 : 1.0, 0.16, gl(G.cyan, SCREEN)); });
    rail(b, 1.3, 1.3, 0.6, 0, 0, C.steel); b.cyl(0.3, 0.42, 0.14, 0, 0.6, 0, C.darkP);
    b.truss([0, 0.7, 0], [0, 2.55, 0], 0.4, 0.16, C.whiteP, 8, 0.034); b.cyl(0.05, 0.07, 1.85, 0, 0.7, 0, C.steelD);
    for (let i = 0; i < 3; i++) { const y = 1.05 + i * 0.5, r = 0.36 - i * 0.05; b.cyl(r, r, 0.03, 0, y, 0, C.darkP); g.torus(r + 0.01, 0.022, 0, y + 0.015, 0, gl(G.cyan, FLOW)); }
    for (const a of [0.4, 2.5, 4.6]) { const c = Math.cos(a), s = Math.sin(a); b.box(0.12, 0.34, 0.05, c * 0.24, 2.02, s * 0.24, C.whiteP, Math.PI / 2 - a); dish(b, c * 0.26, 1.62, s * 0.26, 0.15, 1.45, Math.PI / 2 - a); }
    dish(b, 0, 2.58, 0, 0.5, 0.35, 0.8); g.sphere(0.045, 0.1, 2.98, 0.1, G.white); acUnit(b, 0.42, 0.6, -0.42, 0.34, 0.34); acUnit(b, -0.42, 0.6, -0.42, 0.34, 0.34); cabinet(b, g, 0.82, 0.1, -0.3, Math.PI / 2);
    return out(b, g, { height: 3.1, emitters: [] });
  },
  trainer() {
    const b = new GB(), g = new GB();
    pad(b, 3); b.box(2.5, 0.42, 2.5, 0, 0.1, 0, C.dark); b.box(2.56, 0.05, 2.56, 0, 0.5, 0, C.steelD); b.box(1.86, 0.42, 1.86, 0, 0.54, 0, C.dark); b.box(1.92, 0.05, 1.92, 0, 0.94, 0, C.steelD); b.box(1.24, 0.38, 1.24, 0, 0.98, 0, C.dark); b.box(1.3, 0.05, 1.3, 0, 1.35, 0, C.steelD);
    for (const [r, y, c] of [[1.255, 0.42, G.magenta], [0.935, 0.86, G.cyan], [0.625, 1.28, G.magenta]] as const) sides(r, (x, z, ry) => { g.at(x, y, z, ry, () => g.box(r * 2 - 0.1, 0.028, 0.012, 0, 0, 0, c, 0, 0, 0, 0)); });
    sides(1.253, (x, z, ry) => { g.at(x, 0.2, z, ry, () => { for (let k = -3; k <= 3; k++) g.box(0.2, 0.14, 0.01, k * 0.33, 0, 0, gl(k % 2 ? G.violet : G.cyan, LED), 0, 0, 0, 0); }); b.at(x, 0.12, z, ry, () => { for (let k = -3; k <= 4; k++) b.box(0.05, 0.38, 0.05, (k - 0.5) * 0.33, 0, 0.01, C.grey); }); });
    sides(0.932, (x, z, ry) => { g.at(x, 0.62, z, ry, () => { for (let k = -2; k <= 2; k++) g.box(0.2, 0.14, 0.01, k * 0.33, 0, 0, gl(G.magenta, LED), 0, 0, 0, 0); }); });
    // the mind: a floating core in a cradle of four arms (the rings turn)
    around(4, 0, (_x, _z, a) => { const c = Math.cos(a), s = Math.sin(a); b.bar([c * 0.78, 1.38, s * 0.78], [c * 0.72, 1.85, s * 0.72], 0.08, C.grey); b.bar([c * 0.72, 1.82, s * 0.72], [c * 0.4, 2.3, s * 0.4], 0.055, C.grey); g.sphere(0.045, c * 0.4, 2.33, s * 0.4, G.magenta); }, Math.PI / 4);
    b.cyl(0.3, 0.42, 0.12, 0, 1.39, 0, C.darkP); g.cyl(0.26, 0.26, 0.02, 0, 1.5, 0, gl(G.magenta, FLOW)); g.sphere(0.24, 0, 1.92, 0, gl(G.white, FLOW));
    around(4, 1.62, (x, z, a) => { b.cyl(0.045, 0.06, 1.5, x, 0.1, z, C.steelD); g.cyl(0.034, 0.034, 0.5, x, 1.02, z, gl(G.magenta, FLOW)); b.cyl(0.055, 0.055, 0.05, x, 1.6, z, C.steelD); b.pipe([[x, 0.75, z], [x * 0.6, 0.98, z * 0.6]], 0.025, C.rubber); void a; }, Math.PI / 4);
    for (const x of [-0.75, 0.75]) for (const z of [-0.75, 0.75]) vent(b, x * 1.45, 0.55, z * 1.45, 0.06);
    const s = new GB(); s.torus(0.4, 0.024, 0, 0, 0, C.gold, Math.PI / 2 + 0.5); s.torus(0.34, 0.02, 0, 0, 0, C.gold, Math.PI / 2 - 0.7); s.torus(0.46, 0.014, 0, 0, 0, C.steel, 0.2);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 1.92, 0), axis: 'y', speed: 1.3 }, height: 2.6, emitters: [] });
  },

  // ───────── logistics, special ─────────
  depot() {
    const b = new GB(), g = new GB();
    pad(b, 2);
    // open storage under a gantry crane
    for (const x of [-0.84, 0.84]) { for (const z of [-0.72, 0.72]) b.box(0.07, 1.14, 0.07, x, 0.1, z, C.yellow); b.box(0.09, 0.09, 1.7, x, 1.22, 0, C.yellow); b.bar([x, 0.8, -0.72], [x, 1.22, -0.4], 0.035, C.yellow); b.bar([x, 0.8, 0.72], [x, 1.22, 0.4], 0.035, C.yellow); }
    b.truss([-0.84, 1.36, 0.12], [0.84, 1.36, 0.12], 0.13, 0.13, C.yellow, 8, 0.022); b.box(0.2, 0.12, 0.24, 0.2, 1.28, 0.12, C.darkP); b.cyl(0.008, 0.008, 0.42, 0.2, 0.86, 0.12, C.steelD); b.box(0.1, 0.06, 0.06, 0.2, 0.82, 0.12, C.steel);
    // containers and goods
    const box = (x: number, y: number, z: number, c: Finish, ry = 0) => { b.at(x, y, z, ry, () => { b.box(0.86, 0.34, 0.36, 0, 0, 0, { ...c, p: 5 }); for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(0.035, 0.36, 0.035, sx * 0.42, -0.005, sz * 0.17, C.darkP); }); };
    box(-0.24, 0.1, -0.52, C.blue); box(-0.24, 0.45, -0.5, C.orange, 0.04); box(-0.24, 0.1, -0.1, C.teal);
    crate(b, 0.44, 0.1, -0.5, 0.28, 0.1); crate(b, 0.46, 0.38, -0.48, 0.22, 0.4); crate(b, 0.2, 0.62, 0.12, 0.2, 0.0, C.green); for (const [x, z, k] of [[-0.5, 0.45, 0], [-0.34, 0.45, 0], [-0.42, 0.45, 1], [-0.5, 0.7, 0], [-0.34, 0.7, 0]]) b.box(0.13, 0.09, 0.22, x, 0.1 + k * 0.09, z, C.copper); barrel(b, 0.6, 0.1, 0.36, C.blue); barrel(b, 0.6, 0.1, 0.54, C.blue); barrel(b, 0.44, 0.1, 0.46, C.red);
    g.box(1.6, 0.022, 0.014, 0, 1.255, 0.855 - 0.0, gl(G.amber, 0)); for (const x of [-0.84, 0.84]) g.box(0.014, 0.03, 1.5, x + Math.sign(x) * 0.052, 1.25, 0, gl(G.amber, LED)); b.box(1.7, 0.05, 0.05, 0, 1.24, 0.83, C.yellow); cabinet(b, g, 0.78, 0.1, -0.86 + 0.12); lamp(b, g, -0.86, 0.1, 0.9 - 0.02, 0.6, 0.12, -0.05);
    return out(b, g, { height: 1.7, emitters: [] });
  },
  junction() {
    const b = new GB(), g = new GB(), s = new GB();
    b.box(0.9, 0.08, 0.9, 0, 0, 0, pad_(1)); b.cyl(0.36, 0.38, 0.22, 0, 0.08, 0, C.darkP); b.torus(0.362, 0.018, 0, 0.27, 0, C.yellow); sides(0.36, (x, z, ry) => { b.at(x, 0.12, z, ry, () => { b.box(0.3, 0.2, 0.14, 0, 0, 0, C.grey); b.box(0.22, 0.12, 0.02, 0, 0.05, 0.066, C.black); }); g.at(x, 0.12, z, ry, () => g.box(0.12, 0.014, 0.012, 0, 0.18, 0.074, G.amber)); });
    b.cyl(0.13, 0.16, 0.16, 0, 0.36, 0, C.steelD); g.torus(0.13, 0.016, 0, 0.5, 0, G.amber); b.dome(0.1, 0, 0.52, 0, C.yellow);
    s.cyl(0.3, 0.3, 0.035, 0, 0, 0, C.steel); for (let i = 0; i < 6; i++) { const a = (i / 6) * 6.283; s.box(0.14, 0.016, 0.03, Math.cos(a) * 0.21, 0.035, Math.sin(a) * 0.21, C.yellow, -a); }
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 0.315, 0), axis: 'y', speed: 1.5 }, height: 0.8, emitters: [] });
  },
  service() {
    // maintenance depot: two bays with roller gates, a jib crane, a turning beacon and a parked rover
    const b = new GB(), g = new GB(), s = new GB();
    pad(b, 2); b.box(1.66, 0.76, 0.96, 0, 0.1, -0.4, C.white); b.box(1.7, 0.08, 1.0, 0, 0.1, -0.4, C.darkP); b.box(1.74, 0.07, 1.04, 0, 0.85, -0.4, C.teal); for (const x of [-0.42, 0.42]) { gate(b, x, 0.1, 0.086, 0, 0.56, 0.52); g.box(0.4, 0.024, 0.014, x, 0.7, 0.092, G.teal); b.box(0.7, 0.025, 0.22, x, 0.74, 0.18, C.teal, 0, 0.18); }
    strip(b, g, 0.836, 0.44, -0.4, Math.PI / 2, 0.6, 0.18, gl(G.warm, WIN)); acUnit(b, 0.42, 0.92, -0.5, 0.42, 0.42); vent(b, 0.02, 0.92, -0.62, 0.07);
    b.cyl(0.04, 0.05, 0.98, 0.8, 0.1, 0.72, C.yellow); b.bar([0.8, 1.05, 0.72], [0.2, 1.12, 0.6], 0.05, C.yellow); b.bar([0.8, 0.8, 0.72], [0.5, 1.07, 0.66], 0.03, C.yellow); b.cyl(0.007, 0.007, 0.42, 0.24, 0.69, 0.61, C.steelD); b.box(0.06, 0.05, 0.06, 0.24, 0.66, 0.61, C.red);
    b.at(-0.44, 0.1, 0.6, 0.25, () => { b.box(0.5, 0.12, 0.28, 0, 0.09, 0, C.teal); b.box(0.2, 0.14, 0.26, 0.1, 0.2, 0, C.glass); b.box(0.22, 0.025, 0.28, 0.1, 0.34, 0, C.whiteP); for (const x of [-0.16, 0.16]) for (const z of [-0.15, 0.15]) b.rod(0.065, 0.05, x, 0.065, z, 'z', C.rubber); }); g.at(-0.44, 0.1, 0.6, 0.25, () => { for (const z of [-0.09, 0.09]) g.box(0.012, 0.04, 0.06, 0.252, 0.12, z, G.warm); });
    barrel(b, 0.5, 0.1, 0.84, C.teal); crate(b, 0.24, 0.1, 0.84, 0.17, 0.3); b.cyl(0.03, 0.04, 0.5, -0.6, 0.92, -0.62, C.steelD); s.cyl(0.05, 0.05, 0.03, 0, -0.05, 0, C.darkP); s.box(0.2, 0.09, 0.08, 0, -0.02, 0, C.darkP); s.box(0.012, 0.06, 0.06, 0.104, -0.005, 0, C.teal); s.box(0.012, 0.06, 0.06, -0.104, -0.005, 0, C.teal);
    g.sphere(0.05, -0.6, 1.53, -0.62, G.teal);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(-0.6, 1.47, -0.62), axis: 'y', speed: 2.6 }, height: 1.7, emitters: [] });
  },
  hub() {
    const b = new GB(), g = new GB(), s = new GB(), O = Math.PI / 8;
    b.cyl(0.95, 0.99, 0.14, 0, 0, 0, C.concrete, 8, O); b.cyl(0.8, 0.84, 0.08, 0, 0.14, 0, C.darkP, 8, O); g.torus(0.68, 0.016, 0, 0.225, 0, gl(G.yellow, FLOW)); b.torus(0.5, 0.012, 0, 0.222, 0, C.yellow); for (const [w, d, x] of [[0.07, 0.4, -0.13], [0.07, 0.4, 0.13], [0.2, 0.07, 0]]) b.box(w, 0.008, d, x, 0.22, 0, C.yellow); around(8, 0.74, (x, z) => { g.sphere(0.022, x, 0.23, z, G.yellow); }, O);
    // hangar with charging bays
    b.at(-0.56, 0.14, -0.56, Math.PI / 4, () => { b.box(0.78, 0.4, 0.34, 0, 0, 0, C.white); b.box(0.82, 0.05, 0.38, 0, 0.4, 0, C.yellow); for (const x of [-0.24, 0, 0.24]) b.box(0.19, 0.24, 0.02, x, 0.04, 0.17, C.black); }); g.at(-0.56, 0.14, -0.56, Math.PI / 4, () => { for (const x of [-0.24, 0, 0.24]) g.box(0.12, 0.05, 0.01, x, 0.12, 0.184, G.yellow); });
    b.truss([0.66, 0.14, -0.56], [0.66, 1.5, -0.56], 0.13, 0.08, C.steel, 6, 0.018); g.sphere(0.045, 0.66, 1.56, -0.56, G.yellow); dish(b, 0.66, 1.3, -0.46, 0.12, 1.3, 0.2);
    b.at(0.5, 0.22, 0.36, 0.6, () => { b.box(0.2, 0.1, 0.16, 0, 0.05, 0, C.yellow); b.sphere(0.05, 0, 0.2, 0, C.whiteP); for (const z of [-0.09, 0.09]) b.rod(0.045, 0.03, 0, 0.045, z, 'z', C.rubber); }); g.at(0.5, 0.22, 0.36, 0.6, () => g.box(0.012, 0.02, 0.05, 0.045, 0.2, 0, G.cyan));
    // drone
    s.box(0.2, 0.07, 0.2, 0, 0, 0, C.yellow, Math.PI / 4, 0, 0, 0.03); s.sphere(0.05, 0, -0.01, 0, C.glass); around(4, 0.23, (x, z) => { s.bar([0, 0.03, 0], [x, 0.05, z], 0.022, C.darkP); s.torus(0.085, 0.01, x, 0.065, z, C.darkP); s.cyl(0.078, 0.078, 0.004, x, 0.064, z, C.steel); }, 0);
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0.05, 1.0, 0.05), axis: 'y', speed: 2.2 }, height: 1.7, emitters: [] });
  },
  engine() {
    const b = new GB(), g = new GB(), s = new GB(), O = Math.PI / 8;
    b.cyl(1.94, 2.0, 0.2, 0, 0, 0, C.concrete, 8, O); b.cyl(1.76, 1.84, 0.22, 0, 0.2, 0, C.dark, 8, O); g.torus(1.72, 0.03, 0, 0.43, 0, gl(G.gold, FLOW)); b.cyl(1.4, 1.62, 0.3, 0, 0.42, 0, C.darkP, 8, O); b.cyl(1.04, 1.3, 0.24, 0, 0.72, 0, C.dark, 8, O); g.torus(1.02, 0.026, 0, 0.97, 0, gl(G.gold, FLOW));
    around(8, 1.63, (x, z, a) => { g.at(x, 0.24, z, Math.PI / 2 - a, () => g.box(0.7, 0.05, 0.012, 0, 0.05, 0.02, gl(G.gold, LED), 0, 0, 0, 0)); });
    // four pylons that lean in and hold the ring
    around(4, 0, (_x, _z, a) => {
      const c = Math.cos(a), t = Math.sin(a), P = (r: number, y: number): V3 => [c * r, y, t * r];
      b.box(0.62, 0.5, 0.5, c * 1.42, 0.2, t * 1.42, C.grey, -a); b.bar(P(1.42, 0.6), P(1.3, 2.4), 0.34, C.dark); b.bar(P(1.3, 2.36), P(1.06, 3.9), 0.25, C.dark); b.bar(P(1.06, 3.86), P(0.7, 4.72), 0.15, C.gold);
      for (const [r, y, w] of [[1.375, 1.2, 0.4], [1.3, 2.38, 0.36], [1.1, 3.6, 0.3]]) b.box(w, 0.07, w, c * r, y, t * r, C.gold, -a);
      g.bar(P(1.6, 0.75), P(1.485, 2.3), 0.05, gl(G.gold, FLOW)); g.bar(P(1.44, 2.45), P(1.2, 3.8), 0.04, gl(G.gold, FLOW)); g.sphere(0.07, ...P(0.68, 4.76), G.white);
      b.pipe([P(1.8, 0.3), P(1.8, 0.9), P(1.52, 1.1)], 0.06, C.copper, 0.2, C.steelD);
    }, Math.PI / 4);
    // central column and the heart
    b.lathe([[0.62, 0.94], [0.44, 1.2], [0.26, 2.0], [0.2, 2.9], [0.26, 3.4], [0.34, 3.6]], 0, 0, 0, C.darkP); for (const [y, r] of [[1.5, 0.37], [2.1, 0.262], [2.7, 0.226]]) { b.torus(r, 0.035, 0, y, 0, C.gold); g.torus(r - 0.004, 0.02, 0, y + 0.12, 0, gl(G.gold, FLOW)); }
    b.torus(0.34, 0.04, 0, 3.6, 0, C.gold); around(4, 0, (_x, _z, a) => { const c = Math.cos(a), t = Math.sin(a); b.bar([c * 0.34, 3.6, t * 0.34], [c * 0.5, 4.1, t * 0.5], 0.04, C.gold); });
    g.sphere(0.36, 0, 4.24, 0, gl(G.gold, FLOW)); g.oct(0.4, 0, 6.3, 0, gl(G.white, FLOW), 1.9); g.torus(0.62, 0.012, 0, 6.3, 0, G.gold); 
    s.torus(1.0, 0.05, 0, 0, 0, C.gold, Math.PI / 2 + 0.3); s.torus(0.82, 0.04, 0, 0.0, 0, C.gold, Math.PI / 2 - 0.45); s.torus(0.64, 0.032, 0, 0, 0, C.gold, 0.5); around(8, 1.0, (x, z) => { s.box(0.12, 0.1, 0.12, x, -0.05 - z * 0.3, z * 0.95, C.darkP, -Math.atan2(z, x)); });
    return out(b, g, { spin: { geo: s.build()!, pivot: V(0, 4.24, 0), axis: 'y', speed: 0.7 }, height: 7.4, emitters: [{ x: 0, y: 6.5, z: 0, kind: 'spark' }] });
  },
};
function tubeGeoRod(r: number, l: number) { return new THREE.CylinderGeometry(r, r, l, 12).toNonIndexed(); }

const cache = new Map<string, Model>();
export function getModel(type: string): Model {
  let m = cache.get(type);
  if (!m) {
    const f = builders[type];
    if (!f) throw new Error('No model for ' + type);
    m = f();
    // shading of corners and undersides, baked once per model
    const occ = m.glow ? [m.body, m.glow] : [m.body];
    bakeAO(m.body, occ);
    if (m.spin) bakeAO(m.spin.geo, [m.spin.geo], 0.7);
    cache.set(type, m);
  }
  return m;
}
let light = false;
export function isModelDetailLow() { return light; }
/** switch between full and light geometry; frees the old models, so remove the meshes that use them first */
export function setModelDetail(low: boolean) {
  if (low === light) return;
  light = low; setCoarse(low);
  for (const m of cache.values()) for (const g of [m.body, m.glow, m.fill?.geo, m.spin?.geo]) g?.dispose();
  cache.clear();
}
