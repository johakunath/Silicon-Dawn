import * as THREE from 'three';
import { noiseTextures } from './noise';

/**
 * Shared look of the world. Every lit material is made by `worldMaterial`, so sun, moon, drifting cloud
 * shadows, sky reflections, neon light pools (lightpool.ts), mist and the frontier haze are the same on
 * terrain, props, buildings and links. All values live in one uniform block `U`, set once per frame.
 */
const n = noiseTextures();
export const U = {
  uTime: { value: 0 },
  uNoise: { value: n.detail as THREE.Texture },
  uNoiseN: { value: n.normals as THREE.Texture },
  /** 0 day .. 1 night */
  uNight: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
  uSunCol: { value: new THREE.Color(1, 1, 1) },
  uSkyZen: { value: new THREE.Color(0.3, 0.5, 0.9) },
  uSkyHor: { value: new THREE.Color(0.7, 0.85, 1.0) },
  uSkyGnd: { value: new THREE.Color(0.3, 0.27, 0.22) },
  /** cloud shadows: offset xy, coverage threshold, strength */
  uCloud: { value: new THREE.Vector4(0, 0, 0.55, 0.4) },
  uWind: { value: new THREE.Vector3(0.8, 0.6, 1) },
  /** neon light pools: top-down irradiance of the map, and its strength */
  uGlow: { value: null as THREE.Texture | null },
  uGlowK: { value: 0 },
  uSize: { value: 128 },
  /** mist colour, and amount / height falloff / unused */
  uMistCol: { value: new THREE.Color('#bfe3ff') },
  uMist: { value: new THREE.Vector3(0.0, 1.4, 0) },
  /** buildable region: centre x, z, radius, on */
  uFrontier: { value: new THREE.Vector4(64, 64, 64, 0) },
  /** network and flow overlays: 0..1, everything except links turns dark and grey */
  uFocus: { value: 0 },
  /** which links stay bright: 1 data, 2 goods and fluids */
  uFocusKind: { value: 0 },
  /** aurora light on the land */
  uAurora: { value: 0 },
  /** occupancy of the ground by buildings (R) and paved ground (G), soft edges, one texel per half tile */
  uOcc: { value: null as THREE.Texture | null },
};
U.uGlow.value = (() => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t; })();
U.uOcc.value = U.uGlow.value;

export const FX_PARS = /* glsl */ `
uniform float uTime, uNight, uGlowK, uSize, uAurora, uFocus, uFocusKind;
uniform sampler2D uNoise, uNoiseN, uGlow, uOcc;
uniform vec3 uSunDir, uSunCol, uSkyZen, uSkyHor, uSkyGnd, uMistCol, uMist, uWind;
uniform vec4 uCloud, uFrontier;
float sdCloud(vec2 p) {
  #ifdef SD_LOW
  float c = texture2D(uNoise, p * 0.0105 + uCloud.xy).r;
  #else
  float c = texture2D(uNoise, p * 0.0105 + uCloud.xy).r * 0.68 + texture2D(uNoise, p * 0.031 + uCloud.xy * 1.9).r * 0.32;
  #endif
  return 1.0 - uCloud.w * smoothstep(uCloud.z - 0.07, uCloud.z + 0.13, c);
}
/* radiance of the sky in a world direction; rough blurs the horizon */
vec3 sdSky(vec3 d, float rough) {
  vec3 sky = mix(uSkyHor, uSkyZen, smoothstep(0.0, 0.85, d.y));
  #ifndef SD_LOW
  float cl = texture2D(uNoise, d.xz / (abs(d.y) + 0.35) * 0.3 + uCloud.xy * 2.0).r;
  sky += uSkyHor * (1.0 - rough) * smoothstep(0.5, 0.78, cl) * 0.7;
  #endif
  float k = 0.12 + rough * 0.7;
  return mix(uSkyGnd, sky, smoothstep(-k, k, d.y));
}
vec3 sdGlowAt(vec2 p) { return texture2D(uGlow, p / uSize).rgb * uGlowK; }
/* coloured light curtains of the aurora, projected on the land */
vec3 sdAuroraLight(vec2 p) {
  float a = texture2D(uNoise, vec2(dot(p, vec2(0.021, 0.013)), dot(p, vec2(-0.0021, 0.0037)) + uTime * 0.012)).r;
  float b = texture2D(uNoise, vec2(dot(p, vec2(0.017, -0.012)) + 0.4, dot(p, vec2(0.0026, 0.0031)) - uTime * 0.009)).r;
  return (vec3(0.12, 1.0, 0.55) * smoothstep(0.45, 0.8, a) + vec3(0.6, 0.25, 1.0) * smoothstep(0.5, 0.85, b)) * uAurora;
}
vec3 sdQuiet(vec3 c) { return mix(c, mix(vec3(dot(c, vec3(0.3, 0.59, 0.11))), c, 0.35) * vec3(0.36, 0.42, 0.56), uFocus); }
vec3 sdQuiet(vec3 c, float kind) { return kind > 2.5 || abs(kind - uFocusKind) < 0.5 ? c : sdQuiet(c); }
/* last step of every world material: unexplored haze beyond the frontier, low mist, haze at the edge of the world */
vec3 sdAir(vec3 col, vec3 p) {
  float nz = texture2D(uNoise, p.xz * 0.013 + vec2(uTime * 0.0021, uTime * 0.0013)).r;
  if (uFrontier.w > 0.0) {
    float d = distance(p.xz, uFrontier.xy) - uFrontier.z;
    float out_ = smoothstep(-0.2, 5.0, d) * uFrontier.w;
    float l = dot(col, vec3(0.3, 0.59, 0.11));
    col = mix(col, mix(vec3(l), col, 0.6) * mix(vec3(0.62, 0.68, 0.8), vec3(0.6, 0.66, 0.85), uNight), out_);
    col = mix(col, uMistCol * 0.8, out_ * (0.1 + 0.42 * smoothstep(0.36, 0.72, nz)) * smoothstep(0.0, 14.0, d + 5.0));
  }
  float low = exp(-max(p.y - 0.2, 0.0) * uMist.y) * uMist.x * smoothstep(0.34, 0.74, nz);
  vec2 q = abs(p.xz / uSize - 0.5) * 2.0;
  float edge = smoothstep(0.86, 1.55, length(max(q, 0.0)) * 0.82);
  return mix(col, uMistCol, clamp(low + edge * edge, 0.0, 1.0));
}
`;

export interface WorldMatOpts {
  /** program cache key, unique per shader variant */
  key: string;
  params?: THREE.MeshStandardMaterialParameters;
  uniforms?: Record<string, THREE.IUniform>;
  vPars?: string;
  /** after begin_vertex: may change `transformed` (object space) */
  vPos?: string;
  /** after the world position is known: may change `sdW` (vec4, world space) */
  vWorld?: string;
  fPars?: string;
  /** after color_fragment: changes diffuseColor */
  fColor?: string;
  /** after metalnessmap_fragment: roughnessFactor, metalnessFactor */
  fRough?: string;
  /** after normal_fragment_maps: `normal` (view space) */
  fNormal?: string;
  /** totalEmissiveRadiance */
  fEmissive?: string;
  /** on the final colour, before mist: gl_FragColor */
  fFinal?: string;
  /** share of sky reflection (0 switches it off) */
  env?: number;
  /** stays bright when an overlay quiets the scene: 1 in the network view, 2 in the flow view, 3 in both */
  loud?: 1 | 2 | 3;
}

const materials = new Set<THREE.MeshStandardMaterial>();
let low = false;
/** Performance profile: fewer noise fetches per pixel */
export function setLowDetail(v: boolean) {
  if (v === low) return;
  low = v;
  for (const m of materials) { applyDefine(m); m.needsUpdate = true; }
}
export function isLowDetail() { return low; }
function applyDefine(m: THREE.Material) {
  const d = (m.defines ??= {}) as Record<string, string>;
  if (low) d.SD_LOW = ''; else delete d.SD_LOW;
}

export function worldMaterial(o: WorldMatOpts): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, fog: false, ...o.params });
  const env = o.env ?? 1;
  applyDefine(m);
  materials.add(m);
  m.addEventListener('dispose', () => materials.delete(m));
  m.customProgramCacheKey = () => 'sd-' + o.key;
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, o.uniforms);
    sh.vertexShader = `varying vec3 vWPos;\n${o.vPars ?? ''}\n` + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${o.vPos ?? ''}`)
      .replace('#include <project_vertex>', `
        vec4 sdW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          sdW = instanceMatrix * sdW;
        #endif
        sdW = modelMatrix * sdW;
        ${o.vWorld ?? ''}
        vWPos = sdW.xyz;
        vec4 mvPosition = viewMatrix * sdW;
        gl_Position = projectionMatrix * mvPosition;`);
    let f = sh.fragmentShader;
    f = f.replace('#include <color_fragment>', `#include <color_fragment>\n${o.fColor ?? ''}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${o.fRough ?? ''}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${o.fNormal ?? ''}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${o.fEmissive ?? ''}`)
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= sdCloud(vWPos.xz);'))
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        {
          vec3 sdN = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
          vec3 sdR = normalize((vec4(reflect(-geometryViewDir, normal), 0.0) * viewMatrix).xyz);
          float side = 1.0 - 0.35 * abs(sdN.y);
          if (uGlowK > 0.001) {
            /* walls look at the pool in front of them, floors at the one they stand in; pools fade with height */
            vec3 gl = sdGlowAt(vWPos.xz + sdN.xz * 0.55) * exp(-max(vWPos.y - 1.0, 0.0) * 0.28) * side;
            irradiance += gl;
            radiance += sdGlowAt(vWPos.xz + sdR.xz * 1.4) * 0.45 * (1.0 - material.roughness * 0.7);
          }
          if (uAurora > 0.001) irradiance += sdAuroraLight(vWPos.xz) * (0.55 + 0.45 * sdN.y);
          radiance += sdSky(sdR, material.roughness) * ${env.toFixed(3)};
        }`)
      .replace('#include <opaque_fragment>', `#include <opaque_fragment>\n${o.fFinal ?? ''}\n gl_FragColor.rgb = sdAir(sdQuiet(clamp(gl_FragColor.rgb, 0.0, 60.0)${o.loud ? `, ${o.loud}.0` : ''}), vWPos);`);
    // mist is the last step in the shader, after the lights: pull in the shared functions
    sh.fragmentShader = `varying vec3 vWPos;\n${FX_PARS}\n${o.fPars ?? ''}\n` + f;
  };
  return m;
}
