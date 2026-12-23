import * as THREE from 'three';
import { U } from './fx';
import { Post } from './post';

interface EraGrade {
  /** split toning by day: colour of the shadows and of the lights */
  shadow: THREE.Color; light: THREE.Color;
  sat: number; bloom: number; fogDay: string; fogNight: string; nightGlow: number; mist: number;
}
/** Per-era mood: colour grade, haze colour, bloom and how strong the neon burns at night. */
export const ERA_GRADE: Record<number, EraGrade> = {
  1: { shadow: new THREE.Color(1.0, 0.93, 0.92), light: new THREE.Color(1.07, 1.0, 0.86), sat: 1.04, bloom: 0.34, fogDay: '#e2dfd0', fogNight: '#1a2140', nightGlow: 1.0, mist: 0.05 },
  2: { shadow: new THREE.Color(0.93, 0.98, 1.06), light: new THREE.Color(1.03, 1.0, 0.95), sat: 1.1, bloom: 0.36, fogDay: '#cfe6f7', fogNight: '#101a38', nightGlow: 1.12, mist: 0.03 },
  3: { shadow: new THREE.Color(0.9, 0.97, 1.09), light: new THREE.Color(1.02, 1.0, 0.96), sat: 1.08, bloom: 0.42, fogDay: '#c3d9ea', fogNight: '#0c1433', nightGlow: 1.25, mist: 0.03 },
  4: { shadow: new THREE.Color(0.92, 0.94, 1.12), light: new THREE.Color(1.02, 0.99, 0.98), sat: 1.12, bloom: 0.46, fogDay: '#bdd0ea', fogNight: '#160f36', nightGlow: 1.38, mist: 0.03 },
  5: { shadow: new THREE.Color(0.97, 0.92, 1.12), light: new THREE.Color(1.05, 1.0, 0.94), sat: 1.14, bloom: 0.52, fogDay: '#e4d6f7', fogNight: '#170f3a', nightGlow: 1.5, mist: 0.04 },
};

const V = (r: number, g: number, b: number) => new THREE.Vector3(r, g, b);
/** sky radiance (linear) at the zenith, the horizon and from the ground, for day, dusk and night */
const SKY = {
  day: [V(0.19, 0.35, 0.72), V(0.62, 0.76, 0.92), V(0.27, 0.25, 0.2)],
  dusk: [V(0.2, 0.23, 0.45), V(1.05, 0.6, 0.36), V(0.27, 0.18, 0.13)],
  night: [V(0.028, 0.046, 0.125), V(0.06, 0.095, 0.22), V(0.018, 0.022, 0.045)],
};

export class SceneRig {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.OrthographicCamera;
  post: Post;
  /** the one shadow-casting light: the sun by day, the moon by night (they swap in the dark minute of dusk) */
  sun = new THREE.DirectionalLight(0xffffff, 2.2);
  hemi = new THREE.HemisphereLight(0xcfe8ff, 0x5a4a3a, 0.9);
  target = new THREE.Vector3(64, 1, 64);
  /** half-height of view in world units (lower = zoomed in) */
  view = 13;
  yaw = Math.PI / 4;
  pitch = 0.62;
  night = 0; // 0 day .. 1 night
  glowLevel = 1; // multiplier for emissive materials (set by caller)
  sunDir = new THREE.Vector3();
  sunColor = new THREE.Color();
  /** direction and colour of the light that is up right now (sun or moon) */
  keyDir = new THREE.Vector3(0.5, 0.8, 0.3);
  /** extra haze from events (dust storm), 0..1 */
  dust = 0;
  private a = new THREE.Color(); private b = new THREE.Color();
  private t3 = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas, powerPreference: 'high-performance',
      // MSAA happens in the post-processing target; canvas AA is wasted. Drawing-buffer preservation only for dev screenshot scripts.
      antialias: false, preserveDrawingBuffer: import.meta.env.DEV, depth: false, stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.NoToneMapping; // the tone curve lives in the final pass (post.ts)
    const a = window.innerWidth / window.innerHeight;
    this.camera = new THREE.OrthographicCamera(-this.view * a, this.view * a, this.view, -this.view, 20, 420);
    this.scene.background = new THREE.Color('#bfe3ff');
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 2;
    this.scene.add(this.sun, this.sun.target, this.hemi);
    this.post = new Post(this.renderer);
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight, k = this.renderer.getPixelRatio();
    this.renderer.setSize(w, h, false);
    this.post.setSize(Math.max(1, Math.floor(w * k)), Math.max(1, Math.floor(h * k)));
    this.updateCamera();
  }

  updateCamera() {
    const a = window.innerWidth / window.innerHeight;
    const v = this.view;
    // close up the camera looks more along the land, zoomed out more from above (a map to plan on)
    this.pitch = 0.575 + 0.17 * THREE.MathUtils.smoothstep(v, 7, 55);
    this.camera.left = -v * a; this.camera.right = v * a; this.camera.top = v; this.camera.bottom = -v;
    const d = 200;
    const dir = new THREE.Vector3(Math.cos(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), Math.sin(this.yaw) * Math.cos(this.pitch));
    this.camera.position.copy(this.target).addScaledVector(dir, d);
    this.camera.lookAt(this.target);
    this.camera.near = 20; this.camera.far = 420;
    this.camera.updateProjectionMatrix();
    // shadow frustum follows the view
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    const ext = Math.min(95, v * Math.hypot(a, 1.55) * 1.02 + 5);
    if (Math.abs(sc.right - ext) > 1e-3) {
      sc.left = -ext; sc.right = ext; sc.top = ext; sc.bottom = -ext; sc.near = 1; sc.far = 320;
      sc.updateProjectionMatrix();
    }
    this.placeKey();
  }

  /** put the key light over the view, snapped to whole shadow-map texels so edges do not crawl while panning */
  private placeKey() {
    const sc = this.sun.shadow.camera as THREE.OrthographicCamera;
    const texel = (sc.right - sc.left) / this.sun.shadow.mapSize.x;
    const f = this.t3[0].copy(this.keyDir), r = this.t3[1].set(0, 1, 0).cross(f).normalize(), u = this.t3[2].copy(f).cross(r);
    const x = this.target.dot(r), y = this.target.dot(u);
    const t = this.sun.target.position.copy(this.target).addScaledVector(r, Math.round(x / texel) * texel - x).addScaledVector(u, Math.round(y / texel) * texel - y);
    this.sun.position.copy(t).addScaledVector(this.keyDir, 150);
  }

  private mix3(out: THREE.Color, i: number, day: number, dusk: number) {
    const d = SKY.day[i], k = SKY.dusk[i], n = SKY.night[i];
    const f = (c: 'x' | 'y' | 'z') => (n[c] + (d[c] - n[c]) * day) * (1 - dusk) + k[c] * dusk * (0.35 + 0.65 * day);
    return out.setRGB(f('x'), f('y'), f('z'));
  }

  /** tod 0..1 (0 = midnight, .5 = noon) */
  setTimeOfDay(tod: number, era: number, auroraBoost = 0, bias = 0) {
    const g = ERA_GRADE[era] ?? ERA_GRADE[1];
    const ss = THREE.MathUtils.smoothstep;
    const ang = (tod - 0.25) * Math.PI * 2;
    const elev = Math.sin(ang) + bias;
    const day = ss(elev, -0.12, 0.22);
    this.night = 1 - day;
    // sun path: east → south → west
    this.sunDir.set(Math.cos(ang) * 0.85, Math.max(0.2, elev), 0.4 + Math.sin(ang) * 0.1).normalize();
    const low = 1 - ss(elev, 0.02, 0.6);
    const dusk = Math.max(0, 1 - Math.abs(elev - 0.03) / 0.34) ** 1.5;
    this.sunColor.setRGB(1, 0.95 - low * low * 0.36, 0.86 - low * 0.56);
    // low sun: strong and golden, or the flat land would get next to none of it
    const sunI = (3.7 + dusk * 2.6) * ss(elev, -0.05, 0.15), moonI = 1.25 * ss(-elev, 0.08, 0.36);
    if (sunI > 0) { this.keyDir.copy(this.sunDir); this.sun.color.copy(this.sunColor); this.sun.intensity = sunI; }
    else {
      // the moon stands where tilted solar panels do not mirror it into the default view
      this.keyDir.set(0.7 + Math.cos(ang) * 0.12, 0.78, -0.4 + Math.cos(ang) * 0.15).normalize();
      this.sun.color.setRGB(0.52, 0.68, 1.0); this.sun.intensity = moonI;
    }
    this.placeKey();
    // sky: ambient light, reflections, haze
    this.mix3(U.uSkyZen.value, 0, day, dusk); this.mix3(U.uSkyHor.value, 1, day, dusk); this.mix3(U.uSkyGnd.value, 2, day, dusk);
    this.hemi.color.copy(U.uSkyZen.value).lerp(U.uSkyHor.value, 0.42).multiplyScalar(Math.PI);
    this.hemi.groundColor.copy(U.uSkyGnd.value).multiplyScalar(Math.PI);
    this.hemi.intensity = 1;
    const fog = this.a.set(g.fogDay).lerp(this.b.set('#f0a67c'), dusk * 0.55).lerp(this.b.set(g.fogNight), this.night);
    if (auroraBoost > 0) fog.lerp(this.b.set('#2a1460'), auroraBoost * this.night * 0.4);
    if (this.dust > 0) fog.lerp(this.b.set('#c99a5e').multiplyScalar(0.25 + 0.75 * day), this.dust * 0.8);
    (this.scene.background as THREE.Color).copy(fog);
    U.uMistCol.value.copy(fog);
    // dawn mist lies in the low land and burns off in the morning
    const dawn = Math.exp(-(((tod - 0.285) / 0.055) ** 2));
    U.uMist.value.x = g.mist + dawn * 0.3 + this.night * 0.07 + this.dust * 0.45;
    U.uMist.value.y = 1.5 - this.dust * 1.1;
    U.uNight.value = this.night;
    U.uSunDir.value.copy(this.keyDir);
    U.uSunCol.value.copy(this.sun.color).multiplyScalar(this.sun.intensity);
    U.uCloud.value.w = (0.3 + 0.34 * day) * (1 - dusk * 0.4);
    U.uAurora.value = this.aurora * 0.55;
    // grade
    const f = this.post.final.uniforms;
    f.uBloom.value = g.bloom * (0.5 + this.night * 0.62);
    this.post.threshold.value = 1.25 - this.night * 0.5;
    f.uShadowTint.value.copy(g.shadow).lerp(this.b.setRGB(0.84, 0.95, 1.18), this.night * 0.8);
    f.uLightTint.value.copy(g.light).lerp(this.b.setRGB(1.0, 0.98, 1.02), this.night * 0.8);
    f.uSat.value = g.sat * (1 - this.night * 0.06);
    f.uExposure.value = 0.98 + this.night * 0.42 + dusk * 0.1 * day;
    f.uContrast.value = 1.1 - this.night * 0.05;
    f.uVig.value = 0.3 + this.night * 0.12;
    f.uTilt.value = 0.85 * (1 - ss(this.view, 14, 34));
    this.glowLevel = (1.0 + this.night * 0.75) * (0.85 + (g.nightGlow - 1) * 0.5);
  }

  aurora = 0;
  event = new THREE.Vector4(1, 1, 1, 0);
  render(time: number, flash = 0) {
    U.uTime.value = time % 3600;
    U.uCloud.value.x = (time * 0.0028) % 1; U.uCloud.value.y = (time * 0.0019) % 1;
    const f = this.post.final.uniforms;
    f.uSeed.value = time % 10;
    f.uAuroraS.value = this.aurora;
    f.uEvent.value.copy(this.event);
    f.uFlash.value = flash;
    this.post.render(this.scene, this.camera);
  }

  /** world point under a screen pixel, on plane y = h */
  screenToGround(px: number, py: number, h = 1.1): THREE.Vector3 | null {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -h);
    const out = new THREE.Vector3();
    return this.raycaster(px, py).ray.intersectPlane(plane, out) ? out : null;
  }
  raycaster(px: number, py: number) {
    const ndc = new THREE.Vector2((px / window.innerWidth) * 2 - 1, -(py / window.innerHeight) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    return ray;
  }
  worldToScreen(v: THREE.Vector3): { x: number; y: number } {
    const p = v.clone().project(this.camera);
    return { x: (p.x * 0.5 + 0.5) * window.innerWidth, y: (-p.y * 0.5 + 0.5) * window.innerHeight };
  }
}
