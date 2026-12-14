/**
 * Round-5/6/7/8/12/14 no-fish stability: an EMPTY fishless world must bootstrap
 * and sustain its flora on the two-grid economy alone — the two default valley
 * vents, maintenance reseeding (round-14 floor: config.minPlants 18 / coral 6
 * at the 600-tick pass, at most 8 seedling top-ups per pass), photosynthesis and
 * filter feeding, zero fish (maxFish 0 keeps the per-tick fish floor out).
 * PUBLIC_CONFIG caps (320 plants / 30 corals on the 2560x1440 tank — the
 * round-20 P1a coral cap).
 *
 * MEASURED (2026-12-13, round-20 P1 final source — plantUptake 0.2,
 * excretionFrac 0.35, maxCorals 30, decay leaks at the food's own position —
 * RE-MEASURED 2026-12-14 WITH the round-21 baked-elite archives AND the
 * round-21 50/50 clone/crossover genome-less spawn (this fishless soak feels
 * the archives only through the flora floor's genome-less top-ups; the 50/50
 * change let the baked tall growers reproduce true to type and lifted the
 * fishless stand):
 * - seed 424242, 60k ticks: a floor-bound establishment (18 plants to ~15k)
 *   climbs to a stable stand — tail plants 92..92 (final 92, pCV 0.0000) and
 *   a stable reef of corals 9..11 (final 10, cCV 0.0757): the reef no longer
 *   rides the PUBLIC cap of 30; it holds its own equilibrium above the 6
 *   maintenance floor.
 * - seed 20261, 40k ticks: dead-stable at tail plants 73..73 (pCV 0.0000),
 *   corals 10..12 — ABOVE the maintenance floor of 6 under the final economy
 *   (the fishless plant target band is 55..85). Height mix still all three
 *   classes present (see the height-mix test below).
 * Both tails are gated with headroom around the measured values; the
 * important assertions are that both stands are ABOVE the maintenance floor
 * of 18 and stay below 200 plants.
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
    'seed 424242 bootstraps off the floor and settles at ~92 plants with a stable post-bake reef of 9..11 corals (60k)',
    { timeout: 600_000 },
    () => {
      const r = soak(424242, 60_000);
      // measured tail 92..92 plants (final 92, pCV 0.0000) / corals 9..11
      // (final 10, cCV 0.0757): with the round-21 bake + 50/50 clone/crossover
      // floor spawns the reef no longer rides the PUBLIC maxCorals cap of 30
      // — it holds a stable equilibrium above the 6 maintenance floor (the
      // old 18..20 reef condensed to 9..11 under the new stream); the plant
      // gate proves the stand is naturally sustained above the maintenance
      // floor of 18, not merely floor-topped-up
      expect(Math.min(...r.plantTail), 'equilibrium plants').toBeGreaterThanOrEqual(45);
      expect(Math.max(...r.plantTail), 'equilibrium plants stay well under the 320 cap')
        .toBeLessThanOrEqual(97);
      expect(Math.min(...r.coralTail), 'the stable post-bake reef sits above its floor').toBeGreaterThanOrEqual(8);
      expect(Math.max(...r.coralTail), 'corals never exceed the cap').toBeLessThanOrEqual(r.w.config.maxCorals);
      expect(r.w.plants.length, 'bootstrap escaped the floor').toBeGreaterThan(r.w.config.minPlants);
      expect(r.w.plants.length).toBeLessThanOrEqual(r.w.config.maxPlants);
      expect(r.pCV).toBeLessThan(0.05);
      expect(r.cCV).toBeLessThan(0.15);
    },
  );

  it(
    'seed 20261 holds a stable stand clear of the vents with the reef above its floor',
    { timeout: 600_000 },
    () => {
      const r = soak(20261, 40_000);
      // With the chimney footprint reserved the tail is 96..99 plants, 13..15 corals.
      expect(Math.min(...r.plantTail), 'banded equilibrium plants').toBeGreaterThanOrEqual(90);
      expect(Math.max(...r.plantTail), 'banded equilibrium plants').toBeLessThanOrEqual(105);
      for (const e of [...r.w.plants, ...r.w.corals]) expect(r.w.ventAtAnchor(e.x)).toBe(false);
      expect(Math.min(...r.coralTail), 'the reef sits above its floor').toBeGreaterThanOrEqual(7);
      expect(r.w.plants.length, 'bootstrap reached the band').toBeGreaterThanOrEqual(90);
      expect(r.w.corals.length, 'the reef is not extinct').toBeGreaterThanOrEqual(6);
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
      // class. MEASURED (2026-12-13, seed 20261 @ 40k, fishless, round-20 P1
      // final economy: 70 plants, short<120 = 58, mid = 5, tall>240 = 7,
      // min 17.9 px, max 309.8 px) and re-verified under the round-21 bake +
      // 50/50 spawn stream (stand 73 plants). Wide variation is allowed;
      // the pin is presence of all three classes plus the sub-200 count.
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
