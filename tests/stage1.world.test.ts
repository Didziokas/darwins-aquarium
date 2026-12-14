import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import { ambientAdd, ambientAt, basalCost } from '../src/sim/energy';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

type Conn = [from: number, to: number, weight: number];

/** Fish genome: inputs 1..25, outputs 26..30 (thrust, turn, bite, reproduce, seekHide). */
function fishGenome(traits: Partial<TraitGenes>, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'fish',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

/** Plant genome: inputs 1..5, outputs 6..9 (grow, reproduce, toxin, dropSeed). */
function plantGenome(traits: Partial<TraitGenes>, appearance: Partial<AppearanceGenes>, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 9; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

/** Coral genome: inputs 1..5, outputs 6..8 (grow, spawnLarvae, stingPulse). */
function coralGenome(traits: Partial<TraitGenes>, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'coral',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

const FAST_CONFIG = {
  maxFish: 24, maxPlants: 16, maxCorals: 10, maxFoods: 30, maxCorpses: 20,
  ambientCell: 32,
};

function checkFinite(v: number, label: string): void {
  expect(Number.isFinite(v), label).toBe(true);
}

describe('stage1 world: 10,000-tick integrity run', () => {
  it('keeps every entity finite, in bounds, energized, and under caps', { timeout: 120_000 }, () => {
    const w = new World(42, FAST_CONFIG);
    for (let i = 0; i < 8; i++) w.spawnFish(40 + i * 70, 60 + (i % 3) * 90);
    for (let i = 0; i < 6; i++) w.spawnPlant(30 + i * 110, WORLD_H);
    for (let i = 0; i < 4; i++) w.spawnCoral(80 + i * 150, WORLD_H - 6);
    w.addVent(200);
    const checkpoints = [1000, 3000, 6000, 10_000];
    for (let t = 1; t <= 10_000; t++) {
      w.step();
      if (checkpoints.includes(t)) {
        for (const f of w.fish) {
          checkFinite(f.x, 'fish x'); checkFinite(f.y, 'fish y');
          checkFinite(f.vx, 'fish vx'); checkFinite(f.vy, 'fish vy');
          checkFinite(f.heading, 'fish heading'); checkFinite(f.energy, 'fish energy');
          checkFinite(f.age, 'fish age');
          expect(f.x).toBeGreaterThanOrEqual(0);
          expect(f.x).toBeLessThanOrEqual(WORLD_W);
          expect(f.y).toBeGreaterThanOrEqual(0);
          expect(f.y).toBeLessThanOrEqual(WORLD_H);
          expect(f.energy).toBeGreaterThanOrEqual(0);
          expect(f.energy).toBeLessThanOrEqual(f.maxEnergy + 1e-9);
        }
        for (const p of w.plants) {
          checkFinite(p.x, 'plant x'); checkFinite(p.y, 'plant y');
          checkFinite(p.height, 'plant height'); checkFinite(p.energy, 'plant energy');
          expect(p.x).toBeGreaterThanOrEqual(0);
          expect(p.x).toBeLessThanOrEqual(WORLD_W);
          expect(p.y).toBeGreaterThanOrEqual(0);
          expect(p.y).toBeLessThanOrEqual(WORLD_H);
          expect(p.height).toBeGreaterThanOrEqual(0);
          expect(p.height).toBeLessThanOrEqual(p.maxHeight);
          expect(p.energy).toBeGreaterThanOrEqual(0);
        }
        for (const c of w.corals) {
          checkFinite(c.x, 'coral x'); checkFinite(c.y, 'coral y');
          checkFinite(c.size, 'coral size'); checkFinite(c.energy, 'coral energy');
          expect(c.x).toBeGreaterThanOrEqual(0);
          expect(c.x).toBeLessThanOrEqual(WORLD_W);
          expect(c.y).toBeGreaterThanOrEqual(0);
          expect(c.y).toBeLessThanOrEqual(WORLD_H);
          expect(c.size).toBeGreaterThanOrEqual(12);
          expect(c.size).toBeLessThanOrEqual(60);
          expect(c.energy).toBeGreaterThanOrEqual(0);
          expect(c.energy).toBeLessThanOrEqual(c.maxEnergy + 1e-9);
        }
        for (const fd of w.foods) {
          checkFinite(fd.x, 'food x'); checkFinite(fd.y, 'food y');
          checkFinite(fd.energy, 'food energy');
          expect(fd.x).toBeGreaterThanOrEqual(0);
          expect(fd.x).toBeLessThanOrEqual(WORLD_W);
          expect(fd.y).toBeGreaterThanOrEqual(0);
          expect(fd.y).toBeLessThanOrEqual(WORLD_H);
        }
        for (const v of w.ambient.values) {
          checkFinite(v, 'ambient value');
          expect(v).toBeGreaterThanOrEqual(0);
        }
        expect(w.fish.length).toBeLessThanOrEqual(FAST_CONFIG.maxFish);
        expect(w.plants.length).toBeLessThanOrEqual(FAST_CONFIG.maxPlants);
        expect(w.corals.length).toBeLessThanOrEqual(FAST_CONFIG.maxCorals);
        expect(w.foods.length).toBeLessThanOrEqual(FAST_CONFIG.maxFoods);
        expect(w.corpses.length).toBeLessThanOrEqual(FAST_CONFIG.maxCorpses);
      }
    }
    expect(w.tick).toBe(10_000);
    // background spawns happened (dragonfly interval 240 ticks)
    expect(w.foods.length + w.corpses.length).toBeGreaterThan(0);
  });
});

describe('stage1 world: determinism', () => {
  const DET_CONFIG = { ...FAST_CONFIG, maxFish: 12, maxPlants: 8, maxCorals: 6 };

  function seededWorld(seed: number): World {
    const w = new World(seed, DET_CONFIG);
    for (let i = 0; i < 4; i++) w.spawnFish(60 + i * 120, 80 + (i % 2) * 120);
    for (let i = 0; i < 3; i++) w.spawnPlant(50 + i * 180, WORLD_H);
    w.spawnCoral(320, WORLD_H - 6);
    w.addVent(320);
    return w;
  }

  it('two same-seed worlds stepped in lockstep have identical stateHash at checkpoints', { timeout: 90_000 }, () => {
    const a = seededWorld(4242);
    const b = seededWorld(4242);
    for (const cp of [100, 1000, 5000]) {
      while (a.tick < cp) {
        a.step();
        b.step();
      }
      expect(a.tick).toBe(cp);
      expect(b.tick).toBe(cp);
      expect(a.stateHash()).toBe(b.stateHash());
    }
  });

  it('a different seed diverges', { timeout: 90_000 }, () => {
    const a = seededWorld(4242);
    const b = seededWorld(999);
    while (a.tick < 100) {
      a.step();
      b.step();
    }
    expect(a.stateHash()).not.toBe(b.stateHash());
  });
});

describe('stage1 world: stats', () => {
  it('counts match array lengths, births/deaths non-negative, energy sums', { timeout: 30_000 }, () => {
    const w = new World(7, FAST_CONFIG);
    for (let i = 0; i < 3; i++) w.spawnFish(100 + i * 50, 100);
    w.spawnPlant(300, WORLD_H);
    w.spawnCoral(500, WORLD_H - 6);
    for (let t = 0; t < 300; t++) w.step();
    const s = w.stats();
    expect(s.tick).toBe(300);
    expect(s.fish).toBe(w.fish.length);
    expect(s.plants).toBe(w.plants.length);
    expect(s.corals).toBe(w.corals.length);
    expect(s.foods).toBe(w.foods.length);
    expect(s.corpses).toBe(w.corpses.length);
    expect(s.births).toBeGreaterThanOrEqual(5); // at least the initial spawns
    expect(s.deaths).toBeGreaterThanOrEqual(0);
    let sum = 0;
    for (const f of w.fish) sum += f.energy;
    expect(s.totalFishEnergy).toBeCloseTo(sum, 9);
  });
});

describe('stage1 world: hiding (aggregate cover)', () => {
  // Plants root on the terrain: spawnPlant ignores the y argument and plants
  // at groundY(x). maxHeight = 80 + 280*bushiness, height starts 0.4*maxHeight.
  // Dense plant: bushiness 1 -> height 144, foliage center (320, groundY(320) -
  // 144), foliageRadius 4 + 144*0.25 = 40. Cover at the foliage center =
  // height/30 = 4.8. Threshold = 0.6 + fish.size/20.
  it('a small fish inside one dense plant is hidden (cover 4.8 >= 0.6 + 12/20)', () => {
    const w = new World(11, { maxFish: 1 }); // keep the fish floor out of the cover assertions
    w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 1 }));
    const small = w.spawnFish(320, w.groundY(320) - 144, fishGenome({ size: 0 })); // size 12, threshold 1.2
    // hiding is computed in the staggered perception pass (id % 2 === tick
    // parity); the two default vents take ids 1 and 2, so this fish (id 3)
    // first gets its hiding value on the second step.
    w.step();
    w.step();
    expect(small.hiding).toBe(true);
  });

  it('a large fish is not hidden by a single mid plant (cover 2.0 < 2.04)', () => {
    // Mid plant: bushiness 0.25 -> height 0.4*(80+280*0.25) = 60, foliageRadius 19,
    // cover at the foliage center = 60/30 = 2.0, below the size-28.8 fish's
    // threshold 0.6 + 28.8/20 = 2.04 (round-12 adult size 12 + 0.6*28).
    const w = new World(11, { maxFish: 1 });
    w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 0.25 }));
    const large = w.spawnFish(320, w.groundY(320) - 60, fishGenome({ size: 0.6 })); // size 28.8, threshold 2.04
    w.step();
    w.step(); // second step: id-3 fish gets its staggered hiding computation
    expect(large.hiding).toBe(false);
  });

  it('a nearby coral pushes a mid fish over the threshold (aggregate cover)', () => {
    // Short plant (bushiness 0: height 32, cover 32/30 ≈ 1.07 at its center)
    // plus a size-24 coral: the flora anchor gap (2 px, plants+corals cross-type)
    // walks the coral to x+2. Site x=1852 on seed 11: the terrain there rises
    // ~24 px over 2 px, so the size-20.4 fish (threshold 0.6 + 20.4/20 = 1.62)
    // sits ~20 px from the coral center and the coral contributes
    // 2 * (1 - 20/48) ≈ 1.16. Plant alone 1.07 and coral alone 1.16 both stay
    // below the threshold — only the SUM ≈ 2.23 crosses.
    const w = new World(11, { maxFish: 1 });
    w.spawnPlant(1852, WORLD_H, plantGenome({}, { bushiness: 0 }));
    w.spawnCoral(1852, WORLD_H - 36, coralGenome({ size: 0.25 }));
    const mid = w.spawnFish(1852, w.groundY(1852) - 32, fishGenome({ size: 0.3 }));
    w.step();
    w.step(); // second step: id-3 fish gets its staggered hiding computation
    expect(mid.hiding).toBe(true);
  });

  it('a small fish away from any foliage is not hidden', () => {
    const w = new World(11, { maxFish: 1 });
    const small = w.spawnFish(100, 100, fishGenome({ size: 0 }));
    w.step();
    w.step(); // second step: id-3 fish gets its staggered hiding computation
    expect(small.hiding).toBe(false);
  });
});

describe('stage1 world: reproduction plumbing', () => {
  /** Static parity dummy: takes id 3 so the fish spawned after it (id 4, even)
   * thinks on step 1 (the two default vents consume ids 1 and 2). */
  function spawnParityDummy(w: World): void {
    w.spawnFish(20, 20, fishGenome({}));
  }

  it('child is provisioned 0.9 * invest (split over the litter); parent pays invest + cRepro * mass; born at half the parent size', () => {
    // maxFish 3 = intended post-birth count (dummy + parent + child): the fish
    // floor must not fill the world with maintenance fish around the pair
    const w = new World(13, { maxFish: 3 });
    spawnParityDummy(w);
    // input 11 = energyFrac, output 29 = reproduce; young 0 -> litter 2, but
    // this world has room for only one child, reproEnergy 0.5 -> invest 0.4*max
    const parent = w.spawnFish(320, 180, fishGenome(
      { size: 0.5, repro: 0, young: 0, reproEnergy: 0.5 }, [[11, 29, 10]],
    ));
    parent.energy = 0.9 * parent.maxEnergy;
    const energyBefore = parent.energy;
    const parentMass = parent.mass;
    w.step();
    expect(w.fish.length).toBe(3);
    // identify the newborn by its parent link
    const newborn = w.fish.find((f) => f.parentId === parent.id)!;
    expect(newborn).toBeDefined();
    expect(newborn.id).not.toBe(parent.id);
    // child genome: every connection references an existing node id
    const nodeIds = new Set(newborn.genome.nodes.map((n) => n.id));
    expect(newborn.genome.connections.length).toBeGreaterThan(0);
    for (const c of newborn.genome.connections) {
      expect(nodeIds.has(c.from)).toBe(true);
      expect(nodeIds.has(c.to)).toBe(true);
    }
    // round-12 contract: invest = maxEnergy * (0.2 + 0.4 * reproEnergy) on the
    // ADULT capacity; the litter splits 0.9 * invest, clamped only by the
    // child's own (adult) maxEnergy
    const invest = 0.4 * parent.maxEnergy;
    const endowment = 0.9 * invest;
    expect(newborn.energy).toBeCloseTo(Math.min(newborn.maxEnergy, endowment), 9);
    // newborns are born at half the parent's CURRENT size and have not grown
    // yet (the birth happens in step 7, after this tick's growth pass)
    expect(newborn.birthSize).toBeCloseTo(0.5 * parent.size, 12);
    expect(newborn.size).toBeCloseTo(newborn.birthSize, 12);
    // maxEnergy is the ADULT capacity from birth, not the newborn's mass
    expect(newborn.maxEnergy).toBeCloseTo(DEFAULT_CONFIG.storagePerMass * newborn.adultSize * newborn.adultSize * 0.01, 9);
    // parent ledger: basal metabolism first, then invest + cRepro * parent mass
    const expectedParent = energyBefore
      - basalCost(parentMass, DT, DEFAULT_CONFIG)
      - invest
      - DEFAULT_CONFIG.cRepro * parentMass;
    expect(parent.energy).toBeCloseTo(expectedParent, 6);
    expect(parent.reproCooldown).toBe(600);
    expect(parent.offspring).toBe(1); // one child in the litter
  });

  it('repro gene maps to a 0.25..0.6 threshold of maxEnergy (contract)', () => {
    // big-world round: traits.repro = 0.5 -> threshold 0.25 + 0.5*0.35 = 0.425
    // of maxEnergy (was 0.4 + 0.5*0.5 = 0.65). maxFish = intended count per
    // world so the fish floor stays out of the way.
    const below = new World(13, { maxFish: 2 }); // dummy + parent
    spawnParityDummy(below);
    const fLow = below.spawnFish(320, 180, fishGenome({ size: 0.5, repro: 0.5 }, [[11, 29, 10]]));
    fLow.energy = 0.42 * fLow.maxEnergy; // below the mapped threshold (0.425)
    below.step();
    expect(below.fish.length).toBe(2); // no child yet

    const above = new World(13, { maxFish: 3 }); // dummy + parent + child
    spawnParityDummy(above);
    const fHigh = above.spawnFish(320, 180, fishGenome({ size: 0.5, repro: 0.5 }, [[11, 29, 10]]));
    fHigh.energy = 0.8 * fHigh.maxEnergy; // above threshold and above the afford gate
    above.step();
    expect(above.fish.length).toBe(3); // child spawned
  });
});

describe('stage1 world: death', () => {
  it('a fish with zero energy is removed and leaves a corpse', () => {
    // maxFish 0: a no-floor world, so the death is not masked by floor spawns
    const w = new World(17, { maxFish: 0 });
    const f = w.spawnFish(320, 180, fishGenome({}));
    f.energy = 0;
    w.step();
    expect(w.fish.length).toBe(0);
    expect(w.corpses.length).toBe(1);
    expect(w.stats().deaths).toBe(1);
  });

  it('a fish past its lifespan is removed and leaves a corpse', { timeout: 30_000 }, () => {
    const w = new World(17, { maxFish: 0 }); // no floor: the corpse stays observable
    const f = w.spawnFish(320, 180, fishGenome({ lifespan: 0 })); // 60 s lifespan
    f.age = f.lifespan + 1;
    f.energy = f.maxEnergy;
    w.step();
    expect(w.fish.length).toBe(0);
    expect(w.corpses.length).toBe(1);
  });
});

describe('stage1 world: ambient grid', () => {
  it('ambientAdd raises exactly the sampled cell, the pulse decays away, then maintenance feeding refills the grid', { timeout: 30_000 }, () => {
    // disable background food spawns: their decay would re-inject ambient energy
    const w = new World(19, { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 });
    expect(ambientAt(w.ambient, 100, 100)).toBe(0);
    expect(ambientAt(w.ambient, 132, 100)).toBe(0); // neighboring cell (ambientCell 32: 100 and 116 share a cell now)
    ambientAdd(w.ambient, 100, 100, 5);
    expect(ambientAt(w.ambient, 100, 100)).toBe(5);
    expect(ambientAt(w.ambient, 132, 100)).toBe(0); // diffusion only happens during step()
    const checkpoints = [500, 1000, 2000];
    const seen: number[] = [];
    for (let t = 1; t <= 2000; t++) {
      w.step();
      if (checkpoints.includes(t)) seen.push(ambientAt(w.ambient, 100, 100));
    }
    expect(seen.length).toBe(3);
    // the per-tick fish floor keeps this world at MIN_FISH 30 from tick 1 on,
    // so the pulse decays while fish/plant feeding and corpse dissolution churn
    // the sampled cell (no fishless phase, no monotonic decay). Re-measured
    // exact float32 pins on seed 19 (round 12: 2560x1440, ambientCell 32 -> an
    // 80x45 grid, two vents, MIN_FISH floor fish; food spawns disabled, pulse
    // included in the run; re-measured after the rng Box-Muller fix, after the
    // vent/death-water alignment, after the round-5 halving of MIN_FISH to 30,
    // after the round-7 balance pass (lean 25% seed decay), after the round-8
    // seekPrey/coral-regime round, the round-9 final sweep, the round-11
    // plant-floor raise (MIN_PLANTS 6 -> 18), the round-12 world doubling, and
    // the round-13 scale-match tuning (fish mass = size^2 * 0.01 — the ulp
    // shift comes from the floor fish's changed metabolism feeding the grid),
    // and the round-16 kill-reward fix (small newborn/adult reward changes
    // shift the long-tail corpse decay by ~2e-7 relative), and the round-17
    // two-child/clone reproduction change (one extra newborn per litter shifts
    // the same trace by another ~3e-7 relative), and the round-18 fish mutation
    // gene (its extra gene draw changes the fish mutation stream), and the
    // round-19 plant anchor gene (its extra appearance-gene draw shifts the
    // elite-spawn mutation stream, re-rolling the floor fish and their grid
    // feeding — the third checkpoint moved by ~1e-27 absolute, ~5e-6 relative),
    // and the round-20 P1/P2 economy retune (plantUptake 0.25 / excretionFrac
    // 0.35 change the fish/plant metabolism feeding the grid — the third
    // checkpoint moved again by ~1.5e-28 absolute, ~2.7e-7 relative; the first
    // two checkpoints are unchanged), and the round-21 50/50 clone/crossover
    // genome-less elite spawn (the draw re-rolls the floor fish and their grid
    // feeding again — the third checkpoint moved by ~1e-27 absolute, ~1.8e-7
    // relative; the first two checkpoints are unchanged).
    // The 4x-linear-larger world dilutes the pulse across 16x the cells, so
    // the absolute values are far smaller than the round-3 pins — they are
    // pinned exactly, not loosely:
    expect(seen[0]).toBe(7.885872150836803e-7);
    expect(seen[1]).toBe(5.483753642149258e-12);
    // Fish meals and shared kills change where stored energy re-enters the grid.
    expect(seen[2]).toBe(5.541923301842929e-22);
    expect(seen[2]).toBeGreaterThan(0);
    for (const v of w.ambient.values) {
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
    }
  });
});
