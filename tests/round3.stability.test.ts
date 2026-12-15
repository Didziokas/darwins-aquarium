/**
 * Round-5/6/7/8/12/14 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-14 floor: config.minPlants 18 / coral 6
 * at the 600-tick pass, at most 8 seedling top-ups per pass), photosynthesis and
 * filter feeding, zero fish (maxFish 0 keeps the per-tick fish floor out).
 * PUBLIC_CONFIG caps (320 plants / 30 corals on the 2560x1440 tank — the
 * round-20 P1a coral cap).
 *
 * With canopy-assisted uptake, both fishless stands settle above the
 * 18-plant maintenance target at 20..53 plants with dragonfly turnover. Check the
 * population bands, variability and continued survival of each height class.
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
    // Top-ups are periodic. A death can put the count one below the target
    // until the next maintenance pass, particularly without seeded growers.
    expect(n, `sampled plants ${n}`).toBeGreaterThanOrEqual(w.config.minPlants - 1);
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
    'seed 424242 bootstraps above the floor and sustains a stable reef (60k)',
    { timeout: 600_000 },
    () => {
      const r = soak(424242, 60_000);
      // Uneaten dragonflies now cycle regularly, returning their remaining
      // energy to surface water. Measured tail: 50..53 plants, 22..23 corals.
      expect(Math.min(...r.plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(45);
      expect(Math.max(...r.plantTail), 'equilibrium plants stay well under the 320 cap')
        .toBeLessThanOrEqual(55);
      expect(Math.min(...r.coralTail), 'the stable reef sits above its floor').toBeGreaterThanOrEqual(8);
      expect(Math.max(...r.coralTail), 'corals never exceed the cap').toBeLessThanOrEqual(r.w.config.maxCorals);
      expect(r.w.plants.length, 'bootstrap escaped the floor').toBeGreaterThan(r.w.config.minPlants);
      expect(r.w.plants.length).toBeLessThanOrEqual(r.w.config.maxPlants);
      expect(r.pCV).toBeLessThan(0.05);
      expect(r.cCV).toBeLessThan(0.10);
    },
  );

  it(
    'seed 20261 holds a stable stand clear of the vents with the reef above its floor',
    { timeout: 600_000 },
    () => {
      const r = soak(20261, 40_000);
      expect(Math.min(...r.plantTail), 'stand escapes the maintenance floor').toBeGreaterThan(r.w.config.minPlants);
      expect(Math.max(...r.plantTail), 'banded equilibrium plants').toBeLessThanOrEqual(25);
      for (const e of [...r.w.plants, ...r.w.corals]) expect(r.w.ventAtAnchor(e.x)).toBe(false);
      expect(Math.min(...r.coralTail), 'the reef holds its floor').toBeGreaterThanOrEqual(6);
      expect(r.w.corals.length, 'the reef recovers above its floor').toBeGreaterThan(6);
      expect(r.pCV).toBeLessThan(0.05);
      expect(r.cCV).toBeLessThan(0.15);
    },
  );

  it(
    'seed 20261 evolves a height MIX (short <120, mid, tall >240 all present) with the stand under 200 plants',
    { timeout: 600_000 },
    () => {
      // The nutrient-limited stand should retain each height class.
      const w = new World(20261, { ...PUBLIC_CONFIG, maxFish: 0 });
      for (let t = 1; t <= 40_000; t++) w.step();
      const heights = w.plants.map((p) => p.height);
      expect(w.plants.length, 'the stand stays below 200 plants').toBeLessThanOrEqual(200);
      const short = heights.filter((h) => h < 120).length;
      const tall = heights.filter((h) => h > 240).length;
      // A height class must account for at least 15% even in a small random stand.
      const minimum = Math.ceil(0.15 * heights.length);
      expect(short, 'short (<120 px) plants present').toBeGreaterThanOrEqual(minimum);
      expect(heights.length - short - tall, 'mid-band plants present').toBeGreaterThanOrEqual(minimum);
      expect(tall, 'tall (>240 px) plants present').toBeGreaterThanOrEqual(minimum);
      expect(Math.max(...heights), 'the canopy actually exceeds 240 px').toBeGreaterThan(240);
      expect(Math.min(...heights), 'short plants really are short').toBeLessThan(120);
    },
  );
});
