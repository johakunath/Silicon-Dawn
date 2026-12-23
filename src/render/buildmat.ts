import * as THREE from 'three';
import { worldMaterial } from './fx';

/**
 * Materials of all buildings. One body material and one light material: what a surface is (paint, concrete,
 * cladding, solar cells, molten metal, windows ...) comes from the `aMat` attribute, see `Finish` in geom.ts.
 */
export const BUILD_U = {
  /** biome weights of the current world, for snow on roofs */
  uBiome: { value: null as THREE.Texture | null },
  uGlowLevel: { value: 1 },
};
BUILD_U.uBiome.value = (() => { const t = new THREE.DataTexture(new Uint8Array(4), 1, 1); t.needsUpdate = true; return t; })();

const HASH = 'float sdH(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }';
const VARY = 'varying vec4 vMat; varying vec3 vObj; varying vec3 vON; varying vec4 vInst;';

/** instance data `aInst`: wear 0..1, heat, unused, random */
export function bodyMaterial(): THREE.MeshStandardMaterial {
  return worldMaterial({
    key: 'body', env: 1, uniforms: BUILD_U, params: { vertexColors: true },
    vPars: `attribute vec4 aMat; ${VARY}
      #ifdef USE_INSTANCING
      attribute vec4 aInst; uniform sampler2D uBiome; uniform float uSize;
      #endif`,
    vPos: `vMat = aMat; vObj = position; vON = normal; vInst = vec4(0.12, 0.0, 0.0, 0.37);
      #ifdef USE_INSTANCING
      vInst = aInst; vInst.z = textureLod(uBiome, instanceMatrix[3].xz / uSize, 0.0).b;
      #endif`,
    fPars: `${VARY} ${HASH}`,
    fColor: /* glsl */ `
      float pid = floor(vMat.z + 0.1), edge = step(0.25, vMat.z - pid), sd = vInst.w, wear = vInst.x;
      vec3 oa = abs(vON);
      vec2 pu = oa.y > 0.7 ? vObj.xz : (oa.x > oa.z ? vObj.zy : vObj.xy);
      float px = fwidth(pu.x) + fwidth(pu.y) + 1e-5;
      vec4 n0 = texture2D(uNoise, pu * 0.23 + sd * 7.0);
      float fine = texture2D(uNoise, pu * 0.8 + sd * 3.0).g;
      float rough_ = vMat.x, metal_ = vMat.y, rib = 0.0;
      vec3 bc = diffuseColor.rgb;
      if (pid < 0.5) bc *= 0.93 + 0.14 * n0.r;
      else if (pid < 1.5) { /* concrete */
        bc *= 0.74 + 0.36 * n0.r + 0.16 * fine;
        vec2 f = abs(fract(pu / 0.5 + 0.25) - 0.5) * 0.5; bc *= 1.0 - 0.3 * (1.0 - smoothstep(0.004, 0.006 + px, min(f.x, f.y))) * clamp(0.02 / px, 0.0, 1.0);
      } else if (pid < 2.5) { bc *= 0.86 + 0.28 * n0.g; rough_ += (fine - 0.5) * 0.25; }
      else if (pid < 3.5) { /* solar cells */
        vec2 c = pu / 0.125, id = floor(c), f = abs(fract(c) - 0.5);
        bc *= 0.75 + 0.5 * sdH(id + floor(sd * 90.0));
        float ln = smoothstep(0.5 - 0.035 - px * 4.0, 0.5 - 0.02, max(f.x, f.y));
        bc = mix(bc, vec3(0.45, 0.52, 0.6), ln * clamp(0.012 / px, 0.12, 0.75)); rough_ = mix(rough_, 0.5, ln);
      } else if (pid < 4.5) { /* cladding panels */
        vec2 c = pu / vec2(0.44, 0.32) + 0.5, id = floor(c); vec2 f = (0.5 - abs(fract(c) - 0.5)) * vec2(0.44, 0.32);
        float gk = clamp(0.03 / px, 0.0, 1.0);
        bc *= 0.94 + 0.12 * sdH(id + floor(sd * 90.0));
        bc *= 1.0 - 0.42 * gk * (1.0 - smoothstep(0.005, 0.006 + px, min(f.x, f.y)));
      } else if (pid < 5.5) { rib = clamp(0.03 / px, 0.0, 1.0); bc *= 1.0 - 0.22 * rib * smoothstep(0.2, 1.0, sin(pu.x * 62.8)); }
      else if (pid < 6.5) { bc *= 0.9 + 0.3 * n0.r; }
      else { /* ground pad: joints, painted safety line, oil and tyre marks */
        float hf = (pid - 10.0) * 0.5 - 0.03, q = hf - max(abs(vObj.x), abs(vObj.z));
        bc *= 0.76 + 0.34 * n0.r + 0.14 * fine;
        if (oa.y > 0.7) {
          vec2 f = abs(fract(vObj.xz / 0.5 + 0.5 * mod(pid, 2.0)) - 0.5) * 0.5;
          bc *= 1.0 - 0.32 * (1.0 - smoothstep(0.004, 0.006 + px, 0.25 - max(f.x, f.y))) * clamp(0.025 / px, 0.0, 1.0);
          float ln = smoothstep(0.045 - px, 0.045, q) * (1.0 - smoothstep(0.085, 0.085 + px, q));
          bc = mix(bc, vec3(0.86, 0.55, 0.07), ln * smoothstep(0.3, 0.5, fine * 0.5 + n0.r * 0.5) * 0.85);
          bc *= 1.0 - 0.4 * smoothstep(0.56, 0.75, texture2D(uNoise, vObj.xz * 0.31 + sd * 5.0).r);
        }
      }
      /* dirt: rises from the ground, runs down walls, grows with wear */
      float dirt = smoothstep(0.5, 0.05, vObj.y) * (0.12 + 0.4 * n0.r) * (1.0 - oa.y * 0.6);
      float run = smoothstep(0.52, 0.74, texture2D(uNoise, vec2(pu.x * 1.3 + sd, pu.y * 0.1)).g) * (1.0 - oa.y);
      dirt += run * (0.1 + 0.45 * wear) + smoothstep(0.62 - wear * 0.2, 0.8, n0.r) * wear * 0.8;
      if (pid < 2.5 || pid > 5.5 || (pid > 3.5 && pid < 5.5)) bc = mix(bc, bc * vec3(0.48, 0.4, 0.33) + vec3(0.02, 0.01, 0.0) * wear, clamp(dirt, 0.0, 0.85));
      if (edge > 0.5) {
        float ew = smoothstep(0.5 - wear * 0.2, 0.62, fine * 0.6 + n0.g * 0.4);
        if (pid < 0.5 || (pid > 3.5 && pid < 5.5)) { bc = mix(bc * 1.12, vec3(0.5, 0.51, 0.53), ew * 0.75); metal_ = mix(metal_, 0.8, ew); rough_ = mix(rough_, 0.45, ew); }
        else bc *= 1.14;
      }
      /* snow stays on roofs in the tundra */
      float snowC = smoothstep(0.55, 0.85, vON.y) * smoothstep(0.35, 0.9, vInst.z) * smoothstep(0.46, 0.6, n0.r * 0.6 + fine * 0.4 + 0.06);
      if (pid > 2.5 && pid < 3.5) snowC *= 0.25;
      bc = mix(bc, vec3(0.86, 0.9, 0.95), snowC * 0.85); rough_ = mix(rough_, 0.75, snowC); metal_ *= 1.0 - snowC;
      float ao = vMat.w;
      bc *= mix(vec3(0.26, 0.28, 0.36), vec3(1.0), ao);
      diffuseColor.rgb = bc;`,
    fRough: 'roughnessFactor = clamp(rough_ + (1.0 - ao) * 0.3, 0.05, 1.0); metalnessFactor = metal_;',
    fNormal: /* glsl */ `
      vec3 ob = vec3(0.0);
      if (rib > 0.0) ob += (oa.x > oa.z && oa.y < 0.7 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)) * cos(pu.x * 62.8) * 0.45 * rib;
      #ifndef SD_LOW
      vec2 bn = texture2D(uNoiseN, pu * 0.35 + sd).rg * 2.0 - 1.0;
      float ba = pid > 0.5 && pid < 1.5 || pid > 6.5 ? 0.22 : 0.05;
      ob += (oa.y > 0.7 ? vec3(bn.x, 0.0, bn.y) : oa.x > oa.z ? vec3(0.0, bn.y, bn.x) : vec3(bn.x, bn.y, 0.0)) * ba;
      #endif
      normal = normalize(normal + (viewMatrix * vec4(ob, 0.0)).xyz);`,
  });
}

export function glowMaterial(): THREE.MeshStandardMaterial {
  return worldMaterial({
    key: 'glow', env: 0.5, uniforms: BUILD_U, params: { vertexColors: true, roughness: 0.25 },
    vPars: 'attribute vec4 aMat; varying vec4 vMat; varying vec3 vObj; varying vec3 vON; varying float vSd;',
    vPos: `vMat = aMat; vObj = position; vON = normal; vSd = 0.37;
      #ifdef USE_INSTANCING
      vSd = fract(instanceMatrix[3].x * 0.317 + instanceMatrix[3].z * 0.731);
      #endif`,
    fPars: `uniform float uGlowLevel; varying vec4 vMat; varying vec3 vObj; varying vec3 vON; varying float vSd; ${HASH}`,
    fColor: /* glsl */ `
      float pid = floor(vMat.z + 0.1); vec3 oa = abs(vON), gc = vColor.rgb; float gm = 1.0;
      vec2 pu = oa.y > 0.7 ? vObj.xz : (oa.x > oa.z ? vObj.zy : vObj.xy);
      float px = fwidth(pu.x) + fwidth(pu.y) + 1e-5;
      if (pid > 0.5 && pid < 1.5) { /* LED rows: small blinking dots over a dim strip */
        vec2 c = pu / vec2(0.042, 0.04), id = floor(c), f = fract(c) - 0.5;
        float h = sdH(id + vSd * 61.0), t = floor(uTime * (1.0 + 5.0 * h) + h * 40.0);
        float on = 0.25 + 1.6 * step(0.34, sdH(vec2(h * 91.0, t))), k = clamp(0.03 / px, 0.0, 1.0);
        float dt = smoothstep(0.42, 0.26, max(abs(f.x), abs(f.y)));
        gm = mix(0.72, 0.06 + dt * on * 1.25, k);
        gc = mix(gc, gc.gbr * 1.1, step(0.9, h) * k);
      } else if (pid > 1.5 && pid < 2.5) { /* windows: frames, some rooms dark */
        vec2 c = pu / vec2(0.15, 0.2) + 0.5, id = floor(c), f = abs(fract(c) - 0.5);
        float h = sdH(id + floor(vSd * 77.0)), k = clamp(0.06 / px, 0.0, 1.0);
        float fr = smoothstep(0.5, 0.5 - 0.1 - px * 5.0, max(f.x, f.y));
        gm = mix(0.6, fr * (0.25 + 1.0 * h), k);
        gc = mix(gc, gc * vec3(1.15, 0.92, 0.7), step(0.6, h) * k);
      } else if (pid > 2.5 && pid < 3.5) { /* molten metal: bright cracks between a cooling skin */
        vec2 mp = vObj.xz * 0.4 + vObj.y * 0.3 + vSd;
        float a = texture2D(uNoise, mp + vec2(uTime * 0.018, uTime * 0.011)).r, b = texture2D(uNoise, mp * 1.9 - vec2(uTime * 0.014, -uTime * 0.02)).r;
        float m = smoothstep(0.28, 0.66, a * 0.55 + b * 0.5);
        gm = 0.45 + 1.5 * m; gc *= mix(vec3(0.8, 0.45, 0.3), vec3(1.15, 1.25, 1.5), m);
      } else if (pid > 3.5 && pid < 4.5) { /* energy: pulses run along the part */
        float a = atan(vObj.z, vObj.x) / 6.2831853;
        float w = 0.5 + 0.5 * sin((a * 6.0 + vObj.y * 2.2 - uTime * 0.7 + vSd) * 6.2831853);
        gm = 0.6 + 1.0 * w * w * w;
      } else if (pid > 4.5) { /* screen */
        float ln = step(0.5, fract(pu.y / 0.045)), h = sdH(vec2(floor(pu.y / 0.045), floor(uTime * 0.7 + vSd * 9.0)));
        float bar = step(fract(pu.x * 1.7 + 0.37), h), k = clamp(0.03 / px, 0.0, 1.0);
        gm = mix(0.5, 0.18 + 1.1 * ln * bar, k);
      }
      vec3 em = gc * gm * uGlowLevel;
      diffuseColor.rgb = vColor.rgb * 0.16;`,
    fEmissive: 'totalEmissiveRadiance += em;',
  });
}

/** retaining walls under buildings that stand at a terrace edge (unit boxes, texture from world position) */
export function wallMaterial(): THREE.MeshStandardMaterial {
  return worldMaterial({
    key: 'wall', env: 0.2, params: { roughness: 0.92 },
    vPars: 'varying vec3 vWN; varying float vH; varying float vTop;', vWorld: 'vWN = normal; vH = instanceMatrix[1][1]; vTop = instanceMatrix[3].y + instanceMatrix[1][1] * 0.5;',
    fPars: 'varying vec3 vWN; varying float vH; varying float vTop;',
    fColor: /* glsl */ `
      vec2 pu = abs(vWN.x) > 0.5 ? vWPos.zy : vWPos.xy; float px = fwidth(pu.x) + fwidth(pu.y);
      float a = texture2D(uNoise, pu * 0.23).r, b = texture2D(uNoise, pu * 0.8).g, below = vTop - vWPos.y;
      vec3 c = vec3(0.36, 0.335, 0.3) * (0.7 + 0.4 * a + 0.2 * b);
      vec2 f = abs(fract(pu / vec2(0.5, 0.36)) - 0.5) * vec2(0.5, 0.36);
      c *= 1.0 - 0.35 * (1.0 - smoothstep(0.006, 0.008 + px, min(0.25 - f.x, 0.18 - f.y))) * clamp(0.03 / px, 0.0, 1.0);
      c *= 1.0 - 0.45 * smoothstep(0.5, 0.75, texture2D(uNoise, vec2(pu.x * 1.1, pu.y * 0.12)).g);
      c = mix(c, vec3(0.16, 0.2, 0.1), smoothstep(0.5, 0.7, a) * smoothstep(0.2, 0.7, below) * 0.6); /* moss */
      c *= 1.0 - 0.45 * smoothstep(0.12, 0.0, below);
      diffuseColor.rgb = c;`,
  });
}
