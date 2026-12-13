/**
 * Diet-gate contract (round 12): the diet gene in [0,1] partitions the FISH
 * menu. Edibility gates — plants AND corals AND drifting seeds need
 * diet < 0.67; worms/dragonflies (food) and fish prey need diet > 0.33. An
 * omnivore (0.33 < diet <= 0.67) may eat every source but gains exactly HALF
 * of every transfer, and the target loses exactly that scaled amount (energy
 * is conserved). Fish bites on FISH deal damage only for every diet (no
 * energy transfer until a full kill; the kill reward is pinned in
 * round12.feeding). Round 13: a bitten herbivore/omnivore AUTOMATICALLY
 * counter-bites (its discounted cost is part of the victim ledger below);
 * see round13.defense for the full contract. Plants and corals have no diet
 * semantics at all: a diet 0 plant behaves exactly like a diet 1 plant.
 *
 * Each case puts a bite-ready fish (output bias pins the bite output high)
 * next to exactly one candidate target and measures the biter's energy delta
 * against a target-free control run of the same seed. Scale-match tuning
 * (round 13): a manual bite pays cBite * mass * (1 + 2 * biteForce) ONLY when
 * a real target is bitten — an inedible or absent target costs nothing and
 * sets no cooldown — so the target-free CONTROL pays basal only, and a
 * refused bite shows exactly the control's delta; an edible target adds the
 * (diet-scaled) transfer net of the attempt cost. Transfer cases
 * additionally run a TARGET-only control (same seed, target alone) and pin
 * the target's exact loss.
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
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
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

/** Biteable target kinds on the manual bite path (seeds are passive — round12). */
type TargetKind = 'worm' | 'dragonfly' | 'plant' | 'fish' | 'coral';

interface CaseSpec {
  /** Biter traits (diet required; size optional). */
  biter: Partial<TraitGenes>;
  target: TargetKind;
  /** For fish targets: the prey's size gene. */
  preySizeGene?: number;
  expected: BiteOutcome;
  /**
   * Fraction of the full 2x-attempt transfer this diet gains (1 for
   * herbivore/carnivore leanings, 0.5 inside the omnivore band).
   */
  gainScale?: number;
}

const FLOOR_TARGETS: readonly TargetKind[] = ['worm', 'plant', 'coral'];

function runCase(spec: CaseSpec): void {
  const isFloor = FLOOR_TARGETS.includes(spec.target);
  const run = (withTarget: boolean, withBiter: boolean) => {
    // maxFish = intended count (dummy + biter [+ prey]): the fish floor must
    // not fill the world with maintenance fish around the bite pair. The
    // target-only control runs fishless (maxFish 0) — a single tick of fish
    // presence cannot touch any grid the target economy reads.
    const w = new World(991, {
      ...QUIET,
      maxFish: withBiter ? (spec.target === 'fish' ? 3 : 2) : 0,
    });
    let biter: ReturnType<World['spawnFish']> | undefined;
    let target: ReturnType<World['spawnWorm']> | ReturnType<World['spawnPlant']> | ReturnType<World['spawnCoral']> | undefined;
    let victim: ReturnType<World['spawnFish']> | undefined;
    if (withBiter) {
      // the two default vents take ids 1 and 2, so a static parity dummy takes
      // id 3 and the biter (id 4, even) thinks on step 1 and bites that same step
      w.spawnFish(20, 20, fishGenome({}));
      biter = w.spawnFish(320, isFloor ? 0 : 180, fishGenome(spec.biter, { 28: 5 })); // output 28 = bite
      // floor targets (worm/plant/coral) need the biter resting exactly on its
      // bottom bound (groundY - size/2 - 1, the sim's own floor rest) so the
      // floor clamp never displaces it — any snap would bill the synthetic
      // speed as movement cost on top of basal + the bite attempt; mid-water
      // targets (fish prey, dragonflies) work at any depth
      if (isFloor) biter.y = w.groundY(320) - biter.size / 2 - 1;
      biter.energy = 0.5 * biter.maxEnergy;
    }
    if (withTarget) {
      if (spec.target === 'worm') target = w.spawnWorm(323);
      else if (spec.target === 'dragonfly') target = w.spawnDragonfly(323, 180);
      else if (spec.target === 'plant') target = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0 }));
      else if (spec.target === 'coral') target = w.spawnCoral(320, WORLD_H, coralGenome());
      else {
        victim = w.spawnFish(323, 180, fishGenome({ size: spec.preySizeGene }));
        victim.energy = 0.5 * victim.maxEnergy;
      }
    }
    const targetStart = target ? target.energy : 0;
    w.step();
    return { w, biter, target, victim, targetStart };
  };
  const fed = run(true, true);
  const control = run(false, true);
  const biter = fed.biter!;
  const start = 0.5 * biter.maxEnergy;
  const burn = basalCost(biter.mass, DT, DEFAULT_CONFIG);
  const biteCost = DEFAULT_CONFIG.cBite * biter.mass * (1 + 2 * biter.genome.traits.biteForce);
  const label = `(${spec.target}, diet ${spec.biter.diet})`;

  // Control: no target -> basal metabolism only. Round 13: a targetless bite
  // attempt pays NO cost and sets NO cooldown (the whiff regime is gone).
  expect(control.biter!.energy, `control burn ${label}`).toBeCloseTo(start - burn, 9);
  expect(control.biter!.cooldown, `no whiff cooldown ${label}`).toBe(0);

  const scale = spec.gainScale ?? 1;
  // target energies all exceed the transfer here, so the bite is capped at
  // 2x the attempt cost = cBite * mass * (1 + 2 * biteForce) * 2, scaled by
  // the diet gain (omnivores gain exactly half and the target loses exactly
  // the scaled amount) and, for plants only, the round-14 graze scale 0.6;
  // a refused bite transfers nothing
  const graze = spec.target === 'plant' ? 0.6 : 1;
  const transfer = spec.expected === 'transfer'
    ? Math.min(fed.targetStart, biteCost * 2.0 * scale * graze)
    : 0;

  if (spec.expected === 'transfer') {
    expect(biter.energy, `bite transfer ${label}`)
      .toBeCloseTo(start - burn - biteCost + transfer, 9);
  } else if (spec.expected === 'damage') {
    // fish bites deal damage only: the biter gains nothing
    expect(biter.energy, `damage-only bite ${label}`).toBeCloseTo(start - burn - biteCost, 9);
    // the victim took exactly the contract damage and lost no energy to the bite
    const damage = (2 + 8 * biter.genome.traits.biteForce) * (1 + biter.size / 32);
    expect(fed.victim!.wounds, `victim wounds ${label}`).toBeCloseTo(damage, 9);
    // round 13: the victim AUTOMATICALLY counter-bites (every victim here is a
    // diet-0 herbivore, off cooldown with energy left): it pays exactly HALF
    // the regular bite attempt cost on top of its own basal burn
    const defenseCost = 0.5 * DEFAULT_CONFIG.cBite * fed.victim!.mass
      * (1 + 2 * fed.victim!.genome.traits.biteForce);
    expect(fed.victim!.energy, `victim energy less the defensive cost ${label}`)
      .toBeCloseTo(
        0.5 * fed.victim!.maxEnergy
        - basalCost(fed.victim!.mass, DT, DEFAULT_CONFIG)
        - defenseCost,
        9,
      );
  } else {
    // a refused bite finds no target: no cost, no cooldown — exactly the control
    expect(biter.energy, `no bite ${label}`).toBeCloseTo(start - burn, 9);
    expect(biter.cooldown, `no cooldown on a refused bite ${label}`).toBe(0);
    if (fed.victim) expect(fed.victim.wounds, `no damage ${label}`).toBe(0);
  }

  // Non-fish targets: pin the target's exact loss against a same-seed
  // target-only control run (the target's own one-tick economy is identical
  // in both worlds — a single tick of fish presence touches no grid it reads).
  if (fed.target) {
    const bare = run(true, false);
    if (spec.target === 'worm' || spec.target === 'dragonfly') {
      // foods leak a fraction of their REMAINING energy per tick, so the
      // bitten food ends at control * (1 - transfer/start) exactly
      expect(fed.target.energy, `food target loss ${label}`)
        .toBeCloseTo(bare.target!.energy * (1 - transfer / fed.targetStart), 9);
    } else {
      // plants/corals gain and spend additively: the loss is exactly the transfer
      expect(bare.target!.energy - fed.target.energy, `flora target loss ${label}`)
        .toBeCloseTo(transfer, 9);
    }
  }
}

describe('diet: edibility matrix (bite outcome measured against a control)', () => {
  // herbivore (diet 0.1): flora only
  it('herbivore (diet 0.1) cannot bite worms (foods need diet > 0.33)', () => {
    runCase({ biter: { diet: 0.1 }, target: 'worm', expected: 'none' });
  });
  it('herbivore (diet 0.1) cannot bite dragonflies', () => {
    runCase({ biter: { diet: 0.1 }, target: 'dragonfly', expected: 'none' });
  });
  it('herbivore (diet 0.1) eats plants at the full 1.2x-attempt graze transfer', () => {
    runCase({ biter: { diet: 0.1 }, target: 'plant', expected: 'transfer', gainScale: 1 });
  });
  it('herbivore (diet 0.1) eats corals at the full 2x-attempt transfer', () => {
    runCase({ biter: { diet: 0.1 }, target: 'coral', expected: 'transfer', gainScale: 1 });
  });
  it('herbivore (diet 0.1) ignores smaller fish prey', () => {
    runCase({ biter: { diet: 0.1, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'none' });
  });

  // omnivore (diet 0.5): every source, exactly half the transfer
  it('omnivore (diet 0.5) eats worms at exactly half the full transfer', () => {
    runCase({ biter: { diet: 0.5 }, target: 'worm', expected: 'transfer', gainScale: 0.5 });
  });
  it('omnivore (diet 0.5) eats dragonflies at exactly half the full transfer', () => {
    runCase({ biter: { diet: 0.5 }, target: 'dragonfly', expected: 'transfer', gainScale: 0.5 });
  });
  it('omnivore (diet 0.5) eats plants at exactly half the 1.2x-attempt graze transfer', () => {
    runCase({ biter: { diet: 0.5 }, target: 'plant', expected: 'transfer', gainScale: 0.5 });
  });
  it('omnivore (diet 0.5) eats corals at exactly half the full transfer', () => {
    runCase({ biter: { diet: 0.5 }, target: 'coral', expected: 'transfer', gainScale: 0.5 });
  });
  it('omnivore (diet 0.5) damages smaller fish prey (damage only, no transfer)', () => {
    runCase({ biter: { diet: 0.5, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'damage' });
  });

  // carnivore (diet 0.9): foods and fish only
  it('carnivore (diet 0.9) eats worms at the full 2x-attempt transfer', () => {
    runCase({ biter: { diet: 0.9 }, target: 'worm', expected: 'transfer', gainScale: 1 });
  });
  it('carnivore (diet 0.9) eats dragonflies at the full 2x-attempt transfer', () => {
    runCase({ biter: { diet: 0.9 }, target: 'dragonfly', expected: 'transfer', gainScale: 1 });
  });
  it('carnivore (diet 0.9) cannot bite plants', () => {
    runCase({ biter: { diet: 0.9 }, target: 'plant', expected: 'none' });
  });
  it('carnivore (diet 0.9) cannot bite corals', () => {
    runCase({ biter: { diet: 0.9 }, target: 'coral', expected: 'none' });
  });
  it('carnivore (diet 0.9) damages smaller fish prey', () => {
    runCase({ biter: { diet: 0.9, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'damage' });
  });

  // band boundaries: the gates are strict inequalities at 0.33 and 0.67, the
  // gain band is the half-open (0.33, 0.67]
  it('diet exactly 0.33 is still a herbivore: full plant-graze transfer, foods and fish refused', () => {
    runCase({ biter: { diet: 0.33 }, target: 'plant', expected: 'transfer', gainScale: 1 });
    runCase({ biter: { diet: 0.33 }, target: 'worm', expected: 'none' });
    runCase({ biter: { diet: 0.33, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'none' });
  });

  it('diet exactly 0.67 is still an omnivore for gain: plants refused, worm at half transfer, fish damage', () => {
    runCase({ biter: { diet: 0.67 }, target: 'plant', expected: 'none' });
    runCase({ biter: { diet: 0.67 }, target: 'worm', expected: 'transfer', gainScale: 0.5 });
    runCase({ biter: { diet: 0.67, size: 0.5 }, target: 'fish', preySizeGene: 0, expected: 'damage' });
  });

  // the biter is size gene 0.5 (size 12 + 0.5*28 = 26, prey cap 19.5) so a
  // size gene 0 prey (size 12) fits the 0.75x prey size gate — an equal-size
  // fish (both 26) is correctly refused by the size gate, not the diet gate
  it('carnivore ignores prey larger than 0.75x its own size', () => {
    // biter size gene 1 -> size 40, prey cap 30; prey gene 0.9 -> size 37.2
    runCase({ biter: { diet: 0.9, size: 1 }, target: 'fish', preySizeGene: 0.9, expected: 'none' });
  });

  it('carnivore damages prey just inside the 0.75x size gate', () => {
    // biter size gene 1 -> size 40, prey cap 30; prey gene 0.5 -> size 26
    runCase({ biter: { diet: 0.9, size: 1 }, target: 'fish', preySizeGene: 0.5, expected: 'damage' });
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
