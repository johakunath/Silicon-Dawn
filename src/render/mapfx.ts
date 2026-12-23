import * as THREE from 'three';
import { BUILDING } from '../sim/data/buildings';
import type { GameState } from '../sim/state';
import { U } from './fx';

/**
 * Two small top-down maps of the world that every material reads (fx.ts):
 * - where buildings stand (paved ground around them, no grass under them),
 * - the coloured light they throw on the land at night.
 */
const Q = 2; // occupancy texels per tile

export class OccupancyMap {
  private tex: THREE.DataTexture;
  private data: Uint8Array;
  private a: Float32Array; private b: Float32Array;
  private N: number;
  private sig = '';

  constructor(size: number) {
    const N = (this.N = size * Q);
    this.data = new Uint8Array(N * N * 4);
    this.a = new Float32Array(N * N); this.b = new Float32Array(N * N);
    this.tex = new THREE.DataTexture(this.data, N, N, THREE.RGBAFormat);
    this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter;
    U.uOcc.value = this.tex;
  }

  /** call every frame: redraws only when a building came, went or moved */
  update(s: GameState, force = false) {
    let h = s.buildings.length * 31;
    for (const b of s.buildings) h = (h * 33 + b.x * 131 + b.y) % 2147483647;
    const sig = `${s.nextId}|${h}`;
    if (!force && sig === this.sig) return;
    this.sig = sig;
    const { N, a, b, data } = this;
    a.fill(0);
    for (const bl of s.buildings) {
      const d = BUILDING[bl.type];
      for (let y = bl.y * Q; y < (bl.y + d.size) * Q; y++) for (let x = bl.x * Q; x < (bl.x + d.size) * Q; x++) a[y * N + x] = 1;
    }
    for (let i = 0; i < N * N; i++) data[i * 4] = a[i] * 255;
    // two box blurs: soft edge about a tile wide
    const box = (src: Float32Array, dst: Float32Array, dx: number, dy: number) => {
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let v = 0;
        for (let k = -2; k <= 2; k++) { const xx = x + dx * k, yy = y + dy * k; if (xx >= 0 && yy >= 0 && xx < N && yy < N) v += src[yy * N + xx]; }
        dst[y * N + x] = v * 0.2;
      }
    };
    box(a, b, 1, 0); box(b, a, 0, 1);
    for (let i = 0; i < N * N; i++) data[i * 4 + 1] = Math.max(a[i] * 255, data[i * 4]);
    this.tex.needsUpdate = true;
  }
  dispose() { this.tex.dispose(); }
}

/** average colour of a glow mesh, boosted to full saturation strength */
export function glowTint(g: THREE.BufferGeometry | null): THREE.Color {
  const c = new THREE.Color(0, 0, 0);
  if (!g) return c;
  const a = g.getAttribute('color'), p = g.getAttribute('position');
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  for (let i = 0; i + 2 < a.count; i += 3) {
    for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(p, i + k);
    const area = v[1].sub(v[0]).cross(v[2].sub(v[0])).length();
    c.r += a.getX(i) * area; c.g += a.getY(i) * area; c.b += a.getZ(i) * area;
  }
  const m = Math.max(c.r, c.g, c.b);
  if (m > 0) c.multiplyScalar(1 / m);
  const l = Math.min(c.r, c.g, c.b) * 0.6; // away from white
  return c.setRGB((c.r - l) / (1 - l), (c.g - l) / (1 - l), (c.b - l) / (1 - l));
}

export interface PoolLight { x: number; z: number; r: number; color: THREE.Color; k: number }
const MAX = 2600;

export class LightPools {
  private rt = new THREE.WebGLRenderTarget(512, 512, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  private scene = new THREE.Scene();
  private cam = new THREE.Camera();
  private geo = new THREE.InstancedBufferGeometry();
  private aP = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private aC = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private n = 0;

  constructor() {
    const q = new THREE.PlaneGeometry(2, 2);
    this.geo.setAttribute('position', q.getAttribute('position')); this.geo.setIndex(q.getIndex());
    this.aP.setUsage(THREE.DynamicDrawUsage); this.aC.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aP', this.aP); this.geo.setAttribute('aC', this.aC);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uSize: U.uSize }, depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending, toneMapped: false,
      vertexShader: 'attribute vec3 aP, aC; uniform float uSize; varying vec2 vQ; varying vec3 vC; void main() { vQ = position.xy; vC = aC; gl_Position = vec4((aP.xy + position.xy * aP.z) / uSize * 2.0 - 1.0, 0.0, 1.0); }',
      // inverse-square core with a smooth end, like a lamp a little above the ground
      fragmentShader: 'varying vec2 vQ; varying vec3 vC; void main() { float d = dot(vQ, vQ); if (d > 1.0) discard; float w = 1.0 - d; gl_FragColor = vec4(vC * w * w / (1.0 + 9.0 * d), 1.0); }',
    });
    const m = new THREE.Mesh(this.geo, mat);
    m.frustumCulled = false;
    this.scene.add(m);
  }
  begin() { this.n = 0; }
  add(x: number, z: number, r: number, c: THREE.Color, k: number) {
    if (this.n >= MAX || k <= 0.004) return;
    this.aP.setXYZ(this.n, x, z, r); this.aC.setXYZ(this.n, c.r * k, c.g * k, c.b * k);
    this.n++;
  }
  render(r: THREE.WebGLRenderer) {
    this.geo.instanceCount = this.n;
    this.aP.clearUpdateRanges(); this.aP.addUpdateRange(0, this.n * 3); this.aP.needsUpdate = true;
    this.aC.clearUpdateRanges(); this.aC.addUpdateRange(0, this.n * 3); this.aC.needsUpdate = true;
    const old = r.getRenderTarget(), col = r.getClearColor(new THREE.Color()), al = r.getClearAlpha();
    r.setRenderTarget(this.rt); r.setClearColor(0, 1); r.clear(); r.render(this.scene, this.cam);
    r.setRenderTarget(old); r.setClearColor(col, al);
    U.uGlow.value = this.rt.texture;
  }
}
