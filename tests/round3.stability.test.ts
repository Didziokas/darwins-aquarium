/**
 * Round-5/6/7/8/11 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-11 floors: MIN_PLANTS 18 / MIN_CORALS 6
 * at the 600-tick maintenance pass), photosynthesis and filter feeding, zero
 * fish (maxFish 0 keeps the per-tick fish floor out). 30,000 ticks on seed 777
 * with the round-5 halved caps (maxPlants 80 / maxCorals 60).
 *
 * MEASURED EQUILIBRIUM (round-11 regime re-measure, seed 777, 2026-12-12 —
 * plant floor 6 -> 18 / coral floor 3 -> 6 plus the brain-size efficiency
 * replacing the legacy gene): sampled plants 37..47 (final 39), sampled
 * corals 21..60 with the coral stand SATURATING at the maxCorals cap (final
 * 60); per-tick CV over the last 5,000 ticks pCV 0.0178 and cCV 0.0002.
 * The raised maintenance floors changed the regime fundamentally: both
 * stands now sit far above their floors, and the reef no longer oscillates —
 * the old cCV 0.282 tail oscillation (corals 7..18) is gone because the
 * floor top-ups plus the denser seed/larvae supply hold the stand against
 * the cap. Corals bootstrap from 0 to 21 by the first post-warmup sample
 * (the floor top-up plus larvae), so the equilibrium-tail pinning style is
 * kept for the floors while the sampled band covers the ramp. Pinned: sampled
 * plants in [24, 60], sampled corals <= 60 (cap saturation), tail
 * (equilibrium) plants >= 24 and corals >= 30, pCV < 0.10, cCV < 0.10 (both
 * TIGHTENED from 0.15/0.35 to the measured truth with headroom — the new
 * regime is far steadier, so the old gates would no longer catch a real
 * regression), populations under the caps, every value finite.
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
    'an empty fishless world bootstraps and holds sampled plants in [24, 60], equilibrium corals >= 30, with CV < 0.10',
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

      // sampled plants hold a wide equilibrium band; the measured round-11
      // range is 37..47 (header), pinned with headroom below and the old
      // upper ceiling kept
      for (const n of plantSamples) {
        expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(24);
        expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(60);
      }
      // corals ramp from the maintenance floor top-up to the maxCorals cap
      // (measured sampled 21..60, header), so the sampled bound is the cap
      // itself
      for (const n of coralSamples) {
        expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(60);
      }
      // the reef floor is pinned on the EQUILIBRIUM tail: measured tail
      // plants 37..39 and corals 59..60 (the coral stand saturates the cap),
      // each gate set well under the measured minimum with headroom
      expect(Math.min(...plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(24);
      expect(Math.min(...coralTail), 'equilibrium corals').toBeGreaterThanOrEqual(30);
      // never above the caps
      expect(w.plants.length).toBeLessThanOrEqual(w.config.maxPlants);
      expect(w.corals.length).toBeLessThanOrEqual(w.config.maxCorals);
      // stationary tail (per-tick counts over the last 5,000 ticks). The
      // round-11 floors changed the regime from an oscillating reef
      // (cCV 0.282, old gate < 0.35) to a floor-anchored, cap-saturated one
      // (measured pCV 0.0178 / cCV 0.0002), so BOTH gates tighten to the
      // measured truth with headroom — loosening was never on the table.
      expect(pCV).toBeLessThan(0.10);
      expect(cCV).toBeLessThan(0.10);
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
