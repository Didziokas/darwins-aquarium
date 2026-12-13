/**
 * Round-5/6/7/8/12/14 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-14 floor: config.minPlants 18 / coral 6
 * at the 600-tick pass, at most 8 seedling top-ups per pass), photosynthesis and
 * filter feeding, zero fish (maxFish 0 keeps the per-tick fish floor out).
 * PUBLIC_CONFIG caps (320 plants / 240 corals on the 2560x1440 tank).
 *
 * MEASURED (2026-12-13, round-19/20 two-resource source — RE-MEASURED, the
 * round-14 bands below are obsolete: the nutrient pool + PLANT_NUTRIENT_UPKEEP
 * + seed economics set a new, LOWER and wider-varying equilibrium; do NOT
 * restore the old 150-300 plant band or the >= 60 plant gates):
 * - seed 424242, 45k ticks: after a floor-bound establishment phase the stand
 *   holds a small sparse equilibrium — tail plants 25..25 (pCV 0.0000),
 *   corals 34..40 (cCV 0.0348), final 25 plants / 38 corals. Pins the
 *   "bootstraps off the floor and stays finite/stable" case (a weak-reef seed
 *   with a sparse, perfectly stable plant stand well above the floor of 18).
 * - seed 20261, 40k ticks: tail plants 109..114 (pCV 0.0199), corals 22..25
 *   (cCV 0.0369), final 114 plants / 24 corals. The fishless equilibrium is
 *   GENOME-DEPENDENT and sits well below 200 plants on both seeds (the old
 *   "stable configuration around ~200 plants / ~50 corals" is gone with the
 *   two-resource economy); wide variation is allowed, stability is not.
 * Both tails are gated with headroom around the measured values; the
 * important assertions are that the tails are ABOVE the maintenance floor
 * (a floor-supported-only stand would sit at 18) and BELOW 200 plants.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG } from '../src/core/config';
import { World } from '../src/sim/world';

const WARMUP = 10_000;
const CV_WINDOW = 5_000;
const SAMPLE_EVERY = 100;

function cv(xs: number[]): number {
  const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
  if (mean === 0) return 0;
  return Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length) / mean;
}

interface SoakResult {
  w: World;
  plantSamples: number[];
  coralSamples: number[];
  plantTail: number[];
  coralTail: number[];
  pCV: number;
  cCV: number;
}

function soak(seed: number, ticks: number): SoakResult {
  const w = new World(seed, { ...PUBLIC_CONFIG, maxFish: 0 }); // no floor immigrants
  expect(w.vents).toHaveLength(2); // the valley vents drive the plumes
  expect(w.plants).toHaveLength(0); // the world must BOOTSTRAP its flora
  expect(w.corals).toHaveLength(0);
  expect(w.fish).toHaveLength(0);

  const plantSamples: number[] = [];
  const coralSamples: number[] = [];
  const plantTail: number[] = [];
  const coralTail: number[] = [];
  for (let t = 1; t <= ticks; t++) {
    w.step();
    if (t > WARMUP && t % SAMPLE_EVERY === 0) {
      plantSamples.push(w.plants.length);
      coralSamples.push(w.corals.length);
    }
    if (t > ticks - CV_WINDOW) {
      plantTail.push(w.plants.length);
      coralTail.push(w.corals.length);
    }
  }
  const pCV = cv(plantTail);
  const cCV = cv(coralTail);
  // eslint-disable-next-line no-console
  console.log(
    `[nofish seed ${seed}] final plants=${w.plants.length} corals=${w.corals.length} `
    + `sampled plants ${Math.min(...plantSamples)}..${Math.max(...plantSamples)} `
    + `corals ${Math.min(...coralSamples)}..${Math.max(...coralSamples)} `
    + `tail plants ${Math.min(...plantTail)}..${Math.max(...plantTail)} `
    + `corals ${Math.min(...coralTail)}..${Math.max(...coralTail)} `
    + `pCV=${pCV.toFixed(4)} cCV=${cCV.toFixed(4)}`,
  );
  for (const n of plantSamples) {
    expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(w.config.minPlants);
    expect(n, `sampled plants ${n}`).toBeLessThanOrEqual(w.config.maxPlants);
  }
  for (const n of coralSamples) {
    expect(n, `sampled corals ${n}`).toBeLessThanOrEqual(w.config.maxCorals);
  }
  for (const e of [...w.plants, ...w.corals, ...w.foods, ...w.corpses, ...w.seeds]) {
    expect(Number.isFinite(e.x), `x of ${e.kind} ${e.id}`).toBe(true);
    expect(Number.isFinite(e.energy), `energy of ${e.kind} ${e.id}`).toBe(true);
  }
  for (const v of w.ambient.values) expect(Number.isFinite(v)).toBe(true);
  for (const v of w.ground.values) expect(Number.isFinite(v)).toBe(true);
  return { w, plantSamples, coralSamples, plantTail, coralTail, pCV, cCV };
}

describe('round5/14 no-fish stability (empty world, public caps)', () => {
  it(
    'seed 424242 bootstraps off the floor and holds a sparse stable stand: tail plants 20..200 / corals >= 25 (weak-reef case)',
    { timeout: 600_000 },
    () => {
      const r = soak(424242, 45_000);
      // measured tail 25..25 plants (pCV 0.0000) / 34..40 corals (cCV 0.0348);
      // the plant gate proves the stand is naturally sustained above the
      // maintenance floor of 18, not merely floor-topped-up
      expect(Math.min(...r.plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(20);
      expect(Math.max(...r.plantTail), 'equilibrium plants stay below the old 150-300 band')
        .toBeLessThanOrEqual(200);
      expect(Math.min(...r.coralTail), 'equilibrium corals').toBeGreaterThanOrEqual(25);
      expect(r.w.plants.length, 'bootstrap escaped the floor').toBeGreaterThan(r.w.config.minPlants);
      expect(r.w.plants.length).toBeLessThanOrEqual(r.w.config.maxPlants);
      expect(r.w.corals.length).toBeLessThanOrEqual(r.w.config.maxCorals);
      expect(r.pCV).toBeLessThan(0.05);
      expect(r.cCV).toBeLessThan(0.25);
    },
  );

  it(
    'seed 20261 finds a genome-dependent equilibrium below 200 plants: tail plants 90..160 / corals 15..60',
    { timeout: 600_000 },
    () => {
      const r = soak(20261, 40_000);
      // measured tail 109..114 plants (pCV 0.0199) / 22..25 corals
      // (cCV 0.0369); the round-19/20 equilibrium is set by the nutrient
      // economy and varies by seed — gated loosely around the measurement,
      // never at the obsolete ~200 plant / ~50 coral target
      expect(Math.min(...r.plantTail), 'banded equilibrium plants').toBeGreaterThanOrEqual(90);
      expect(Math.max(...r.plantTail), 'banded equilibrium plants').toBeLessThanOrEqual(160);
      expect(Math.min(...r.coralTail), 'banded equilibrium corals').toBeGreaterThanOrEqual(15);
      expect(Math.max(...r.coralTail), 'banded equilibrium corals').toBeLessThanOrEqual(60);
      expect(r.w.plants.length, 'bootstrap reached the band').toBeGreaterThanOrEqual(90);
      expect(r.w.corals.length, 'reef reached the band').toBeGreaterThanOrEqual(15);
      expect(r.pCV).toBeLessThan(0.05);
      expect(r.cCV).toBeLessThan(0.15);
    },
  );

  it(
    'seed 20261 evolves a height MIX (short <120, mid, tall >240 all present) with the stand under 200 plants',
    { timeout: 600_000 },
    () => {
      // Round-20 height-mix regression: with height-asymmetric shade and
      // built-height mass the stand must not collapse to a single height
      // class. MEASURED (2026-12-13, seed 20261 @ 40k, fishless): 114 plants,
      // short<120 = 98, mid = 11, tall>240 = 5, min 19.1 px, max 321.7 px.
      // Wide variation is allowed; the pin is presence of all three classes
      // plus the sub-200 count.
      const w = new World(20261, { ...PUBLIC_CONFIG, maxFish: 0 });
      for (let t = 1; t <= 40_000; t++) w.step();
      const heights = w.plants.map((p) => p.height);
      expect(w.plants.length, 'the stand stays below 200 plants').toBeLessThanOrEqual(200);
      const short = heights.filter((h) => h < 120).length;
      const tall = heights.filter((h) => h > 240).length;
      expect(short, 'short (<120 px) plants present').toBeGreaterThanOrEqual(10);
      expect(heights.length - short - tall, 'mid-band plants present').toBeGreaterThanOrEqual(1);
      expect(tall, 'tall (>240 px) plants present').toBeGreaterThanOrEqual(1);
      expect(Math.max(...heights), 'the canopy actually exceeds 240 px').toBeGreaterThan(240);
      expect(Math.min(...heights), 'short plants really are short').toBeLessThan(120);
    },
  );
});
