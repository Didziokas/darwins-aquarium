/**
 * Round-12 reproduction contract (fish):
 *
 * - `young` gene -> litter size 2 + round(young * 2) = 2..4 children per
 *   birth, all spawned in the same step; the `offspring` stat increments by
 *   the whole (room-clamped) litter. The first child is an exact clone of the
 *   spawning parent; the rest take the normal recombined/mutated path.
 * - `reproEnergy` gene -> invest fraction 0.2 + 0.4 * reproEnergy of the
 *   parent's ADULT maxEnergy (20%..60%); the parent pays invest + cRepro*mass
 *   and must be able to afford the whole cost or nothing happens.
 * - The children split exactly 0.9 * invest as their total endowment, shared
 *   evenly and clamped only by each child's own (adult) maxEnergy. The clamp
 *   is unreachable through natural reproduction (a child's capacity derives
 *   from the same genes as the parent's; a single GENE_MUTATE_SD=0.05 mutation
 *   round cannot shrink adult size by the required >26% — probed over 400
 *   seeds, tmp/probes/round12-clamp-probe.test.ts), so the split is exact.
 * - Newborns are born at half the parent's CURRENT size (birthSize) and grow
 *   linearly to adultSize over the first 10 s; maxEnergy is the ADULT
 *   capacity from birth and never changes during growth.
 * - Manual cursor spawns and floor immigrants are born ADULT with parentId -1.
 * - Adult fish size spans [12, 48] px (12 + size*28 + biteForce*8).
 * - World: 2560x1440 with ambientCell 32 / groundCell 16; the sea floor stays
 *   inside the [1168, 1392] terrain band.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { basalCost } from '../src/sim/energy';
import { IO } from '../src/sim/genome';
import type { Genome, TraitGenes, AppearanceGenes } from '../src/sim/genome';
import { makeFish } from '../src/sim/entities/fish';
import { makeRng } from '../src/core/rng';
import type { Fish } from '../src/core/types';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

type Conn = [from: number, to: number, weight: number];

/** Hand-built fish genome: inputs 1..25, outputs 26..30; output 29 = reproduce. */
function fishGenome(traits: Partial<TraitGenes>, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i < 26 + IO.fish.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: 0 });
  }
  return {
    type: 'fish', nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

/**
 * Reproducer rig: parity dummy (id 3) makes the parent (id 4) think on step 1;
 * energyFrac -> reproduce (weight 10) fires at any energy fraction; maxFish is
 * sized for the intended litter and minFish 0 keeps the floor out.
 */
function reproWorld(seed: number, maxFish: number): { w: World; spawnParent: (traits: Partial<TraitGenes>) => Fish } {
  const w = new World(seed, {
    ...QUIET, maxFish, minFish: 0, maxPlants: 0, maxCorals: 0,
  });
  for (const v of [...w.vents]) w.removeVent(v.id);
  w.spawnFish(20, 20, fishGenome({})); // parity dummy
  const spawnParent = (traits: Partial<TraitGenes>): Fish =>
    w.spawnFish(320, 180, fishGenome({ repro: 0, ...traits }, [[11, 29, 10]]));
  return { w, spawnParent };
}

describe('round12 repro: young gene -> litter 2..4', () => {
  it('scores a short-lived parent once after its surviving young mature, even across a save', () => {
    const { w, spawnParent } = reproWorld(313, 4);
    const parent = spawnParent({ mutation: 0 });
    parent.energy = 0.9 * parent.maxEnergy;
    parent.foodEnergy = 12;
    w.step();
    const [survivor, lost] = w.fish.filter(f => f.parentId === parent.id);
    parent.energy = lost.energy = 0;
    survivor.foodEnergy = 1;
    survivor.energy = survivor.maxEnergy;
    survivor.reproCooldown = 2000;
    w.step();
    expect(w.elites.flat()).toHaveLength(0);
    expect(w.broods.get(parent.id)?.pending).toHaveLength(1);
    const copy = deserializeWorld(serializeWorld(w));
    for (const tank of [w, copy]) {
      while (tank.tick < 600) tank.step();
      expect(tank.broodElites.flat().filter(e => e.score > 0)).toHaveLength(0);
      tank.step();
      const earned = tank.broodElites[0].filter(e => e.score > 0);
      expect(earned).toHaveLength(1);
      expect(earned[0].genome.nodes).toEqual(parent.genome.nodes);
      expect(earned[0].score).toBeGreaterThan(46);
      expect(tank.broods.has(parent.id)).toBe(false);
    }
    // Compare after both fixture genomes have gone through save normalization.
    expect(copy.broodElites).toEqual(deserializeWorld(serializeWorld(w)).broodElites);
  });

  it('discards a failed brood when the last juvenile is removed by a cap edit', () => {
    const { w, spawnParent } = reproWorld(314, 4);
    const parent = spawnParent({});
    parent.energy = 0.9 * parent.maxEnergy;
    parent.foodEnergy = 12;
    w.step();
    expect(w.broods.get(parent.id)?.pending).toHaveLength(2);
    w.config.maxFish = 0;
    w.enforcePopulationCaps();
    expect(w.broods.size).toBe(0);
    expect(w.broodElites.flat()).toHaveLength(0);
  });
  // litter = 2 + Math.round(clamp(young, 0, 1) * 2)
  const CASES: [young: number, litter: number][] = [
    [0, 2], [0.2, 2], [0.4, 3], [0.6, 3], [1, 4],
  ];

  for (const [young, litter] of CASES) {
    it(`young ${young} births a litter of ${litter} in one step and offspring += ${litter}`, () => {
      const { w, spawnParent } = reproWorld(3100 + Math.round(young * 10), 2 + litter);
      const parent = spawnParent({ young });
      parent.energy = 0.9 * parent.maxEnergy;
      w.step();
      expect(w.fish, 'dummy + parent + the whole litter').toHaveLength(2 + litter);
      expect(parent.offspring, 'offspring increments by the litter').toBe(litter);
      const children = w.fish.filter((f) => f.parentId === parent.id);
      expect(children).toHaveLength(litter);
      expect(parent.offspringEnergy).toBeCloseTo(children.reduce((sum, child) => sum + child.energy, 0), 9);
      for (const c of children) {
        expect(c.parentId).toBe(parent.id);
        expect(c.id, 'children are distinct fish').not.toBe(parent.id);
      }
      expect(new Set(children.map((c) => c.id)).size).toBe(litter);
      // exactly the first child is an exact genome clone of the spawning parent
      const clone = children.filter(
        (c) => JSON.stringify(c.genome) === JSON.stringify(parent.genome),
      );
      expect(clone, 'one child is an exact clone of the parent').toHaveLength(1);
      expect(clone[0]).toBe(children[0]);
    });
  }

  it('mutation 0 makes the whole litter exact clones of the parent', () => {
    const { w, spawnParent } = reproWorld(3117, 6);
    const parent = spawnParent({ young: 1, mutation: 0 });
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    const children = w.fish.filter((f) => f.parentId === parent.id);
    expect(children).toHaveLength(4);
    for (const c of children) {
      expect(JSON.stringify(c.genome), `child ${c.id}`).toBe(JSON.stringify(parent.genome));
    }
  });

  it('a litter is clipped by the fish cap: only the remaining room spawns, offspring += room', () => {
    // dummy + parent + 2 room: a litter-4 breeder spawns exactly the room
    const { w, spawnParent } = reproWorld(3107, 4);
    const parent = spawnParent({ young: 1, reproEnergy: 0.5 });
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    expect(w.fish).toHaveLength(4); // the cap holds
    expect(parent.offspring, 'offspring increments by the SPAWNED children').toBe(2);
    expect(parent.offspringEnergy).toBeCloseTo(0.36 * parent.maxEnergy, 9);
    expect(w.fish.filter((f) => f.parentId === parent.id)).toHaveLength(2);
  });
});

describe('round12 repro: reproEnergy -> invest 20..60% of ADULT maxEnergy', () => {
  // invest = maxEnergy * (0.2 + 0.4 * reproEnergy); the parent pays
  // invest + cRepro * mass on the birth tick (basal only otherwise)
  const CASES: [reproEnergy: number, investFrac: number][] = [
    [0, 0.2], [0.25, 0.3], [0.5, 0.4], [1, 0.6],
  ];

  for (const [reproEnergy, frac] of CASES) {
    it(`reproEnergy ${reproEnergy} invests ${frac} of adult maxEnergy; parent pays invest + cRepro*mass`, () => {
      const { w, spawnParent } = reproWorld(3200 + Math.round(reproEnergy * 10), 3);
      const parent = spawnParent({ young: 0, reproEnergy });
      parent.energy = 0.9 * parent.maxEnergy;
      const energyBefore = parent.energy;
      const mass = parent.mass;
      w.step();
      const child = w.fish.find((f) => f.parentId === parent.id);
      expect(child, 'the child was born').toBeDefined();
      const invest = frac * parent.maxEnergy;
      // ledger: basal metabolism, then invest + cRepro * mass (lastSpeed 0 on
      // the birth tick keeps the movement term at zero)
      expect(parent.energy).toBeCloseTo(
        energyBefore
        - basalCost(mass, DT, DEFAULT_CONFIG)
        - invest
        - DEFAULT_CONFIG.cRepro * mass,
        6,
      );
      expect(parent.reproCooldown).toBe(600);
      expect(parent.cooldown).toBe(0);
    });
  }

  it('a parent that cannot afford the full invest + cRepro cost spawns nothing and pays nothing', () => {
    // reproEnergy 1 -> cost = 0.6*maxEnergy + cRepro*mass; an energy level
    // above the repro threshold (0.25*max) but below the cost is blocked
    const { w, spawnParent } = reproWorld(3301, 3);
    const parent = spawnParent({ young: 0, reproEnergy: 1 });
    parent.energy = 0.5 * parent.maxEnergy; // above threshold, below cost
    const energyBefore = parent.energy;
    w.step();
    expect(w.fish, 'no child without the full provision').toHaveLength(2);
    expect(parent.offspring).toBe(0);
    expect(parent.reproCooldown, 'the blocked birth never set a cooldown').toBe(0);
    expect(parent.energy, 'basal only').toBeCloseTo(energyBefore - basalCost(parent.mass, DT, DEFAULT_CONFIG), 9);
  });
});

describe('round12 repro: the litter splits exactly 0.9 * invest', () => {
  it('a litter of 4 splits 0.9*invest evenly; each share is clamped only by the child maxEnergy', () => {
    const { w, spawnParent } = reproWorld(3401, 6);
    const parent = spawnParent({ young: 1, reproEnergy: 0.5, size: 0.5 });
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    const children = w.fish.filter((f) => f.parentId === parent.id);
    expect(children).toHaveLength(4);
    const invest = 0.4 * parent.maxEnergy; // reproEnergy 0.5
    const share = 0.9 * invest / 4;
    const total = children.reduce((s, c) => s + c.energy, 0);
    expect(total, 'the children split exactly 0.9 * invest').toBeCloseTo(0.9 * invest, 6);
    for (const c of children) {
      // clamped only by the child's own adult maxEnergy; under natural
      // reproduction a single mutation round cannot shrink a child's capacity
      // below its share (see the module header), so the pin holds exactly
      expect(c.energy, `child ${c.id}`).toBeCloseTo(Math.min(c.maxEnergy, share), 9);
      expect(c.maxEnergy, 'the child holds the ADULT capacity from birth')
        .toBeCloseTo(DEFAULT_CONFIG.storagePerMass * c.adultSize * c.adultSize * 0.01, 9);
    }
  });
});

describe('round12 repro: newborns grow linearly to adultSize over 10 s', () => {
  it('birthSize = 0.5 * parent.size; midpoint at 5 s; adultSize at 10 s; maxEnergy constant', () => {
    const { w, spawnParent } = reproWorld(3501, 3);
    const parent = spawnParent({ young: 0, reproEnergy: 0.5, size: 0.5 });
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    const child = w.fish.find((f) => f.parentId === parent.id)!;
    expect(child).toBeDefined();
    // birth sample (age 0): half the parent's current size, no growth yet
    expect(child.age).toBe(0);
    expect(child.birthSize, 'birthSize is half the parent size').toBeCloseTo(0.5 * parent.size, 12);
    expect(child.size, 'the newborn has not grown yet').toBeCloseTo(child.birthSize, 12);
    expect(child.adultSize).toBeGreaterThan(child.birthSize);
    const adult = child.adultSize;
    const birth = child.birthSize;
    const maxEnergy0 = child.maxEnergy;

    // keep the child alive and fed; sample at 5 s (300 ticks)
    for (let t = 0; t < 300; t++) {
      child.energy = child.maxEnergy;
      w.step();
    }
    expect(child.age).toBeCloseTo(5, 9);
    expect(child.size, 'linear growth midpoint at 5 s').toBeCloseTo(birth + (adult - birth) * 0.5, 9);
    expect(child.maxEnergy, 'maxEnergy is the adult capacity throughout').toBe(maxEnergy0);

    // sample at 10 s (600 ticks): growth stops at adultSize. The last growth
    // tick is the one whose post-increment age is still < 10, so the final
    // size sits within one tick's worth of the ramp from adultSize.
    for (let t = 0; t < 300; t++) {
      child.energy = child.maxEnergy;
      w.step();
    }
    expect(child.age).toBeCloseTo(10, 9);
    expect(child.size, 'grown to adultSize at 10 s')
      .toBeGreaterThanOrEqual(adult - (adult - birth) / 300 - 1e-9);
    expect(child.size).toBeLessThanOrEqual(adult + 1e-9);
    expect(child.maxEnergy).toBe(maxEnergy0);

    // growth is over: 60 more ticks do not move the size
    const grown = child.size;
    for (let t = 0; t < 60; t++) {
      child.energy = child.maxEnergy;
      w.step();
    }
    expect(child.size, 'no growth past 10 s').toBe(grown);
    expect(child.mass, 'mass follows the grown size').toBeCloseTo(grown * grown * 0.01, 12);
  });
});

describe('round12 repro: manual and immigrant spawns are adults', () => {
  it('a manual spawnFish is born adult at full capacity with parentId -1', () => {
    const w = new World(3601, { ...QUIET, maxFish: 2, minFish: 0, maxPlants: 0, maxCorals: 0 });
    const f = w.spawnFish(320, 180, fishGenome({ size: 0.5 }));
    expect(f.parentId).toBe(-1);
    expect(f.birthSize, 'no birthSize: spawned adult').toBeCloseTo(f.adultSize, 12);
    expect(f.size).toBeCloseTo(f.adultSize, 12);
    expect(f.mass).toBeCloseTo(f.adultSize * f.adultSize * 0.01, 12);
    expect(f.maxEnergy).toBeCloseTo(DEFAULT_CONFIG.storagePerMass * f.adultSize * f.adultSize * 0.01, 9);
  });

  it('a floor immigrant swims in as an adult with parentId -1', () => {
    const w = new World(3602, { ...QUIET, maxFish: 8, minFish: 0, maxPlants: 0, maxCorals: 0 });
    const immigrant = w.spawnImmigrantFish();
    expect(immigrant.parentId).toBe(-1);
    expect(immigrant.birthSize).toBeCloseTo(immigrant.adultSize, 12);
    expect(immigrant.size).toBeCloseTo(immigrant.adultSize, 12);
  });
});

describe('round12 repro: adult fish size bounds 12..48', () => {
  it('makeFish spans 12 (size 0, bf 0) to 48 (size 1, bf 1) px', () => {
    const min = makeFish(1, 100, 100, fishGenome({ size: 0, biteForce: 0 }), makeRng(1));
    const max = makeFish(2, 100, 100, fishGenome({ size: 1, biteForce: 1 }), makeRng(1));
    expect(min.adultSize).toBeCloseTo(12, 12);
    expect(max.adultSize).toBeCloseTo(48, 12);
    expect(min.mass).toBeCloseTo(12 * 12 * 0.01, 12);
    expect(max.mass).toBeCloseTo(48 * 48 * 0.01, 12);
  });

  it('world-spawned fish never leave the [12, 48] adult band (trait extremes through the factory)', () => {
    const w = new World(3603, { ...QUIET, maxFish: 2, minFish: 0, maxPlants: 0, maxCorals: 0 });
    for (const [size, bf] of [[0, 0], [1, 1], [0.37, 0.62]] as const) {
      const f = w.spawnFish(320, 180, fishGenome({ size, biteForce: bf }));
      const expected = 12 + size * 28 + bf * 8;
      expect(f.adultSize, `size ${size} bf ${bf}`).toBeCloseTo(expected, 12);
      expect(f.adultSize).toBeGreaterThanOrEqual(12);
      expect(f.adultSize).toBeLessThanOrEqual(48);
    }
  });
});

describe('round12 world: dimensions, grid cells and terrain band', () => {
  it('the world is 2560x1440 with ambientCell 32 and groundCell 16', () => {
    expect(WORLD_W).toBe(2560);
    expect(WORLD_H).toBe(1440);
    expect(DEFAULT_CONFIG.ambientCell).toBe(32);
    expect(DEFAULT_CONFIG.groundCell).toBe(16);
  });

  it('the sea floor stays inside the [1168, 1392] terrain band for every sampled seed', () => {
    for (const seed of [1, 777, 12345, 20261212, 424242]) {
      const w = new World(seed);
      for (let x = 0; x <= WORLD_W; x += 8) {
        const y = w.groundY(x);
        expect(y, `seed ${seed} groundY(${x})`).toBeGreaterThanOrEqual(1168);
        expect(y, `seed ${seed} groundY(${x})`).toBeLessThanOrEqual(1392);
      }
    }
  });
});
