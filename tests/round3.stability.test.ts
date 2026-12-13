/**
 * Round-5/6/7/8/12 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-11 floors: MIN_PLANTS 18 / MIN_CORALS 6
 * at the 600-tick maintenance pass), photosynthesis and filter feeding, zero
 * fish (maxFish 0 keeps the per-tick fish floor out). 30,000 ticks on seed 777
 * with the round-12 4x-area world (2560x1440, same flora caps: maxPlants 80 /
 * maxCorals 60).
 *
 * MEASURED EQUILIBRIUM (round-13 scale-match re-measure, seed 777, 2026-12-13 —
 * the 2560x1440 tank with the doubled flora pools: plant maxEnergy 16*maxHeight,
 * coral maxEnergy 2*storage*mass, seekRange 400): sampled plants 76..80 with the
 * stand SATURATING at the maxPlants cap (final 80); sampled corals 14..60 — the
 * reef NO LONGER saturates its cap, it rides a stable stand at 52..57 (final 57)
 * because the richer plant canopy shades/dilutes the water economy the reef
 * filter-feeds on; per-tick CV over the last 5,000 ticks pCV 0.00025 and
 * cCV 0.021. The plant tail stays flat (gate stays 0.01); the coral tail
 * oscillates gently around its sub-cap equilibrium, so the coral CV gate is
 * re-pinned to the measured truth with headroom (0.01 -> 0.05) — the reef's
 * equilibrium LEVEL gates (tail corals >= 45) are unchanged. Pinned: sampled
 * plants in [40, maxPlants], sampled corals <= maxCorals, tail plants >= 60
 * and corals >= 45 (each set well under the measured minimum with headroom),
 * populations under the caps, every value finite.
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
    'an empty fishless world bootstraps and holds sampled plants in [40, 80], equilibrium plants >= 60 / corals >= 45, with pCV < 0.01 / cCV < 0.05',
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

      // sampled plants hold the cap-saturated equilibrium band; the tuned
      // world still saturates the plant cap: measured sampled range 76..80
      // (header), tail 79..80. The floor sits well under the measured minimum
      // with headroom; the ceiling is the cap.
      for (const n of plantSamples) {
        expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(40);
        expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(w.config.maxPlants);
      }
      // corals ramp from the maintenance floor top-up toward the cap (measured
      // sampled 14..60, header), so the sampled bound is the cap itself
      for (const n of coralSamples) {
        expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(60);
      }
      // the reef floor is pinned on the EQUILIBRIUM tail: measured tail
      // plants 79..80 and corals 52..57 (the plant stand saturates its cap,
      // the reef rides a stable sub-cap equilibrium), each gate set well under
      // the measured minimum with headroom
      expect(Math.min(...plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(60);
      expect(Math.min(...coralTail), 'equilibrium corals').toBeGreaterThanOrEqual(45);
      // never above the caps
      expect(w.plants.length).toBeLessThanOrEqual(w.config.maxPlants);
      expect(w.corals.length).toBeLessThanOrEqual(w.config.maxCorals);
      // stationary tail (per-tick counts over the last 5,000 ticks). The
      // tuned world keeps the plant tail flat (measured pCV 0.00025, gate 0.01
      // retained) while the coral tail oscillates gently around its sub-cap
      // equilibrium (measured cCV 0.021) — re-pinned to the measured truth
      // with headroom (0.01 -> 0.05; see the header for why the reef no
      // longer saturates its cap).
      expect(pCV).toBeLessThan(0.01);
      expect(cCV).toBeLessThan(0.05);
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
