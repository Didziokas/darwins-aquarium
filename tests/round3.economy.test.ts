/**
 * Round-3 economy coverage: the two-grid nutrient loop (WATER ambient grid
 * feeds corals; GROUND grid feeds plant roots), vent splitting, predation
 * (damage-only fish bites, health thresholds, kill credit), background spawn
 * rates/bands, and the biteForce term in fish size.
 *
 * All expected values are derived from the contract formulas in
 * tmp/briefs/INTERFACES.md and the config constants, not from the code's
 * return values.
 *
 * Think parity: on step N the fish with id % 2 === (N-1) % 2 think, so the
 * FIRST spawned fish (id 2, after the vent's id 1) thinks on step 1. Every
 * bite test spawns its actor first.
 *
 * Ground-grid decay convention: world.ts multiplies the ground values by
 * config.groundDecay (0.9998, a RETENTION fraction like ambientDecay) each
 * tick after the diffusion pass.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import type { WorldConfig } from '../src/core/config';
import { ambientAdd, ambientAt, basalCost, groundAdd, groundAt } from '../src/sim/energy';
import { makeFish } from '../src/sim/entities/fish';
import { fishSprite } from '../src/render/sprite-gen';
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

function genomeWith(
  type: Genome['type'],
  traits: Partial<TraitGenes>,
  appearance: Partial<AppearanceGenes> = {},
  outputBias: Record<number, number> = {},
): Genome {
  // round-19: the plant IO widened to 8 inputs (outputs 9..12)
  const inputs = type === 'fish' ? 23 : type === 'plant' ? 8 : 5;
  const outputs = type === 'fish' ? 5 : type === 'plant' ? 4 : 3;
  const nodes = [];
  for (let i = 1; i <= inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = inputs + 1; i <= inputs + outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  }
  return {
    type,
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

/** No background spawns, no photosynthesis, no floor fish (maxFish 0 base);
 *  fish tests spread the exact intended fish count over this base. */
const ISOLATED: Partial<WorldConfig> = {
  wormInterval: 1_000_000_000,
  dragonflyInterval: 1_000_000_000,
  light: 0,
  maxFish: 0,
  maxPlants: 0,
  maxCorals: 0,
};

/** Both default valley vents out: grid deltas stay attributable to the test. */
function noVents(w: World): void {
  for (const v of [...w.vents]) w.removeVent(v.id);
}

/**
 * Two vents take entity ids 1 and 2, so the first spawned fish is id 3 (odd)
 * and thinks on step 2. Spawning a static parity dummy first makes the actor
 * id 4 (even), which thinks on step 1 — the parity the bite tests rely on.
 */
function spawnParityDummy(w: World): void {
  w.spawnFish(20, 20, genomeWith('fish', {}));
}

/**
 * Exact float32 result of one ground-grid pass for an interior column whose
 * neighbors are zero: deposit d -> diffusion (v + diff*(0 - 2v), replicated
 * literally) -> x groundDecay store.
 */
function groundOnePassInterior(d: number): number {
  const v0 = Math.fround(d);
  const s = Math.fround(v0 + DEFAULT_CONFIG.groundDiffuse * (0 - 2 * v0));
  return Math.fround(s * DEFAULT_CONFIG.groundDecay);
}

function gridSum(g: { values: Float32Array }): number {
  return g.values.reduce((s, v) => s + v, 0);
}

describe('round3 two grids: plant root uptake drains GROUND and fills the plant nutrient pool', () => {
  it('a seeded ground column feeds the plant root exactly per the uptake formula', () => {
    const seeded = new World(501, ISOLATED);
    noVents(seeded);
    const bare = new World(501, ISOLATED);
    noVents(bare);
    const p = seeded.spawnPlant(320, WORLD_H, genomeWith('plant', {}, { bushiness: 0 }));
    const q = bare.spawnPlant(320, WORLD_H, genomeWith('plant', {}, { bushiness: 0 }));
    groundAdd(seeded.ground, p.x, 5);
    const grownFrac = p.height / p.maxHeight;
    const uptake = Math.min(
      5,
      DEFAULT_CONFIG.plantUptake * (0.5 + p.genome.appearance.bushiness) * grownFrac * DT,
    );
    seeded.step();
    bare.step();
    // round-19 two-resource model: the seeded plant's NUTRIENT pool gained
    // exactly `uptake` more than its unseeded twin (photosynthesis is off via
    // light 0; both pay the same basal cost) — uptake never touches energy
    expect(p.nutrient - q.nutrient).toBeCloseTo(uptake, 13);
    expect(p.nutrient).toBeGreaterThan(q.nutrient);
    expect(p.energy).toBeCloseTo(q.energy, 12);
    // the root column drained by exactly the uptake compared to a plantless
    // twin seeded identically (decay convention cancels in the comparison)
    const empty = new World(501, ISOLATED);
    noVents(empty);
    groundAdd(empty.ground, p.x, 5);
    empty.step();
    // the grid cells are float32: replicate the exact rounding chain
    // (deposit -> diffusion -> x groundDecay store) for both worlds
    const emptyExpected = groundOnePassInterior(5);
    const seededExpected = groundOnePassInterior(5 - uptake);
    expect(groundAt(empty.ground, p.x)).toBe(emptyExpected);
    expect(groundAt(seeded.ground, p.x)).toBe(seededExpected);
    expect(seededExpected).toBeLessThan(emptyExpected);
  });

  it('control: with an empty ground grid the same plant only loses basal energy', () => {
    const w = new World(501, ISOLATED);
    noVents(w);
    const p = w.spawnPlant(320, WORLD_H, genomeWith('plant', {}, { bushiness: 0 }));
    const before = p.energy;
    // round-20: plant mass scales with the CURRENTLY BUILT height
    const cost = DEFAULT_CONFIG.plantBasal
      * Math.pow(p.height * (0.4 + p.genome.appearance.bushiness * 0.6), 0.75) * DT;
    w.step();
    expect(p.energy).toBeCloseTo(before - cost, 12);
  });
});

describe('round3 two grids: basal metabolism feeds the opposite grid', () => {
  it('plant basal adds 90% of its cost to the WATER grid at the plant position', () => {
    const w = new World(502, ISOLATED);
    noVents(w);
    const p = w.spawnPlant(320, WORLD_H, genomeWith('plant', {}, { bushiness: 0 }));
    // round-20: plant mass scales with the CURRENTLY BUILT height
    const cost = DEFAULT_CONFIG.plantBasal
      * Math.pow(p.height * (0.4 + p.genome.appearance.bushiness * 0.6), 0.75) * DT;
    // water settling (big-world round): each cell passes waterSettle (0.05) of
    // its content to the cell below, stopping at the column's seabed row. If
    // the deposit cell IS the seabed row, it additionally receives 5% of the
    // cell above (which holds the diffused share of the deposit after decay).
    const cell = DEFAULT_CONFIG.ambientCell;
    const row = Math.floor(p.y / cell);
    const floorRow = Math.min(
      Math.ceil(WORLD_H / cell) - 1,
      Math.floor(w.groundY((Math.floor(p.x / cell) + 0.5) * cell) / cell),
    );
    const d = cost * 0.9;
    const centerAfterPass = Math.fround(
      Math.fround(d * (1 - 4 * DEFAULT_CONFIG.ambientDiffuse)) * DEFAULT_CONFIG.ambientDecay,
    );
    const aboveAfterPass = Math.fround(
      Math.fround(DEFAULT_CONFIG.ambientDiffuse * d) * DEFAULT_CONFIG.ambientDecay,
    );
    const expected = row === floorRow
      ? Math.fround(centerAfterPass + aboveAfterPass * DEFAULT_CONFIG.waterSettle)
      : centerAfterPass;
    w.step();
    // exact float32 chain: deposit -> diffusion -> x ambientDecay -> settle
    expect(ambientAt(w.ambient, p.x, p.y)).toBe(expected);
    // the ground grid did not receive the plant's basal output
    expect(groundAt(w.ground, p.x)).toBe(0);
  });

  it('coral basal adds 100% of its cost to the GROUND grid at the coral x', () => {
    const w = new World(503, ISOLATED);
    noVents(w);
    const c = w.spawnCoral(320, WORLD_H, genomeWith('coral', {}));
    const cost = basalCost(c.size * c.size * 0.02, DT, DEFAULT_CONFIG);
    w.step();
    // float32 chain: deposit -> diffusion -> x groundDecay (0.9998) store
    expect(groundAt(w.ground, c.x)).toBe(groundOnePassInterior(cost));
  });
});

describe('round3 two grids: coral filter feeding drains the WATER grid', () => {
  it('a seeded water cell is drained by the coral, which gains 0.8x the take', () => {
    const w = new World(504, ISOLATED);
    noVents(w);
    const c = w.spawnCoral(320, WORLD_H, genomeWith('coral', {}));
    const before = c.energy;
    ambientAdd(w.ambient, c.x, c.y, 5);
    const cost = basalCost(c.size * c.size * 0.02, DT, DEFAULT_CONFIG);
    // after one diffusion+decay pass the cell holds 5 * factor, stored as
    // float32 (the scratch pass rounds once, the decayed store rounds again)
    const a1 = Math.fround(
      Math.fround(5 * (1 - 4 * DEFAULT_CONFIG.ambientDiffuse)) * DEFAULT_CONFIG.ambientDecay,
    );
    // water settling: a seabed-row cell first receives waterSettle of the
    // cell above (which holds the diffused share after decay) BEFORE the
    // coral reads it
    const cell = DEFAULT_CONFIG.ambientCell;
    const row = Math.floor(c.y / cell);
    const floorRow = Math.min(
      Math.ceil(WORLD_H / cell) - 1,
      Math.floor(w.groundY((Math.floor(c.x / cell) + 0.5) * cell) / cell),
    );
    const aboveAfterPass = Math.fround(
      Math.fround(DEFAULT_CONFIG.ambientDiffuse * 5) * DEFAULT_CONFIG.ambientDecay,
    );
    const cellAtRead = row === floorRow
      ? Math.fround(a1 + aboveAfterPass * DEFAULT_CONFIG.waterSettle)
      : a1;
    // surface term uses the doubled MAX_CORAL_SIZE 60 (was 30): a size-12
    // coral now sits at 0.5 + 12/60, so the same cell feeds a smaller share
    const take = DEFAULT_CONFIG.coralUptake * cellAtRead * (0.5 + c.size / 60) * DT;
    w.step();
    // the coral reads the stored cell and subtracts its take in float32
    expect(c.energy).toBeCloseTo(before + take * 0.8 - cost, 9);
    expect(ambientAt(w.ambient, c.x, c.y)).toBe(Math.fround(cellAtRead - take));
  });

  it('control: with an empty water grid the coral only pays basal', () => {
    const w = new World(504, ISOLATED);
    noVents(w);
    const c = w.spawnCoral(320, WORLD_H, genomeWith('coral', {}));
    const before = c.energy;
    const cost = basalCost(c.size * c.size * 0.02, DT, DEFAULT_CONFIG);
    w.step();
    expect(c.energy).toBeCloseTo(before - cost, 12);
  });
});

describe('round3 vents: two default valley vents splitting 90/10', () => {
  it('a default world has exactly two valley vents: seated on the ground, at local groundY maxima, >= 1/4 world apart', () => {
    for (const seed of [1, 777, 12345, 999999, 2024]) {
      const w = new World(seed);
      expect(w.vents, `seed ${seed}`).toHaveLength(2);
      const [a, b] = w.vents;
      expect(Math.abs(b.x - a.x), `seed ${seed}: vent separation`).toBeGreaterThanOrEqual(Math.round(WORLD_W * 0.25));
      for (const v of w.vents) {
        expect(v.y, `seed ${seed}: seated on ground`).toBe(w.groundY(v.x));
        expect(v.strength, `seed ${seed}`).toBeGreaterThan(0);
        // valley seat: groundY at the vent is a local maximum (larger y = deeper);
        // the site is refined to the deepest point within +-4 px
        expect(w.groundY(v.x), `seed ${seed}: valley left flank`)
          .toBeGreaterThanOrEqual(w.groundY(v.x - 2) - 1e-9);
        expect(w.groundY(v.x), `seed ${seed}: valley right flank`)
          .toBeGreaterThanOrEqual(w.groundY(v.x + 2) - 1e-9);
      }
    }
  });

  it('each tick a vent pumps ~90% of its strength into water and ~10% into ground', () => {
    const w = new World(505, ISOLATED);
    noVents(w);
    const v = w.addVent(320); // interior ground column, interior water cells
    const waterBefore = gridSum(w.ambient);
    w.step();
    const share = v.strength * DT;
    // both shares are added AFTER the grid diffuse/decay pass of the same tick,
    // so this tick's deltas are the raw shares (the plume sits in interior
    // cells, so diffusion conserves the water sum). The sum of the float32
    // grid absorbs rounding: the round-12 grid has 16x the cells of the
    // round-3 one (80x45 vs 40x22 at ambientCell 32), so the accumulated f32
    // noise grew past the old 1e-9 pin.
    expect(gridSum(w.ambient) - waterBefore).toBeCloseTo(share * 0.9, 8);
    // the ground cell stores float32: exactly the rounded raw share
    expect(groundAt(w.ground, v.x)).toBe(Math.fround(share * 0.1));
    // the plume actually rises above the vent (upward bias keeps cells fed)
    expect(ambientAt(w.ambient, v.x, v.y - 40)).toBeGreaterThan(0);
  });
});

describe('round3 predation: damage-only bites, costs and health', () => {
  it('the bite pays cBite * mass * (1 + 2 * biteForce) only with a target: no whiff cost, no whiff cooldown', () => {
    // Round-13 scale-match tuning: a targetless attempt (findEdible finds
    // nothing edible) pays NOTHING and sets NO cooldown. A connected bite
    // always transfers, so the cost is pinned through the ledger:
    // delta = basal - cost + transfer, with transfer = 1.2x the attempt cost
    // for plants (round-14 graze scale 0.6).
    const run = (biteForce: number, withTarget: boolean): { delta: number; cooldown: number } => {
      const w = new World(602, { ...ISOLATED, maxFish: 2, maxPlants: withTarget ? 2 : 0 });
      noVents(w);
      // parity dummy (id 3) makes the actor id 4 -> thinks on step 1
      spawnParityDummy(w);
      const f = w.spawnFish(320, 180, genomeWith('fish', { size: 0, biteForce }, {}, { 28: 5 }));
      if (withTarget) {
        // a short floor plant the resting herbivore (diet 0) can bite
        w.spawnPlant(320, WORLD_H, genomeWith('plant', {}, { bushiness: 0 }));
        f.y = w.groundY(320) - f.size / 2 - 1;
      }
      const start = 0.5 * f.maxEnergy;
      f.energy = start;
      w.step();
      return { delta: start - f.energy, cooldown: f.cooldown };
    };
    // bf 0: adult size 12, mass = 12^2 * 0.01 = 1.44 -> cost 0.576;
    // bf 1: size 20, mass = 20^2 * 0.01 = 4 -> cost 4.8 (fish mass scale is
    // size^2 * 0.01 after the scale-match tuning)
    const burn0 = basalCost(1.44, DT, DEFAULT_CONFIG);
    const burn1 = basalCost(4, DT, DEFAULT_CONFIG);
    const cost0 = DEFAULT_CONFIG.cBite * 1.44 * 1;
    const cost1 = DEFAULT_CONFIG.cBite * 4 * 3;
    // with a target: basal out, attempt cost out, 1.2x-attempt plant transfer
    // in (round-14 graze scale 0.6) -> delta = burn + cost - 1.2*cost
    // = burn - 0.2*cost
    expect(run(0, true).delta, 'bf 0 connected ledger').toBeCloseTo(burn0 - 0.2 * cost0, 12);
    expect(run(1, true).delta, 'bf 1 connected ledger').toBeCloseTo(burn1 - 0.2 * cost1, 12);
    expect(run(0, true).cooldown, 'a connected bite engages the cooldown').toBe(20);
    expect(run(1, true).cooldown).toBe(20);
    // without a target: basal only, no cooldown
    expect(run(0, false).delta, 'bf 0 whiff is free').toBeCloseTo(burn0, 12);
    expect(run(1, false).delta, 'bf 1 whiff is free').toBeCloseTo(burn1, 12);
    expect(run(0, false).cooldown, 'no whiff cooldown').toBe(0);
    expect(run(1, false).cooldown).toBe(0);
  });

  it('a fish bite deals exactly (2 + 8*bf) * (1 + size/32) damage and transfers no energy', () => {
    const w = new World(603, { ...ISOLATED, maxFish: 3 }); // dummy + biter + victim
    noVents(w);
    spawnParityDummy(w); // biter id 4 -> thinks on step 1
    // biter: size 22, mass 9.68
    const biter = w.spawnFish(320, 180, genomeWith(
      'fish', { size: 1, diet: 0.9, biteForce: 0.5 }, {}, { 28: 5 },
    ));
    const victim = w.spawnFish(327, 180, genomeWith('fish', { size: 0 })); // id 3
    victim.energy = 0.5 * victim.maxEnergy;
    const victimEnergy = victim.energy;
    const biterEnergy = 0.5 * biter.maxEnergy;
    biter.energy = biterEnergy;
    w.step();
    const damage = (2 + 8 * 0.5) * (1 + biter.size / 32);
    expect(victim.wounds).toBeCloseTo(damage, 12);
    // no energy moved in either direction (beyond each fish's own basal cost)
    // and the victim's automatic defense: it counter-bites (defense gene 1 in
    // ZERO_TRAITS) and pays exactly HALF the regular attempt cost — a
    // herbivore (diet 0) defender, no transfer either way
    const victimDefenseCost = 0.5 * DEFAULT_CONFIG.cBite * victim.mass * (1 + 2 * victim.genome.traits.biteForce);
    expect(victim.energy).toBeCloseTo(
      victimEnergy - basalCost(victim.mass, DT, DEFAULT_CONFIG) - victimDefenseCost,
      12,
    );
    expect(biter.energy).toBeCloseTo(
      biterEnergy - basalCost(biter.mass, DT, DEFAULT_CONFIG)
      - DEFAULT_CONFIG.cBite * biter.mass * (1 + 2 * 0.5),
      12,
    );
    expect(w.corpses).toHaveLength(0); // one bite is not lethal here
  });

  it('a bigger victim survives more bites than a smaller one at equal energy fraction', () => {
    const stepsToDie = (victimSizeGene: number): number => {
      const w = new World(604, { ...ISOLATED, maxFish: 3 }); // dummy + biter + victim
      noVents(w);
      spawnParityDummy(w); // attacker id 4 -> thinks on step 1
      // size 20, prey gate 15 admits both victims; damage per bite = 2 * (1 + 20/32) = 3.25
      const biter = w.spawnFish(320, 180, genomeWith(
        'fish', { size: 1, diet: 0.9, biteForce: 0 }, {}, { 28: 5 },
      ));
      const victim = w.spawnFish(327, 180, genomeWith('fish', { size: victimSizeGene }));
      victim.energy = 0.5 * victim.maxEnergy;
      let steps = 0;
      while (w.fish.includes(victim) && steps < 200) {
        biter.cooldown = 0; // a bite attempt every tick
        w.step();
        steps++;
      }
      expect(w.fish.includes(victim), 'victim must die of wounds').toBe(false);
      return steps;
    };
    const small = stepsToDie(0);   // size 6: threshold 10.625 at frac 0.5 -> 4 bites
    const large = stepsToDie(0.5); // size 13: threshold 17.1875 at frac 0.5 -> 6 bites
    expect(large).toBeGreaterThan(small);
  });

  it('a low-energy victim dies sooner than a high-energy one of the same size', () => {
    const stepsToDie = (energyFrac: number): number => {
      const w = new World(605, { ...ISOLATED, maxFish: 3 }); // dummy + biter + victim
      noVents(w);
      spawnParityDummy(w); // attacker id 4 -> thinks on step 1
      const biter = w.spawnFish(320, 180, genomeWith(
        'fish', { size: 1, diet: 0.9, biteForce: 0 }, {}, { 28: 5 },
      ));
      const victim = w.spawnFish(327, 180, genomeWith('fish', { size: 0 }));
      victim.energy = energyFrac * victim.maxEnergy;
      let steps = 0;
      while (w.fish.includes(victim) && steps < 200) {
        biter.cooldown = 0;
        w.step();
        steps++;
      }
      expect(w.fish.includes(victim), 'victim must die of wounds').toBe(false);
      return steps;
    };
    const starving = stepsToDie(0.1); // threshold 17 * 0.325 = 5.525 -> 2 bites
    const wellFed = stepsToDie(0.9);  // threshold 17 * 0.925 = 15.725 -> 5 bites
    expect(starving).toBeLessThan(wellFed);
  });

  it('wounds heal at 0.2 per second when nothing bites', () => {
    const w = new World(606, { ...ISOLATED, maxFish: 2 }); // dummy + healed fish
    noVents(w);
    spawnParityDummy(w);
    const f = w.spawnFish(320, 180, genomeWith('fish', {}));
    f.wounds = 1;
    for (let t = 0; t < 30; t++) w.step();
    expect(f.wounds).toBeCloseTo(1 - 0.2 * DT * 30, 12);
  });

  it('a kill inside the 300-tick window pays the killer 0.5*max + 0.5*energy, dumps 0.5*energy to WATER, leaves no corpse', () => {
    const w = new World(607, { ...ISOLATED, maxFish: 3 }); // dummy + killer + victim
    noVents(w);
    spawnParityDummy(w); // killer id 4 -> thinks on step 1
    // bf 1, size gene 1 -> size 24
    const killer = w.spawnFish(320, 180, genomeWith(
      'fish', { size: 1, diet: 0.9, biteForce: 1 }, {}, { 28: 5 },
    ));
    const victim = w.spawnFish(327, 180, genomeWith('fish', { size: 0 }));
    victim.energy = 0.5 * victim.maxEnergy; // threshold 10.625 < 17.5: lethal bite
    const killerStart = 0.5 * killer.maxEnergy;
    killer.energy = killerStart;
    w.step();
    // the victim is gone, dissolved, not corpse-ed
    expect(w.fish.includes(victim)).toBe(false);
    expect(w.corpses).toHaveLength(0);
    // the victim paid its own basal cost in step 5 before the lethal bite and
    // death resolution in steps 6/14, so its stored energy at death is lower;
    // it also auto-defended the lethal bite (defense gene 1): exactly half the
    // regular attempt cost, paid before step 14 reads its remaining energy
    const victimDefenseCost = 0.5 * DEFAULT_CONFIG.cBite * victim.mass * (1 + 2 * victim.genome.traits.biteForce);
    const victimEnergyAtDeath = 0.5 * victim.maxEnergy
      - basalCost(victim.mass, DT, DEFAULT_CONFIG)
      - victimDefenseCost;
    const gain = 0.5 * victim.maxEnergy + 0.5 * victimEnergyAtDeath;
    expect(killer.energy).toBeCloseTo(
      killerStart
      - basalCost(killer.mass, DT, DEFAULT_CONFIG)
      - DEFAULT_CONFIG.cBite * killer.mass * (1 + 2 * 1)
      + gain,
      9,
    );
    // the other half of the stored energy dissolved into the WATER grid at the
    // BOTTOM cell under the death x (groundY - 2; vent-alignment round: death
    // water sinks to the seabed cell), and step 14 is the last grid touch of
    // the tick. The cell stores float32: at a ~29 energy magnitude one ulp is
    // ~2e-6, so the pin tolerates f32 rounding (round-12 fish are larger, so
    // the dumped half is larger than in the round-3 world).
    expect(ambientAt(w.ambient, victim.x, w.groundY(victim.x) - 2))
      .toBeCloseTo(0.5 * victimEnergyAtDeath, 5);
  });

  it('an expired last-biter window does not award the kill (corpse instead of dissolve)', () => {
    const w = new World(608, { ...ISOLATED, maxFish: 3 }); // dummy + biter + victim
    noVents(w);
    spawnParityDummy(w); // biter id 4 -> thinks on step 1
    // size 24, one bite deals 17.5 damage; prey gate 0.75 * 24 = 18 admits the
    // size-13 victim
    const biter = w.spawnFish(320, 180, genomeWith(
      'fish', { size: 1, diet: 0.9, biteForce: 1 }, {}, { 28: 5 },
    ));
    const victim = w.spawnFish(327, 180, genomeWith('fish', { size: 0.5 })); // size 13
    victim.energy = victim.maxEnergy; // threshold 27.5 > 17.5: survives the bite
    w.step();
    expect(victim.wounds).toBeGreaterThan(0);
    expect(w.fish.includes(victim)).toBe(true);
    // wait past the 300-tick credit window without any further bite
    for (let t = 0; t < 305; t++) {
      biter.cooldown = 2; // after the step's decrement it is 1: no bite attempt
      w.step();
    }
    expect(w.tick - victim.lastBiteTick).toBeGreaterThan(300);
    // fatally wounded fish always die; with an expired credit window the death
    // is a NORMAL death: a falling corpse, no killer reward
    const killerEnergyBefore = biter.energy;
    victim.energy = 0.2 * victim.maxEnergy; // threshold 27.5 * 0.4 = 11 < wounds
    biter.cooldown = 2; // no fresh bite: it would refresh the credit window
    w.step();
    expect(w.fish.includes(victim)).toBe(false); // dies this tick
    expect(w.corpses.length).toBeGreaterThan(0); // corpse instead of a dissolve
    // the stale biter gained nothing (only its own basal cost over the last tick)
    expect(biter.energy).toBeCloseTo(killerEnergyBefore - basalCost(biter.mass, DT, DEFAULT_CONFIG), 9);
  });
});

describe('round3 spawns: intervals, caps and bands', () => {
  it('config defaults pin wormInterval 1200 and dragonflyInterval 720 (round-20 P1)', () => {
    expect(DEFAULT_CONFIG.wormInterval).toBe(1200);
    expect(DEFAULT_CONFIG.dragonflyInterval).toBe(720);
  });

  it('with default intervals a dragonfly appears at tick 720 and a worm at tick 1200', () => {
    // maxFish/maxPlants/maxCorals 0 disable the anti-extinction maintenance spawns
    const w = new World(701, { maxFish: 0, maxPlants: 0, maxCorals: 0 });
    for (let t = 1; t <= 719; t++) w.step();
    expect(w.foods).toHaveLength(0);
    w.step(); // tick 720
    expect(w.foods).toHaveLength(1);
    expect(w.foods[0].foodKind).toBe('dragonfly');
    for (let t = 721; t <= 1199; t++) w.step();
    // only the tick-720 dragonfly can exist by tick 1200 (the next would be
    // at 1440); assert both the dragonfly and the worm arrived
    w.step(); // tick 1200
    expect(w.foods.filter((f) => f.foodKind === 'dragonfly')).toHaveLength(1);
    expect(w.foods.filter((f) => f.foodKind === 'worm')).toHaveLength(1);
  }, 60_000);

  it('worms cap at 4 and dragonflies cap at 10 under fast spawn intervals', () => {
    const w = new World(702, {
      ...ISOLATED,
      wormInterval: 5,
      dragonflyInterval: 5,
      maxFish: 0, maxPlants: 0, maxCorals: 0,
    });
    for (let t = 0; t < 120; t++) w.step();
    expect(w.foods.filter((f) => f.foodKind === 'worm')).toHaveLength(4);
    expect(w.foods.filter((f) => f.foodKind === 'dragonfly')).toHaveLength(10);
  });

  it('every dragonfly hovers in y in [6, WORLD_H/4] with energy 400; worms hug the ground', () => {
    const w = new World(703, ISOLATED);
    for (let i = 0; i < 8; i++) {
      const fd = w.spawnDragonfly();
      expect(fd.energy).toBe(400);
      expect(fd.y).toBeGreaterThanOrEqual(6);
      expect(fd.y).toBeLessThanOrEqual(WORLD_H / 4);
    }
    const worm = w.spawnWorm(200);
    expect(worm.energy).toBe(16);
    for (let t = 0; t < 100; t++) {
      w.step();
      for (const fd of w.foods) {
        if (fd.foodKind === 'dragonfly') {
          expect(fd.y, `dragonfly tick ${t}`).toBeGreaterThanOrEqual(6);
          expect(fd.y, `dragonfly tick ${t}`).toBeLessThanOrEqual(WORLD_H / 4);
        } else {
          expect(fd.y, `worm tick ${t}`).toBeCloseTo(w.groundY(fd.x) - 2, 9);
        }
      }
    }
  });
});

describe('round3 bite-force size: sim size and sprite L both include biteForce * 8', () => {
  it('makeFish adult size = 12 + size*28 + biteForce*8 (and mass follows)', () => {
    for (const [sizeGene, bf] of [[0, 0], [0.5, 0.25], [1, 1], [0.25, 1]] as const) {
      const g = genomeWith('fish', { size: sizeGene, biteForce: bf });
      const f = makeFish(1, 320, 180, g, makeRng(1));
      expect(f.size, `size ${sizeGene} bf ${bf}`)
        .toBeCloseTo(12 + sizeGene * 28 + bf * 8, 12);
      expect(f.mass).toBeCloseTo(f.size * f.size * 0.01, 12);
    }
  });

  it('the fish sprite length L equals round(sim size) clamped to at least 6', () => {
    for (const [sizeGene, bf] of [[0, 0], [0.5, 0.25], [1, 1], [0.3, 0.9]] as const) {
      const g = genomeWith('fish', { size: sizeGene, biteForce: bf }, { tailLen: 0 });
      const f = makeFish(1, 320, 180, g, makeRng(1));
      const s = fishSprite(g, 0);
      const L = Math.max(6, Math.round(f.size));
      // raster width = tailPx + L + 2 (documented fishGeometry layout)
      const tailPx = Math.max(3, Math.round(L * 0.15));
      expect(s.w, `size ${sizeGene} bf ${bf}`).toBe(tailPx + L + 2);
    }
  });

  it('a biteForce-only mutation changes the sprite length bucket', () => {
    const base = genomeWith('fish', { size: 0.5, biteForce: 0 }, { tailLen: 0 });
    const mutated = genomeWith('fish', { size: 0.5, biteForce: 1 }, { tailLen: 0 });
    const a = fishSprite(base, 0);
    const b = fishSprite(mutated, 0);
    expect(a.w).not.toBe(b.w);
    // L goes from 26 to 34 (tailPx round(26*0.15) = 4 vs round(34*0.15) = 5)
    expect(a.w).toBe(4 + 26 + 2);
    expect(b.w).toBe(5 + 34 + 2);
  });
});
