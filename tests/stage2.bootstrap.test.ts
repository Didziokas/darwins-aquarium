import { describe, expect, it } from 'vitest';
import { WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { bootstrapGenome } from '../src/sim/genetics';
import { makeRng } from '../src/core/rng';
import { makeInnovationTracker } from '../src/sim/genome';
import type { CreatureKind } from '../src/core/types';
import type { Genome } from '../src/sim/genome';

/** True when an enabled connection from->to exists in the genome. */
function hasEdge(g: Genome, from: number, to: number): boolean {
  return g.connections.some((c) => c.enabled && c.from === from && c.to === to);
}

/** Structural validity: connections reference existing nodes, genes in 0..1. */
function expectStructurallyValid(g: Genome, kind: CreatureKind): void {
  expect(g.type).toBe(kind);
  const ids = new Set(g.nodes.map((n) => n.id));
  expect(ids.size).toBe(g.nodes.length);
  for (const n of g.nodes) {
    expect(Number.isFinite(n.bias), `node ${n.id} bias`).toBe(true);
  }
  expect(g.connections.length).toBeGreaterThan(0);
  for (const c of g.connections) {
    expect(ids.has(c.from), `conn ${c.from}->${c.to} source`).toBe(true);
    expect(ids.has(c.to), `conn ${c.from}->${c.to} target`).toBe(true);
    expect(Number.isFinite(c.weight), `conn ${c.from}->${c.to} weight`).toBe(true);
    expect(Math.abs(c.weight)).toBeLessThanOrEqual(4);
  }
  for (const [key, v] of Object.entries(g.traits)) {
    expect(v, `trait ${key}`).toBeGreaterThanOrEqual(0);
    expect(v, `trait ${key}`).toBeLessThanOrEqual(1);
  }
  for (const [key, v] of Object.entries(g.appearance)) {
    expect(v, `appearance ${key}`).toBeGreaterThanOrEqual(0);
    expect(v, `appearance ${key}`).toBeLessThanOrEqual(1);
  }
}

describe('stage2 bootstrap genomes', () => {
  it('spawnFish/spawnPlant/spawnCoral without a genome produce structurally valid genomes', () => {
    const w = new World(101);
    for (let i = 0; i < 12; i++) {
      expectStructurallyValid(w.spawnFish(60 + i * 40, 80).genome, 'fish');
      expectStructurallyValid(w.spawnPlant(40 + i * 50, WORLD_H).genome, 'plant');
      expectStructurallyValid(w.spawnCoral(80 + i * 60, WORLD_H - 6).genome, 'coral');
    }
    expect(w.fish).toHaveLength(12);
    expect(w.plants).toHaveLength(12);
    expect(w.corals).toHaveLength(12);
  });

  it('a majority of bootstrap fish genomes carry the visFood/energyFrac behaviour priors', () => {
    // NOTE: bootstrapGenome directly, NOT world.spawnFish() — genome-less
    // spawns are elite-archive recombinants since the evolution round (the
    // archives are prepopulated), so world-spawned genomes only carry priors
    // through their elite ancestry. The bootstrap prior contract lives here.
    const N = 60;
    const rng = makeRng(103);
    const tracker = makeInnovationTracker();
    const fish: Genome[] = [];
    for (let i = 0; i < N; i++) fish.push(bootstrapGenome('fish', rng, tracker));
    // priors (12 in FISH_PRIORS since the seekPrey round): the original
    // visFood(1)->thrust(26), visFood(1)->bite(28), energyFrac(11)->reproduce(29)
    // plus the seed steer seedDx(24)->thrust(26) and the surface-feed
    // visFood(1)->seekDragonfly(31) and the hunt visFood(1)->seekPrey(32).
    // Every prior-carrying genome (~70%, the
    // complement of BOOTSTRAP_RANDOM_SHARE 0.3) carries the full set, so the
    // AND over six edges splits at the prior share.
    const withPriors = fish.filter((g) =>
      hasEdge(g, 1, 26) && hasEdge(g, 1, 28) && hasEdge(g, 11, 29)
      && hasEdge(g, 24, 26) && hasEdge(g, 1, 31) && hasEdge(g, 1, 32));
    expect(withPriors.length).toBeGreaterThan(N / 2);
  });

  it('two bootstrap spawns differ (prior noise)', () => {
    const w = new World(107);
    const genomes = [];
    for (let i = 0; i < 8; i++) genomes.push(JSON.stringify(w.spawnFish(100 + i, 100).genome));
    expect(new Set(genomes).size).toBe(genomes.length);
  });
});

describe('stage2 bootstrap soak: 10,000 ticks, default config', () => {
  it(
    '40 fish / 15 plants / 8 corals stay finite, reproduce and hold >= 3 species, >= 5 fish, >= 6 plants, lean fish-tank flora floors, fish under the cap',
    { timeout: 240_000 },
    () => {
      const w = new World(12345);
      for (let i = 0; i < 40; i++) {
        w.spawnFish(w.rng.float(20, WORLD_W - 20), w.rng.float(20, WORLD_H - 20));
      }
      for (let i = 0; i < 15; i++) w.spawnPlant(w.rng.float(10, WORLD_W - 10), WORLD_H);
      for (let i = 0; i < 8; i++) w.spawnCoral(w.rng.float(10, WORLD_W - 10), WORLD_H - 6);

      const checkpoints = [2500, 5000, 7500, 9600];
      let plantsAtLastMaintenance = 0;
      let maxFish = 0;
      for (let t = 1; t <= 10_000; t++) {
        w.step();
        if (w.fish.length > maxFish) maxFish = w.fish.length;
        if (checkpoints.includes(t)) {
          for (const e of [...w.fish, ...w.plants, ...w.corals, ...w.foods, ...w.corpses]) {
            expect(Number.isFinite(e.x), `x of entity ${e.id} @tick ${t}`).toBe(true);
            expect(Number.isFinite(e.y), `y of entity ${e.id} @tick ${t}`).toBe(true);
            expect(Number.isFinite(e.energy), `energy of entity ${e.id} @tick ${t}`).toBe(true);
          }
          // FISH-TANK flora floors at the checkpoints (final-sweep regime,
          // seed 12345): grazers now seek plants and pay displacement-billed
          // movement energy, so the fish-tank flora runs LEAN — measured
          // plants 7..18 and corals 2..12 across the soak. The floors pin the
          // measured truth (5 / 1), NOT the lush fishless values (52 plants /
          // 18 corals on seed 777 — those live in round3.stability).
          expect(w.plants.length, `plants @tick ${t}`).toBeGreaterThanOrEqual(5);
          expect(w.corals.length, `corals @tick ${t}`).toBeGreaterThanOrEqual(1);
          if (t === 9600) plantsAtLastMaintenance = w.plants.length;
        }
      }
      // the fish population holds 30..48 (measured) and peaks well under the
      // maxFish 200 cap
      expect(maxFish, 'fish population peak').toBeLessThanOrEqual(w.config.maxFish);

      const s = w.stats();
      expect(s.tick).toBe(10_000);
      expect(s.births).toBeGreaterThan(20);
      expect(w.fish.length).toBeGreaterThanOrEqual(5);
      // The MIN_PLANTS = 6 maintenance floor is guaranteed at maintenance
      // ticks (every 600 ticks; the last one inside the run is 9600). Between
      // sweeps a fish may graze one plant: on seed 12345 the count is 6 at
      // t=9600 and 5 at t=10000, so the floor is pinned where it holds.
      expect(plantsAtLastMaintenance).toBeGreaterThanOrEqual(6);
      expect(w.speciesRoster().length).toBeGreaterThanOrEqual(3);
    },
  );
});
