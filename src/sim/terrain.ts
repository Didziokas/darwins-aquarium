import { WORLD_W } from '../core/config';
import { hash32 } from '../core/rng';

const TAU = Math.PI * 2;

export interface Terrain {
  seed: number;
  /** Precomputed sine phases (same hash32 draws the per-call path used). */
  p1: number;
  p2: number;
  p3: number;
  /**
   * Noise LUT: entry i holds (hash32(seed, 1000+i) / 2^32) * 2 - 1 for
   * i in [0, WORLD_W+1], so in-range groundY calls need no hashing. Calls
   * outside the world span fall back to the direct hash (exact same value).
   */
  noise: Float64Array;
}

export function makeTerrain(seed: number): Terrain {
  const s = seed | 0;
  const noise = new Float64Array(WORLD_W + 2);
  for (let i = 0; i < noise.length; i++) {
    noise[i] = (hash32(s, 1000 + i) / 4294967296) * 2 - 1;
  }
  return {
    seed: s,
    p1: (hash32(s, 11) / 4294967296) * TAU,
    p2: (hash32(s, 22) / 4294967296) * TAU,
    p3: (hash32(s, 33) / 4294967296) * TAU,
    noise,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fade(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Smooth, deterministic sea-floor height at x, in [1168, 1392] px: three seeded
 * sine waves with different wavelengths/phases plus small hash noise smoothed
 * over an 8 px feature width (fade-interpolated between LUT entries, so no
 * 1 px spikes). Continuous across x and stable across runs/platforms (pure
 * integer hashing + Math.sin), so persistence needs no terrain fields. Scaled
 * to the doubled tank: center 1280 (89% of H), amplitudes/wavelengths x2 and
 * noise width x8, same relative dune band (81%..97% of the world height).
 */
export function groundY(t: Terrain, x: number): number {
  let y = 1280
    + 52 * Math.sin(x * (TAU / 880) + t.p1)
    + 28 * Math.sin(x * (TAU / 388) + t.p2)
    + 20 * Math.sin(x * (TAU / 188) + t.p3);
  // fine noise at a 8 px feature width: bilinear-style fade between LUT
  // entries keeps local features smooth (no 1 px hash spikes)
  const xu = x / 8;
  const xi = Math.floor(xu);
  const noise = t.noise;
  let n0: number;
  let n1: number;
  if (xi >= 0 && xi + 1 < noise.length) {
    n0 = noise[xi];
    n1 = noise[xi + 1];
  } else {
    // out-of-world span: same hash draws the LUT would have used
    const s = t.seed;
    n0 = (hash32(s, 1000 + xi) / 4294967296) * 2 - 1;
    n1 = (hash32(s, 1000 + xi + 1) / 4294967296) * 2 - 1;
  }
  y += 6 * lerp(n0, n1, fade(xu - xi));
  return Math.min(1392, Math.max(1168, y));
}
