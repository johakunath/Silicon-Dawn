import * as THREE from 'three';
import { BUILDINGS } from '../sim/data/buildings';
import { ITEMS } from '../sim/data/items';
import type { ItemId } from '../sim/types';
import { getModel } from '../render/models';
import { U } from '../render/fx';
import { bodyMaterial, BUILD_U, glowMaterial } from '../render/buildmat';

const thumbs: Record<string, string> = {};

/** Render every building model once into a PNG thumbnail (one small offscreen renderer), with the game's own materials in studio light. */
export function renderThumbnails() {
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setClearColor(0x000000, 0);
  r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.15;
  r.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x4a4450, 1.9));
  const sun = new THREE.DirectionalLight(0xfff0dd, 3.4);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); sun.shadow.normalBias = 0.03;
  const sc = sun.shadow.camera; sc.left = sc.bottom = -4; sc.right = sc.top = 5; sc.near = 1; sc.far = 40;
  const rim = new THREE.DirectionalLight(0x7fb8ff, 1.1);
  scene.add(sun, sun.target, rim, rim.target);
  // the shared world look, set to a clear morning for the photo and put back afterwards
  const keep = { f: U.uFrontier.value.w, m: U.uMist.value.x, n: U.uNight.value, g: U.uGlowK.value, c: U.uCloud.value.w, a: U.uAurora.value, l: BUILD_U.uGlowLevel.value };
  U.uFrontier.value.w = 0; U.uMist.value.x = 0; U.uNight.value = 0; U.uGlowK.value = 0; U.uCloud.value.w = 0; U.uAurora.value = 0; BUILD_U.uGlowLevel.value = 1.25;
  const o = U.uSize.value / 2, body = bodyMaterial(), glow = glowMaterial();
  sun.position.set(o + 9, 16, o + 3); sun.target.position.set(o, 0, o); rim.position.set(o - 8, 6, o + 2); rim.target.position.set(o, 0, o);
  for (const d of BUILDINGS) {
    const m = getModel(d.id);
    const g = new THREE.Group();
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, p?: THREE.Vector3) => { const q = new THREE.Mesh(geo, mat); if (p) q.position.copy(p); q.castShadow = q.receiveShadow = mat === body; g.add(q); };
    add(m.body, body);
    if (m.glow) add(m.glow, glow);
    if (m.spin) add(m.spin.geo, body, m.spin.pivot);
    g.position.set(o, 0, o);
    scene.add(g);
    // fit the outline of the model, seen from the corner
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    cam.position.set(o + 10, 8.2, o + 10);
    cam.lookAt(o, 0, o); cam.updateMatrixWorld();
    const box = new THREE.Box3(), v = new THREE.Vector3();
    g.updateMatrixWorld(true);
    g.traverse((c) => { const P = (c as THREE.Mesh).geometry?.getAttribute('position'); if (P) for (let i = 0; i < P.count; i += 2) box.expandByPoint(v.fromBufferAttribute(P, i).applyMatrix4(c.matrixWorld).applyMatrix4(cam.matrixWorldInverse)); });
    const cx = (box.min.x + box.max.x) / 2, cy = (box.min.y + box.max.y) / 2, e = Math.max(box.max.x - box.min.x, box.max.y - box.min.y) * 0.53;
    cam.left = cx - e; cam.right = cx + e; cam.bottom = cy - e; cam.top = cy + e;
    cam.updateProjectionMatrix();
    r.render(scene, cam);
    thumbs[d.id] = canvas.toDataURL('image/png');
    scene.remove(g);
  }
  U.uFrontier.value.w = keep.f; U.uMist.value.x = keep.m; U.uNight.value = keep.n; U.uGlowK.value = keep.g; U.uCloud.value.w = keep.c; U.uAurora.value = keep.a; BUILD_U.uGlowLevel.value = keep.l;
  body.dispose(); glow.dispose();
  r.dispose(); r.forceContextLoss();
}

export function thumb(type: string): string {
  return thumbs[type] ?? '';
}

/** Small SVG resource icon in the item's shape & colour (shared visual language with packets). */
export function itemIcon(id: ItemId | 'rp' | 'power', size = 18): string {
  const s = size;
  if (id === 'rp') return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M7 2h6v2h-1v5l5 8H3l5-8V4H7z" fill="#b98cff"/></svg>`;
  if (id === 'power') return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M11 1 3 12h6l-1 7 8-11h-6z" fill="#ffe066"/></svg>`;
  const it = ITEMS[id];
  const c = it.color;
  switch (it.shape) {
    case 'diamond': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M10 1 17 10 10 19 3 10z" fill="${c}"/></svg>`;
    case 'cube': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M10 2 17 6v8l-7 4-7-4V6z" fill="${c}"/><path d="M10 10v8M3 6l7 4 7-4" stroke="#0006" fill="none"/></svg>`;
    case 'square': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><rect x="3" y="3" width="14" height="14" fill="${c}"/><rect x="7" y="7" width="6" height="6" fill="#0005"/></svg>`;
    case 'octa': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M10 1 18 10 10 19 2 10z" fill="${c}"/><path d="M2 10h16" stroke="#0006"/></svg>`;
    case 'tetra': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><path d="M10 2 18 17H2z" fill="${c}"/></svg>`;
    case 'sphere': return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" fill="${c}"/></svg>`;
    default: return `<svg class="ic" width="${s}" height="${s}" viewBox="0 0 20 20"><rect x="1" y="8" width="18" height="4" fill="${c}"/></svg>`;
  }
}
