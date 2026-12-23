import * as THREE from 'three';
import { FX_PARS, U } from './fx';

const MAX = 6000;

export type PKind = 'steam' | 'smoke' | 'heat' | 'spark' | 'dust' | 'burst' | 'aurora' | 'firefly' | 'pollen';
const KINDS: PKind[] = ['steam', 'smoke', 'heat', 'spark', 'dust', 'burst', 'aurora', 'firefly', 'pollen'];

/**
 * GPU point particles: one draw call, CPU-integrated. Steam, smoke and dust are ragged puffs lit by the sun,
 * the sky and the neon below them; sparks, embers and fireflies are small lights that add to the picture.
 */
export class Particles {
  points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private col = new Float32Array(MAX * 4);
  private size = new Float32Array(MAX);
  private vel = new Float32Array(MAX * 3);
  private life = new Float32Array(MAX);
  private maxLife = new Float32Array(MAX);
  private kind = new Uint8Array(MAX);
  /** random number, puff (1) or light (0), age 0..1 */
  private aux = new Float32Array(MAX * 3);
  private n = 0;
  private uniforms = { ...U, uScale: { value: 30 }, uPixel: { value: 1 } };
  reduced = false;
  /** share of particles emitted (quality profile); bursts are never thinned */
  density = 1;
  private densityAcc = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aux', new THREE.BufferAttribute(this.aux, 3).setUsage(THREE.DynamicDrawUsage));
    const m = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      // colour is multiplied by alpha in the shader: puffs cover, lights only add
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: `
        attribute float size; attribute vec4 color; attribute vec3 aux; varying vec4 vC; varying vec3 vA; varying vec3 vW; varying vec3 vL; uniform float uScale, uPixel; uniform vec3 uSunDir;
        void main(){ vC = color; vA = aux; vW = position; vL = (viewMatrix * vec4(uSunDir, 0.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = max(1.5, size * uScale * uPixel * (aux.y > 0.5 ? 1.5 : 1.0)); }`,
      fragmentShader: `
        ${FX_PARS}
        varying vec4 vC; varying vec3 vA; varying vec3 vW; varying vec3 vL;
        void main(){
          vec2 d = (gl_PointCoord - 0.5) * 2.0; d.y = -d.y; float r = length(d);
          if (r > 1.0) discard;
          if (vA.y > 0.5) {
            float an = vA.x * 6.28 + vA.z * (vA.x - 0.5) * 1.6, c = cos(an), s = sin(an);
            vec2 q = mat2(c, -s, s, c) * d;
            float n = texture2D(uNoise, q * 0.16 + vA.x * 7.0 + vec2(0.0, vA.z * 0.06)).r * 0.65 + texture2D(uNoise, q * 0.42 - vA.x * 3.0).r * 0.35;
            float a = smoothstep(1.0, 0.25, r + (0.52 - n) * 1.5 + vA.z * 0.15) * vC.a;
            if (a < 0.004) discard;
            vec3 nn = normalize(vec3(d + (n - 0.5) * 0.9, 0.75));
            float li = clamp(dot(nn, normalize(vL)) * 0.5 + 0.55, 0.0, 1.2);
            vec3 col = vC.rgb * (uSunCol * 0.24 * li * sdCloud(vW.xz) + mix(uSkyGnd, uSkyZen + uSkyHor * 0.55, nn.y * 0.5 + 0.5) * 0.85 + sdGlowAt(vW.xz) * 0.16 * (1.0 - nn.y * 0.6) * exp(-max(vW.y - 1.0, 0.0) * 0.22));
            a *= 1.0 - 0.6 * uFocus; gl_FragColor = vec4(sdAir(sdQuiet(col), vW) * a, a);
          } else {
            float a = exp(-r * r * 5.0) * smoothstep(1.0, 0.7, r) * vC.a;
            gl_FragColor = vec4(mix(vC.rgb, vec3(1.0), exp(-r * r * 22.0) * 0.5) * a * 1.7, a * 0.15);
          }
        }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  /** px per world unit (depends on ortho zoom) */
  setScale(pxPerUnit: number, dpr: number) { this.uniforms.uScale.value = pxPerUnit; this.uniforms.uPixel.value = dpr; }

  emit(kind: PKind, x: number, y: number, z: number, count = 1, spread = 0.1) {
    if (this.reduced && kind !== 'burst') count = Math.ceil(count * 0.3);
    if (this.density < 1 && kind !== 'burst') { this.densityAcc += count * this.density; count = Math.floor(this.densityAcc); this.densityAcc -= count; }
    for (let c = 0; c < count; c++) {
      if (this.n >= MAX) return;
      const i = this.n++;
      this.pos[i * 3] = x + (Math.random() - 0.5) * spread;
      this.pos[i * 3 + 1] = y;
      this.pos[i * 3 + 2] = z + (Math.random() - 0.5) * spread;
      let vx = (Math.random() - 0.5) * 0.15, vy = 0.6, vz = (Math.random() - 0.5) * 0.15, life = 3, size = 0.4;
      let r = 1, g = 1, b = 1, a = 0.5;
      switch (kind) {
        case 'steam': vy = 0.62 + Math.random() * 0.3; life = 4.2 + Math.random() * 2; size = 0.5; a = 0.55; r = g = b = 0.98; break;
        case 'smoke': vy = 0.6 + Math.random() * 0.25; life = 2.6 + Math.random() * 1.4; size = 0.24; a = 0.45; r = 0.36; g = 0.34; b = 0.34; break;
        case 'heat': vy = 0.9; life = 1.2; size = 0.3; a = 0.3; r = 1.0; g = 0.3; b = 0.08; break;
        case 'spark': vx *= 6; vz *= 6; vy = 1.2 + Math.random(); life = 0.5 + Math.random() * 0.4; size = 0.13; a = 1; r = 2.4; g = 1.3; b = 0.4; break;
        case 'dust': { const ang = Math.random() * 6.28, sp = 1.2 + Math.random() * 1.4; vx = Math.cos(ang) * sp; vz = Math.sin(ang) * sp; vy = 0.25 + Math.random() * 0.4; life = 1.1 + Math.random() * 0.5; size = 0.42; a = 0.6; r = 0.74; g = 0.64; b = 0.48; break; }
        case 'burst': { const ang = Math.random() * 6.28, sp = 2 + Math.random() * 3; vx = Math.cos(ang) * sp; vz = Math.sin(ang) * sp; vy = 1.5 + Math.random() * 3; life = 1.4; size = 0.2; a = 1; r = 1.8; g = 1.5; b = 0.9; break; }
        case 'aurora': vy = 0.25; vx = 0.3; life = 6; size = 1.6; a = 0.18; r = 0.4; g = 1.2; b = 0.8; break;
        case 'firefly': vy = 0.08 + Math.random() * 0.12; vx *= 2; vz *= 2; life = 4 + Math.random() * 3; size = 0.13; a = 1; r = 1.0; g = 1.5; b = 0.35; break;
        case 'pollen': vy = 0.04; vx = 0.25 + vx; vz = 0.18 + vz; life = 6 + Math.random() * 3; size = 0.06; a = 0.5; r = 0.9; g = 0.85; b = 0.6; break;
      }
      this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
      this.life[i] = life; this.maxLife[i] = life; this.size[i] = size; this.kind[i] = KINDS.indexOf(kind);
      this.aux[i * 3] = Math.random(); this.aux[i * 3 + 1] = kind === 'steam' || kind === 'smoke' || kind === 'dust' ? 1 : 0; this.aux[i * 3 + 2] = 0;
      this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b; this.col[i * 4 + 3] = a;
    }
  }

  tint(r: number, g: number, b: number) {
    // set colour of the most recently emitted particle batch (burst colours)
    const i = this.n - 1;
    if (i < 0) return;
    this.col[i * 4] = r; this.col[i * 4 + 1] = g; this.col[i * 4 + 2] = b;
  }

  update(dt: number, night: number) {
    let j = 0;
    for (let i = 0; i < this.n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) continue;
      if (j !== i) {
        for (let k = 0; k < 3; k++) { this.pos[j * 3 + k] = this.pos[i * 3 + k]; this.vel[j * 3 + k] = this.vel[i * 3 + k]; this.aux[j * 3 + k] = this.aux[i * 3 + k]; }
        for (let k = 0; k < 4; k++) this.col[j * 4 + k] = this.col[i * 4 + k];
        this.life[j] = this.life[i]; this.maxLife[j] = this.maxLife[i]; this.size[j] = this.size[i]; this.kind[j] = this.kind[i];
      }
      const t = 1 - this.life[j] / this.maxLife[j];
      const kd = this.kind[j];
      this.aux[j * 3 + 2] = t;
      if (kd <= 1) { this.vel[j * 3] += 0.16 * dt; this.vel[j * 3 + 2] += 0.07 * dt; this.size[j] += dt * (kd === 0 ? 0.42 : 0.26); this.vel[j * 3 + 1] *= 1 - dt * 0.22; }
      if (kd === 3 || kd === 5) this.vel[j * 3 + 1] -= 4 * dt;
      if (kd === 4) { this.vel[j * 3] *= 1 - dt * 3; this.vel[j * 3 + 2] *= 1 - dt * 3; this.vel[j * 3 + 1] -= 0.5 * dt; this.size[j] += dt * 0.5; }
      if (kd >= 7) { const q = this.aux[j * 3] * 40 + t * 14; this.vel[j * 3] += Math.sin(q) * 0.5 * dt; this.vel[j * 3 + 2] += Math.cos(q * 1.3) * 0.5 * dt; }
      this.pos[j * 3] += this.vel[j * 3] * dt;
      this.pos[j * 3 + 1] += this.vel[j * 3 + 1] * dt;
      this.pos[j * 3 + 2] += this.vel[j * 3 + 2] * dt;
      const fade = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
      const base = kd === 0 ? 0.62 - night * 0.2 : kd === 1 ? 0.34 * (1 - t * 0.5) : kd === 2 ? 0.3 : kd === 4 ? 0.7 : kd === 6 ? 0.2 : kd === 7 ? 0.5 + 0.5 * Math.sin(t * 40 + this.aux[j * 3] * 60) : kd === 8 ? 0.55 : 1;
      this.col[j * 4 + 3] = base * Math.max(0, fade);
      j++;
    }
    this.n = j;
    const g = this.points.geometry;
    g.setDrawRange(0, this.n);
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('size') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aux') as THREE.BufferAttribute).needsUpdate = true;
  }
}
