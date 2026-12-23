import * as THREE from 'three';
import type { SceneRig } from './scene';
import type { WorldView } from './world';
import { setLowDetail } from './fx';
import { setCoverShare } from './flora';

/**
 * Graphics quality profiles and frame pacing.
 * Quality: everything on, for a desktop GPU. Performance: keeps a tablet cool
 * (lower resolution, 2× MSAA, small shadows, no ambient occlusion, half-res bloom, simpler
 * surfaces, less grass, fewer particles, a frame cap and a slow idle rate when nothing moves).
 */
export type Profile = 'performance' | 'quality';
export type ProfileChoice = 'auto' | Profile;

export interface ProfileSpec {
  label: string;
  /** cap on devicePixelRatio */
  maxDpr: number;
  /** MSAA samples in the composer target (clamped to the GPU maximum) */
  msaa: number;
  shadows: boolean;
  shadowMap: number;
  /** penumbra of shadow edges in shadow-map texels */
  shadowRadius: number;
  /** bloom resolution (1 = starts at half the picture size) */
  bloomScale: number;
  /** ambient occlusion: contact shadows in corners and between buildings (0 samples = off) */
  aoSamples: number;
  /** occlusion resolution relative to the picture (halved again above 5 million pixels) */
  aoScale: number;
  /** miniature look: far and near edge of the screen slightly out of focus when zoomed in */
  tilt: boolean;
  /** simpler surface shaders (fewer noise lookups per pixel) */
  lowDetail: boolean;
  /** share of grass, flowers and pebbles drawn */
  groundCover: number;
  /** share of particles emitted */
  particleDensity: number;
  /** trees cast shadows */
  propShadows: boolean;
  /** redraw the shadow map every n-th frame while the camera is still (1 = every frame); saves CPU draw calls */
  shadowEvery: number;
  /** default frame cap while the game runs (0 = no cap) */
  fps: number;
  /** cap while the player touches, drags or the camera moves (0 = same as fps) */
  activeFps: number;
  /** cap when paused or in a menu and nothing moves (0 = no idle slow-down) */
  idleFps: number;
}

export const PROFILES: Record<Profile, ProfileSpec> = {
  quality: { label: 'Quality', maxDpr: 2, msaa: 4, shadows: true, shadowMap: 4096, shadowRadius: 2.2, bloomScale: 1, aoSamples: 14, aoScale: 1, tilt: true, lowDetail: false, groundCover: 1, particleDensity: 1, propShadows: true, shadowEvery: 1, fps: 0, activeFps: 0, idleFps: 0 },
  performance: { label: 'Performance', maxDpr: 1.25, msaa: 2, shadows: true, shadowMap: 1536, shadowRadius: 1.2, bloomScale: 0.5, aoSamples: 0, aoScale: 0.5, tilt: false, lowDetail: true, groundCover: 0.35, particleDensity: 0.5, propShadows: false, shadowEvery: 3, fps: 30, activeFps: 60, idleFps: 10 },
};

export interface GfxSettings {
  profile: ProfileChoice;
  /** null = profile default; 0 = no limit */
  fpsCap: number | null;
  /** Automatic stepped down to Performance because this device was too slow; cleared by any choice in the menu */
  autoLow?: boolean;
}

const KEY = 'sd_gfx_v1';

export function loadGfx(): GfxSettings {
  const def: GfxSettings = { profile: 'auto', fpsCap: null };
  try { return { ...def, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return def; }
}
export function saveGfx(g: GfxSettings) { try { localStorage.setItem(KEY, JSON.stringify(g)); } catch { /* ignore */ } }

export interface PointerEnv { coarse: boolean; anyFine: boolean; maxTouchPoints: number }

/** Auto choice: a touch-first device (coarse primary pointer, or touch without any mouse) gets Performance. */
export function autoProfile(env: PointerEnv): Profile {
  return env.coarse || (env.maxTouchPoints > 0 && !env.anyFine) ? 'performance' : 'quality';
}

export function resolveProfile(choice: ProfileChoice, env: PointerEnv, autoLow = false): Profile {
  return choice !== 'auto' ? choice : autoLow ? 'performance' : autoProfile(env);
}

export function pointerEnv(): PointerEnv {
  const mm = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;
  return { coarse: mm('(pointer: coarse)'), anyFine: mm('(any-pointer: fine)'), maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0 };
}

export interface PaceState { hidden: boolean; active: boolean; idle: boolean }

/**
 * Target frame rate for the current moment (0 = every display refresh, -1 = do not render).
 * An explicit cap from the settings always wins over the profile's active and idle rates,
 * except that idle may still slow down below it.
 */
export function targetFps(spec: ProfileSpec, fpsCap: number | null, st: PaceState): number {
  if (st.hidden) return -1;
  let fps = fpsCap ?? (st.active && spec.activeFps ? spec.activeFps : spec.fps);
  if (st.idle && spec.idleFps && !st.active) fps = fps === 0 ? spec.idleFps : Math.min(fps, spec.idleFps);
  return fps;
}

/** true when a frame at `now` should render, given the last rendered frame time. 1.5 ms slack absorbs rAF jitter. */
export function frameDue(now: number, last: number, fps: number): boolean {
  if (fps < 0) return false;
  if (fps === 0) return true;
  return now - last >= 1000 / fps - 1.5;
}

/**
 * Shadow map refresh. A skipped refresh keeps the old map and its matrix, so still scenery stays correct;
 * while the camera moves (the shadow frustum follows the view) it refreshes every frame.
 */
export function shadowDue(frame: number, every: number, cameraMoved: boolean): boolean {
  return every <= 1 || cameraMoved || frame % every === 0;
}

/**
 * Notices a device that is too slow for its profile: two 4-second windows in a row below 25 frames per second.
 * The first seconds (shader compiling) and long gaps (tab switch, loading) do not count.
 */
export class SlowWatch {
  private wait = 5000;
  private sum = 0;
  private n = 0;
  private bad = 0;
  /** time since the last rendered frame in ms; true = step down now */
  push(ms: number): boolean {
    if (ms > 2000) return false;
    if (this.wait > 0) { this.wait -= ms; return false; }
    this.sum += ms; this.n++;
    if (this.sum < 4000) return false;
    this.bad = this.sum / this.n > 40 ? this.bad + 1 : 0;
    this.sum = this.n = 0;
    return this.bad >= 2;
  }
}

/** Applies a profile to the renderer and decides which animation frames render. */
/** set the detail level before the first world is built, so a slow device does not build its trees twice */
export function primeDetail() {
  const g = loadGfx();
  setLowDetail(PROFILES[resolveProfile(g.profile, pointerEnv(), g.autoLow)].lowDetail);
}

export class QualityManager {
  gfx = loadGfx();
  profile: Profile = 'quality';
  spec: ProfileSpec = PROFILES.quality;
  private lastFrame = -1e9;
  private lastInput = -1e9;
  private camSig = '';
  private frameN = 0;
  private propsGroup: THREE.Object3D | null = null;
  private slow = new SlowWatch();
  /** called once when Automatic steps down to Performance */
  onStepDown: () => void = () => {};

  constructor(private rig: SceneRig, private view: () => WorldView, private simRunning: () => boolean) {
    const poke = () => { this.lastInput = performance.now(); };
    for (const ev of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart']) window.addEventListener(ev, poke, { passive: true, capture: true });
    window.addEventListener('resize', () => this.apply());
    this.apply();
  }

  setChoice(choice: ProfileChoice) { this.gfx.profile = choice; this.gfx.fpsCap = null; this.gfx.autoLow = false; this.slow = new SlowWatch(); saveGfx(this.gfx); this.apply(); }
  setFpsCap(cap: number | null) { this.gfx.fpsCap = cap; saveGfx(this.gfx); }
  effectiveFps(): number { return this.gfx.fpsCap ?? this.spec.fps; }

  apply() {
    this.profile = resolveProfile(this.gfx.profile, pointerEnv(), this.gfx.autoLow);
    const p = this.spec = PROFILES[this.profile];
    const rig = this.rig, r = rig.renderer;
    const dpr = Math.min(window.devicePixelRatio || 1, p.maxDpr);
    r.setPixelRatio(dpr);
    const px = window.innerWidth * window.innerHeight * dpr * dpr;
    rig.post.configure({
      msaa: Math.min(p.msaa, r.capabilities.maxSamples ?? 4), ao: p.aoSamples > 0, aoSamples: Math.max(1, p.aoSamples),
      aoScale: px > 5e6 ? p.aoScale * 0.5 : p.aoScale, bloomLevels: 6, bloomScale: p.bloomScale, tilt: p.tilt,
    });
    const recompile = r.shadowMap.enabled !== p.shadows;
    r.shadowMap.enabled = p.shadows;
    rig.sun.shadow.radius = p.shadowRadius;
    rig.sun.castShadow = p.shadows;
    if (rig.sun.shadow.mapSize.x !== p.shadowMap) {
      rig.sun.shadow.mapSize.set(p.shadowMap, p.shadowMap);
      rig.sun.shadow.map?.dispose();
      (rig.sun.shadow as { map: THREE.WebGLRenderTarget | null }).map = null;
    }
    r.shadowMap.autoUpdate = p.shadowEvery <= 1;
    r.shadowMap.needsUpdate = true;
    if (recompile) rig.scene.traverse((o) => { const m = (o as THREE.Mesh).material; if (m) for (const mm of Array.isArray(m) ? m : [m]) mm.needsUpdate = true; });
    setLowDetail(p.lowDetail);
    rig.resize();
    this.view().particles.density = p.particleDensity;
    this.view().setDetail(p.lowDetail);
    setCoverShare(p.groundCover, this.view().props.group);
    this.propsGroup = null; // re-apply prop shadows on the next frame
  }

  /** called once per animation frame; false = skip this frame entirely */
  shouldRender(now: number): boolean {
    const v = this.view();
    if (v.props && v.props.group !== this.propsGroup) {
      this.propsGroup = v.props.group;
      this.propsGroup.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh && o.userData.tree) o.castShadow = this.spec.propShadows; });
    }
    const t = this.rig.target;
    const sig = `${t.x.toFixed(3)},${t.z.toFixed(3)},${this.rig.view.toFixed(3)},${this.rig.yaw.toFixed(4)}`;
    const moved = sig !== this.camSig;
    if (moved) { this.camSig = sig; this.lastInput = Math.max(this.lastInput, now - 600); }
    const active = now - this.lastInput < 1000;
    const idle = !this.simRunning() && now - this.lastInput > 2000;
    const fps = targetFps(this.spec, this.gfx.fpsCap, { hidden: typeof document !== 'undefined' && document.hidden, active, idle });
    if (!frameDue(now, this.lastFrame, fps)) return false;
    if (this.gfx.profile === 'auto' && this.profile === 'quality' && this.slow.push(now - this.lastFrame)) {
      this.gfx.autoLow = true; saveGfx(this.gfx); this.apply(); this.onStepDown();
    }
    this.lastFrame = now;
    if (shadowDue(++this.frameN, this.spec.shadowEvery, moved || now - this.lastInput < 300)) this.rig.renderer.shadowMap.needsUpdate = true;
    return true;
  }
}
