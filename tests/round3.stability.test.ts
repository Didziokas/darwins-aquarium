/**
 * Round-5 no-fish stability: an EMPTY fishless world must bootstrap and
 * sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (MIN_PLANTS 6 / MIN_CORALS 3 at 600-tick
 * maintenance), photosynthesis and filter feeding, zero fish (maxFish 0 keeps
 * the per-tick fish floor out). 30,000 ticks on seed 777 with the round-5
 * halved caps (maxPlants 80 / maxCorals 60).
 *
 * MEASURED EQUILIBRIUM (round 5, 2026-12-12, seed 777): after a ~3000-tick
 * warmup (the empty world ramps 0 -> standing flora via maintenance and
 * spore/larva settlement) the sampled counts (every 100 ticks, t > 3000) sit
 * at plants 11..17 (mean ~14) and corals 8..15 (mean ~11); segment means
 * drift slowly (plants 13.8 -> 16.6, corals 13.4 -> 9.1 across the run). The
 * per-tick CV over the last 5,000 ticks measured pCV 0.039 / cCV 0.089 —
 * comfortably stationary. Pinned: sampled plants within [10, 64], corals
 * within [8, 48], CV over the last 5,000 ticks < 0.15, populations under the
 * caps, every value finite. (The earlier big-world round pinned a SEEDED
 * 15-plants/8-corals world saturating a maxPlants cap of 160; the round-5
 * halved caps and the empty-world bootstrap regime replaced that scenario.)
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
    'an empty fishless world bootstraps and holds sampled plants 10..64 and corals 8..48 with CV < 0.15',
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
        + `pCV=${pCV.toFixed(4)} cCV=${cCV.toFixed(4)}`,
      );

      // sustained flora, pinned where measured (11..17 plants, 8..15 corals)
      // with generous headroom for seed noise
      for (const n of plantSamples) {
        expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(10);
        expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(64);
      }
      for (const n of coralSamples) {
        expect(n, `sampled corals ${n}`).toBeGreaterThanOrEqual(8);
        expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(48);
      }
      // never above the caps
      expect(w.plants.length).toBeLessThanOrEqual(w.config.maxPlants);
      expect(w.corals.length).toBeLessThanOrEqual(w.config.maxCorals);
      // stationary tail (per-tick counts over the last 5,000 ticks)
      expect(pCV).toBeLessThan(0.15);
      expect(cCV).toBeLessThan(0.15);
      // everything finite
      for (const e of [...w.plants, ...w.corals, ...w.foods, ...w.corpses]) {
        expect(Number.isFinite(e.x), `x of ${e.kind} ${e.id}`).toBe(true);
        expect(Number.isFinite(e.energy), `energy of ${e.kind} ${e.id}`).toBe(true);
      }
      for (const v of w.ambient.values) expect(Number.isFinite(v)).toBe(true);
      for (const v of w.ground.values) expect(Number.isFinite(v)).toBe(true);
    },
  );
});
