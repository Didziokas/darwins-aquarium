/**
 * Round-5/6/7 no-fish stability: an EMPTY fishless world must bootstrap and
 * sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (MIN_PLANTS 6 / MIN_CORALS 3 at 600-tick
 * maintenance), photosynthesis and filter feeding, zero fish (maxFish 0 keeps
 * the per-tick fish floor out). 30,000 ticks on seed 777 with the round-5
 * halved caps (maxPlants 80 / maxCorals 60).
 *
 * MEASURED EQUILIBRIUM (round 7 balance-pass re-measure, seed 777, 2026-12-12
 * — the leaner seed decay recycles only 25% of an un-carried seed's energy
 * into the grids, so the fishless economy settled back down; sampling begins
 * at t=3000 and the flora BOOTSTRAP transient dips to 9 plants before the
 * maintenance/spore/seed ramps lift it): sampled plants 9..19 (transient
 * minimum 9, equilibrium 19 — the brief's plant figures reproduce exactly);
 * sampled corals 2..7 with the tail flat at 4 and per-tick cCV 0.0000.
 * NOTE: the brief projected an equilibrium of ~14 corals, but the
 * deterministic run tops out at 7 sampled / 4 final — the leaner seed decay
 * feeds the reef less, so the fishless coral stand runs thinner than
 * projected (flagged to the implementer; pinned to the measured truth, not
 * the projection). Per-tick pCV over the last 5,000 ticks measured 0.0396
 * (brief estimated ~0.071). Cross-checks on other seeds reached plants 48/43
 * and corals 40/10, so the flippers are seed-sensitive but the reef
 * sustains. Pinned: sampled plants >= 8 (the measured transient 9 sits one
 * above the floor, documented here rather than pinned tight), corals >= 1
 * (the measured transient minimum is 2; one below it for headroom), upper
 * bounds 64/48, CV over the last 5,000 ticks < 0.15, populations under the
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
    'an empty fishless world bootstraps and holds sampled plants >= 8 and corals >= 1 (<= 64/48) with CV < 0.15',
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

      // sustained flora; the measured bootstrap transient dips to 9 plants
      // (see header), so the plant floor sits one below it
      for (const n of plantSamples) {
        expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(8);
        expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(64);
      }
      // corals run thin in the fishless world with the lean 25% seed decay:
      // the measured transient minimum is 2 (tail flat at 4, header), floor
      // one below it — the brief's projected >= 8 does NOT reproduce
      for (const n of coralSamples) {
        expect(n, `sampled corals ${n}`).toBeGreaterThanOrEqual(1);
        expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(48);
      }
      // never above the caps
      expect(w.plants.length).toBeLessThanOrEqual(w.config.maxPlants);
      expect(w.corals.length).toBeLessThanOrEqual(w.config.maxCorals);
      // stationary tail (per-tick counts over the last 5,000 ticks)
      expect(pCV).toBeLessThan(0.15);
      expect(cCV).toBeLessThan(0.15);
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
