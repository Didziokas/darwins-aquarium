/**
 * Final-surface contract (rounds 8-9): the fish seek outputs and the
 * surface-feeding / predation / grazing chase regime, plus the seed diet
 * gate, the elite spawn toggles and the out-buffer width.
 *
 * Facts pinned here (verified against src, 2026-12-12):
 * - Fish IO is 25 inputs / 9 outputs: ids 26 thrust, 27 turn, 28 bite,
 *   29 reproduce, 30 seekHide, 31 seekDragonfly, 32 seekPrey, 33 seekPlant,
 *   34 seekSeed; the live fish out buffer has 9 slots. The four seek outputs
 *   carry bootstrap priors (visFood->31/32, visCover->33, seedDx->34; pinned
 *   in stage2.bootstrap).
 * - ALL seeks are gated by config.seekRange (200 px): a target beyond it
 *   produces no lock, no steering, no surge.
 * - seekDragonfly ACTIVE: a dragonfly inside consumption range (size*0.8+4)
 *   is swallowed DIRECTLY in the movement stage — full remaining energy into
 *   energy/foodEnergy, no bite output, no bite cost, no cooldown. INACTIVE:
 *   dragonflies go through the normal bite path (2x-attempt transfers,
 *   cooldown, food removed only when ground down to 0).
 * - seekPrey ACTIVE (diet > 0.33): strong steering + chase surge toward the
 *   nearest valid prey (size <= 0.75x, not hiding, not own child) but NEVER
 *   auto-wounds — kills still need the bite output. Inert for herbivores
 *   (diet <= 0.33) and when no valid prey exists (no surge without a lock).
 * - seekPlant (diet < 0.67): steers at the nearest plant FOLIAGE CENTER,
 *   never auto-bites. seekSeed (diet <= 0.67): steers at the nearest seed;
 *   seeds are eaten passively on overlap without any output.
 * - Carnivores (diet > 0.67) cannot passively eat seeds; herbivores and
 *   omnivores (diet <= 0.67) consume an overlapping seed: +half energy,
 *   foodEnergy += half, gut carries {genome, half, parentId}.
 * - Elite toggles: eliteSpawning (master) and eliteFish/elitePlants/
 *   eliteCorals (per type) gate the genome-less spawn paths; off-path spawns
 *   fall back to bootstrapGenome.
 * - SAVE_VERSION 9 (round-trip/rejection coverage lives in stage4.persistence,
 *   which pins the version symbolically).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, DT, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { basalCost, moveCost } from '../src/sim/energy';
import { IO } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

type Conn = [from: number, to: number, weight: number];

function fishGenome(
  traits: Partial<TraitGenes>,
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  }
  return {
    type: 'fish', nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

function plantGenome(appearance: Partial<AppearanceGenes> = {}, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.plant.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.plant.inputs + 1; i <= IO.plant.inputs + IO.plant.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: 0 });
  }
  return {
    type: 'plant', nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS }, appearance: { ...ZERO_APPEARANCE, ...appearance }, speciesId: 0,
  };
}

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

function genomeJson(g: Genome): string {
  return JSON.stringify({ nodes: g.nodes, connections: g.connections, traits: g.traits, appearance: g.appearance });
}

describe('round9: fish output surface (9 outputs, out buffer, node ids)', () => {
  it('fish IO declares 25 inputs / 9 outputs with the two plant-side seeks last', () => {
    expect(IO.fish.outputs).toBe(9);
    expect(IO.fish.outputNames.slice(5)).toEqual(['seekDragonfly', 'seekPrey', 'seekPlant', 'seekSeed']);
  });

  it('a live fish carries a 9-slot out buffer whose brain covers output nodes 26..34', () => {
    const w = new World(81, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 100, fishGenome({}, [], {
      26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100,
    }));
    // live buffer is 9 wide (IO.fish.outputs); persistence validates the same
    // width on save (stage4 round-trips it bit-exactly)
    expect(f.out.length).toBe(9);
    for (const id of [26, 27, 28, 29, 30, 31, 32, 33, 34]) {
      expect(f.brain.nodeIds, `output node ${id} present`).toContain(id);
    }
  });
});

describe('round9: the seed diet gate (passive seed eating)', () => {
  function overlapSeed(diet: number): { w: World; f: ReturnType<World['spawnFish']>; seed: ReturnType<World['spawnSeed']>; energyBefore: number } {
    const w = new World(82, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 100, fishGenome(
      { diet },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100 },
    ));
    const seed = w.spawnSeed(f.x, f.y, plantGenome(), 10, 999);
    seed.vx = 0; // pin the drift so the overlap is exact
    seed.vy = 0;
    const energyBefore = f.energy;
    w.step();
    return { w, f, seed, energyBefore };
  }

  it('herbivores and omnivores (diet <= 0.67) passively eat an overlapping seed: +half energy, gut carries the genome', () => {
    for (const diet of [0, 0.5, 0.67]) {
      const { w, f, seed } = overlapSeed(diet);
      expect(w.seeds, `diet ${diet} eats the seed`).toHaveLength(0);
      expect(f.foodEnergy, `diet ${diet} credits half of 10`).toBe(5);
      expect(f.carriedSeed, `diet ${diet} carries the gut seed`).not.toBeNull();
      expect(f.carriedSeed!.energy).toBe(5);
      expect(f.carriedSeed!.parentId).toBe(999);
      expect(genomeJson(f.carriedSeed!.genome)).toBe(genomeJson(seed.genome));
    }
  });

  it('carnivores (diet > 0.67) leave an overlapping seed untouched', () => {
    for (const diet of [0.68, 0.9, 1]) {
      const { w, f, seed, energyBefore } = overlapSeed(diet);
      expect(w.seeds, `diet ${diet} keeps the seed`).toHaveLength(1);
      expect(w.seeds[0].id, `diet ${diet} the same seed`).toBe(seed.id);
      expect(w.seeds[0].energy, `diet ${diet} seed energy untouched`).toBe(10);
      expect(f.carriedSeed, `diet ${diet} carries nothing`).toBeNull();
      expect(f.foodEnergy, `diet ${diet} no food credit`).toBe(0);
      // the fish still pays its one-tick basal cost and nothing else changed
      expect(f.energy).toBeLessThan(energyBefore);
      expect(energyBefore - f.energy).toBeLessThan(0.01 * f.maxEnergy);
    }
  });
});

describe('round9: seekDragonfly — direct swallow vs the normal bite path', () => {
  it('seek ACTIVE swallows an in-range dragonfly whole: full energy, no bite cost, no cooldown', () => {
    const w = new World(83, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(600, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: 5, 32: -100 },
    ));
    f.out[5] = 1; // pre-seed the seek output so tick 1 needs no think parity
    const fly = w.spawnDragonfly(605, 100); // d = 5 < range (6*0.8+4 = 8.8)
    fly.vx = 0;
    fly.vy = 0;
    const energyBefore = f.energy;
    w.step();
    // swallowed whole in the movement stage: the fly is gone, the FULL
    // remaining energy (still 200 — the leak stage runs after the swallow)
    // hit foodEnergy, and no bite cooldown was engaged
    expect(w.foods.some((x) => x.id === fly.id), 'the fly is swallowed').toBe(false);
    expect(f.foodEnergy).toBe(200);
    expect(f.cooldown, 'no bite cooldown').toBe(0);
    expect(f.energy, 'the swallow nets energy even after basal').toBeGreaterThan(energyBefore);
  });

  it('seek INACTIVE: the dragonfly goes through the normal bite path (2x-attempt transfer, cooldown, fly survives)', () => {
    const w = new World(84, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(600, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: 5, 29: -100, 30: -100, 31: -100, 32: -100 },
    ));
    f.out[2] = 1; // pre-seed the bite output
    const fly = w.spawnDragonfly(605, 100);
    fly.vx = 0;
    fly.vy = 0;
    w.step();
    // one normal bite: transfer = min(fly.energy, 2x attempt) — the fly is
    // NOT removed (it must be ground down), unlike the seek swallow
    const attempt = DEFAULT_CONFIG.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);
    expect(f.foodEnergy).toBeCloseTo(attempt * 2.0, 9);
    expect(w.foods.some((x) => x.id === fly.id), 'the fly survives the bite').toBe(true);
    expect(f.cooldown, 'the bite path pays its cooldown').toBeGreaterThan(0);
  });
});

describe('round9: seekPrey — chase without the kill', () => {
  function chaseSetup(seekerDiet: number): { w: World; seeker: ReturnType<World['spawnFish']>; prey: ReturnType<World['spawnFish']> } {
    const w = new World(85, { ...QUIET, maxFish: 2 });
    // seeker size trait 1 -> size 20 so the small fish passes the 0.75x gate
    const seeker = w.spawnFish(300, 100, fishGenome(
      { diet: seekerDiet, size: 1 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: 5 },
    ));
    seeker.out[6] = 1; // pre-seed seekPrey
    const prey = w.spawnFish(330, 100, fishGenome(
      { diet: 0.2 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100 },
    ));
    return { w, seeker, prey };
  }

  it('an ACTIVE carnivore closes on the prey (steer + surge) but never wounds it — the bite is still required', () => {
    const { w, seeker, prey } = chaseSetup(0.8);
    const d0 = Math.hypot(prey.x - seeker.x, prey.y - seeker.y);
    let minD = d0;
    for (let t = 0; t < 90; t++) {
      w.step();
      expect(prey.wounds, `prey unwounded at tick ${t}`).toBe(0);
      expect(w.fish.some((x) => x.id === prey.id), `prey alive at tick ${t}`).toBe(true);
      minD = Math.min(minD, Math.hypot(prey.x - seeker.x, prey.y - seeker.y));
    }
    expect(minD, 'the chase closed the gap').toBeLessThan(8);
    expect(seeker.foodEnergy, 'no kill, no reward').toBe(0);
  });

  it('seekPrey is inert for a herbivore: no chase, no surge, no wound', () => {
    const { w, seeker, prey } = chaseSetup(0.2);
    const d0 = Math.hypot(prey.x - seeker.x, prey.y - seeker.y);
    for (let t = 0; t < 30; t++) w.step();
    const d1 = Math.hypot(prey.x - seeker.x, prey.y - seeker.y);
    expect(d1, 'no chase happened').toBeCloseTo(d0, 6);
    expect(prey.wounds).toBe(0);
  });
});

describe('round9: elite spawn toggles', () => {
  const S = 5151;

  function spawnSet(overrides: Partial<typeof DEFAULT_CONFIG>): {
    fish: Genome[]; plants: Genome[]; corals: Genome[];
  } {
    const w = new World(S, overrides);
    const fish: Genome[] = [];
    const plants: Genome[] = [];
    const corals: Genome[] = [];
    for (let i = 0; i < 3; i++) fish.push(w.spawnFish(100 + i * 30, 100).genome);
    for (let i = 0; i < 2; i++) plants.push(w.spawnPlant(100 + i * 40, WORLD_H).genome);
    for (let i = 0; i < 2; i++) corals.push(w.spawnCoral(100 + i * 50, WORLD_H - 6).genome);
    return { fish, plants, corals };
  }

  const allOn = spawnSet({});
  const masterOff = spawnSet({ eliteSpawning: false });
  const plantsOff = spawnSet({ elitePlants: false });
  const coralsOff = spawnSet({ eliteCorals: false });

  it('all-on: genome-less spawns of every kind are recombinants, not clones of any archive member', () => {
    const archive = (g: Genome): string => genomeJson(g);
    const fishArchive = allOn === undefined ? [] : (new World(S)).elites.flat().map((e) => archive(e.genome));
    const floraWorld = new World(S);
    const plantArchive = floraWorld.plantElites.map((e) => archive(e.genome));
    const coralArchive = floraWorld.coralElites.map((e) => archive(e.genome));
    for (const g of allOn.fish) expect(fishArchive).not.toContain(archive(g));
    for (const g of allOn.plants) expect(plantArchive).not.toContain(archive(g));
    for (const g of allOn.corals) expect(coralArchive).not.toContain(archive(g));
  });

  it('master off (eliteSpawning false): fish spawns fall back to bootstrap, not the archive path', () => {
    // same seed, same construction and spawn order: if the master toggle did
    // not switch the path, the genomes would be bit-identical to the all-on
    // world's — every one of them differs, so the fallback really happened
    for (let i = 0; i < 3; i++) {
      expect(genomeJson(masterOff.fish[i]), `fish ${i} took the fallback path`)
        .not.toBe(genomeJson(allOn.fish[i]));
      expect(genomeJson(masterOff.plants[i % 2]), `plant ${i % 2} took the fallback path`)
        .not.toBe(genomeJson(allOn.plants[i % 2]));
    }
    // bootstrap signature: on the ~70% prior share the thrust bias is exactly
    // 0.6 and the full prior set rides along. Three spawns are too few to pin
    // the 30% random share, so a dedicated 12-spawn world pins the band
    // (deterministic for this seed: 9 of 12 carry the bias).
    let withBias = 0;
    for (const g of masterOff.fish) {
      const thrust = g.nodes.find((n) => n.id === IO.fish.inputs + 1)!;
      if (thrust.bias === 0.6) withBias++;
    }
    expect(withBias, 'bootstrap bias-0.6 share').toBeGreaterThanOrEqual(1);
    const sig = new World(S, { eliteSpawning: false });
    const biasCount = (n: number): number => {
      let c = 0;
      for (let i = 0; i < n; i++) {
        const g = sig.spawnFish(100 + i * 7, 100).genome;
        const thrust = g.nodes.find((nd) => nd.id === IO.fish.inputs + 1)!;
        if (thrust.bias === 0.6) c++;
      }
      return c;
    };
    const carriers = biasCount(12);
    expect(carriers, 'the ~70% prior share on 12 spawns').toBeGreaterThanOrEqual(4);
    expect(carriers, 'not every spawn is a prior carrier (30% random share)').toBeLessThan(12);
  });

  it('per-type toggles: elitePlants false re-randomizes ONLY plants; eliteCorals false ONLY corals', () => {
    // fish are spawned first in every world, before any toggled kind can
    // diverge the shared rng stream: their genomes are bit-identical whether
    // the PLANT or CORAL toggle is off (their own path is untouched)
    for (let i = 0; i < 3; i++) {
      expect(genomeJson(plantsOff.fish[i]), `fish ${i} unaffected by elitePlants`)
        .toBe(genomeJson(allOn.fish[i]));
      expect(genomeJson(coralsOff.fish[i]), `fish ${i} unaffected by eliteCorals`)
        .toBe(genomeJson(allOn.fish[i]));
    }
    // plants: identical in the corals-off world (corals spawn after plants,
    // so the plant draws are still aligned), re-randomized in the plants-off
    // world — the differential against the same-seed all-on run IS the proof
    for (let i = 0; i < 2; i++) {
      expect(genomeJson(coralsOff.plants[i]), `plant ${i} unaffected by eliteCorals`)
        .toBe(genomeJson(allOn.plants[i]));
      expect(genomeJson(plantsOff.plants[i]), `plant ${i} re-randomized`)
        .not.toBe(genomeJson(allOn.plants[i]));
    }
    // corals: re-randomized in the corals-off world. (No equality claim for
    // corals in the plants-off world: a bootstrap plant path consumes a
    // different number of rng draws, so every LATER spawn diverges even
    // though the coral path itself is still elite recombination.)
    for (let i = 0; i < 2; i++) {
      expect(genomeJson(coralsOff.corals[i]), `coral ${i} re-randomized`)
        .not.toBe(genomeJson(allOn.corals[i]));
    }
  });
});

describe('round9: the seekRange gate (all seeks, no lock beyond 200 px)', () => {
  it('a seek target just beyond seekRange produces NO lock: no steering, no surge, no movement', () => {
    const w = new World(86, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(300, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: 5, 32: -100, 33: -100, 34: -100 },
    ));
    f.out[5] = 1;
    const fly = w.spawnDragonfly(501, 100); // d = 201 > seekRange 200
    fly.vx = 0;
    fly.vy = 0;
    for (let t = 0; t < 60; t++) w.step();
    // thrust is pinned off and no lock ever happened: bit-stationary
    expect(f.x, 'no surge beyond seek range').toBe(300);
    expect(f.y).toBe(100);
    expect(w.foods.some((x) => x.id === fly.id), 'the fly is still there').toBe(true);
  });

  it('a target at exactly seekRange still locks on the first tick (the gate is inclusive)', () => {
    const w = new World(87, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(300, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: 5, 32: -100, 33: -100, 34: -100 },
    ));
    f.out[5] = 1;
    const headingBefore = f.heading;
    const fly = w.spawnDragonfly(500, 100); // d = 200: d2 == seekR2, NOT excluded
    fly.vx = 0;
    fly.vy = 0;
    w.step();
    // the lock took effect on the boundary distance itself: the chase forced
    // full thrust and steered the heading toward the fly. (The chase does not
    // necessarily HOLD from exactly-at-range: the first surge pushes along
    // the still-random heading, which can drift the fish a fraction past the
    // gate before the turn converges — pinned here is the inclusive gate.)
    expect(f.out[0], 'the chase forced full thrust on the boundary lock').toBe(1);
    expect(f.heading, 'the heading steered toward the target').not.toBe(headingBefore);
  });

  it('a target just inside seekRange is locked, chased down and swallowed', () => {
    const w = new World(87, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(300, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: 5, 32: -100, 33: -100, 34: -100 },
    ));
    f.out[5] = 1;
    f.heading = 0; // face the target: a chase that starts with the target
    // behind a pinned-off-thrust brain can drift out of the gate before the
    // boosted turn converges (the surge fires along the stale heading), so
    // the deterministic catch pins the aimed geometry
    const fly = w.spawnDragonfly(499, 100); // d = 199 < seekRange 200
    fly.vx = 0;
    fly.vy = 0;
    let caught = -1;
    for (let t = 0; t < 900 && caught < 0; t++) {
      w.step();
      if (!w.foods.some((x) => x.id === fly.id)) caught = t;
    }
    expect(caught, 'the inside-range target is locked and swallowed').toBeGreaterThanOrEqual(0);
    expect(caught, 'the catch window (~5 s) stays bounded').toBeLessThanOrEqual(900);
    void f;
  });
});

describe('round9: seekPlant / seekSeed steer but never auto-bite', () => {
  it('seekPlant (herbivore) closes on the foliage center; the plant is never bitten', () => {
    const w = new World(88, { ...QUIET, maxFish: 1, maxPlants: 2 });
    // bushiness 1 -> height 72: the foliage center sits 72 px above the floor
    const p = w.spawnPlant(330, WORLD_H, plantGenome({ bushiness: 1 }));
    const f = w.spawnFish(300, w.groundY(300) - 60, fishGenome(
      { diet: 0.2 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: 5, 34: -100 },
    ));
    f.out[7] = 1; // OUT_FISH_PLANT (index 7)
    const d0 = Math.hypot(p.x - f.x, (p.y - p.height) - f.y);
    let minD = d0;
    for (let t = 0; t < 120; t++) {
      w.step();
      minD = Math.min(minD, Math.hypot(p.x - f.x, (p.y - p.height) - f.y));
    }
    expect(minD, 'the chase closed on the foliage center').toBeLessThan(d0 - 15);
    expect(f.foodEnergy, 'no bite ever fired (bite output pinned off)').toBe(0);
    expect(w.plants.some((x) => x.id === p.id), 'the plant survives untouched').toBe(true);
  });

  it('seekPlant is inert for a carnivore: no lock, no surge, no movement', () => {
    const w = new World(89, { ...QUIET, maxFish: 1, maxPlants: 2 });
    w.spawnPlant(330, WORLD_H, plantGenome({ bushiness: 1 }));
    const f = w.spawnFish(300, w.groundY(300) - 60, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: 5, 34: -100 },
    ));
    f.out[7] = 1;
    for (let t = 0; t < 30; t++) w.step();
    expect(f.x, 'carnivores never lock onto plants').toBe(300);
    expect(f.y).toBe(w.groundY(300) - 60);
  });

  it('seekSeed closes the distance and the seed is eaten PASSIVELY on overlap (+half, no bite)', () => {
    const w = new World(90, { ...QUIET, maxFish: 1, maxSeeds: 8 });
    const f = w.spawnFish(300, 100, fishGenome(
      { diet: 0.2 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: 5 },
    ));
    f.out[8] = 1; // OUT_FISH_SEED (index 8)
    const seed = w.spawnSeed(330, 100, plantGenome(), 10, 999);
    seed.vx = 0;
    seed.vy = 0;
    let eaten = -1;
    for (let t = 0; t < 300 && eaten < 0; t++) {
      w.step();
      if (w.seeds.length === 0) eaten = t;
    }
    expect(eaten, 'the chase reached the seed').toBeGreaterThanOrEqual(0);
    // the EAT was the passive overlap path (+half), not a bite (2x attempt)
    expect(f.foodEnergy, 'passive half credit, not a bite transfer').toBe(5);
    expect(f.carriedSeed, 'the gut carries the seed').not.toBeNull();
    expect(f.carriedSeed!.parentId).toBe(999);
  });

  it('seekSeed is inert for a carnivore (they cannot eat seeds at all)', () => {
    const w = new World(91, { ...QUIET, maxFish: 1, maxSeeds: 8 });
    const f = w.spawnFish(300, 100, fishGenome(
      { diet: 0.9 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: 5 },
    ));
    f.out[8] = 1;
    const seed = w.spawnSeed(330, 100, plantGenome(), 10, 999);
    seed.vx = 0;
    seed.vy = 0;
    for (let t = 0; t < 30; t++) w.step();
    expect(f.x, 'carnivores never lock onto seeds').toBe(300);
    expect(w.seeds.some((x) => x.id === seed.id), 'the seed drifts on untouched').toBe(true);
  });
});

describe('round9: the idle rule (20 s still, hiding and movement reset)', () => {
  it('a motionless non-hiding fish dies at exactly idleDeathSeconds (20 s = 1200 ticks) as a normal corpse', () => {
    const w = new World(92, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 100, fishGenome({}, [], {
      26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100,
    }));
    let deathTick = -1;
    for (let t = 1; t <= 1300 && deathTick < 0; t++) {
      w.step();
      if (!w.fish.some((x) => x.id === f.id)) deathTick = t;
    }
    expect(deathTick, 'the idle death lands exactly at 20 s').toBe(1200);
    expect(w.corpses.length, 'an idle death leaves a normal corpse').toBeGreaterThanOrEqual(1);
  });

  it('hiding resets the idle timer: a hidden motionless fish survives past 20 s', () => {
    const w = new World(93, { ...QUIET, maxFish: 1, maxPlants: 2 });
    // dense plant (bushiness 1, height 72): a size-6 fish at its foliage
    // center is hidden (cover 2.4 >= 1.2, see the stage1 hiding pins)
    w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    const f = w.spawnFish(320, w.groundY(320) - 72, fishGenome({}, [], {
      26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100,
    }));
    for (let t = 0; t < 1260; t++) w.step();
    expect(w.fish.some((x) => x.id === f.id), 'alive well past the 20 s idle death').toBe(true);
    expect(f.idleTime, 'hiding keeps the timer at zero').toBe(0);
  });

  it('movement resets the idle timer: a swimming fish survives past 20 s with a zero timer', () => {
    const w = new World(94, { ...QUIET, maxFish: 1 });
    // full thrust: ~20 px/s cruise; from x=320 the fish cannot reach a wall
    // inside 21 s, so the speed stays above the threshold the whole window
    const f = w.spawnFish(320, 100, fishGenome({}, [], {
      26: 5, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100,
    }));
    f.out[0] = 1; // pre-seed thrust: the first think lands on tick 1 (think parity)
    for (let t = 0; t < 1260; t++) {
      w.step();
      expect(f.idleTime, `timer reset at tick ${t}`).toBe(0);
    }
    expect(w.fish.some((x) => x.id === f.id), 'alive well past the 20 s idle death').toBe(true);
  });
});

describe('round9: the seek surge is billed by actual displacement', () => {
  it('a chasing fish records lastSpeed >= the surge and pays the displacement-billed move cost exactly', () => {
    const w = new World(95, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(600, 100, fishGenome(
      { diet: 0.8 },
      [],
      { 26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: 5, 32: -100, 33: -100, 34: -100 },
    ));
    f.out[5] = 1;
    const fly = w.spawnDragonfly(630, 100); // 30 px away: locked, not yet in consume range
    fly.vx = 0;
    fly.vy = 0;
    const e0 = f.energy;
    w.step();
    // the surge alone adds SEEK_SURGE_SPEED (35 px/s) of displacement this
    // tick, so the recorded effective speed clears it
    expect(f.lastSpeed, 'displacement includes the surge').toBeGreaterThanOrEqual(35);
    // the energy ledger bills exactly that displacement: basal + moveCost on
    // f.lastSpeed (the sim's own accounting, recomputed here)
    const expected = e0
      - basalCost(f.mass, DT, DEFAULT_CONFIG) * 1
      - moveCost(f, DT, DEFAULT_CONFIG);
    expect(f.energy).toBeCloseTo(expected, 9);
    // at surge speed the movement term dominates the basal term
    expect(moveCost(f, DT, DEFAULT_CONFIG), 'the surge costs more than idle basal')
      .toBeGreaterThan(basalCost(f.mass, DT, DEFAULT_CONFIG));
    void fly;
  });

  it('a stationary fish records lastSpeed 0 and pays no movement cost', () => {
    const w = new World(96, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(600, 100, fishGenome({}, [], {
      26: -100, 27: -100, 28: -100, 29: -100, 30: -100, 31: -100, 32: -100, 33: -100, 34: -100,
    }));
    w.step();
    expect(f.lastSpeed).toBe(0);
    expect(moveCost(f, DT, DEFAULT_CONFIG)).toBe(0);
  });
});
