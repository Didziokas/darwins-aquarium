/**
 * Round 10 performance gates at the public 4x caps.
 *
 * Fixture style follows tests/stage5.perf.test.ts: a no-drain config
 * (basal/plantBasal/moveCostK = 0) with reproduction outputs pinned low so
 * no work shifts into the death/birth paths during the measured window —
 * perception, brains and movement stay fully active and the populations
 * must stay stable across the window.
 *
 * Gate context (round 11): the 4x-cap median is LOAD-SENSITIVE — observed
 * 11-37 ms across runs on this host (the old 25 ms ceiling tripped purely on
 * host load). The median gate is therefore loosened to 60 ms, which alone
 * could no longer catch a real regression, so a load-resistant BEST-STEP
 * gate rides along: the fastest single step (min sample, ~8-11 ms measured)
 * must stay under 25 ms. A minimum over 300 samples is far less sensitive
 * to background load than a median — a catastrophic slowdown (e.g. losing
 * the spatial index) pushes EVERY sample up and fails the min gate even on
 * a loaded host. These limits are hard assertions: if they are missed the
 * numbers are reported and the test is left failing for the orchestrator to
 * diagnose, never silently loosened.
 *
 * The small-fixture and live-starter gates follow the same policy: loose
 * ceilings well above the observed medians, hard assertions.
 *
 * Round-12 re-measure on the 2560x1440 world (2026-12-12, this host):
 * 4x-cap median 14.4 ms / best step 8.8 ms, small-fixture median 1.27 ms,
 * live starter median 1.30 ms — the existing gates hold with wide margin and
 * the structure is unchanged (only the header was updated; no gate moved).
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { randomGenome } from '../src/sim/genome';

// ---- shared helpers ---------------------------------------------------------

function median(sorted: number[]): number {
  const n = sorted.length;
  return n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function percentile(sorted: number[], p: number): number {
  // nearest-rank: smallest sample with cumulative share >= p
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

function measureTicks(w: World, warmupTicks: number, measuredTicks: number): number[] {
  for (let i = 0; i < warmupTicks; i++) w.step();
  const samples: number[] = [];
  for (let i = 0; i < measuredTicks; i++) {
    const t0 = performance.now();
    w.step();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples;
}

function statsOf(samples: number[]): { med: number; mean: number; p95: number; max: number } {
  const med = median(samples);
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  const p95 = percentile(samples, 0.95);
  const max = samples[samples.length - 1];
  return { med, mean, p95, max };
}

/** Asserts no NaN/Infinity leaked into positions or energies. */
function expectFiniteState(w: World): void {
  for (const e of [...w.fish, ...w.plants, ...w.corals, ...w.foods, ...w.corpses]) {
    expect(Number.isFinite(e.x), `x of entity ${e.id}`).toBe(true);
    expect(Number.isFinite(e.y), `y of entity ${e.id}`).toBe(true);
    expect(Number.isFinite(e.energy), `energy of entity ${e.id}`).toBe(true);
  }
}

/**
 * Builds a no-drain fixture with reproduction outputs pinned low (fish bite
 * 28 + reproduce 29, plant spore 7, coral larvae 7 + grow 6), so the
 * population is stable across the measurement window. Caps are set to the
 * fixture counts so no background spawn can change any population
 * (cap-safe reproduction blocks the spawn attempts cheaply).
 */
function buildStableFixture(
  seed: number,
  counts: { fish: number; plants: number; corals: number; foods: number },
  minFish: number,
): World {
  const w = new World(seed, {
    basal: 0,
    plantBasal: 0,
    moveCostK: 0,
    maxFish: counts.fish,
    maxPlants: counts.plants,
    maxCorals: counts.corals,
    maxFoods: counts.foods,
    maxCorpses: 240,
    maxSeeds: 320,
    minFish,
  });
  for (let i = 0; i < counts.fish; i++) {
    const g = randomGenome('fish', w.rng, w.innovation);
    // pin bite (28), reproduce (29) and seekPrey (32) outputs low: the
    // round-12 seekPrey path AUTO-BITES any smaller fish in range regardless
    // of the bite output and the diet gene ("every diet bites"), so an
    // unpinned seekPrey output turns the fixture into a predation arena and
    // dozens of fish die of wounds mid-window at the round-12 bite
    // ranges/damage. -100, not -10: strong seek connections can overwhelm a
    // -10 bias. (output ids follow IO.fish: 25 inputs -> outputs 26..34)
    for (const n of g.nodes) {
      if (n.type === 'output' && (n.id === 28 || n.id === 29 || n.id === 32)) n.bias = -100;
    }
    w.spawnFish(w.rng.float(20, WORLD_W - 20), w.rng.float(20, WORLD_H - 20), g);
  }
  const stable = (g: ReturnType<typeof randomGenome>, reproId: number): void => {
    for (const n of g.nodes) {
      if (n.type === 'output' && n.id === reproId) n.bias = -10;
    }
  };
  for (let i = 0; i < counts.plants; i++) {
    const g = randomGenome('plant', w.rng, w.innovation);
    stable(g, 7); // plant spore output (id 7) pinned low: no population growth
    w.spawnPlant(w.rng.float(10, WORLD_W - 10), WORLD_H, g);
  }
  for (let i = 0; i < counts.corals; i++) {
    const g = randomGenome('coral', w.rng, w.innovation);
    // coral larvae (7) AND grow (6) pinned low: no population change and no
    // growth cost (in the diluted big-world water grid, growing corals could
    // outspend their filter intake and starve mid-window)
    stable(g, 7);
    stable(g, 6);
    w.spawnCoral(w.rng.float(10, WORLD_W - 10), WORLD_H, g);
  }
  for (let i = 0; i < counts.foods; i++) {
    if (i % 3 === 0) w.spawnDragonfly();
    else w.spawnWorm();
  }
  return w;
}

// ---- gate 1: full 4x-cap fixture --------------------------------------------

const SEED = 424242;
const FISH = 800;
const PLANTS = 320;
const CORALS = 240;
const FOODS = 480;
const MEDIAN_GATE_4X_MS = 60;
const BEST_STEP_GATE_4X_MS = 25;

describe('round10: 4x-cap performance gate', () => {
  it(
    `median step() stays under ${MEDIAN_GATE_4X_MS} ms at the 4x caps `
      + `(${FISH} fish) over 300 ticks`,
    () => {
      const tBuild = performance.now();
      const w = buildStableFixture(
        SEED,
        { fish: FISH, plants: PLANTS, corals: CORALS, foods: FOODS },
        120,
      );
      console.log(
        `[perf4x] built in ${(performance.now() - tBuild).toFixed(1)}ms: `
          + `fish=${w.fish.length} plants=${w.plants.length} corals=${w.corals.length} `
          + `foods=${w.foods.length} seeds=${w.seeds.length}`,
      );
      expect(w.fish).toHaveLength(FISH);
      expect(w.plants).toHaveLength(PLANTS);
      expect(w.corals).toHaveLength(CORALS);
      expect(w.foods).toHaveLength(FOODS);

      const samples = measureTicks(w, 120, 300);
      const { med, mean, p95, max } = statsOf(samples);
      console.log(
        `[perf4x] step() over 300 ticks at 4x caps: median=${med.toFixed(3)} ms, `
          + `mean=${mean.toFixed(3)} ms, p95=${p95.toFixed(3)} ms, max=${max.toFixed(3)} ms, `
          + `min=${samples[0].toFixed(3)} ms; `
          + `fish=${w.fish.length} plants=${w.plants.length} corals=${w.corals.length} `
          + `foods=${w.foods.length} seeds=${w.seeds.length}`,
      );

      // samples are sorted ascending in measureTicks, so samples[0] is the
      // fastest observed step
      expect(med, 'median step() gate at 4x caps (loose load ceiling)').toBeLessThan(MEDIAN_GATE_4X_MS);
      expect(samples[0], 'best single step() gate at 4x caps (load-resistant)')
        .toBeLessThan(BEST_STEP_GATE_4X_MS);

      // no-drain config with pinned reproduction outputs: the populations are
      // untouched by deaths/births, so the measured work is perception +
      // brains + movement + grid upkeep only
      expect(w.fish.length, 'all spawned fish stay alive').toBe(FISH);
      expect(w.plants.length, 'plant population stable').toBe(PLANTS);
      expect(w.corals.length, 'coral population stable').toBe(CORALS);

      // final state sanity: no NaN/Infinity leaked into positions or energies
      expectFiniteState(w);
    },
    180_000,
  );

// ---- gate 2: small fixture ---------------------------------------------------

  it(
    `median step() stays under 2.5 ms with a 120/48/24/72 fixture over 1000 ticks`,
    () => {
      const w = buildStableFixture(
        SEED,
        { fish: 120, plants: 48, corals: 24, foods: 72 },
        30,
      );
      expect(w.fish).toHaveLength(120);
      expect(w.plants).toHaveLength(48);
      expect(w.corals).toHaveLength(24);
      expect(w.foods).toHaveLength(72);

      const samples = measureTicks(w, 120, 1000);
      const { med, mean, p95, max } = statsOf(samples);
      console.log(
        `[perf4x] step() over 1000 ticks at 120/48/24/72: median=${med.toFixed(3)} ms, `
          + `mean=${mean.toFixed(3)} ms, p95=${p95.toFixed(3)} ms, max=${max.toFixed(3)} ms; `
          + `fish=${w.fish.length} plants=${w.plants.length} corals=${w.corals.length} `
          + `foods=${w.foods.length} seeds=${w.seeds.length}`,
      );

      expect(med, 'median step() gate at small fixture').toBeLessThan(2.5);

      expect(w.fish.length, 'all spawned fish stay alive').toBe(120);
      expect(w.plants.length, 'plant population stable').toBe(48);
      expect(w.corals.length, 'coral population stable').toBe(24);

      expectFiniteState(w);
    },
    180_000,
  );

// ---- gate 3: live public starter ----------------------------------------------

  it(
    'live public starter (PUBLIC_CONFIG, normal metabolism): median step() under 4 ms over 600 ticks',
    () => {
      // the live starter path: exactly what main.ts createWorld() does — a
      // fresh PUBLIC_CONFIG world with a starter population. Normal
      // metabolism runs (no no-drain pins), so populations may drift; this
      // gate only bounds the step cost and reports the final state.
      const w = new World(20261212, PUBLIC_CONFIG);
      for (let i = 0; i < 30; i++) {
        w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, WORLD_H - 60));
      }
      for (let i = 0; i < 12; i++) {
        w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
      }
      for (let i = 0; i < 6; i++) {
        w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);
      }
      expect(w.fish).toHaveLength(30);

      const samples = measureTicks(w, 300, 600);
      const { med, mean, p95, max } = statsOf(samples);
      const s = w.stats();
      console.log(
        `[perf-live] step() over 600 ticks (PUBLIC_CONFIG starter): median=${med.toFixed(3)} ms, `
          + `mean=${mean.toFixed(3)} ms, p95=${p95.toFixed(3)} ms, max=${max.toFixed(3)} ms; `
          + `tick=${s.tick} fish=${s.fish} plants=${s.plants} corals=${s.corals} `
          + `foods=${s.foods} corpses=${s.corpses} births=${s.births} deaths=${s.deaths}`,
      );

      expect(med, 'median step() gate at live starter scale').toBeLessThan(4);

      expectFiniteState(w);
    },
    180_000,
  );
});
