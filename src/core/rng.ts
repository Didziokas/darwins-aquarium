/** Deterministic PRNG. mulberry32: 32-bit LCG-style state, well-mixed output in [0,1). */

export interface Rng {
  next(): number;                       // [0,1)
  float(min?: number, max?: number): number;
  int(min: number, max: number): number; // inclusive integers
  pick<T>(arr: readonly T[]): T;
  gauss(mean?: number, sd?: number): number;
  fork(tag: number): Rng;               // independent child stream, deterministic
  state(): number;                      // restorable scalar
  restore?(state: number): void;         // commit a speculative draw, preserving fork base
}

/** Stable 32-bit mix of any number of values; deterministic across runs/platforms. */
export function hash32(...values: number[]): number {
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < values.length; i++) {
    h = Math.imul(h ^ (values[i] | 0), 0x9e3779b1);
    h ^= h >>> 15;
  }
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export const RNG_INCREMENT = 0x6d2b79f5;

/** Counter-based draws let a speculative pass use an unboxed local cursor. */
export function uniformAt(s: number): number {
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Advance over a discarded sample, including the polar rejection loop. */
export function skipNormal(s: number): number {
  let r2: number;
  do {
    const u = uniformAt(s = (s + RNG_INCREMENT) | 0) * 2 - 1;
    const v = uniformAt(s = (s + RNG_INCREMENT) | 0) * 2 - 1;
    r2 = u * u + v * v;
  } while (r2 >= 1 || r2 === 0);
  return s;
}

export function makeRng(seed: number): Rng {
  const base = seed | 0;
  let s = base;
  const next = (): number => {
    s = (s + RNG_INCREMENT) | 0;
    return uniformAt(s);
  };
  const rng: Rng = {
    next,
    float(min = 0, max = 1) { return min + (max - min) * next(); },
    int(min, max) { return min + Math.floor(next() * (max - min + 1)); },
    pick(arr) { return arr[Math.floor(next() * arr.length)]; },
    gauss(mean = 0, sd = 1) {
      // Box-Muller without a cached spare: the scalar state fully determines the
      // stream, so save/load can never drop an in-flight second sample.
      let u = 0;
      let v = 0;
      let r2 = 0;
      do {
        u = next() * 2 - 1;
        v = next() * 2 - 1;
        r2 = u * u + v * v;
      } while (r2 >= 1 || r2 === 0);
      const f = Math.sqrt((-2 * Math.log(r2)) / r2);
      return mean + sd * u * f;
    },
    fork(tag) { return makeRng(hash32(base, tag | 0, 0x9e3779b9)); },
    state() { return s; },
    restore(state) { s = state | 0; },
  };
  return rng;
}
