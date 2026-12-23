import { LEVEL_H, World, idx } from '../sim/world';

/** Heights of the playable land. The look of the land is in ground.ts, water.ts and flora.ts. */
export const WATER_Y = -0.12;
export const SEABED_Y = -0.95;

export function tileHeight(w: World, x: number, y: number): number {
  const l = w.level[idx(w, x, y)];
  return l === 0 ? SEABED_Y : l * LEVEL_H;
}

/** base height for a footprint: the highest terrace under it (lower tiles get a platform) */
export function baseHeight(w: World, x: number, y: number, size: number): number {
  let m = -9;
  for (let yy = y; yy < y + size; yy++) for (let xx = x; xx < x + size; xx++) m = Math.max(m, tileHeight(w, xx, yy));
  return m;
}
/** lowest ground a footprint touches, one ring of neighbours included (how deep its retaining wall must reach) */
export function minHeight(w: World, x: number, y: number, size: number, ring = 0): number {
  let m = 99;
  for (let yy = y - ring; yy < y + size + ring; yy++) for (let xx = x - ring; xx < x + size + ring; xx++) {
    if (xx < 0 || yy < 0 || xx >= w.size || yy >= w.size) continue;
    m = Math.min(m, tileHeight(w, xx, yy));
  }
  return m;
}
