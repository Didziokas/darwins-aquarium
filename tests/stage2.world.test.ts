import { describe, expect, it } from 'vitest';
import { WORLD_H, WORLD_W } from '../src/core/config';
import type { Coral, Fish, Plant } from '../src/core/types';
import type { Genome } from '../src/sim/genome';
import { World } from '../src/sim/world';
import { assertStructurallyValid, makeGenome } from './stage2.helpers';

type Creature = Fish | Plant | Coral;

const CFG = {
  maxFish: 24, maxPlants: 16, maxCorals: 10, maxFoods: 30, maxCorpses: 20,
  ambientCell: 32,
};
const INITIAL_SPAWNS = 8 + 5 + 3;

/** Fish genome wired to reproduce off energyFrac (input 11 -> output 29 = reproduce). */
function wiredReproducer(): Genome {
  return makeGenome('fish', {
    inputs: 25,
    outputs: 5,
    traits: { size: 0.5, repro: 0 },
    conns: [{ from: 11, to: 29, weight: 10 }],
  });
}

function seededWorld(seed: number): World {
  const w = new World(seed, CFG);
  for (let i = 0; i < 6; i++) w.spawnFish(40 + i * 70, 60 + (i % 3) * 90);
  // two wired reproducers with high energy exercise the offspringGenome path
  // (crossover/mutation -> spawn -> species reassignment) throughout the run
  for (let i = 0; i < 2; i++) {
    const f = w.spawnFish(320 + i * 20, 180, wiredReproducer());
    f.energy = 0.9 * f.maxEnergy;
  }
  for (let i = 0; i < 5; i++) w.spawnPlant(30 + i * 120, WORLD_H);
  for (let i = 0; i < 3; i++) w.spawnCoral(80 + i * 220, WORLD_H - 6);
  return w;
}

function evaluatedThisTick(e: Creature, tick: number): boolean {
  // Fish stamp lastActivationTick when they think. Plants/corals have no stamp;
  // a creature born in step 7 has age 0, anything alive at step 3 was aged in step 5.
  return e.kind === 'fish' ? e.lastActivationTick === tick : e.age > 0;
}

function checkPopulationInvariants(w: World, label: string): void {
  const everyone = [...w.fish, ...w.plants, ...w.corals];
  for (const e of everyone) {
    expect(e.genome.speciesId, `${label}: speciesId`).toBeGreaterThan(0);
    assertStructurallyValid(e.genome, `${label}: ${e.kind} #${e.id} genome`);
    // Every creature that evaluated this tick exposes an activation for every node.
    if (evaluatedThisTick(e, w.tick)) {
      expect(
        e.brain.activationMap().size,
        `${label}: ${e.kind} #${e.id} activations vs nodes`,
      ).toBe(e.genome.nodes.length);
    }
  }
  // The activation gate must not be vacuous: most of the population thought this tick.
  const thinkers = everyone.filter((e) => evaluatedThisTick(e, w.tick)).length;
  expect(thinkers, label).toBeGreaterThanOrEqual(Math.floor(everyone.length * 0.5));
}

describe('stage2 world: 3000-tick NEAT integrity run', { timeout: 120_000 }, () => {
  it('species ids assigned, genomes valid, births happen, activations complete', () => {
    const w = seededWorld(2024);

    w.step();
    for (const e of [...w.fish, ...w.plants, ...w.corals]) {
      expect(e.genome.speciesId).toBeGreaterThan(0);
    }

    const checkpoints = [500, 1500, 2999];
    for (let t = w.tick + 1; t <= 3000; t++) {
      w.step();
      if (checkpoints.includes(t)) checkPopulationInvariants(w, `tick ${t}`);
    }
    expect(w.tick).toBe(3000);

    const s = w.stats();
    expect(s.births, 'births must exceed the initial spawns (reproduction occurred)').toBeGreaterThan(INITIAL_SPAWNS);
    expect(s.births).toBeGreaterThanOrEqual(INITIAL_SPAWNS);
    checkPopulationInvariants(w, 'tick 3000');
  });
});

describe('stage2 world: NEAT determinism', { timeout: 120_000 }, () => {
  it('same-seed worlds lockstep: equal stateHash and speciesRoster JSON at 500/1500/3000', () => {
    const a = seededWorld(4242);
    const b = seededWorld(4242);
    for (const cp of [500, 1500, 3000]) {
      while (a.tick < cp) {
        a.step();
        b.step();
      }
      expect(a.tick).toBe(cp);
      expect(b.tick).toBe(cp);
      expect(a.stateHash()).toBe(b.stateHash());
      expect(JSON.stringify(a.speciesRoster())).toBe(JSON.stringify(b.speciesRoster()));
    }
  });

  it('a different seed diverges in state and can converge to a different roster', () => {
    const a = seededWorld(4242);
    const c = seededWorld(999);
    for (const cp of [500, 1500, 3000]) {
      while (a.tick < cp) {
        a.step();
        c.step();
      }
      expect(a.stateHash()).not.toBe(c.stateHash());
      // different seeds -> different initial genomes -> rosters cannot stay identical
      expect(JSON.stringify(a.speciesRoster())).not.toBe(JSON.stringify(c.speciesRoster()));
    }
  });
});

describe('stage2 world: anti-extinction reseeding', { timeout: 120_000 }, () => {
  it('fish count >= 5 (plants >= 3, corals >= 2) at every tick-600 checkpoint in a sterile world', () => {
    // Sterile start: everything is set to die immediately. The per-tick fish
    // floor rebuilds the fish population on the very first step (up to
    // maxFish), bringing a seedling per ten arrivals. The regular plant and
    // coral top-ups run at tick % 600 === 0. The extra vents keep the whole sea floor
    // above coralWaterMin so the water-gated coral reseed has viable habitat
    // from the first maintenance tick on (fixture habitat, not a population).
    const w = new World(31, { ...CFG, light: 0.05 });
    for (let x = 60; x < WORLD_W; x += 90) w.addVent(x);
    for (let i = 0; i < 2; i++) {
      const f = w.spawnFish(100 + i * 50, 100);
      f.energy = 0;
    }
    const p = w.spawnPlant(300, WORLD_H);
    // age-kill (deterministic): an energy-0 plant is resurrected within the
    // same tick by photosynthesis since the round-19 income raise (the 0.45
    // crown floor out-earns basal even at light 0.05), so energy 0 no longer
    // kills a spawned plant on step 1
    p.age = p.lifespan + 1;
    const c = w.spawnCoral(500, WORLD_H - 6);
    c.energy = 0;
    w.step();
    expect(w.fish.length, 'fish floor refilled the sterile fish instantly').toBe(CFG.maxFish);
    expect(w.plants.length, 'seedlings from the initial fish top-up').toBe(2);
    expect(w.corals.length).toBe(0);

    for (let t = w.tick + 1; t <= 3000; t++) {
      w.step();
      if (t % 600 === 0) {
        expect(w.fish.length, `fish @ tick ${t}`).toBeGreaterThanOrEqual(5);
        expect(w.plants.length, `plants @ tick ${t}`).toBeGreaterThanOrEqual(3);
        expect(w.corals.length, `corals @ tick ${t}`).toBeGreaterThanOrEqual(2);
        for (const f of w.fish) expect(f.genome.speciesId).toBeGreaterThan(0);
      }
    }
  });
});
