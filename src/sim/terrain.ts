import { hash32 } from '../core/rng';

const TAU = Math.PI * 2;

export interface Terrain { seed: number }

export function makeTerrain(seed: number): Terrain {
  return { seed: seed | 0 };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Smooth, deterministic sea-floor height at x, in [584, 696] px: three seeded
 * sine waves with different wavelengths/phases plus small interpolated hash
 * noise. Continuous across x and stable across runs/platforms (pure integer
 * hashing + Math.sin), so persistence needs no terrain fields. Scaled to the
 * doubled tank: center 640 (81% of H), amplitudes/wavelengths/noise x2, same
 * relative dune band (81%..97% of the world height).
 */
export function groundY(t: Terrain, x: number): number {
  const s = t.seed;
  const p1 = (hash32(s, 11) / 4294967296) * TAU;
  const p2 = (hash32(s, 22) / 4294967296) * TAU;
  const p3 = (hash32(s, 33) / 4294967296) * TAU;
  let y = 640
    + 26 * Math.sin(x * (TAU / 440) + p1)
    + 14 * Math.sin(x * (TAU / 194) + p2)
    + 10 * Math.sin(x * (TAU / 94) + p3);
  const xi = Math.floor(x);
  const n0 = (hash32(s, 1000 + xi) / 4294967296) * 2 - 1;
  const n1 = (hash32(s, 1000 + xi + 1) / 4294967296) * 2 - 1;
  y += 6 * lerp(n0, n1, fade(x - xi));
  return Math.min(696, Math.max(584, y));
}
