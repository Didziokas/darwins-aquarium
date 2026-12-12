/**
 * Round-5/6/7/8/12 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-11 floors: MIN_PLANTS 18 / MIN_CORALS 6
 * at the 600-tick maintenance pass), photosynthesis and filter feeding, zero
 * fish (maxFish 0 keeps the per-tick fish floor out). 30,000 ticks on seed 777
 * with the round-12 4x-area world (2560x1440, same flora caps: maxPlants 80 /
 * maxCorals 60).
 *
 * MEASURED EQUILIBRIUM (round-12 regime re-measure, seed 777, 2026-12-12 —
 * the 2560x1440 tank with ambientCell 32 / groundCell 16): sampled plants
 * 54..80 with the stand SATURATING at the maxPlants cap (final 80), sampled
 * corals 28..60 with the reef saturating the maxCorals cap (final 60); tail
 * (equilibrium) plants 79..80 and corals 59..60; per-tick CV over the last
 * 5,000 ticks pCV 0.0004 and cCV 0.0002. The 4x-area world feeds the same
 * caps far more comfortably than the round-11 tank, so both stands now ride
 * their ceilings and the tail is essentially flat — the CV gates TIGHTEN
 * accordingly (0.10 -> 0.01): the old gates would no longer catch a real
 * regression. Pinned: sampled plants in [40, maxPlants], sampled corals
 * <= maxCorals (cap saturation), tail plants >= 60 and corals >= 45 (each
 * set well under the measured minimum with headroom), populations under the
 * caps, every value finite.
 */
import { describe, expect, it } from 'vitest';
import { World } from '../src/sim/world';

const SEED = 777;
const TICKS = 30_000;
const WARMUP = 3_000;
const CV_WINDOW = 5_000;
const SAMPLE_EVERY = 100;

function cv(xs: number[]): number {
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  if (mean === 0) return 0;
  return Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length) / mean;
}

describe('round5 no-fish stability (empty world, seed 777, 30k ticks)', () => {
  it(
    'an empty fishless world bootstraps and holds sampled plants in [40, 80], equilibrium plants >= 60 / corals >= 45, with CV < 0.01',
    { timeout: 600_000 },
    () => {
      const w = new World(SEED, { maxFish: 0 }); // fishless: no floor immigrants
      expect(w.vents).toHaveLength(2); // the valley vents drive the plumes
      expect(w.plants).toHaveLength(0); // the world must BOOTSTRAP its flora
      expect(w.corals).toHaveLength(0);
      expect(w.fish).toHaveLength(0);

      const plantSamples: number[] = [];
      const coralSamples: number[] = [];
      const plantTail: number[] = [];
      const coralTail: number[] = [];
      for (let t = 1; t <= TICKS; t++) {
        w.step();
        if (t > WARMUP && t % SAMPLE_EVERY === 0) {
          plantSamples.push(w.plants.length);
          coralSamples.push(w.corals.length);
        }
        if (t > TICKS - CV_WINDOW) {
          plantTail.push(w.plants.length);
          coralTail.push(w.corals.length);
        }
      }

      const pCV = cv(plantTail);
      const cCV = cv(coralTail);
      // eslint-disable-next-line no-console
      console.log(
        `[nofish seed ${SEED}] final plants=${w.plants.length} corals=${w.corals.length} `
        + `sampled plants ${Math.min(...plantSamples)}..${Math.max(...plantSamples)} `
        + `corals ${Math.min(...coralSamples)}..${Math.max(...coralSamples)} `
        + `tail plants ${Math.min(...plantTail)}..${Math.max(...plantTail)} `
        + `corals ${Math.min(...coralTail)}..${Math.max(...coralTail)} `
        + `pCV=${pCV.toFixed(4)} cCV=${cCV.toFixed(4)}`,
      );

      // sampled plants hold the cap-saturated equilibrium band; the round-12
      // world (4x the tank area, same flora caps) saturates the plant cap:
      // measured sampled range 54..80 (header), tail 79..80. The floor sits
      // well under the measured minimum with headroom; the ceiling is the cap.
      for (const n of plantSamples) {
        expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(40);
        expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(w.config.maxPlants);
      }
      // corals ramp from the maintenance floor top-up to the maxCorals cap
      // (measured sampled 28..60, header), so the sampled bound is the cap
      // itself
      for (const n of coralSamples) {
        expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(60);
      }
      // the reef floor is pinned on the EQUILIBRIUM tail: measured tail
      // plants 79..80 and corals 59..60 (both stands saturate their caps),
      // each gate set well under the measured minimum with headroom
      expect(Math.min(...plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(60);
      expect(Math.min(...coralTail), 'equilibrium corals').toBeGreaterThanOrEqual(45);
      // never above the caps
      expect(w.plants.length).toBeLessThanOrEqual(w.config.maxPlants);
      expect(w.corals.length).toBeLessThanOrEqual(w.config.maxCorals);
      // stationary tail (per-tick counts over the last 5,000 ticks). The
      // round-11 floors turned the oscillating reef into a floor-anchored,
      // cap-saturated one and the round-12 4x-area world flattened the tail
      // entirely (measured pCV 0.0004 / cCV 0.0002), so BOTH gates tighten to
      // the measured truth with headroom (0.10 -> 0.01) — loosening was never
      // on the table.
      expect(pCV).toBeLessThan(0.01);
      expect(cCV).toBeLessThan(0.01);
      // everything finite (seeds included since the round-7 seed lifecycle)
      for (const e of [...w.plants, ...w.corals, ...w.foods, ...w.corpses, ...w.seeds]) {
        expect(Number.isFinite(e.x), `x of ${e.kind} ${e.id}`).toBe(true);
        expect(Number.isFinite(e.energy), `energy of ${e.kind} ${e.id}`).toBe(true);
      }
      for (const v of w.ambient.values) expect(Number.isFinite(v)).toBe(true);
      for (const v of w.ground.values) expect(Number.isFinite(v)).toBe(true);
    },
  );
});
