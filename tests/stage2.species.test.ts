import { describe, expect, it } from 'vitest';
import { cloneGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { compatibilityDistance, SpeciesRegistry, COMPATIBILITY_THRESHOLD } from '../src/sim/brain/species';
import { World } from '../src/sim/world';
import { WORLD_H } from '../src/core/config';
import { makeGenome } from './stage2.helpers';

/** Single-connection fish genome (input 1 -> thrust output 17) with a set hue. */
function loneFish(weight: number, hue: number): Genome {
  return makeGenome('fish', {
    inputs: 16,
    outputs: 5,
    appearance: { hue },
    conns: [{ from: 1, to: 17, weight, innovation: 0 }],
  });
}

describe('stage2 compatibilityDistance', () => {
  it('identical genomes have distance exactly 0', () => {
    const g = loneFish(1.5, 0.5);
    expect(compatibilityDistance(g, cloneGenome(g))).toBe(0);
  });

  it('is symmetric', () => {
    const g1 = loneFish(-4, 0.2);
    const g2 = loneFish(4, 0.8);
    expect(compatibilityDistance(g1, g2)).toBe(compatibilityDistance(g2, g1));
  });

  it('increases with a large weight difference', () => {
    const base = loneFish(0, 0.5);
    const small = loneFish(0.5, 0.5);   // avg diff 0.5
    const large = loneFish(4, 0.5);     // avg diff 4
    const dSmall = compatibilityDistance(base, small);
    const dLarge = compatibilityDistance(base, large);
    expect(dSmall).toBeGreaterThan(0);
    expect(dLarge).toBeGreaterThan(dSmall);
  });

  it('increases with disjoint/excess genes', () => {
    const base = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      conns: [
        { from: 1, to: 17, weight: 0, innovation: 0 },
        { from: 2, to: 17, weight: 0, innovation: 1 },
      ],
    });
    const oneExtra = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      conns: [
        { from: 1, to: 17, weight: 0, innovation: 0 },
        { from: 2, to: 17, weight: 0, innovation: 1 },
        { from: 3, to: 18, weight: 0, innovation: 2 },
      ],
    });
    const twoExtra = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      conns: [
        { from: 1, to: 17, weight: 0, innovation: 0 },
        { from: 2, to: 17, weight: 0, innovation: 1 },
        { from: 3, to: 18, weight: 0, innovation: 2 },
        { from: 4, to: 19, weight: 0, innovation: 3 },
      ],
    });
    expect(compatibilityDistance(base, oneExtra)).toBeGreaterThan(0);
    expect(compatibilityDistance(base, twoExtra)).toBeGreaterThan(compatibilityDistance(base, oneExtra));
  });

  it('is Infinity across creature kinds', () => {
    const fish = loneFish(1, 0.5);
    const plant = makeGenome('plant', {
      inputs: 5,
      outputs: 3,
      conns: [{ from: 1, to: 6, weight: 1, innovation: 0 }],
    });
    expect(compatibilityDistance(fish, plant)).toBe(Infinity);
  });

  it('the pinned threshold is 3.0', () => {
    expect(COMPATIBILITY_THRESHOLD).toBe(3.0);
  });
});

describe('stage2 SpeciesRegistry.assign', () => {
  it('is idempotent for an already-assigned genome', () => {
    const reg = new SpeciesRegistry();
    const g = loneFish(1, 0.5);
    const first = reg.assign(g);
    expect(first).toBeGreaterThan(0);
    expect(g.speciesId).toBe(first);
    expect(reg.assign(g)).toBe(first);
    expect(g.speciesId).toBe(first);
    // the duplicate assign did not create a second species
    expect(reg.roster().length).toBe(1);
    expect(reg.roster()[0].count).toBe(1);
  });

  it('similar genomes cluster into the founding species; a divergent genome founds a new one', () => {
    const reg = new SpeciesRegistry();
    const founder = loneFish(-4, 0.2);
    const similar = loneFish(-3.9, 0.6);   // distance 0.4*0.1/1 = 0.04
    const divergent = loneFish(4, 0.9);    // distance 0.4*8/1 = 3.2 >= 3.0
    const id1 = reg.assign(founder);
    expect(reg.assign(similar)).toBe(id1);
    expect(similar.speciesId).toBe(id1);
    const id2 = reg.assign(divergent);
    expect(id2).toBeGreaterThan(0);
    expect(id2).not.toBe(id1);
    expect(divergent.speciesId).toBe(id2);
  });

  it('roster counts match assignments and avgHue is the member mean', () => {
    const reg = new SpeciesRegistry();
    const g1 = loneFish(-4, 0.2);
    const g2 = loneFish(-3.9, 0.6); // joins g1's species
    const g3 = loneFish(4, 0.9);    // founds its own
    reg.assign(g1);
    reg.assign(g2);
    reg.assign(g3);
    const roster = reg.roster();
    expect(roster.length).toBe(2);
    expect(roster[0].id).toBe(1);
    expect(roster[0].count).toBe(2);
    expect(roster[0].avgHue).toBeCloseTo((0.2 + 0.6) / 2, 9);
    expect(roster[1].id).toBe(2);
    expect(roster[1].count).toBe(1);
    expect(roster[1].avgHue).toBeCloseTo(0.9, 9);
  });

  it('never merges genomes of different kinds even with identical structure', () => {
    const reg = new SpeciesRegistry();
    const fish = loneFish(1, 0.5);
    const plant = makeGenome('plant', {
      inputs: 5,
      outputs: 3,
      conns: [{ from: 1, to: 6, weight: 1, innovation: 0 }],
    });
    const fishId = reg.assign(fish);
    const plantId = reg.assign(plant);
    expect(plantId).not.toBe(fishId);
  });
});

describe('stage2 species retirement via world.speciesRoster', () => {
  it('an extinct species disappears from the roster once its members are gone', () => {
    // maxFish 1: an extinction control — with the survivor below MIN_FISH the
    // per-tick floor must not re-seed the species the test just drove extinct
    // (maxFish 0 would also cap-remove the surviving fish, so 1 is the floor-
    // proof fixture that still keeps fishA alive)
    const w = new World(101, { maxFish: 1 });
    // Same innovation, opposite extreme weights: distance 0.4*8/1 = 3.2 >= 3 -> separate species.
    const fishA = w.spawnFish(100, 100, loneFish(-4, 0.2));
    const fishB = w.spawnFish(500, 100, loneFish(4, 0.8));
    expect(fishA.genome.speciesId).toBeGreaterThan(0);
    expect(fishB.genome.speciesId).toBeGreaterThan(0);
    expect(fishB.genome.speciesId).not.toBe(fishA.genome.speciesId);
    expect(w.speciesRoster().length).toBe(2);

    fishB.energy = 0; // dies on the next step, leaving no member of its species
    w.step();
    expect(w.fish.length).toBe(1);
    const roster = w.speciesRoster();
    expect(roster.length).toBe(1);
    expect(roster[0].id).toBe(fishA.genome.speciesId);
    expect(roster[0].id).not.toBe(fishB.genome.speciesId);
    expect(roster[0].count).toBe(1);
    expect(roster[0].avgHue).toBeCloseTo(0.2, 9);
  });

  it('species ids are not reused after retirement', () => {
    // maxFish 1: an extinction control — no floor fish may join the roster
    const w = new World(103, { maxFish: 1 });
    const fishA = w.spawnFish(100, 100, loneFish(-4, 0.2));
    const fishB = w.spawnFish(500, 100, loneFish(4, 0.8));
    const retiredId = fishB.genome.speciesId;
    fishB.energy = 0;
    w.step();
    const newcomer = w.spawnFish(300, 200, loneFish(-3.8, 0.4)); // similar to A, not to B
    expect(newcomer.genome.speciesId).toBe(fishA.genome.speciesId);
    const rosterIds = w.speciesRoster().map((r) => r.id);
    expect(rosterIds).not.toContain(retiredId);
  });
});

describe('stage2 world species wiring (sanity within a live run)', () => {
  it('spawned plants and corals are assigned species ids too', () => {
    const w = new World(105);
    const p = w.spawnPlant(100, WORLD_H);
    const c = w.spawnCoral(300, WORLD_H - 6);
    expect(p.genome.speciesId).toBeGreaterThan(0);
    expect(c.genome.speciesId).toBeGreaterThan(0);
    expect(w.speciesRoster().reduce((sum, r) => sum + r.count, 0)).toBe(2);
  });
});
