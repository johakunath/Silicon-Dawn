import * as THREE from 'three';
import { World } from '../sim/world';
import { worldMaterial } from './fx';
import { landField, levelThreshold } from './ground';
import { WATER_Y } from './terrain';

const Q = 4; // shore distance samples per tile

/** distance from the waterline in tiles (0 at the shore, up to 8), quarter-tile resolution */
function shoreTexture(w: World): THREE.DataTexture {
  const S = w.size, N = S * Q, f = landField(w), d = new Float32Array(N * N);
  const near = new Uint8Array(S * S); // 0 water, 1 land, 2 needs the exact outline
  for (let z = 0; z < S; z++) for (let x = 0; x < S; x++) {
    let land = 0, n = 0;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, zz = z + dz; if (xx < 0 || zz < 0 || xx >= S || zz >= S) { n++; continue; } n++; if (w.level[zz * S + xx] > 0) land++; }
    near[z * S + x] = land === 0 ? 0 : land === n ? 1 : 2;
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const t = near[((j / Q) | 0) * S + ((i / Q) | 0)];
    // the beach reaches about a third of a tile beyond the outline before it goes under
    d[j * N + i] = t === 1 ? 0 : t === 0 ? 99 : f.f(1, (i + 0.5) / Q, (j + 0.5) / Q) > levelThreshold(1) - 0.3 ? 0 : 99;
  }
  const a = 1 / Q, b = Math.SQRT2 / Q;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let v = d[j * N + i];
    if (i > 0) v = Math.min(v, d[j * N + i - 1] + a);
    if (j > 0) { v = Math.min(v, d[(j - 1) * N + i] + a); if (i > 0) v = Math.min(v, d[(j - 1) * N + i - 1] + b); if (i < N - 1) v = Math.min(v, d[(j - 1) * N + i + 1] + b); }
    d[j * N + i] = v;
  }
  for (let j = N - 1; j >= 0; j--) for (let i = N - 1; i >= 0; i--) {
    let v = d[j * N + i];
    if (i < N - 1) v = Math.min(v, d[j * N + i + 1] + a);
    if (j < N - 1) { v = Math.min(v, d[(j + 1) * N + i] + a); if (i < N - 1) v = Math.min(v, d[(j + 1) * N + i + 1] + b); if (i > 0) v = Math.min(v, d[(j + 1) * N + i - 1] + b); }
    d[j * N + i] = v;
  }
  const px = new Uint8Array(N * N);
  for (let i = 0; i < N * N; i++) px[i] = Math.round(Math.min(1, Math.sqrt(d[i] / 8)) * 255); // finer steps near the shore
  const t = new THREE.DataTexture(px, N, N, THREE.RedFormat);
  t.magFilter = t.minFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  return t;
}

/** Lakes and the sea around the island: depth colour, moving waves, sky and neon reflections, foam and caustics. */
export function buildWater(w: World): { mesh: THREE.Mesh; dispose(): void } {
  const S = w.size, shore = shoreTexture(w);
  const mat = worldMaterial({
    key: 'water', env: 0, uniforms: { uShore: { value: shore } }, params: { transparent: true, depthWrite: false, roughness: 0.16 },
    fPars: 'uniform sampler2D uShore;',
    fColor: /* glsl */ `
      vec2 wp = vWPos.xz; float wt = uTime;
      float sd = texture2D(uShore, wp / uSize).r; sd = sd * sd * 8.0;
      vec2 oq = max(max(-wp, wp - uSize), 0.0); sd += length(oq) * 1.2; /* beyond the map it is open sea */
      vec2 n1 = texture2D(uNoiseN, wp * 0.055 + vec2(wt * 0.011, wt * 0.007)).rg * 2.0 - 1.0;
      vec2 n2 = texture2D(uNoiseN, wp * 0.13 + vec2(-wt * 0.017, wt * 0.012)).rg * 2.0 - 1.0;
      vec2 wn = n1 * 0.6 + n2 * 0.55;
      #ifndef SD_LOW
      wn += (texture2D(uNoiseN, wp * 0.37 + vec2(wt * 0.03, -wt * 0.025)).rg * 2.0 - 1.0) * 0.4;
      #endif
      float calm = 0.45 + 0.55 * smoothstep(0.2, 3.0, sd);
      vec3 wN = normalize(vec3(wn.x * 0.42 * calm, 1.0, wn.y * 0.42 * calm));
      vec3 deep = ${'vec3(0.006, 0.055, 0.15)'}, mid = ${'vec3(0.012, 0.2, 0.3)'}, shal = ${'vec3(0.09, 0.5, 0.46)'};
      float depth = 1.0 - exp(-sd * 0.62);
      vec3 wc = mix(shal, mid, smoothstep(0.0, 0.55, depth)); wc = mix(wc, deep, smoothstep(0.45, 1.0, depth));
      wc *= 0.86 + 0.28 * texture2D(uNoise, wp * 0.02 + wt * 0.002).r;
      /* light net on shallow ground */
      vec2 cp = wp * 0.16 + wn * 0.05;
      float ca = min(texture2D(uNoise, cp + wt * 0.013).b, texture2D(uNoise, cp * 1.13 - wt * 0.011 + 0.37).b);
      wc += vec3(0.5, 0.62, 0.5) * smoothstep(0.52, 0.2, ca) * smoothstep(1.7, 0.1, sd) * 0.24;
      /* foam: a lace at the waterline and slow bands rolling in */
      float lace = texture2D(uNoise, wp * 0.33 + wn * 0.05 + wt * 0.006).b, fn = texture2D(uNoise, wp * 0.09 + wt * 0.004).r;
      float edgeF = smoothstep(0.2 + 0.2 * fn, 0.02, sd);
      float ph = fract(sd * 0.95 + wt * 0.085 + fn * 0.9);
      float bandF = smoothstep(0.80, 0.93, ph) * smoothstep(1.0, 0.95, ph) * smoothstep(1.55, 0.25, sd) * smoothstep(0.35, 0.65, lace + 0.12);
      float foam = clamp(edgeF * (0.55 + 0.6 * smoothstep(0.35, 0.7, lace)) + bandF * 0.75, 0.0, 1.0);
      diffuseColor.rgb = mix(wc, vec3(0.93, 0.97, 1.0), foam);
      diffuseColor.a = clamp(mix(0.42, 0.97, smoothstep(0.0, 0.62, depth)) * smoothstep(-0.01, 0.05, sd) + foam, 0.0, 1.0);`,
    fRough: 'roughnessFactor = mix(0.16, 0.8, foam);',
    fNormal: 'normal = normalize((viewMatrix * vec4(wN, 0.0)).xyz);',
    fEmissive: /* glsl */ `
      vec3 wV = normalize(vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
      vec3 wR = reflect(-wV, wN);
      float fr = 0.05 + 0.75 * pow(1.0 - clamp(dot(wN, wV), 0.0, 1.0), 2.6);
      vec3 refl = sdSky(vec3(wR.x, abs(wR.y), wR.z), 0.1) * fr;
      if (uGlowK > 0.001) refl += (sdGlowAt(wp - wV.xz * 1.3 + wn * 0.9) + sdGlowAt(wp - wV.xz * 2.9 + wn * 1.7) * 0.7) * 0.32;
      totalEmissiveRadiance += refl * (1.0 - foam);`,
    fFinal: 'gl_FragColor.a = max(gl_FragColor.a, smoothstep(0.86, 1.3, length(abs(vWPos.xz / uSize - 0.5) * 2.0) * 0.82));',
  });
  const geo = new THREE.PlaneGeometry(S * 5, S * 5).rotateX(-Math.PI / 2);
  geo.translate(S / 2, WATER_Y, S / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 2; mesh.receiveShadow = true;
  return { mesh, dispose() { geo.dispose(); mat.dispose(); shore.dispose(); } };
}
