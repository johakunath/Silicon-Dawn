import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { isMeadow } from '../src/render/ambient';
import { buildProps } from '../src/render/flora';
import { setLowDetail } from '../src/render/fx';
import { getModel, setModelDetail } from '../src/render/models';
import { BIOME, generateWorld } from '../src/sim/world';

describe('render helpers', () => {
  afterEach(() => { setModelDetail(false); setLowDetail(false); });

  it('fireflies and pollen find grass and forest tiles, never water', () => {
    const w = generateWorld(20261119);
    const tiles = Array.from({ length: w.size * w.size }, (_, i) => i).filter((i) => isMeadow(w, i));
    expect(tiles.length).toBeGreaterThan(w.size * w.size * 0.1);
    expect(tiles.every((i) => w.level[i] > 0 && w.biome[i] !== BIOME.WATER)).toBe(true);
  });

  it('switching model detail frees the old geometry and builds lighter models', () => {
    const m = getModel('battery'), freed: string[] = [];
    const parts = { body: m.body, glow: m.glow, fill: m.fill?.geo, spin: m.spin?.geo };
    const own = Object.entries(parts).filter(([, g]) => g);
    for (const [k, g] of own) g!.addEventListener('dispose', () => freed.push(k));
    setModelDetail(false); // no change: nothing happens
    expect(freed).toEqual([]);
    setModelDetail(true);
    expect(freed.sort()).toEqual(own.map(([k]) => k).sort());
    const light = getModel('battery');
    expect(light).not.toBe(m);
    expect(light.body.getAttribute('position').count).toBeLessThan(m.body.getAttribute('position').count);
  });

  it('trees and rocks stand in the same places in both profiles, with lighter shapes in Performance', () => {
    const w = generateWorld(7, 48);
    const measure = (low: boolean) => {
      setLowDetail(low);
      const p = buildProps(w, new THREE.Texture());
      expect(p.low).toBe(low);
      const at: string[] = [];
      let vertices = 0;
      p.group.traverse((o) => {
        const m = o as THREE.InstancedMesh;
        if (!m.isInstancedMesh || o.userData.cover) return;
        vertices += m.count * Math.min(m.geometry.getAttribute('position').count, m.geometry.drawRange.count);
        const e = m.instanceMatrix.array;
        for (let i = 0; i < m.count; i++) at.push([e[i * 16 + 12], e[i * 16 + 13], e[i * 16 + 14]].map((v) => v.toFixed(3)).join());
      });
      p.dispose();
      return { at: at.sort(), vertices };
    };
    const full = measure(false), light = measure(true);
    expect(full.at.length).toBeGreaterThan(50);
    expect(light.at).toEqual(full.at);
    expect(light.vertices).toBeLessThan(full.vertices * 0.6);
  });
});
