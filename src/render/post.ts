import * as THREE from 'three';
import { U } from './fx';

/**
 * Post-processing: scene (HDR, MSAA, depth) → ambient occlusion from depth → bloom pyramid → one final
 * pass (occlusion, bloom, tilt-shift, exposure, tone curve, split toning, aurora, vignette, grain).
 */
const VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const AO_FRAG = /* glsl */ `
uniform sampler2D tDepth; uniform vec2 uTexel; uniform vec4 uProj; /* half width, half height, near, far */
uniform float uRadius; uniform float uPx; /* pixels per world unit */
varying vec2 vUv;
vec3 posAt(vec2 uv) { float d = texture2D(tDepth, uv).r; return vec3((uv * 2.0 - 1.0) * uProj.xy, -(uProj.z + d * (uProj.w - uProj.z))); }
void main() {
  vec3 p = posAt(vUv);
  /* normal from the closest neighbours, so it stays right at silhouettes */
  vec3 l = posAt(vUv - vec2(uTexel.x, 0.0)), r = posAt(vUv + vec2(uTexel.x, 0.0)), b = posAt(vUv - vec2(0.0, uTexel.y)), t = posAt(vUv + vec2(0.0, uTexel.y));
  vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l;
  vec3 dy = abs(t.z - p.z) < abs(p.z - b.z) ? t - p : p - b;
  vec3 n = normalize(cross(dx, dy));
  /* 4x4 interleaved rotation, removed exactly by the 4x4 blur */
  vec2 c = mod(floor(gl_FragCoord.xy), 4.0);
  float ign = fract((c.x * 4.0 + c.y) * 0.6180339 + fract(c.x * 0.37 + c.y * 0.71));
  float sum = 0.0;
  float rot = ign * 6.2831853;
  for (int i = 0; i < SAMPLES; i++) {
    float f = (float(i) + 0.35 + 0.5 * ign) / float(SAMPLES);
    float rad = uRadius * f * f + 0.05;
    float a = rot + float(i) * 2.3999632;
    vec2 off = vec2(cos(a), sin(a)) * rad / uProj.xy * 0.5;
    vec3 v = posAt(vUv + off) - p;
    float vv = dot(v, v), vn = dot(v, n) - 0.012 - 0.02 * rad;
    float range = max(0.0, 1.0 - vv / (uRadius * uRadius * 2.2));
    sum += max(0.0, vn) / (sqrt(vv) + 0.02) * range;
  }
  float ao = 1.0 - sum / float(SAMPLES) * 2.1;
  gl_FragColor = vec4(clamp(ao, 0.0, 1.0), (-p.z - uProj.z) / (uProj.w - uProj.z), 0.0, 1.0);
}`;

const AO_BLUR = /* glsl */ `
uniform sampler2D tAO; uniform vec2 uTexel; varying vec2 vUv;
void main() {
  vec2 c = texture2D(tAO, vUv).rg; float s = 0.0, w = 0.0;
  for (int y = -2; y < 2; y++) for (int x = -2; x < 2; x++) {
    vec2 v = texture2D(tAO, vUv + (vec2(float(x), float(y)) + 0.5) * uTexel).rg;
    float k = max(0.02, 1.0 - abs(v.g - c.g) * 700.0);
    s += v.r * k; w += k;
  }
  gl_FragColor = vec4(s / w, c.g, 0.0, 1.0);
}`;

const DOWN = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uFirst; uniform float uThreshold; varying vec2 vUv;
vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  /* 13-tap filter (Jimenez 2014): stable, no shimmering on small lights */
  vec3 a = s(-2., 2.), b = s(0., 2.), c = s(2., 2.), d = s(-2., 0.), e = s(0., 0.), f = s(2., 0.), g = s(-2., -2.), h = s(0., -2.), i = s(2., -2.);
  vec3 j = s(-1., 1.), k = s(1., 1.), l = s(-1., -1.), m = s(1., -1.);
  vec3 o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  if (uFirst > 0.5) {
    o = min(o, vec3(24.0));
    float lum = max(o.r, max(o.g, o.b));
    float soft = clamp(lum - uThreshold + 0.35, 0.0, 0.7); soft = soft * soft / 1.4;
    o *= max(soft, lum - uThreshold) / max(lum, 1e-4);
  }
  gl_FragColor = vec4(o, 1.0);
}`;

const UP = /* glsl */ `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uK; varying vec2 vUv;
vec3 s(float x, float y) { return texture2D(tSrc, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 o = s(0., 0.) * 4.0 + (s(-1., 0.) + s(1., 0.) + s(0., -1.) + s(0., 1.)) * 2.0 + s(-1., -1.) + s(1., -1.) + s(-1., 1.) + s(1., 1.);
  gl_FragColor = vec4(o / 16.0 * uK, 1.0);
}`;

const FINAL = /* glsl */ `
uniform sampler2D tColor, tAO, tBloom, tSoft; uniform vec2 uTexel; uniform float uAoK, uBloom, uTilt, uExposure;
uniform vec3 uShadowTint, uLightTint; uniform float uSat, uContrast, uVig, uSeed, uFlash, uAuroraS, uT; uniform vec4 uEvent; uniform float uLift;
varying vec2 vUv;
float rnd(vec2 c) { return fract(sin(dot(c, vec2(12.9898, 78.233)) + uSeed) * 43758.5453); }
/* tone curve: linear and saturated up to the shoulder, then rolls off to white (after Khronos PBR Neutral) */
vec3 tone(vec3 c) {
  const float start = 0.68; const float desat = 0.12;
  float peak = max(c.r, max(c.g, c.b));
  if (peak < start) return c;
  float d = 1.0 - start;
  float np = 1.0 - d * d / (peak + d - start);
  c *= np / peak;
  return mix(vec3(np), c, 1.0 / (desat * (peak - np) + 1.0));
}
vec3 toSRGB(vec3 c) { return mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
void main() {
  vec4 src = texture2D(tColor, vUv);
  vec3 col = src.rgb;
  #ifdef TILT
  /* tilt-shift: the far and near edge of the table fall out of focus (miniature look) */
  float t = smoothstep(0.32, 0.62, abs(vUv.y - 0.5)) * uTilt;
  col = mix(col, texture2D(tSoft, vUv).rgb, t);
  #endif
  #ifdef AO
  float lum = max(col.r, max(col.g, col.b));
  float ao = texture2D(tAO, vUv).r;
  ao = mix(1.0, ao, uAoK * (1.0 - smoothstep(1.1, 2.4, lum)));
  col *= mix(vec3(ao), pow(vec3(ao), vec3(0.82, 0.9, 1.0)), 0.6) ;
  #endif
  col += texture2D(tBloom, vUv).rgb * uBloom;
  col = mix(col, col * uEvent.rgb, uEvent.a);
  col *= uExposure;
  /* split toning in scene light: cool shadows, warm lights */
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col *= mix(uShadowTint, uLightTint, smoothstep(0.02, 0.55, l));
  col = max(vec3(0.0), mix(vec3(l), col, uSat));
  /* contrast around mid grey */
  col = pow(col / 0.18 + 1e-5, vec3(uContrast)) * 0.18;
  if (uAuroraS > 0.001) {
    float x = vUv.x;
    float w = x * 5.0 + sin(x * 13.0 + uT * 0.31) * 0.35 + uT * 0.11;
    float f1 = pow(0.5 + 0.5 * sin(w * 2.1), 3.0), f2 = pow(0.5 + 0.5 * sin(w * 3.3 + 1.7 + uT * 0.07), 4.0);
    float rays = 0.72 + 0.28 * sin(x * 170.0 + sin(x * 31.0 + uT * 0.4) * 5.0);
    float edge = 0.80 + 0.05 * sin(x * 9.0 + uT * 0.21) + 0.03 * sin(x * 23.0 - uT * 0.3);
    float v = smoothstep(edge - 0.10, edge + 0.05, vUv.y) * (0.45 + 0.55 * smoothstep(1.05, edge, vUv.y));
    vec3 au = mix(vec3(0.08, 0.95, 0.5), vec3(0.45, 0.2, 1.0), smoothstep(edge, 1.02, vUv.y)) * f1 + vec3(0.2, 0.5, 1.0) * f2 * 0.6;
    col += au * v * rays * uAuroraS * 0.3;
  }
  vec2 d = (vUv - 0.5) * vec2(1.15, 1.0);
  col *= 1.0 - uVig * smoothstep(0.28, 0.82, length(d));
  col += vec3(1.0, 0.93, 0.8) * uFlash;
  col = tone(col + uLift);
  col = toSRGB(clamp(col, 0.0, 1.0));
  col += (rnd(vUv * vec2(1920., 1080.)) - 0.5) * 0.011;
  gl_FragColor = vec4(col, 1.0);
}`;

export interface PostSpec { msaa: number; ao: boolean; aoSamples: number; aoScale: number; bloomLevels: number; bloomScale: number; tilt: boolean }

class FullScreen {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private mesh: THREE.Mesh;
  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.mesh = new THREE.Mesh(g);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }
  draw(r: THREE.WebGLRenderer, m: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    this.mesh.material = m;
    r.setRenderTarget(target);
    r.render(this.scene, this.cam);
  }
}

const mat = (frag: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, string | number> = {}, blend = false) => new THREE.ShaderMaterial({
  vertexShader: VERT, fragmentShader: frag, uniforms, defines, depthTest: false, depthWrite: false, toneMapped: false,
  ...(blend ? { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation, transparent: true } : {}),
});

export class Post {
  /** scene target (its `samples` is the live MSAA level) */
  target: THREE.WebGLRenderTarget;
  /** off: skips every bloom pass, so benchmarks can measure what bloom costs */
  bloom = true;
  private aoRT: THREE.WebGLRenderTarget; private aoRT2: THREE.WebGLRenderTarget;
  private softRT: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private fs = new FullScreen();
  private spec: PostSpec = { msaa: 4, ao: true, aoSamples: 12, aoScale: 1, bloomLevels: 6, bloomScale: 1, tilt: true };
  private w = 1; private h = 1;
  private ao = mat(AO_FRAG, { tDepth: { value: null }, uTexel: { value: new THREE.Vector2() }, uProj: { value: new THREE.Vector4() }, uRadius: { value: 1.5 }, uPx: { value: 1 } }, { SAMPLES: 12 });
  private aoBlur = mat(AO_BLUR, { tAO: { value: null }, uTexel: { value: new THREE.Vector2() } });
  private down = mat(DOWN, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThreshold: { value: 0.9 } });
  private up = mat(UP, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uK: { value: 1 } }, {}, true);
  final = mat(FINAL, {
    tColor: { value: null }, tAO: { value: null }, tBloom: { value: null }, tSoft: { value: null }, uTexel: { value: new THREE.Vector2() },
    uAoK: { value: 0.9 }, uBloom: { value: 0.5 }, uTilt: { value: 0.7 }, uExposure: { value: 1 },
    uShadowTint: { value: new THREE.Color(1, 1, 1) }, uLightTint: { value: new THREE.Color(1, 1, 1) }, uSat: { value: 1 }, uContrast: { value: 1.08 }, uVig: { value: 0.3 },
    uSeed: { value: 0 }, uFlash: { value: 0 }, uAuroraS: { value: 0 }, uT: { value: 0 }, uEvent: { value: new THREE.Vector4(1, 1, 1, 0) }, uLift: { value: 0 },
  }, { AO: 1, TILT: 1 });

  constructor(private r: THREE.WebGLRenderer) {
    const o = { type: THREE.HalfFloatType, depthBuffer: false } as const;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType) });
    this.aoRT = new THREE.WebGLRenderTarget(1, 1, o); this.aoRT2 = new THREE.WebGLRenderTarget(1, 1, o);
    this.softRT = new THREE.WebGLRenderTarget(1, 1, o);
  }

  get threshold() { return this.down.uniforms.uThreshold as THREE.IUniform<number>; }

  configure(s: PostSpec) {
    this.spec = s;
    if (this.target.samples !== s.msaa) { this.target.samples = s.msaa; this.target.dispose(); }
    if (this.ao.defines.SAMPLES !== s.aoSamples) { this.ao.defines.SAMPLES = s.aoSamples; this.ao.needsUpdate = true; }
    const d = this.final.defines as Record<string, number>;
    if (!!d.AO !== s.ao || !!d.TILT !== s.tilt) {
      if (s.ao) d.AO = 1; else delete d.AO;
      if (s.tilt) d.TILT = 1; else delete d.TILT;
      this.final.needsUpdate = true;
    }
  }

  setSize(w: number, h: number) {
    this.w = w; this.h = h;
    this.target.setSize(w, h);
    const ks = this.spec.aoScale;
    const aw = Math.max(1, Math.round(w * ks)), ah = Math.max(1, Math.round(h * ks));
    this.aoRT.setSize(aw, ah); this.aoRT2.setSize(aw, ah);
    for (const m of this.mips) m.dispose();
    this.mips = [];
    let mw = Math.round(w * 0.5 * this.spec.bloomScale), mh = Math.round(h * 0.5 * this.spec.bloomScale);
    this.softRT.setSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    for (let i = 0; i < this.spec.bloomLevels && mw > 4 && mh > 4; i++) {
      this.mips.push(new THREE.WebGLRenderTarget(mw, mh, { type: THREE.HalfFloatType, depthBuffer: false }));
      mw = Math.round(mw / 2); mh = Math.round(mh / 2);
    }
  }

  render(scene: THREE.Scene, cam: THREE.OrthographicCamera) {
    const r = this.r, s = this.spec;
    r.setRenderTarget(this.target);
    r.render(scene, cam);
    const auto = r.autoClear;
    r.autoClear = false;
    const tex = this.target.texture;
    if (s.ao) {
      const u = this.ao.uniforms;
      u.tDepth.value = this.target.depthTexture;
      u.uTexel.value.set(1 / this.w, 1 / this.h);
      u.uProj.value.set((cam.right - cam.left) / 2, (cam.top - cam.bottom) / 2, cam.near, cam.far);
      // the world radius grows a little when zoomed out, so occlusion stays visible at any zoom
      u.uRadius.value = THREE.MathUtils.clamp((cam.top - cam.bottom) * 0.055, 0.7, 2.4);
      this.fs.draw(r, this.ao, this.aoRT);
      this.aoBlur.uniforms.tAO.value = this.aoRT.texture;
      this.aoBlur.uniforms.uTexel.value.set(1 / this.aoRT.width, 1 / this.aoRT.height);
      this.fs.draw(r, this.aoBlur, this.aoRT2);
    }
    const dn = this.down.uniforms, up = this.up.uniforms;
    if (s.tilt) {
      // soft copy of the picture for the tilt-shift edges
      dn.tSrc.value = tex; dn.uFirst.value = 0; dn.uTexel.value.set(1.6 / this.w, 1.6 / this.h);
      this.fs.draw(r, this.down, this.softRT);
    }
    const mips = this.bloom ? this.mips : [];
    let src = tex, sw = this.w, sh = this.h;
    mips.forEach((m, i) => {
      dn.tSrc.value = src; dn.uFirst.value = i === 0 ? 1 : 0; dn.uTexel.value.set(1 / sw, 1 / sh);
      this.fs.draw(r, this.down, m);
      src = m.texture; sw = m.width; sh = m.height;
    });
    for (let i = mips.length - 1; i > 0; i--) {
      const m = mips[i];
      up.tSrc.value = m.texture; up.uTexel.value.set(1 / m.width, 1 / m.height); up.uK.value = 0.86;
      this.fs.draw(r, this.up, mips[i - 1]);
    }
    const f = this.final.uniforms;
    f.tColor.value = tex; f.tAO.value = this.aoRT2.texture; f.tBloom.value = mips[0]?.texture ?? null; f.tSoft.value = this.softRT.texture;
    f.uTexel.value.set(1 / this.w, 1 / this.h);
    f.uT.value = U.uTime.value;
    this.fs.draw(r, this.final, null);
    r.autoClear = auto;
  }
}
