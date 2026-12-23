import * as THREE from 'three';
import { BUILDING } from '../sim/data/buildings';
import type { GameState } from '../sim/state';
import { BIOME, type World } from '../sim/world';
import { fin, GB } from './geom';
import { worldMaterial } from './fx';
import { baseHeight, tileHeight } from './terrain';
import type { Particles } from './particles';

const BIRDS = 21, DRONES = 60;

/** fireflies and pollen float over grass and forest floor */
export const isMeadow = (w: World, tile: number) => w.level[tile] > 0 && (w.biome[tile] === BIOME.GRASS || w.biome[tile] === BIOME.FOREST);

/** Life in the picture that has no meaning for the game: birds by day, fireflies at night, drones around Robot Hubs. */
export class AmbientLife {
  group = new THREE.Group();
  private birds: THREE.InstancedMesh;
  private drones: THREE.InstancedMesh;
  private lamps: THREE.InstancedMesh;
  private M = new THREE.Matrix4(); private Q = new THREE.Quaternion(); private V = new THREE.Vector3(); private S = new THREE.Vector3(1, 1, 1); private E = new THREE.Euler();
  private uT = { value: 0 };
  /** drone jobs: hub → building → hub */
  private jobs: { hub: number; to: number; t: number; dur: number }[] = [];
  private emit = 0;

  constructor() {
    // bird: two wing quads and a body, the wings beat in the vertex shader
    const v: number[] = [], w = 0.34, tri = (...a: number[]) => v.push(...a);
    for (const s of [-1, 1]) { tri(0.07, 0, 0, -0.07, 0, 0, 0.0, 0, s * w * 0.5); tri(-0.07, 0, 0, -0.08, 0, s * w * 0.5, 0.0, 0, s * w * 0.5); tri(0.0, 0, s * w * 0.5, -0.08, 0, s * w * 0.5, -0.1, 0, s * w); }
    tri(0.16, 0, 0, -0.02, 0.0, 0.03, -0.02, 0.0, -0.03); tri(-0.02, 0, 0.03, -0.2, 0, 0.035, -0.2, 0, -0.035); tri(-0.02, 0, 0.03, -0.2, 0, -0.035, -0.02, 0, -0.03);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    const n = new Float32Array(v.length); for (let i = 1; i < n.length; i += 3) n[i] = 1; g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    this.birds = new THREE.InstancedMesh(g, worldMaterial({
      key: 'bird', env: 0, params: { color: '#5a6472', roughness: 0.8, side: THREE.DoubleSide }, uniforms: { uBt: this.uT }, vPars: 'uniform float uBt;',
      vPos: 'float bp = float(gl_InstanceID) * 1.7, fl = sin(uBt * (9.0 + fract(bp) * 2.0) + bp) * smoothstep(-0.5, 0.4, sin(uBt * 0.7 + bp)); transformed.y += abs(position.z) * fl * 0.9 - position.z * position.z * 0.6;',
    }), BIRDS);
    this.birds.castShadow = true;
    const d = new GB();
    d.box(0.2, 0.07, 0.2, 0, 0, 0, fin('#eda917', 0.42, 0.05), Math.PI / 4, 0, 0, 0.03); d.sphere(0.05, 0, -0.02, 0, fin('#12283a', 0.06, 0));
    for (let i = 0; i < 4; i++) { const a = (i / 4) * 6.283, x = Math.cos(a) * 0.23, z = Math.sin(a) * 0.23; d.bar([0, 0.03, 0], [x, 0.05, z], 0.022, '#2b313b'); d.torus(0.085, 0.01, x, 0.065, z, '#2b313b'); d.cyl(0.078, 0.078, 0.004, x, 0.064, z, fin('#a7b0ba', 0.3, 0.6)); }
    d.box(0.14, 0.1, 0.14, 0, -0.16, 0, fin('#8a6238', 0.8, 0)); d.bar([0, -0.02, 0], [0, -0.1, 0], 0.012, '#2b313b');
    this.drones = new THREE.InstancedMesh(d.build()!, worldMaterial({ key: 'drone', params: { vertexColors: true, roughness: 0.45, metalness: 0.1 } }), DRONES);
    this.drones.castShadow = true;
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.035, 6, 4), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.7, 2.6, 3.2), toneMapped: false }), DRONES);
    for (const m of [this.birds, this.drones, this.lamps]) { m.frustumCulled = false; m.count = 0; this.group.add(m); }
  }

  reset() { this.jobs.length = 0; }

  update(s: GameState, now: number, dt: number, night: number, cam: THREE.Vector3, view: number, p: Particles, still: boolean) {
    this.uT.value = now % 3600;
    // three small flocks on wide loops over the land around the view
    const showBirds = !still && night < 0.75;
    this.birds.count = showBirds ? BIRDS : 0;
    if (showBirds) {
      for (let i = 0; i < BIRDS; i++) {
        const f = Math.floor(i / 7), k = i % 7, sp = 0.055 + f * 0.012, a = now * sp + f * 2.3 - Math.abs(k - 3) * 0.02, R = 17 + f * 9;
        const cx = 64 + (f - 1) * 14, cz = 64 + (f % 2 ? 11 : -9), row = (k - 3) * 0.62;
        const at = (t: number, o: THREE.Vector3) => o.set(cx + Math.cos(t) * (R + row) + Math.sin(t * 2.3 + f) * 5, 7.5 + f * 1.4 + Math.sin(t * 3 + k) * 0.35, cz + Math.sin(t) * (R + row) * 0.8 + Math.cos(t * 1.7) * 4);
        const q = at(a + 0.01, new THREE.Vector3()); at(a, this.V);
        this.Q.setFromEuler(this.E.set(0.28, Math.atan2(-(q.z - this.V.z), q.x - this.V.x), 0, 'YXZ'));
        this.birds.setMatrixAt(i, this.M.compose(this.V, this.Q, this.S.setScalar(0.8)));
      }
      this.birds.instanceMatrix.needsUpdate = true;
    }
    // drones carry parcels from Robot Hubs to buildings in their reach
    const hubs = s.buildings.filter((b) => b.type === 'hub' && b.broken <= 0);
    for (let i = this.jobs.length - 1; i >= 0; i--) { const j = this.jobs[i]; j.t += dt / j.dur; if (j.t >= 1 || !s.byId.has(j.hub) || !s.byId.has(j.to)) this.jobs.splice(i, 1); }
    if (!still && hubs.length && this.jobs.length < Math.min(DRONES, hubs.length * 5) && Math.random() < dt * 1.5 * hubs.length) {
      const h = hubs[Math.floor(Math.random() * hubs.length)], r = BUILDING.hub.hub ?? 8, b = s.buildings[Math.floor(Math.random() * s.buildings.length)], D = Math.hypot(b.x - h.x, b.y - h.y);
      if (b !== h && D < r) this.jobs.push({ hub: h.id, to: b.id, t: 0, dur: 5 + D * 1.1 });
    }
    let n = 0;
    for (const j of this.jobs) {
      const A = s.byId.get(j.hub)!, B = s.byId.get(j.to)!, da = BUILDING[A.type].size / 2, db = BUILDING[B.type].size / 2;
      const ax = A.x + da, az = A.y + da, ay = baseHeight(s.world, A.x, A.y, da * 2) + 0.5, bx = B.x + db, bz = B.y + db, by = baseHeight(s.world, B.x, B.y, db * 2) + 2.6;
      const leg = j.t < 0.42 ? j.t / 0.42 : j.t < 0.58 ? 1 : (1 - j.t) / 0.42, e = leg * leg * (3 - 2 * leg), up = Math.min(1, e * 6);
      const x = ax + (bx - ax) * e, z = az + (bz - az) * e, y = ay + (Math.max(ay + 2.2, by) - ay) * up + Math.sin(now * 3 + j.to) * 0.05;
      const yaw = Math.atan2(-(bz - az), bx - ax) + (j.t > 0.5 ? Math.PI : 0), lean = leg > 0.02 && leg < 0.98 ? -0.18 : 0;
      this.Q.setFromEuler(this.E.set(0, yaw, lean, 'YXZ'));
      this.drones.setMatrixAt(n, this.M.compose(this.V.set(x, y, z), this.Q, this.S.setScalar(1)));
      this.lamps.setMatrixAt(n++, this.M.compose(this.V.set(x, y - 0.05, z), this.Q, this.S));
    }
    this.drones.count = this.lamps.count = n;
    if (n) this.drones.instanceMatrix.needsUpdate = this.lamps.instanceMatrix.needsUpdate = true;
    // fireflies over dark grass, pollen in the sun: only close up, where they can be seen
    this.emit += dt;
    if (this.emit > 0.1 && view < 16 && !still) {
      const tries = Math.min(6, Math.ceil(this.emit * (night > 0.7 ? 30 : 14)));
      this.emit = 0;
      for (let i = 0; i < tries; i++) {
        const x = cam.x + (Math.random() - 0.5) * view * 4, z = cam.z + (Math.random() - 0.5) * view * 4, S = s.world.size;
        if (x < 1 || z < 1 || x >= S - 1 || z >= S - 1) continue;
        const k = Math.floor(z) * S + Math.floor(x);
        if (!isMeadow(s.world, k)) continue;
        p.emit(night > 0.7 ? 'firefly' : 'pollen', x, tileHeight(s.world, Math.floor(x), Math.floor(z)) + 0.2 + Math.random() * 0.8, z, 1, 0.2);
      }
    } else if (this.emit > 0.1) this.emit = 0;
  }
}
