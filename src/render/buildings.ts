import * as THREE from 'three';
import { BUILDING } from '../sim/data/buildings';
import type { GameState } from '../sim/state';
import type { Building } from '../sim/types';
import { bodyMaterial, BUILD_U, glowMaterial, wallMaterial } from './buildmat';
import { glowTint, type LightPools } from './mapfx';
import { getModel, isModelDetailLow, setModelDetail, type Model } from './models';
import { baseHeight, minHeight } from './terrain';

interface TypeSlot {
  model: Model;
  body: THREE.InstancedMesh;
  glow?: THREE.InstancedMesh;
  spin?: THREE.InstancedMesh;
  fill?: THREE.InstancedMesh;
  /** wear, heat, unused, random per instance (read by buildmat.ts) */
  inst: THREE.InstancedBufferAttribute;
  max: number;
  list: Building[];
  /** colour of the light it throws on the ground */
  light: THREE.Color;
}

const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);
const MAX_WALL = 2500;

export class BuildingLayer {
  group = new THREE.Group();
  bodyMat = bodyMaterial();
  glowMat = glowMaterial();
  private types = new Map<string, TypeSlot>();
  private born = new Map<number, number>(); // id → time of pop-in start
  private angle = new Map<number, number>();
  /** light level of each building's lamps right now (light pools on the ground read it) */
  private lit = new Map<number, number>();
  private tmpM = new THREE.Matrix4();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private tmpS = new THREE.Vector3();
  private tmpC = new THREE.Color();
  private known: Set<number> | null = null;
  private wall: THREE.InstancedMesh;
  private syncSig = '';
  /** body tint callback (overlays/selection) */
  tint: ((b: Building) => THREE.Color | null) | null = null;
  reducedMotion = false;
  hoverId = -1;
  dangerId = -1;

  constructor(private s: GameState) {
    this.group.name = 'buildings';
    this.wall = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), wallMaterial(), MAX_WALL);
    this.wall.count = 0; this.wall.castShadow = true; this.wall.receiveShadow = true; this.wall.frustumCulled = false;
    this.group.add(this.wall);
  }

  setState(s: GameState) {
    this.dropTypes();
    this.known = null; this.born.clear(); this.angle.clear(); this.lit.clear();
    this.syncSig = '';
    this.s = s;
  }

  /** quality profile changed: light or full geometry */
  setDetail(low: boolean) {
    if (low === isModelDetailLow()) return;
    this.dropTypes();
    setModelDetail(low);
    this.syncSig = '';
  }

  private dropTypes() {
    for (const t of this.types.values()) this.dropType(t);
    this.types.clear();
  }
  private dropType(t: TypeSlot) {
    for (const m of [t.body, t.glow, t.spin, t.fill]) if (m) { this.group.remove(m); m.dispose(); if (m === t.body || m === t.spin) m.geometry.dispose(); }
  }

  private makeType(type: string, need: number): TypeSlot {
    const model = getModel(type), max = Math.max(16, Math.ceil(need * 1.5));
    const inst = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4);
    // share the vertex data, add the per-instance attribute
    const withInst = (g: THREE.BufferGeometry) => { const o = new THREE.BufferGeometry(); for (const k of Object.keys(g.attributes)) o.setAttribute(k, g.attributes[k]); o.setAttribute('aInst', inst); o.boundingSphere = g.boundingSphere; return o; };
    const mk = (g: THREE.BufferGeometry, mat: THREE.Material, colors: boolean) => {
      const m = new THREE.InstancedMesh(g, mat, max);
      m.frustumCulled = false; m.count = 0;
      if (colors) m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(max * 3).fill(1), 3);
      this.group.add(m);
      return m;
    };
    const t: TypeSlot = { model, inst, max, list: [], light: glowTint(model.glow), body: mk(withInst(model.body), this.bodyMat, true) };
    t.body.castShadow = true; t.body.receiveShadow = true;
    if (model.glow) t.glow = mk(model.glow, this.glowMat, true);
    if (model.spin) { t.spin = mk(withInst(model.spin.geo), this.bodyMat, false); t.spin.castShadow = true; t.spin.receiveShadow = true; }
    if (model.fill) t.fill = mk(model.fill.geo, this.glowMat, true);
    return t;
  }

  /** buildings came, went or moved: regroup by type and write all static matrices */
  private sync(now: number) {
    const by = new Map<string, Building[]>(), live = new Set<number>();
    for (const b of this.s.buildings) {
      live.add(b.id);
      let l = by.get(b.type); if (!l) by.set(b.type, (l = []));
      l.push(b);
      if (this.known && !this.known.has(b.id) && !this.reducedMotion) this.born.set(b.id, now);
    }
    for (const id of [...this.born.keys()]) if (!live.has(id)) this.born.delete(id);
    this.known = live;
    for (const [type, t] of this.types) if (!by.has(type)) { this.dropType(t); this.types.delete(type); }
    for (const [type, list] of by) {
      let t = this.types.get(type);
      if (t && list.length > t.max) { this.dropType(t); t = undefined; }
      if (!t) this.types.set(type, (t = this.makeType(type, list.length)));
      t.list = list;
      for (const m of [t.body, t.glow, t.spin, t.fill]) if (m) m.count = list.length;
      list.forEach((b, i) => { this.writeMatrix(b, t!, i, 1); t!.inst.setXYZW(i, b.wear, b.heat, 0, (b.id * 0.61803) % 1); });
    }
    this.rebuildWalls();
  }

  private writeMatrix(b: Building, t: TypeSlot, i: number, scale: number) {
    const d = BUILDING[b.type];
    const h = baseHeight(this.s.world, b.x, b.y, d.size);
    const sxz = scale < 1 ? 0.6 + 0.4 * scale : scale;
    this.tmpM.compose(this.tmpV.set(b.x + d.size / 2, h, b.y + d.size / 2), this.tmpQ.identity(), this.tmpS.set(sxz, scale, sxz));
    t.body.setMatrixAt(i, this.tmpM); t.body.instanceMatrix.needsUpdate = true;
    if (t.glow) { t.glow.setMatrixAt(i, this.tmpM); t.glow.instanceMatrix.needsUpdate = true; }
  }

  /** sync with sim state & animate. now = seconds (real time) */
  update(now: number, dt: number, glowLevel: number, night = 0, wave: { x: number; z: number; r: number } | null = null) {
    const s = this.s;
    let h = 7;
    for (const b of s.buildings) h = (h * 31 + b.id * 7 + b.x * 131 + b.y) % 2147483647;
    const sig = `${s.buildings.length}|${s.nextId}|${h}`;
    if (sig !== this.syncSig) { this.syncSig = sig; this.sync(now); }
    BUILD_U.uGlowLevel.value = glowLevel;

    const pulse = 0.5 + 0.5 * Math.sin(now * 6);
    for (const t of this.types.values()) {
      const m = t.model;
      for (let i = 0; i < t.list.length; i++) {
        const b = t.list[i], d = BUILDING[b.type];
        // pop-in
        const b0 = this.born.get(b.id);
        const sc = b0 !== undefined ? Math.min(1, (now - b0) / 0.5) : 1;
        if (b0 !== undefined) {
          const e = sc === 1 ? 1 : 1 + Math.sin(sc * Math.PI * 1.2) * (1 - sc) * 0.35 - (1 - sc) * (1 - sc) * 0.9;
          this.writeMatrix(b, t, i, Math.max(0.02, e));
          if (sc >= 1) this.born.delete(b.id);
        }
        t.inst.setX(i, b.wear); t.inst.setY(i, b.heat);
        // glow colour by status
        if (t.glow) {
          let r = 1, g = 1, bl = 1;
          let lvl = d.gen || d.storage || d.node && !d.inputs && !d.outputs ? 1 : 0.25 + 0.75 * Math.min(1, b.activity);
          switch (b.status) {
            case 'broken': r = 1.6; g = 0.15; bl = 0.1; lvl = 0.3 + pulse * 0.9; break;
            case 'no_power': lvl = 0.06; break;
            case 'low_power': lvl *= 0.55 + 0.25 * pulse; break;
            case 'overheat': r = 1.4; g = 0.45; bl = 0.3; break;
            case 'night': lvl = 0.15; break;
            case 'discharging': r = 1.1; g = 0.9; bl = 0.4; break;
          }
          if (b.type === 'battery' || b.type === 'gridbat') lvl = 0.25 + 0.75 * Math.min(1, b.charge / ((d.battery?.capacity ?? 1) * s.fx.batteryMul));
          if (b.type === 'engine') lvl = 0.6 + 1.6 * s.engine.progress + (s.engine.ignited ? 2 : 0);
          // dusk: lights switch on in a staggered wave across the base (with a short flicker)
          const th = 0.22 + ((b.id * 0.61803) % 1) * 0.42;
          const on = Math.min(1, Math.max(0, (night - th) / 0.06));
          let lights = 0.62 + 0.55 * on;
          if (on > 0 && on < 1 && !this.reducedMotion) lights *= Math.sin(now * 37 + b.id) > 0 ? 1 : 0.55;
          lvl *= lights;
          if (wave && wave.r > 0) {
            const band = Math.max(0, 1 - Math.abs(Math.hypot(b.x + d.size / 2 - wave.x, b.y + d.size / 2 - wave.z) - wave.r) / 5);
            if (band > 0) { lvl += band * 4; r += band * 0.3; }
          }
          this.lit.set(b.id, b.status === 'broken' ? -lvl : lvl);
          t.glow.setColorAt(i, this.tmpC.setRGB(r * lvl, g * lvl, bl * lvl));
        }
        // body tint
        const tc = this.tint?.(b);
        if (tc) this.tmpC.copy(tc); else this.tmpC.setRGB(1, 1, 1);
        if (b.id === this.hoverId) this.tmpC.multiplyScalar(1.25 + 0.25 * Math.sin(now * 9)); // hover blink
        if (b.id === this.dangerId) this.tmpC.setRGB(1.8, 0.45, 0.4).multiplyScalar(0.8 + 0.25 * Math.sin(now * 12)); // demolish target
        t.body.setColorAt(i, this.tmpC);
        if (!t.fill && !t.spin) continue;
        const h0 = baseHeight(s.world, b.x, b.y, d.size);
        // level gauge on the building (battery charge): the glowing fill rises from the bottom of its window
        if (t.fill && m.fill) {
          const f = Math.max(0, Math.min(1, b.charge / ((d.battery?.capacity ?? 1) * s.fx.batteryMul)));
          this.tmpM.compose(this.tmpV.set(b.x + d.size / 2, h0 + m.fill.baseY * sc, b.y + d.size / 2), this.tmpQ.identity(), this.tmpS.set(sc, Math.max(0.001, f * sc), sc));
          t.fill.setMatrixAt(i, this.tmpM);
          // green when healthy, amber when low, red when nearly empty; brighter and pulsing while it charges
          const glowK = b.status === 'charging' ? 0.8 + (this.reducedMotion ? 0 : 0.3 * pulse) : b.status === 'discharging' ? 0.7 : 0.55;
          if (f > 0.5) this.tmpC.setRGB(0.15, 1.0, 0.4); else if (f > 0.2) this.tmpC.setRGB(1.0, 0.6, 0.08); else this.tmpC.setRGB(1.0, 0.15, 0.12);
          t.fill.setColorAt(i, this.tmpC.multiplyScalar(glowK));
        }
        if (t.spin && m.spin) {
          let a = this.angle.get(b.id) ?? (b.id * 1.7) % 6.28;
          const speedF = b.status === 'broken' || b.status === 'no_power' ? 0 : d.gen === 'wind' ? Math.max(0.15, b.activity) : Math.min(1, b.activity + 0.05);
          if (!this.reducedMotion) a += dt * m.spin.speed * speedF;
          this.angle.set(b.id, a);
          this.tmpQ.setFromAxisAngle(m.spin.axis === 'x' ? AX : m.spin.axis === 'y' ? AY : AZ, a);
          this.tmpM.compose(this.tmpV.set(b.x + d.size / 2 + m.spin.pivot.x, h0 + m.spin.pivot.y * sc, b.y + d.size / 2 + m.spin.pivot.z), this.tmpQ, this.tmpS.setScalar(Math.max(0.02, sc)));
          t.spin.setMatrixAt(i, this.tmpM);
        }
      }
      t.inst.needsUpdate = true;
      for (const g of [t.glow, t.body, t.fill]) if (g?.instanceColor) g.instanceColor.needsUpdate = true;
      if (t.spin) t.spin.instanceMatrix.needsUpdate = true;
      if (t.fill) t.fill.instanceMatrix.needsUpdate = true;
    }
  }

  /** what every building throws on the land: its own light colour, as bright as its lamps are now */
  addLights(p: LightPools) {
    const red = this.tmpC.setRGB(1, 0.12, 0.06);
    for (const [type, t] of this.types) {
      if (!t.glow) continue;
      const d = BUILDING[type], r = type === 'solar' ? 1.2 : type === 'pole' ? 2.4 : 1.6 + d.size * 1.25, k = type === 'solar' ? 0.15 : type === 'engine' ? 2.2 : type === 'pole' ? 0.75 : 0.95;
      for (const b of t.list) { const l = this.lit.get(b.id) ?? 0; p.add(b.x + d.size / 2, b.y + d.size / 2, r, l < 0 ? red : t.light, Math.min(2.4, Math.abs(l)) * k); }
    }
  }

  modelHeight(type: string) { return getModel(type).height; }

  /** retaining walls under buildings whose edge hangs over a lower terrace */
  private rebuildWalls() {
    let n = 0;
    const w = this.s.world;
    for (const b of this.s.buildings) {
      const d = BUILDING[b.type], width = getModel(b.type).base ?? d.size - 0.1;
      const top = baseHeight(w, b.x, b.y, d.size), bot = Math.max(-0.5, minHeight(w, b.x, b.y, d.size, 1));
      if (top - bot < 0.01 || n >= MAX_WALL) continue;
      this.tmpM.compose(this.tmpV.set(b.x + d.size / 2, (top + bot) / 2 + 0.01, b.y + d.size / 2), this.tmpQ.identity(), this.tmpS.set(width, top - bot + 0.04, width));
      this.wall.setMatrixAt(n++, this.tmpM);
    }
    this.wall.count = n;
    this.wall.instanceMatrix.needsUpdate = true;
  }

  /** re-seat a building whose position changed (move tool) */
  refresh(_id: number) { this.syncSig = ''; }
}
