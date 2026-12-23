import * as THREE from 'three';
import { BUILDING } from '../sim/data/buildings';
import { ITEMS, LINKS } from '../sim/data/items';
import type { GameState } from '../sim/state';
import type { Link } from '../sim/types';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { bevelBox } from './geom';
import { baseHeight, tileHeight } from './terrain';
import { U, worldMaterial } from './fx';
import { getModel } from './models';

const MAX_SEG = 4000;
const MAX_PACKETS = 9000;
const MAX_POSTS = 3000;

interface LinkVis {
  id: number;
  a: THREE.Vector3;
  b: THREE.Vector3;
  arc: number;
  len: number;
  packets: number[];
  acc: number;
  lastTotal: number;
  kind: Link['kind'];
  /** how far the belt or the fluid has moved, in tiles */
  run: number;
}
/** steps of an arched data link */
const ARC = 12;

/** boxes merged into one mesh; `id` tells the shader which part a vertex belongs to */
function parts(list: { w: number; h: number; d: number; y: number; z: number; id: number }[]): THREE.BufferGeometry {
  const g = mergeGeometries(list.map((p) => {
    const b = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed().translate(0, p.y, p.z);
    b.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(b.getAttribute('position').count).fill(p.id), 1));
    b.deleteAttribute('uv');
    return b;
  }))!;
  return g;
}
/** thin lines keep at least about a pixel, so wires do not flicker when zoomed out */
const MIN_PX = 'float rr = length(instanceMatrix[1].xyz); transformed.yz *= max(1.0, uPx * 0.62 / rr);';
const LINK_U = { uPx: { value: 0.02 }, uGlowLevel: { value: 1 }, uWire: { value: new THREE.Color() } };
const LEN = 'attribute vec2 aRun; varying vec2 vRun; varying float vL;';
const LEN_SET = 'vL = position.x * length(instanceMatrix[0].xyz); vRun = aRun;';

/** steel frame, dark tread that moves with the goods, and a light strip on each rail in the item's colour */
const beltMaterial = () => worldMaterial({
  key: 'belt', loud: 2, env: 0.6, uniforms: LINK_U, params: { roughness: 0.5, metalness: 0.4 },
  vPars: `attribute float aPart; varying float vPart; varying vec3 vP; ${LEN}`, vPos: `vPart = aPart; vP = position; ${LEN_SET}`,
  fPars: `uniform float uGlowLevel; varying float vPart; varying vec3 vP; varying vec2 vRun; varying float vL;`,
  fColor: /* glsl */ `
    vec3 strip = vColor.rgb; vec3 bc = vec3(0.17, 0.19, 0.225); float n = texture2D(uNoise, vec2(vL * 0.3, vP.z)).g;
    if (vPart > 0.5 && vPart < 1.5) {
      float a = vL - vRun.x + abs(vP.z) * 0.55, px = fwidth(a) + 1e-4; /* chevron tread */
      float tr = smoothstep(0.32, 0.32 + px * 5.0, abs(fract(a / 0.2) - 0.5) * 2.0);
      bc = mix(vec3(0.028), vec3(0.075, 0.08, 0.09), mix(0.5, tr, clamp(0.1 / px, 0.0, 1.0)));
    } else if (vPart > 2.5) bc = strip * 0.12;
    else { float j = abs(fract(vL / 0.75) - 0.5); bc *= (0.8 + 0.5 * n) * (1.0 - 0.4 * smoothstep(0.485, 0.495, j)); }
    diffuseColor.rgb = bc;`,
  fRough: 'if (vPart > 0.5 && vPart < 1.5) { roughnessFactor = 0.8; metalnessFactor = 0.0; }',
  fEmissive: 'if (vPart > 2.5) totalEmissiveRadiance += strip * uGlowLevel * 0.95;',
});
/** painted pipe with couplings; light runs through a sight glass on top while something flows */
const pipeMaterial = () => worldMaterial({
  key: 'pipe', loud: 2, env: 0.9, uniforms: LINK_U, params: { roughness: 0.34, metalness: 0.25 },
  vPars: `varying vec3 vP; ${LEN}`, vPos: `vP = position; ${LEN_SET} float cp = 0.0;`,
  fPars: 'uniform float uGlowLevel; varying vec3 vP; varying vec2 vRun; varying float vL;',
  fColor: /* glsl */ `
    float j = abs(fract(vL / 1.1 + 0.5) - 0.5) * 1.1, cpl = 1.0 - smoothstep(0.05, 0.06, j);
    vec3 bc = mix(vec3(0.045, 0.16, 0.36), vec3(0.42, 0.45, 0.48), cpl) * (0.8 + 0.4 * texture2D(uNoise, vec2(vL * 0.4, vP.z)).g);
    float slit = smoothstep(0.80, 0.86, vP.y) * (1.0 - cpl), f = fract((vL - vRun.x) / 0.8);
    float pulse = smoothstep(0.0, 0.32, f) * smoothstep(0.75, 0.4, f);
    diffuseColor.rgb = mix(bc, vec3(0.02, 0.05, 0.08), slit);`,
  fNormal: 'normal = normalize(normal + (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz * 0.0);',
  fEmissive: 'totalEmissiveRadiance += vColor.rgb * uGlowLevel * slit * (0.10 + 1.25 * pulse * vRun.y);',
});
const cableMaterial = () => worldMaterial({
  key: 'cable', loud: 1, env: 0, uniforms: LINK_U, params: { roughness: 0.4 }, vPars: 'uniform float uPx, uFocus;', vPos: 'float rr = length(instanceMatrix[1].xyz); transformed.yz *= max(1.0 + uFocus, uPx * (0.62 + uFocus) / rr);',
  fPars: 'uniform float uGlowLevel;', fColor: 'vec3 cc = vColor.rgb; diffuseColor.rgb = vec3(0.03) + cc * 0.1;', fEmissive: 'totalEmissiveRadiance += cc * uGlowLevel;',
});
/** power lines: dark by day, a warm shimmer at night with pulses of current */
const wireMaterial = () => worldMaterial({
  key: 'wire', env: 0, uniforms: LINK_U, params: { color: '#2b2622', roughness: 0.6 }, vPars: 'uniform float uPx;', vPos: MIN_PX,
  fPars: 'uniform vec3 uWire;', fEmissive: 'float wp = texture2D(uNoise, vWPos.xz * 0.05 - vec2(uTime * 0.05, uTime * 0.03)).r; totalEmissiveRadiance += uWire * (0.45 + 1.5 * smoothstep(0.52, 0.7, wp));',
});
/** goods: solid, glossy, with a little light of their own so they read at night */
const goodsMaterial = () => worldMaterial({
  key: 'goods', loud: 3, env: 0.9, uniforms: LINK_U, params: { roughness: 0.28, metalness: 0.1 },
  fPars: 'uniform float uGlowLevel;', fColor: 'vec3 cc = vColor.rgb; diffuseColor.rgb = cc * 0.62;', fEmissive: 'totalEmissiveRadiance += cc * (0.16 + 0.62 * uNight);',
});

const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const SPINQ = new THREE.Quaternion();
const SHAPES = ['diamond', 'cube', 'square', 'octa', 'tetra', 'sphere', 'streak'] as const;

export class LinkLayer {
  group = new THREE.Group();
  private vis = new Map<number, LinkVis>();
  private belt: THREE.InstancedMesh;
  private pipe: THREE.InstancedMesh;
  private data: THREE.InstancedMesh;
  private posts: THREE.InstancedMesh;
  private packets: Record<string, THREE.InstancedMesh> = {};
  private wires: THREE.InstancedMesh;
  private wireEdges: unknown = null;
  /** per belt and pipe: distance run, and how busy it is */
  private beltRun = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SEG * 2), 2);
  private pipeRun = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SEG * 2), 2);
  private glowMat = new THREE.MeshBasicMaterial({ toneMapped: false });
  private M = new THREE.Matrix4();
  private Q = new THREE.Quaternion();
  private V = new THREE.Vector3();
  private S = new THREE.Vector3();
  private C = new THREE.Color();
  private C2 = new THREE.Color();
  private dirty = true;
  highlight: Set<number> | null = null;
  hoverLink = -1;
  hoverDanger = false;
  focusKinds: Set<string> | null = null; // overlay filter
  showStates = false; // logistics overlay
  reducedMotion = false;
  private linkSig = '';

  constructor(private s: GameState) {
    const mk = (g: THREE.BufferGeometry, m: THREE.Material, max: number, colors: boolean, shadow: boolean) => {
      const im = new THREE.InstancedMesh(g, m, max);
      if (colors) im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3);
      im.castShadow = shadow; im.receiveShadow = shadow; im.frustumCulled = false; im.count = 0;
      this.group.add(im);
      return im;
    };
    const tube = (n: number) => { const g = new THREE.CylinderGeometry(1, 1, 1, n, 1, true); g.rotateZ(Math.PI / 2); return g; };
    const belt = parts([
      { w: 1, h: 0.025, d: 0.27, y: 0.03, z: 0, id: 1 }, { w: 1, h: 0.05, d: 0.2, y: -0.035, z: 0, id: 2 },
      ...[-1, 1].flatMap((k) => [{ w: 1, h: 0.1, d: 0.03, y: 0.02, z: k * 0.155, id: 0 }, { w: 1, h: 0.012, d: 0.02, y: 0.074, z: k * 0.155, id: 3 }]),
    ]);
    belt.setAttribute('aRun', this.beltRun);
    this.belt = mk(belt, beltMaterial(), MAX_SEG, true, true);
    const pipe = tube(12); pipe.setAttribute('aRun', this.pipeRun);
    this.pipe = mk(pipe, pipeMaterial(), MAX_SEG, true, true);
    this.data = mk(tube(5), cableMaterial(), MAX_SEG * 2, true, false);
    // pair of legs with a cross beam; height is scaled per post
    const post = parts([{ w: 0.035, h: 1, d: 0.035, y: 0, z: -0.12, id: 0 }, { w: 0.035, h: 1, d: 0.035, y: 0, z: 0.12, id: 0 }, { w: 0.05, h: 0.06, d: 0.3, y: 0.47, z: 0, id: 0 }]);
    this.posts = mk(post, worldMaterial({ key: 'post', env: 0.4, params: { color: '#4a5058', roughness: 0.55, metalness: 0.5 } }), MAX_POSTS, false, true);
    const hex = (r: number, h: number) => { const g = new THREE.CylinderGeometry(r, r * 0.86, h * 0.6, 6, 1).toNonIndexed(), t = new THREE.ConeGeometry(r, h * 0.4, 6, 1).toNonIndexed().translate(0, h * 0.5, 0), o = mergeGeometries([g, t])!; o.computeVertexNormals(); return o; };
    const flat = (g: THREE.BufferGeometry) => { const o = g.index ? g.toNonIndexed() : g; o.computeVertexNormals(); return o; };
    const geos: Record<string, THREE.BufferGeometry> = {
      diamond: hex(0.075, 0.26),
      cube: bevelBox(0.19, 0.17, 0.19, 0.03),
      square: mergeGeometries([bevelBox(0.24, 0.035, 0.24, 0.012), bevelBox(0.13, 0.03, 0.13, 0.01).translate(0, 0.03, 0)])!,
      octa: flat(new THREE.OctahedronGeometry(0.15)),
      tetra: flat(new THREE.TetrahedronGeometry(0.16)),
      sphere: new THREE.SphereGeometry(0.11, 12, 8),
      streak: new THREE.BoxGeometry(0.55, 0.07, 0.07),
    };
    const goods = goodsMaterial();
    for (const sh of SHAPES) this.packets[sh] = mk(geos[sh], sh === 'streak' ? this.glowMat : goods, MAX_PACKETS, true, sh !== 'streak');
    this.wires = mk(tube(5), wireMaterial(), 9000, false, false);
    this.wires.castShadow = true;
  }

  setState(s: GameState) { this.s = s; this.vis.clear(); this.dirty = true; this.wireEdges = null; }

  private endpoints(l: Link): LinkVis | null {
    const s = this.s;
    const A = s.byId.get(l.from), B = s.byId.get(l.to);
    if (!A || !B) return null;
    const da = BUILDING[A.type], db = BUILDING[B.type];
    const ax = A.x + da.size / 2, az = A.y + da.size / 2, bx = B.x + db.size / 2, bz = B.y + db.size / 2;
    const dx = bx - ax, dz = bz - az;
    const L = Math.hypot(dx, dz) || 1;
    const ux = dx / L, uz = dz / L;
    const off = l.kind === 'conveyor' ? 0.42 : l.kind === 'pipe' ? 0.5 : 0.3;
    const yOff = l.kind === 'conveyor' ? 0.32 : l.kind === 'pipe' ? 0.5 : l.kind === 'cable' ? 0.75 : 0.95;
    // lateral offset so links between the same pair (or both directions) don't overlap
    const lat = ((l.id * 0.37) % 1 - 0.5) * 0.5;
    const a = new THREE.Vector3(ax + ux * da.size * off - uz * lat, baseHeight(s.world, A.x, A.y, da.size) + yOff, az + uz * da.size * off + ux * lat);
    const b = new THREE.Vector3(bx - ux * db.size * off - uz * lat, baseHeight(s.world, B.x, B.y, db.size) + yOff, bz - uz * db.size * off + ux * lat);
    const len = a.distanceTo(b);
    const arc = l.kind === 'cable' || l.kind === 'fiber' ? Math.min(1.6, 0.25 + len * 0.08) : 0;
    return { id: l.id, a, b, arc, len, packets: [], acc: 0, lastTotal: l.total, kind: l.kind, run: 0 };
  }

  private P(v: LinkVis, t: number, out: THREE.Vector3) {
    out.lerpVectors(v.a, v.b, t);
    out.y += Math.sin(t * Math.PI) * v.arc;
    return out;
  }

  private rebuildStatic() {
    const s = this.s;
    let nb = 0, np = 0, nd = 0, npost = 0;
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3();
    for (const l of s.links) {
      let v = this.vis.get(l.id);
      if (!v) { const e = this.endpoints(l); if (!e) continue; v = e; this.vis.set(l.id, v); }
      const segs = v.arc > 0 ? ARC : 1;
      for (let k = 0; k < segs; k++) {
        this.P(v, k / segs, p0); this.P(v, (k + 1) / segs, p1);
        const mid = p0.clone().add(p1).multiplyScalar(0.5);
        const dir = p1.clone().sub(p0);
        let len = dir.length();
        if (!(len > 1e-4)) { dir.set(1, 0, 0); len = 0.01; } // degenerate (overlapping endpoints) → avoid NaN quaternions
        this.Q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.normalize());
        if (l.kind === 'conveyor' && nb < MAX_SEG) {
          // upright frame: x along the belt, y as close to up as it gets
          const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
          this.M.makeBasis(dir, new THREE.Vector3().crossVectors(side, dir), side).scale(this.S.set(len, 1, 1)).setPosition(mid);
          this.belt.setMatrixAt(nb++, this.M);
        } else if (l.kind === 'pipe' && np < MAX_SEG) {
          const side = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
          this.M.makeBasis(dir, new THREE.Vector3().crossVectors(side, dir), side).scale(this.S.set(len, 0.085, 0.085)).setPosition(mid);
          this.pipe.setMatrixAt(np++, this.M);
        } else if (l.kind !== 'conveyor' && l.kind !== 'pipe' && nd < MAX_SEG * 2) {
          const r = l.kind === 'fiber' ? 0.026 : 0.018;
          this.M.compose(mid, this.Q, this.S.set(len, r, r));
          this.data.setMatrixAt(nd++, this.M);
        }
      }
      // posts
      if (l.kind === 'conveyor' || l.kind === 'pipe') {
        const n = Math.floor(v.len / 2.5);
        for (let k = 1; k <= n && npost < MAX_POSTS; k++) {
          this.P(v, k / (n + 1), p0);
          const gx = Math.floor(p0.x), gz = Math.floor(p0.z);
          const gh = gx >= 0 && gz >= 0 && gx < s.world.size && gz < s.world.size ? Math.max(tileHeight(s.world, gx, gz), -0.1) : 0;
          const hh = Math.max(0.05, p0.y - gh - (l.kind === 'pipe' ? 0.07 : 0.05));
          this.Q.setFromAxisAngle(Y_AXIS, Math.atan2(-(v.b.z - v.a.z), v.b.x - v.a.x));
          this.M.compose(this.V.set(p0.x, gh + hh / 2, p0.z), this.Q, this.S.set(1, hh, 1));
          this.posts.setMatrixAt(npost++, this.M);
        }
      }
    }
    this.belt.count = nb; this.pipe.count = np; this.data.count = nd; this.posts.count = npost;
    for (const m of [this.belt, this.pipe, this.data, this.posts]) m.instanceMatrix.needsUpdate = true;
  }

  private rebuildWires() {
    const s = this.s;
    let n = 0;
    const p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), dir = new THREE.Vector3();
    const top = (id: number) => {
      const b = s.byId.get(id)!; const d = BUILDING[b.type];
      return new THREE.Vector3(b.x + d.size / 2, baseHeight(s.world, b.x, b.y, d.size) + (getModel(b.type).wire ?? 0.9), b.y + d.size / 2);
    };
    const big = (id: number) => { const t = s.byId.get(id)!.type; return t === 'pole' || t === 'substation'; };
    for (const [a, b] of s.gridEdges) {
      if (!s.byId.has(a) || !s.byId.has(b)) continue;
      const A0 = top(a), B0 = top(b);
      const L = A0.distanceTo(B0), sag = Math.min(0.9, L * 0.07);
      // masts carry two lines side by side, a building gets a single drop cable
      const wx = -(B0.z - A0.z) / L, wz = (B0.x - A0.x) / L, lines = big(a) && big(b) ? [-0.3, 0.3] : [0];
      for (const o of lines) {
        const A = p0.clone().set(A0.x + wx * o, A0.y, A0.z + wz * o), B = p1.clone().set(B0.x + wx * o, B0.y, B0.z + wz * o);
        const N = Math.max(6, Math.min(14, Math.round(L * 1.6)));
        for (let k = 0; k < N && n < 9000; k++) {
          const t0 = k / N, t1 = (k + 1) / N;
          p0.lerpVectors(A, B, t0); p0.y -= 4 * t0 * (1 - t0) * sag;
          p1.lerpVectors(A, B, t1); p1.y -= 4 * t1 * (1 - t1) * sag;
          dir.subVectors(p1, p0);
          const len = dir.length();
          if (!(len > 1e-4)) continue;
          this.Q.setFromUnitVectors(X_AXIS, dir.normalize());
          this.M.compose(p0.clone().add(p1).multiplyScalar(0.5), this.Q, this.S.set(len, 0.013, 0.013));
          this.wires.setMatrixAt(n++, this.M);
        }
      }
    }
    this.wires.count = n;
    this.wires.instanceMatrix.needsUpdate = true;
  }

  /** sync: 0..1 training intensity → fiber links pulse in unison (cluster sync) */
  update(now: number, dt: number, glowLevel: number, night: number, sync = 0) {
    const s = this.s;
    this.glowMat.color.setScalar(glowLevel);
    LINK_U.uGlowLevel.value = glowLevel;
    LINK_U.uWire.value.setRGB(1.0, 0.72, 0.3).multiplyScalar(0.03 + night * 0.62);
    // structural changes?
    const sig = s.links.length + ':' + (s.links.length ? s.links[s.links.length - 1].id + ':' + s.links[0].id : '') + ':' + s.buildings.length;
    if (sig !== this.linkSig) {
      const live = new Set(s.links.map((l) => l.id));
      for (const id of [...this.vis.keys()]) if (!live.has(id)) this.vis.delete(id);
      // endpoints of links whose buildings moved/demolished get recalculated
      for (const l of s.links) { const v = this.vis.get(l.id); if (v && v.kind !== l.kind) this.vis.delete(l.id); }
      this.linkSig = sig;
      this.dirty = true;
    }
    if (this.dirty) { this.rebuildStatic(); this.dirty = false; }
    if (this.wireEdges !== s.gridEdges) { this.rebuildWires(); this.wireEdges = s.gridEdges; }

    // per-link colours (belts & data) + packets
    const counts: Record<string, number> = {};
    for (const sh of SHAPES) counts[sh] = 0;
    let nb = 0, nd = 0, np = 0;
    const blink = 0.5 + 0.5 * Math.sin(now * 8);
    const p = new THREE.Vector3(), p2 = new THREE.Vector3();
    for (const l of s.links) {
      const v = this.vis.get(l.id);
      if (!v) continue;
      const it = ITEMS[l.item];
      const dim = this.focusKinds && !this.focusKinds.has(l.kind) ? 0.12 : 1;
      const hl = this.highlight ? (this.highlight.has(l.id) ? 1.8 : 0.5) : 1;
      this.C.set(it.color);
      let k = (l.state === 'idle' ? 0.25 : 0.75) * dim * hl;
      if (l.state === 'saturated' && (this.showStates || l.kind === 'conveyor')) this.C.set('#ffb020'), k = (this.showStates ? 1.4 : 0.9) * dim;
      if (l.state === 'blocked') this.C.set('#ff3030'), k = (0.4 + blink * 1.2) * dim;
      if (this.showStates && l.state === 'idle') this.C.set('#6a7080'), k = 0.5;
      this.C.multiplyScalar(k);
      const hov = l.id === this.hoverLink;
      if (hov) { this.C.set(this.hoverDanger ? '#ff4040' : '#ffffff').multiplyScalar(1.6 + Math.sin(now * 10) * 0.6); }
      const segs = v.arc > 0 ? ARC : 1;
      const moving = l.state !== 'blocked' && l.state !== 'idle' ? 1 : 0;
      if (l.kind === 'pipe' || l.kind === 'conveyor') v.run = (v.run + LINKS[l.kind].speed * (this.reducedMotion ? 0.4 : 1) * dt * moving) % 240;
      if (l.kind === 'pipe') { this.pipeRun.setXY(np, v.run * 0.6, moving); this.pipe.setColorAt(np++, this.C); }
      if (l.kind === 'conveyor') { this.beltRun.setXY(nb, v.run, moving); this.belt.setColorAt(nb++, this.C); }
      else if (l.kind === 'cable' || l.kind === 'fiber') {
        const base = l.kind === 'fiber' ? 0.55 : 0.18;
        const c2 = hov ? this.C2.copy(this.C) : this.C2.copy(this.C).multiplyScalar(base / Math.max(0.01, k) * (l.state === 'blocked' ? k : 1) * dim * hl + (l.kind === 'fiber' ? 0.2 : 0));
        if (l.kind === 'fiber' && l.rate > 0.5) c2.addScalar(0.15 * dim);
        if (l.kind === 'fiber' && sync > 0 && !this.reducedMotion) c2.addScalar(Math.pow(Math.max(0, Math.sin(now * 3.1)), 14) * 2.2 * sync * dim);
        for (let q = 0; q < segs; q++) this.data.setColorAt(nd++, c2);
      }
      // spawn packets from flow delta
      const delta = l.total - v.lastTotal;
      v.lastTotal = l.total;
      if (delta > 0 && l.kind !== 'pipe') v.acc += delta / it.packet; // fluids show as light running in the pipe
      const maxP = Math.ceil(v.len * (l.kind === 'fiber' ? 1.2 : 2.6)) + 2;
      while (v.acc >= 1) {
        v.acc -= 1;
        if (v.packets.length < maxP) v.packets.push(0);
      }
      if (v.acc > 4) v.acc = 4;
      const speed = LINKS[l.kind].speed / Math.max(0.5, v.len);
      const sh = it.shape;
      const im = this.packets[sh];
      const blocked = l.state === 'blocked';
      // sort-free advance with simple spacing (packets keep order)
      const gap = 0.32 / Math.max(0.5, v.len);
      for (let i = 0; i < v.packets.length; i++) {
        let t = v.packets[i] + (this.reducedMotion ? speed * 0.5 : speed) * dt;
        const limit = i === 0 ? 1 : v.packets[i - 1] - gap;
        if (blocked && t > limit) t = Math.max(v.packets[i], limit);
        v.packets[i] = Math.min(t, i === 0 ? 1 : limit + gap * 0.999);
      }
      while (v.packets.length && v.packets[0] >= 1 && !blocked) v.packets.shift();
      if (blocked && v.packets.length && v.packets[0] > 0.96) v.packets[0] = 0.96;
      this.C.set(it.color).multiplyScalar(1.35 * dim);
      const thin = l.kind === 'fiber' ? 0.6 : 0.5;
      for (let i = 0; i < v.packets.length; i++) {
        const t = v.packets[i], n = counts[sh];
        if (n >= MAX_PACKETS) break;
        this.P(v, t, p);
        this.P(v, Math.min(1, t + 0.02), p2);
        const dir = p2.sub(p);
        if (!(dir.lengthSq() > 1e-8)) dir.set(1, 0, 0);
        this.Q.setFromUnitVectors(X_AXIS, dir.normalize());
        // goods lie on the belt, each turned a little; crystals lean
        if (sh !== 'streak') { this.Q.multiply(SPINQ.setFromAxisAngle(Y_AXIS, (i * 2.4 + l.id) % 6.28)); if (sh === 'diamond') this.Q.multiply(SPINQ.setFromAxisAngle(X_AXIS, 1.2)); }
        p.y += l.kind === 'conveyor' ? (sh === 'square' ? 0.07 : 0.125) : 0;
        this.M.compose(p, this.Q, sh === 'streak' ? this.S.set(l.kind === 'fiber' ? 1.3 : 0.9, thin, thin) : this.S.setScalar(1));
        im.setMatrixAt(n, this.M);
        im.setColorAt(n, this.C);
        counts[sh] = n + 1;
      }
    }
    for (const sh of SHAPES) {
      const im = this.packets[sh];
      im.count = counts[sh];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    if (this.belt.instanceColor) this.belt.instanceColor.needsUpdate = true;
    this.beltRun.needsUpdate = this.pipeRun.needsUpdate = true;
    if (this.data.instanceColor) this.data.instanceColor.needsUpdate = true;
    if (this.pipe.instanceColor) this.pipe.instanceColor.needsUpdate = true;
  }

  /** world units per device pixel (depends on the zoom) */
  setPixel(v: number) { LINK_U.uPx.value = v; }

  markDirty() { this.dirty = true; this.vis.clear(); this.linkSig = ''; }

  /** nearest link to a world point (for picking), within radius */
  pick(x: number, z: number, r = 0.5): Link | null {
    let best: Link | null = null, bd = r;
    const p = new THREE.Vector3();
    for (const l of this.s.links) {
      const v = this.vis.get(l.id);
      if (!v) continue;
      for (let k = 0; k <= 10; k++) {
        this.P(v, k / 10, p);
        const d = Math.hypot(p.x - x, p.z - z);
        if (d < bd) { bd = d; best = l; }
      }
    }
    return best;
  }
}
