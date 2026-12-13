/**
 * Stage 5 performance gate (round 3): 200 random-genome fish + 60 plants +
 * 30 corals + 120 foods under a sustained step() load. Node timing
 * (performance.now) is intentional here — this is a perf gate, not a
 * determinism test.
 *
 * The world runs a no-drain config (basal/plantBasal/moveCostK = 0) so no
 * work shifts into the death/reproduction paths during the measured window:
 * perception, brains and movement stay fully active and all 200 spawned fish
 * must still be alive at the end.
 *
 * Gate context (user decision, round 3 final): the original 200-fish sim ran
 * ~29 ms per tick; the round-3 rework brought the idle median to ~3.2-3.9 ms
 * with this fixture, which the user accepted as the performance target. The
 * gate is therefore set to 4.5 ms median (plus a 20 ms p95 cap — the tail
 * gate was loosened from 10 ms after an A/B showed 13-17 ms p95 with
 * identical medians purely from desktop load) — enough headroom over the
 * accepted target to avoid host-load flakiness while still catching any
 * regression back toward the old ~29 ms regime. These limits are
 * hard assertions: if they are missed the numbers are reported and the test
 * is left failing for the orchestrator to diagnose, never silently loosened.
 * A 400-fish probe (the doubled big-world cap) reports its median under a
 * loose 15 ms sanity ceiling.
 */
import { describe, expect, it } from 'vitest';
import { WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { randomGenome } from '../src/sim/genome';

const SEED = 424242;
const FISH = 200;
const PLANTS = 60;
const CORALS = 30;
const FOODS = 120;
const WARMUP_TICKS = 120;
const MEASURED_TICKS = 300;
const MEDIAN_GATE_MS = 4.5;
// p95 tail: 10 ms flaked under desktop load (13-17 ms p95 with IDENTICAL
// medians in an A/B re-run), so the tail gate is set to 20 ms to absorb host
// load noise. The median gate stays strict at 4.5 ms — the median is the
// load-resistant signal and the real regression detector.
const P95_GATE_MS = 20;

function buildWorld(fishCount: number = FISH): World {
  // maxCorals capped at the fixture count: since the coral regime round,
  // corals with energy >= 0.5*max spawn larvae REGARDLESS of the pinned
  // larvae output, so an uncapped fixture grew 30 -> 59 corals mid-window.
  // The cap keeps the fixture at the intended 30 (cap-safe reproduction
  // blocks the spawn attempts cheaply) without touching the timing gates.
  const w = new World(SEED, { basal: 0, plantBasal: 0, moveCostK: 0, maxCorals: CORALS });
  for (let i = 0; i < fishCount; i++) {
    const g = randomGenome('fish', w.rng, w.innovation);
    // pin the bite (28), reproduce (29) and seekPrey (32) outputs low so the
    // population is stable across the window: no bite costs, no kills, no
    // birth/cap churn — perception, brains and movement stay fully random and
    // active. (Round 12: the seekPrey path AUTO-BITES any smaller fish in
    // range regardless of the bite output AND of the diet gene — "every diet
    // bites" — so an unpinned seekPrey output turns the fixture into a
    // predation arena and dozens of fish die of wounds mid-window at the
    // round-12 bite ranges/damage. -100, not -10: strong seek connections can
    // overwhelm a -10 bias.)
    // (output ids follow IO.fish: 25 inputs -> outputs 26..34)
    for (const n of g.nodes) {
      if (n.type === 'output' && (n.id === 28 || n.id === 29 || n.id === 32)) n.bias = -100;
    }
    w.spawnFish(
      w.rng.float(20, WORLD_W - 20),
      w.rng.float(20, WORLD_H - 20),
      g,
    );
  }
  const stable = (g: ReturnType<typeof randomGenome>, reproId: number): void => {
    for (const n of g.nodes) {
      if (n.type === 'output' && n.id === reproId) n.bias = -10;
    }
  };
  for (let i = 0; i < PLANTS; i++) {
    const g = randomGenome('plant', w.rng, w.innovation);
    // Round-19 plant IO: outputs sit at ids 9..12 (grow, reproduce, toxin,
    // dropSeed). Pin reproduce (10, the spore path) AND dropSeed (12, the
    // seed path) low: with only the old id 7 pinned, the unpinned new ids let
    // plants breed freely and the fixture grew 60 -> 80 mid-window.
    stable(g, 10);
    stable(g, 12);
    w.spawnPlant(
      w.rng.float(10, WORLD_W - 10),
      WORLD_H,
      g,
    );
  }
  for (let i = 0; i < CORALS; i++) {
    const g = randomGenome('coral', w.rng, w.innovation);
    // coral larvae (7) AND grow (6) pinned low: no population change and no
    // growth cost (in the diluted big-world water grid, growing corals could
    // outspend their filter intake and starve mid-window)
    stable(g, 7);
    stable(g, 6);
    w.spawnCoral(
      w.rng.float(10, WORLD_W - 10),
      WORLD_H,
      g,
    );
  }
  for (let i = 0; i < FOODS; i++) {
    if (i % 3 === 0) w.spawnDragonfly();
    else w.spawnWorm();
  }
  return w;
}

function median(sorted: number[]): number {
  const n = sorted.length;
  return n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function percentile(sorted: number[], p: number): number {
  // nearest-rank: smallest sample with cumulative share >= p
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
}

describe('stage5: performance gate', () => {
  it(
    `median step() stays under ${MEDIAN_GATE_MS} ms with ${FISH} fish over ${MEASURED_TICKS} ticks`,
    () => {
      const w = buildWorld();
      expect(w.fish).toHaveLength(FISH);

      for (let i = 0; i < WARMUP_TICKS; i++) w.step();

      const samples: number[] = [];
      for (let i = 0; i < MEASURED_TICKS; i++) {
        const t0 = performance.now();
        w.step();
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);

      const med = median(samples);
      const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
      const p95 = percentile(samples, 0.95);
      const max = samples[samples.length - 1];
      console.log(
        `[perf] step() over ${MEASURED_TICKS} ticks, ${w.fish.length} fish: `
        + `median=${med.toFixed(3)} ms, mean=${mean.toFixed(3)} ms, `
        + `p95=${p95.toFixed(3)} ms, max=${max.toFixed(3)} ms`,
      );

      expect(med, 'median step() gate').toBeLessThan(MEDIAN_GATE_MS);
      expect(p95, 'p95 tail gate').toBeLessThan(P95_GATE_MS);

      // no-drain config with pinned reproduction outputs: the populations are
      // untouched by deaths/births, so the measured work is perception +
      // brains + movement + grid upkeep only
      expect(w.fish.length, 'all spawned fish stay alive').toBe(FISH);
      expect(w.plants.length, 'plant population stable').toBe(PLANTS);
      expect(w.corals.length, 'coral population stable').toBe(CORALS);

      // final state sanity: no NaN/Infinity leaked into positions or energies
      for (const f of [...w.fish, ...w.plants, ...w.corals, ...w.foods, ...w.corpses]) {
        expect(Number.isFinite(f.x), `x of entity ${f.id}`).toBe(true);
        expect(Number.isFinite(f.y), `y of entity ${f.id}`).toBe(true);
        expect(Number.isFinite(f.energy), `energy of entity ${f.id}`).toBe(true);
      }
    },
    180_000,
  );

  it(
    `400-fish probe: median step() over ${MEASURED_TICKS} ticks at doubled population (reported, sanity-gated)`,
    () => {
      // Big-world scale probe: the same no-drain fixture at the shipped cap of
      // 400 fish. This is a reporting probe, not the acceptance gate — it
      // asserts only a loose sanity ceiling so a pathological blowup fails
      // loudly; the median number is logged for the orchestrator.
      const w = buildWorld(400);
      expect(w.fish).toHaveLength(400);
      for (let i = 0; i < WARMUP_TICKS; i++) w.step();
      const samples: number[] = [];
      for (let i = 0; i < MEASURED_TICKS; i++) {
        const t0 = performance.now();
        w.step();
        samples.push(performance.now() - t0);
      }
      samples.sort((a, b) => a - b);
      const med = median(samples);
      const p95 = percentile(samples, 0.95);
      console.log(
        `[perf-400] step() over ${MEASURED_TICKS} ticks, ${w.fish.length} fish: `
        + `median=${med.toFixed(3)} ms, p95=${p95.toFixed(3)} ms`,
      );
      expect(med, '400-fish sanity ceiling').toBeLessThan(15);
    },
    180_000,
  );
});
