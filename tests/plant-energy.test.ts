/**
 * Plant energy economy (round-3 + big-world round + round-19/20 two-resource
 * model): photosynthesis gain is clamped at maxEnergy, the appearance.surface
 * gene multiplies the photo gain by (0.5 + surface), spore reproduction
 * charges the parent a density-dependent share of the child provision
 * (plantSporeFraction of the CHILD's maxEnergy; sparse stands pay less) plus
 * one cRepro*parent.mass charge AND the child's ground-nutrient establishment
 * endowment (SEED_NUTRIENT_ENDOW of the child's nutrientMax), plant mass for
 * upkeep scales with the CURRENTLY BUILT height (not the genetic maxHeight),
 * and plant lifespans map to 3600..9000 s (3600 + lifespan * 5400, 10x the
 * round-3 range).
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
  anchor: 0.5,
};

function plantGenome(traits: Partial<TraitGenes>, appearance: Partial<AppearanceGenes>): Genome {
  // round-19 IO: plant inputs 1..8, outputs 9..12
  const nodes = [];
  for (let i = 1; i <= 8; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 9; i <= 12; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

function plantMass(p: { height: number; genome: Genome }): number {
  // round-20: mass scales with the CURRENTLY BUILT height, not maxHeight
  return p.height * (0.4 + p.genome.appearance.bushiness * 0.6);
}

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

describe('plant energy: clamped at maxEnergy', () => {
  it('a full-energy plant in bright light never exceeds maxEnergy', { timeout: 30_000 }, () => {
    const w = new World(5, QUIET);
    // bushiness 1 -> maxHeight 360, maxEnergy 16*360 = 5760
    const p = w.spawnPlant(320, WORLD_H, plantGenome({ lifespan: 1 }, { bushiness: 1 }));
    p.energy = p.maxEnergy;
    for (let t = 0; t < 600; t++) {
      w.step();
      expect(p.energy, `tick ${t}`).toBeLessThanOrEqual(p.maxEnergy + 1e-9);
      expect(p.energy).toBeGreaterThanOrEqual(0);
    }
  });

  it('photosynthesis plus uptake cannot push a plant past maxEnergy in one step', () => {
    const w = new World(5, QUIET);
    const p = w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 1, surface: 1 }));
    p.energy = p.maxEnergy - 1e-6;
    w.ambient.values.fill(0);
    w.step();
    expect(p.energy).toBeLessThanOrEqual(p.maxEnergy + 1e-9);
  });
});

describe('plant energy: surface gene multiplies the photo gain', () => {
  // Net one-step delta = photoGain(surface) - basalCost(mass); the basal cost
  // is identical for both surface values, so the pure photo gain is
  // recoverable exactly and its ratio must be (0.5+s2)/(0.5+s1).
  function netDelta(surface: number): { net: number; cost: number } {
    const w = new World(31, QUIET);
    const p = w.spawnPlant(320, WORLD_H, plantGenome(
      { efficiency: 0.5 },
      { bushiness: 0.5, surface },
    ));
    p.energy = 0;
    w.ambient.values.fill(0); // isolate photosynthesis from nutrient uptake
    const before = p.energy;
    w.step();
    const cost = DEFAULT_CONFIG.plantBasal * Math.pow(plantMass(p), 0.75) * DT;
    return { net: p.energy - before, cost };
  }

  it('surface 1 photosynthesizes exactly 3x the gain of surface 0', () => {
    const low = netDelta(0);
    const high = netDelta(1);
    const gainLow = low.net + low.cost;
    const gainHigh = high.net + high.cost;
    expect(gainLow).toBeGreaterThan(0);
    expect(gainHigh / gainLow).toBeCloseTo(1.5 / 0.5, 9);
  });

  it('photosynthesis gain matches the contract formula for a hand-computed plant', () => {
    const w = new World(37, QUIET);
    const bush = 0.5;
    const surface = 0.25;
    const eff = 0.5;
    const p = w.spawnPlant(320, WORLD_H, plantGenome(
      { efficiency: eff },
      { bushiness: bush, surface },
    ));
    p.energy = 0;
    w.ambient.values.fill(0);
    const expected = DEFAULT_CONFIG.photo
      * (0.5 + bush)
      * (0.5 + surface)
      * Math.min(2.2, 0.45 + p.height / 180) // round-19: 0.45 floor on the crown term
      * Math.exp(-DEFAULT_CONFIG.kLight * (p.y - p.height) / WORLD_H) * DEFAULT_CONFIG.light
      * p.brain.efficiency // computed brain efficiency, not the legacy trait
      * DT;
    const cost = DEFAULT_CONFIG.plantBasal * Math.pow(plantMass(p), 0.75) * DT;
    const before = p.energy;
    w.step();
    // energy starts at 0 so the maxEnergy clamp is inactive for the gain
    expect(p.energy - before).toBeCloseTo(expected - cost, 12);
  });
});

describe('plant reproduction: spore parent pays a density-dependent provision + cRepro * mass + nutrient endowment', () => {
  it('reproducing parent ends its think tick at energy - basal ticks - discounted provision - cRepro * mass', () => {
    // light 0 kills photosynthesis so the ledger is basal cost only;
    // maxFish 0 keeps the fish floor from grazing the parent/child
    const w = new World(53, { ...QUIET, light: 0, maxFish: 0 });
    // energyFrac (input 2) -> reproduce (output node 10; round-19 id shift)
    const nodes = [
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, type: 'input' as const, bias: 0 })),
      ...[9, 10, 11, 12].map((id) => ({ id, type: 'output' as const, bias: 0 })),
    ];
    const g: Genome = {
      type: 'plant',
      nodes,
      connections: [{ innovation: 0, from: 2, to: 10, weight: 10, enabled: true }],
      traits: { ...ZERO_TRAITS },
      appearance: { ...ZERO_APPEARANCE },
      speciesId: 0,
    };
    const parent = w.spawnPlant(320, WORLD_H, g);
    parent.age = 60; // mature parent for the spore cost ledger
    const e0 = parent.maxEnergy; // above any repro threshold
    parent.energy = e0;
    const n0 = parent.nutrient; // fresh spawn: half the nutrient pool banked
    // plants think every 6th tick staggered by id: run until it reproduced
    for (let t = 0; t < 6 && w.plants.length < 2; t++) w.step();
    expect(w.plants.length).toBe(2);
    const child = w.plants.find((p) => p !== parent)!;
    // provision = plantSporeFraction * CHILD.maxEnergy (the child's genome is
    // a mutated clone, so read its own maxEnergy rather than assuming the
    // parent's); the child starts life holding exactly that provision
    const provision = DEFAULT_CONFIG.plantSporeFraction * child.maxEnergy;
    expect(child.energy).toBeCloseTo(provision, 9);
    // round-19 two-resource model: the child also banks the ground-nutrient
    // establishment endowment (SEED_NUTRIENT_ENDOW of ITS nutrientMax)
    const endow = 0.08 * child.nutrientMax;
    expect(child.nutrient).toBeCloseTo(endow, 9);
    // sparse-stand aid: with one plant in the world the parent pays only
    // (1 - 0.75*(1 - 1/64)) of the provision; dense stands pay in full.
    const sparse = 1 - 1 / 64;
    const paidProvision = provision * (1 - 0.75 * sparse);
    const paidEndow = endow * (1 - 0.75 * sparse);
    // parent ledger: basal once per elapsed tick (step 5 before step 7), then
    // the discounted provision + one cRepro * parent.mass charge on
    // reproduction (step 7); the nutrient pool pays exactly the discounted
    // endowment (uptake is 0 with light 0? no — uptake runs on the ground
    // grid, not light: the world starts with an empty ground grid and the
    // vent adds ground nutrient each tick, so track the exact delta instead)
    const k = w.tick;
    const cost = DEFAULT_CONFIG.plantBasal * Math.pow(plantMass(parent), 0.75) * DT;
    expect(parent.energy).toBeCloseTo(
      e0 - k * cost - paidProvision - DEFAULT_CONFIG.cRepro * plantMass(parent),
      9,
    );
    // the nutrient ledger, exact: the ground grid starts empty and the vents
    // sit far away, so the parent's uptake is 0 over these k ticks; the pool
    // pays the discounted endowment plus PLANT_NUTRIENT_UPKEEP per tick
    const nutrientUpkeep = 0.0033 * Math.pow(plantMass(parent), 0.75) * DT;
    expect(parent.nutrient).toBeCloseTo(n0 - paidEndow - k * nutrientUpkeep, 12);
  });

  it('plant lifespan maps to 3600..9000 s (3600 + lifespan*5400)', () => {
    // big-world round: 10x the round-3 range (was 360..900); gene maximum
    // 1 -> 3600 + 5400 = 9000.
    const w = new World(59, QUIET);
    const low = w.spawnPlant(100, WORLD_H, plantGenome({ lifespan: 0 }, {}));
    const high = w.spawnPlant(200, WORLD_H, plantGenome({ lifespan: 1 }, {}));
    expect(low.lifespan).toBe(3600);
    expect(high.lifespan).toBe(9000);
  });
});
