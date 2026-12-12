/**
 * Diet-gate contract (round 3): the diet gene in [0,1] partitions the FISH
 * menu — herbivore (< 0.33) bites plants, omnivore (0.33..0.67) bites both,
 * carnivore (> 0.67) bites fish prey. Food items are edible to everyone and
 * corals are edible to everyone; fish prey additionally requires
 * size <= 0.75 x predator size. Fish bites on FISH deal damage only (no
 * energy transfer until a full kill); bites on plants/corals/food transfer
 * energy. Plants and corals have no diet semantics at all: a diet 0 plant
 * behaves exactly like a diet 1 plant.
 *
 * Each case puts a bite-ready fish (output bias pins the bite output high)
 * next to exactly one candidate target and measures the biter's energy delta
 * against a target-free control run of the same seed. A bite attempt costs
 * cBite * mass * (1 + 2 * biteForce) whether or not it connects, so the
 * CONTROL also pays the bite cost; an inedible target shows the same delta as
 * the control, an edible one adds the transfer, and a fish target (damage
 * only) adds nothing.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { basalCost } from '../src/sim/energy';
import { bootstrapGenome } from '../src/sim/genetics';
import { makeInnovationTracker } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

function fishGenome(traits: Partial<TraitGenes>, outputBias: Record<number, number> = {}): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

function plantGenome(appearance: Partial<AppearanceGenes>, diet = 0): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 9; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, diet },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

function coralGenome(diet = 0): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'coral',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, diet },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };
/** Fish-free variant for worlds whose grid hashes must be attributable. */
const FISHLESS = { ...QUIET, maxFish: 0 };

/** What the bite attempt against the target should do. */
type BiteOutcome = 'none' | 'transfer' | 'damage';

interface CaseSpec {
  /** Biter traits (diet required; size optional). */
  biter: Partial<TraitGenes>;
  target: 'worm' | 'plant' | 'fish' | 'coral';
  /** For fish targets: the prey's size gene. */
  preySizeGene?: number;
  expected: BiteOutcome;
}

function runCase(spec: CaseSpec): void {
  const run = (withTarget: boolean): { biter: ReturnType<World['spawnFish']>; victim?: ReturnType<World['spawnFish']> } => {
    // maxFish = intended count (dummy + biter [+ prey]): the fish floor must
    // not fill the world with maintenance fish around the bite pair
    const w = new World(991, { ...QUIET, maxFish: spec.target === 'fish' ? 3 : 2 });
    // the two default vents take ids 1 and 2, so a static parity dummy takes
    // id 3 and the biter (id 4, even) thinks on step 1 and bites that same step
    w.spawnFish(20, 20, fishGenome({}));
    // floor targets (worm/plant/coral) need the biter near the sea floor;
    // mid-water targets (fish prey) work at any depth
    const biterY = spec.target === 'worm' || spec.target === 'plant' || spec.target === 'coral'
      ? w.groundY(320) - 5
      : 180;
    const biter = w.spawnFish(320, biterY, fishGenome(spec.biter, { 28: 5 })); // output 28 = bite
    biter.energy = 0.5 * biter.maxEnergy;
    let victim: ReturnType<World['spawnFish']> | undefined;
    if (withTarget) {
      if (spec.target === 'worm') w.spawnWorm(323);
      else if (spec.target === 'plant') w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0 }));
      else if (spec.target === 'coral') w.spawnCoral(320, WORLD_H, coralGenome());
      else {
        victim = w.spawnFish(323, 180, fishGenome({ size: spec.preySizeGene }));
        victim.energy = 0.5 * victim.maxEnergy;
      }
    }
    w.step();
    return { biter, victim };
  };
  const { biter: withTarget, victim } = run(true);
  const { biter: control } = run(false);
  const start = 0.5 * withTarget.maxEnergy;
  const burn = basalCost(withTarget.mass, DT, DEFAULT_CONFIG);
  const biteCost = DEFAULT_CONFIG.cBite * withTarget.mass * (1 + 2 * withTarget.genome.traits.biteForce);
  const label = `(${spec.target}, diet ${spec.biter.diet})`;

  // Control: no target -> basal metabolism plus the connect-or-not bite cost.
  expect(control.energy, `control burn ${label}`).toBeCloseTo(start - burn - biteCost, 9);

  if (spec.expected === 'transfer') {
    // target energies all exceed the transfer here, so the bite is exactly
    // capped at 2x the attempt cost = cBite * mass * (1 + 2 * biteForce) * 2
    // (big-world round: the successful-bite transfer was doubled from 1.5x)
    const transfer = DEFAULT_CONFIG.cBite * withTarget.mass
      * (1 + 2 * withTarget.genome.traits.biteForce) * 2.0;
    expect(withTarget.energy, `bite transfer ${label}`)
      .toBeCloseTo(start - burn - biteCost + transfer, 9);
  } else if (spec.expected === 'damage') {
    // fish bites deal damage only: the biter gains nothing
    expect(withTarget.energy, `damage-only bite ${label}`).toBeCloseTo(start - burn - biteCost, 9);
    // the victim took exactly the contract damage and lost no energy to the bite
    const damage = (2 + 8 * withTarget.genome.traits.biteForce) * (1 + withTarget.size / 32);
    expect(victim!.wounds, `victim wounds ${label}`).toBeCloseTo(damage, 9);
    expect(victim!.energy, `victim energy untouched ${label}`)
      .toBeCloseTo(0.5 * victim!.maxEnergy - basalCost(victim!.mass, DT, DEFAULT_CONFIG), 9);
  } else {
    expect(withTarget.energy, `no bite ${label}`).toBeCloseTo(start - burn - biteCost, 9);
    if (victim) expect(victim.wounds, `no damage ${label}`).toBe(0);
  }
}

describe('diet: edibility matrix (bite outcome measured against a control)', () => {
  for (const [label, diet] of [['herbivore', 0.1], ['omnivore', 0.5], ['carnivore', 0.9]] as const) {
    it(`${label} (diet ${diet}) eats worms (all food items are edible)`, () => {
      runCase({ biter: { diet }, target: 'worm', expected: 'transfer' });
    });
    it(`${label} (diet ${diet}) eats corals (corals are edible to everyone)`, () => {
      runCase({ biter: { diet }, target: 'coral', expected: 'transfer' });
    });
    it(`${label} (diet ${diet}) ${diet < 0.67 ? 'eats' : 'rejects'} plants`, () => {
      runCase({ biter: { diet }, target: 'plant', expected: diet < 0.67 ? 'transfer' : 'none' });
    });
    // the biter is size gene 0.5 (size 13, prey cap 9.75) so a size gene 0
    // prey (size 6) fits the 0.75x prey size gate — an equal-size fish
    // (both size 6) is correctly refused by the size gate, not the diet gate
    it(`${label} (diet ${diet}) ${diet > 0.33 ? 'damages' : 'ignores'} smaller fish prey`, () => {
      runCase({
        biter: { diet, size: 0.5 },
        target: 'fish',
        preySizeGene: 0,
        expected: diet > 0.33 ? 'damage' : 'none',
      });
    });
  }

  it('diet exactly 0.33 is not yet carnivore enough to damage fish prey', () => {
    runCase({ biter: { diet: 0.33, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'none' });
  });

  it('carnivore ignores prey larger than 0.75x its own size', () => {
    // biter size gene 1 -> size 20, prey cap 15; prey gene 0.9 -> size 18.6
    runCase({ biter: { diet: 0.9, size: 1 }, target: 'fish', preySizeGene: 0.9, expected: 'none' });
  });

  it('carnivore damages prey just inside the 0.75x size gate', () => {
    // biter size gene 1 -> size 20, prey cap 15; prey gene 0.5 -> size 13
    runCase({ biter: { diet: 0.9, size: 1 }, target: 'fish', preySizeGene: 0.5, expected: 'damage' });
  });

  it('diet exactly 0.67 no longer eats plants', () => {
    runCase({ biter: { diet: 0.67 }, target: 'plant', expected: 'none' });
  });
});

describe('diet: plants and corals have no diet semantics', () => {
  it('two same-seed worlds with a diet-0 vs diet-1 plant stay bit-identical', () => {
    const a = new World(211, FISHLESS); // no floor fish: the grids stay attributable
    const b = new World(211, FISHLESS);
    a.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0.5, surface: 0.5 }, 0));
    b.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0.5, surface: 0.5 }, 1));
    for (let t = 0; t < 600; t++) { a.step(); b.step(); }
    expect(a.stateHash()).toBe(b.stateHash());
    expect([...a.ambient.values]).toEqual([...b.ambient.values]);
    expect([...a.ground.values]).toEqual([...b.ground.values]);
  });

  it('two same-seed worlds with a diet-0 vs diet-1 coral stay bit-identical', () => {
    const a = new World(212, FISHLESS);
    const b = new World(212, FISHLESS);
    a.spawnCoral(320, WORLD_H, coralGenome(0));
    b.spawnCoral(320, WORLD_H, coralGenome(1));
    for (let t = 0; t < 600; t++) { a.step(); b.step(); }
    expect(a.stateHash()).toBe(b.stateHash());
    expect([...a.ambient.values]).toEqual([...b.ambient.values]);
    expect([...a.ground.values]).toEqual([...b.ground.values]);
  });
});

describe('diet: bootstrap priors centre fish diets on omnivory', () => {
  it('the mean bootstrap fish diet is 0.5 (neutral), not herbivore- or carnivore-shifted', () => {
    const rng = makeRng(2024);
    const tracker = makeInnovationTracker();
    const N = 200;
    let sum = 0;
    for (let i = 0; i < N; i++) {
      const g = bootstrapGenome('fish', rng, tracker);
      expect(g.traits.diet).toBeGreaterThanOrEqual(0);
      expect(g.traits.diet).toBeLessThanOrEqual(1);
      sum += g.traits.diet;
    }
    const mean = sum / N;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.55);
  });

  it('fully random genomes still spread the full diet range (the 30% diversity share)', () => {
    const rng = makeRng(7);
    const tracker = makeInnovationTracker();
    const diets: number[] = [];
    for (let i = 0; i < 100; i++) diets.push(bootstrapGenome('fish', rng, tracker).traits.diet);
    expect(Math.min(...diets)).toBeLessThan(0.2);
    expect(Math.max(...diets)).toBeGreaterThan(0.8);
  });
});
