/**
 * Round-7 seed lifecycle (round-19 economics): the dropSeed plant output
 * (node id 12 after the round-19 IO shift) releases a drifting seed at the
 * foliage center for clamp(0.08*maxEnergy, 8, 80) energy PLUS the seedling's
 * ground-nutrient establishment endowment (SEED_NUTRIENT_ENDOW of the child's
 * nutrientMax, paid from the parent's nutrient pool); seeds drift without
 * gravity, are eaten PASSIVELY by overlapping fish (25% now, 75% carried in
 * the gut), planted on the carrier's next excretion at the fish's column
 * (parent offspring credit when the parent is alive; the child banks the
 * carried 75% and the gut nutrient), decay lean (12.5% water + 12.5% ground)
 * plus the WHOLE nutrient endowment back to the ground when they expire
 * fishless, and are capped by maxSeeds with no eviction (a full seed list
 * simply blocks the drop). Also: seedDx/seedDy sensing (the last two fish
 * inputs, slots 23/24). Round-12 diet gating: carnivores leave seeds untouched
 * entirely; the diet class scales only the instant 25% food share (omnivores
 * gain half of it) — the gut-carried 75% rides whole for every seed-eater.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { SEED_NUTRIENT_ENDOW, World } from '../src/sim/world';
import { ambientAt, basalCost, groundAt, lightAt } from '../src/sim/energy';
import { plantMaxEnergy, plantMaxHeight, plantMaxNutrient } from '../src/sim/entities/plant';
import { IO } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import type { Fish, Plant, Seed } from '../src/core/types';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
  anchor: 0.5,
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

function plantGenome(
  appearance: Partial<AppearanceGenes> = {},
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.plant.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.plant.inputs + 1; i <= IO.plant.inputs + IO.plant.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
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

/** One-tick photosynthesis minus basal for a lone plant (test-local copies of
 *  the contract formulas, independent of the sim's own accounting). */
function photosynthesisOf(p: Plant): number {
  return DEFAULT_CONFIG.photo
    * (0.5 + p.genome.appearance.bushiness)
    * (0.5 + p.genome.appearance.surface)
    * Math.min(2.2, 0.45 + p.height / 180) // round-19: 0.45 floor on the crown term
    * lightAt(p.y - p.height, DEFAULT_CONFIG)
    * p.brain.efficiency
    * DT;
}
function plantBurnCost(p: Plant): number {
  // round-20: mass scales with the CURRENTLY BUILT height
  return DEFAULT_CONFIG.plantBasal
    * Math.pow(p.height * (0.4 + p.genome.appearance.bushiness * 0.6), 0.75) * DT;
}

/** Seed cost for a plant: clamp(0.08 * maxEnergy, 8, 80) (round-19 economics). */
function seedCostOf(p: Plant): number {
  return Math.min(80, Math.max(8, 0.08 * p.maxEnergy));
}

describe('round7 seeds: dropSeed lifecycle', () => {
  it('a plant with dropSeed > 0.5 releases a seed at its foliage center for the configured cost + nutrient endowment', () => {
    const w = new World(91, { ...QUIET, maxFish: 0, maxPlants: 2, maxSeeds: 8 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    // bushiness 0: maxHeight 80, height 32, maxEnergy 16*80 = 1280 -> 0.08*1280
    // = 102.4 clamps to the SEED_COST_MAX 80, affordable from the 50% start
    // (640 >= 3*80 = 240). grow/repro/toxin pinned off so height and energy
    // only move via photo/burn and the drop itself;
    // plant id 3 thinks when tick % 20 === 3 (i.e. on steps 4, 24, ...)
    // round-19 output ids: grow 9, reproduce 10, toxin 11, dropSeed 12
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({}, [], { 9: -100, 10: -100, 11: -100, 12: 5 }));
    plant.age = 60;
    const cost = seedCostOf(plant);
    expect(cost).toBeCloseTo(80, 9);

    let dropTick = -1;
    let energyBeforeDrop = 0;
    let nutrientBeforeDrop = 0;
    for (let t = 0; t < 30; t++) {
      if (w.seeds.length > 0) break;
      energyBeforeDrop = plant.energy;
      nutrientBeforeDrop = plant.nutrient;
      dropTick = t;
      w.step();
    }
    expect(w.seeds.length, 'the plant dropped a seed within 30 ticks').toBe(1);
    expect(plant.seedsDropped).toBe(1);
    expect(plant.seedCooldown).toBe(600);
    // the drop tick ledger: photo in, basal out, seed cost out
    expect(plant.energy).toBeCloseTo(
      energyBeforeDrop + photosynthesisOf(plant) - plantBurnCost(plant) - cost, 9,
    );
    const s = w.seeds[0];
    expect(s.kind).toBe('seed');
    expect(s.x).toBe(plant.x);
    expect(s.y).toBeCloseTo(plant.y - plant.height, 9); // the foliage center
    expect(s.energy).toBeCloseTo(cost, 9);
    // round-19 two-resource model: the seed carries the seedling's ground-
    // nutrient establishment endowment, paid by the parent at drop time; the
    // parent also paid one tick of nutrient upkeep between the capture and
    // the drop (step 5 runs before step 13), with no uptake (no vents)
    const endow = SEED_NUTRIENT_ENDOW
      * plantMaxNutrient(plantMaxHeight(s.genome.appearance.bushiness));
    const upkeepTick = 0.0033
      * Math.pow(plant.height * (0.4 + plant.genome.appearance.bushiness * 0.6), 0.75) * DT;
    expect(s.nutrient).toBeCloseTo(endow, 9);
    expect(plant.nutrient).toBeCloseTo(nutrientBeforeDrop - endow - upkeepTick, 9);
    expect(s.ttl).toBe(30);
    expect(s.parentId).toBe(plant.id);
    expect(Math.abs(s.vx), 'horizontal drift 6..14 px/s').toBeGreaterThanOrEqual(6);
    expect(Math.abs(s.vx)).toBeLessThanOrEqual(14);
    expect(Math.abs(s.vy)).toBeLessThanOrEqual(2);
    // the seed carries a mutated clone of the parent's genome
    expect(genomeJson(s.genome)).not.toBe(genomeJson(plant.genome));
    expect(dropTick).toBeGreaterThanOrEqual(0);
  });

  it('a second drop waits for the seed cooldown and the seed drifts by vx*dt per tick', () => {
    const w = new World(92, { ...QUIET, maxFish: 0, maxPlants: 2, maxSeeds: 8 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({}, [], { 9: -100, 10: -100, 11: -100, 12: 5 }));
    plant.age = 60;
    for (let t = 0; t < 30 && w.seeds.length === 0; t++) w.step();
    expect(w.seeds.length).toBe(1);
    const s = w.seeds[0];
    s.vx = 10; // deterministic drift for the displacement pin
    s.vy = 0;
    const x0 = s.x;
    const y0 = s.y;
    w.step();
    expect(s.x).toBeCloseTo(x0 + 10 * DT, 9);
    expect(s.y).toBeCloseTo(y0, 9);
    // no second seed while the cooldown runs: keep stepping past the plant's
    // next think ticks (cooldown 600 ticks >> the 60 probed here)
    for (let t = 0; t < 60; t++) w.step();
    expect(w.seeds.length, 'cooldown blocks a second drop').toBe(1);
    expect(plant.seedsDropped).toBe(1);
  });

  it('an overlapping fish consumes a seed passively, recovers and carries the rest', () => {
    const w = new World(93, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: -100, 27: -100 })); // thrust/turn off
    f.energy = 0.5 * f.maxEnergy;
    // a seed directly on the fish (distance 0 < size 6): the 25% eaten share
    // is food now, the 75% carried share rides in the gut; no bite output, no
    // attempt cost
    w.spawnSeed(640, 360, parent.genome, 10, parent.id);
    const e0 = f.energy;
    w.step();
    expect(w.seeds, 'the seed was eaten').toHaveLength(0);
    const eaten = 2.5; // 10 * SEED_EATEN_SHARE 0.25
    const carried = 7.5; // 10 * SEED_CARRIED_SHARE 0.75
    // basal only — no bite attempt cost was charged (bite output is 0)
    expect(f.tissueEnergy).toBeCloseTo(0.5, 9);
    expect(f.energy + f.tissueEnergy).toBeCloseTo(e0 - basalCost(f.mass, DT, DEFAULT_CONFIG) + eaten, 9);
    expect(f.cooldown).toBe(2);
    expect(f.out[2], 'the fish never bit').toBe(0);
    expect(f.foodEnergy).toBeCloseTo(eaten, 9);
    expect(f.carriedSeed).not.toBeNull();
    expect(f.carriedSeed!.energy).toBeCloseTo(carried, 9);
    expect(f.carriedSeed!.parentId).toBe(parent.id);
    expect(genomeJson(f.carriedSeed!.genome)).toBe(genomeJson(parent.genome));
  });

  it('a second seed while already carrying only gives food (the gut keeps the first seed)', () => {
    const w = new World(94, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: -100, 27: -100 }));
    f.energy = 0.2 * f.maxEnergy; // low enough that two seed shares stay under maxEnergy
    const s1 = w.spawnSeed(640, 360, parent.genome, 10, parent.id);
    w.step();
    const carried = f.carriedSeed!;
    expect(carried).not.toBeNull();
    const foodAfterFirst = f.foodEnergy;
    // a second seed, different parent id and energy, overlaps on the next tick
    w.spawnSeed(640, 360, parent.genome, 30, -1);
    w.step();
    expect(f.foodEnergy).toBe(foodAfterFirst);
    expect(w.seeds).toHaveLength(1);
    const e1 = f.energy + f.tissueEnergy;
    w.step();
    expect(w.seeds).toHaveLength(0);
    expect(f.foodEnergy).toBeCloseTo(foodAfterFirst + 7.5, 9); // 25% of 30
    expect(f.energy + f.tissueEnergy).toBeCloseTo(e1 - basalCost(f.mass, DT, DEFAULT_CONFIG) + 7.5, 9);
    // the gut still holds the FIRST seed
    expect(f.carriedSeed!.energy).toBe(carried.energy);
    expect(f.carriedSeed!.parentId).toBe(parent.id);
    expect(genomeJson(f.carriedSeed!.genome)).toBe(genomeJson(s1.genome));
  });

  it('the next excretion plants the carried seed at the fish column with the carried share energy and credits the parent', () => {
    const w = new World(95, { ...QUIET, maxFish: 1, maxPlants: 4 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    // the seed rides with a nutrient establishment endowment
    w.spawnSeed(640, 360, parent.genome, 10, parent.id, 40);
    w.step();
    expect(f.carriedSeed).not.toBeNull();
    const carriedEnergy = f.carriedSeed!.energy;
    expect(carriedEnergy).toBeCloseTo(7.5, 9); // 75% of 10
    const carriedNutrient = f.carriedSeed!.nutrient ?? 0;
    expect(carriedNutrient).toBe(40);
    // force the excretion threshold to trip on the next step (the accumulation
    // rate itself is stage4.excrement territory)
    f.excreta = DEFAULT_CONFIG.excretaPerMass * f.mass - 1e-9;
    const groundBefore = groundAt(w.ground, 640);
    w.step();
    // the seed became a plant at the fish's x, fed with the carried share and
    // the gut nutrient
    const child = w.plants.find((p) => p.x === 640 && p.id !== parent.id);
    expect(child, 'the carried seed was planted').toBeDefined();
    // birth-tick ledger: the planted energy and gut nutrient, then the newborn
    // plant runs the stage-5 metabolism right after (photo in, ground uptake
    // into the NUTRIENT pool, basal out; grow output is 0 — brain never
    // thought). Round-19 two-resource model: uptake never touches energy.
    const dump = DEFAULT_CONFIG.excretaPerMass * f.mass - 1e-9
      + DEFAULT_CONFIG.excretionFrac * basalCost(f.mass, DT, DEFAULT_CONFIG);
    const uptake = Math.min(
      groundBefore + dump,
      child!.nutrientMax - Math.min(child!.nutrientMax, carriedNutrient),
      DEFAULT_CONFIG.plantUptake * (0.5 + child!.genome.appearance.bushiness)
        * (child!.height / child!.maxHeight) * DT,
    );
    const nutrientUpkeep = 0.0033
      * Math.pow(child!.height * (0.4 + child!.genome.appearance.bushiness * 0.6), 0.75) * DT;
    expect(child!.energy).toBeCloseTo(
      Math.min(child!.maxEnergy, carriedEnergy)
      + photosynthesisOf(child!) - plantBurnCost(child!),
      9,
    );
    expect(child!.nutrient).toBeCloseTo(
      Math.min(child!.nutrientMax, carriedNutrient) + uptake - nutrientUpkeep,
      9,
    );
    expect(genomeJson(child!.genome)).toBe(genomeJson(parent.genome));
    // the living parent got the offspring credit
    expect(parent.offspring).toBe(1);
    // the gut is empty and the excreta still dissolved into the ground
    expect(f.carriedSeed).toBeNull();
    expect(groundAt(w.ground, 640)).toBeGreaterThan(groundBefore);
  });

  it('a carried seed whose parent is gone still plants (no crash, no credit)', () => {
    const w = new World(96, { ...QUIET, maxFish: 1, maxPlants: 4 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const gone = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    w.spawnSeed(640, 360, gone.genome, 10, gone.id);
    w.step();
    expect(f.carriedSeed).not.toBeNull();
    // the parent dies before the carrier excretes (age death: an energy-0
    // plant is resurrected by photosynthesis within the same tick, so age is
    // the deterministic kill)
    gone.age = gone.lifespan + 1;
    w.step();
    expect(w.plants.find((p) => p.id === gone.id)).toBeUndefined();
    f.excreta = DEFAULT_CONFIG.excretaPerMass * f.mass - 1e-9;
    const plantsBefore = w.plants.length;
    w.step();
    expect(w.plants.length, 'the seed still planted').toBe(plantsBefore + 1);
    expect(w.plants.every((p) => p.offspring === 0), 'no offspring credit without a living parent').toBe(true);
  });

  it('at the plant cap a carried seed is kept, not dropped or planted', () => {
    const w = new World(97, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const holder = w.spawnPlant(100, WORLD_H, plantGenome()); // fills maxPlants 1
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    w.spawnSeed(640, 360, holder.genome, 10, holder.id);
    w.step();
    expect(f.carriedSeed).not.toBeNull();
    f.excreta = DEFAULT_CONFIG.excretaPerMass * f.mass - 1e-9;
    w.step();
    // the excreta dumped but the seed stays in the gut (no replacement)
    expect(f.carriedSeed, 'the carrier keeps the seed at the plant cap').not.toBeNull();
    expect(w.plants).toHaveLength(1);
  });

  it('fishless seeds decay lean into the water/ground grids and return their nutrient whole', () => {
    const w = new World(98, { ...QUIET, maxFish: 0, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const holder = w.spawnPlant(100, WORLD_H, plantGenome());
    const seed = w.spawnSeed(640, 360, holder.genome, 10, holder.id, 40);
    seed.vx = 0;
    seed.vy = 0;
    seed.age = 29.999; // one tick from expiry
    const plantsBefore = w.plants.length;
    const ambBefore = ambientAt(w.ambient, 640, 360);
    const groundBefore = groundAt(w.ground, 640);
    w.step();
    expect(w.seeds, 'the expired seed is gone').toHaveLength(0);
    expect(w.plants.length, 'no fish means no planting').toBe(plantsBefore);
    // balance pass: fishless decay is deliberately LEAN — an expired seed
    // recycles only 25% of its energy, split half/half into water and ground
    // (12.5% each; generous decay was fertilizing ungrazed stands into
    // coral-thugging monocultures). The NUTRIENT endowment is not lean: it
    // returns to the ground whole (establishment capital, not food). A
    // 10-energy seed with a 40-nutrient endowment thus deposits 1.25 E in
    // each grid plus 40 nutrient into the ground = 41.25 ground total before
    // the one-step grid dynamics (one diffusion+decay pass on an interior
    // column with zero neighbors: x0.8 then x0.9998 -> 41.25*0.79984).
    const ambDelta = ambientAt(w.ambient, 640, 360) - ambBefore;
    const groundDelta = groundAt(w.ground, 640) - groundBefore;
    expect(ambDelta, 'the water quarter of the decay').toBeGreaterThan(1);
    expect(ambDelta).toBeLessThanOrEqual(1.25);
    expect(groundDelta, 'the ground quarter + the whole nutrient endowment').toBeGreaterThan(30);
    expect(groundDelta).toBeLessThanOrEqual(41.25);
  });

  it('the maxSeeds cap blocks further drops with no eviction', () => {
    const w = new World(99, { ...QUIET, maxFish: 0, maxPlants: 2, maxSeeds: 2 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({}, [], { 9: -100, 10: -100, 11: -100, 12: 5 }));
    plant.age = 60;
    expect(plant.energy, 'the plant can afford the drop').toBeGreaterThanOrEqual(3 * seedCostOf(plant));
    w.spawnSeed(100, 100, plant.genome, 5, -1);
    w.spawnSeed(110, 100, plant.genome, 5, -1);
    const energyBefore = plant.energy;
    for (let t = 0; t < 30; t++) w.step();
    expect(w.seeds, 'the cap holds with no eviction').toHaveLength(2);
    expect(plant.seedsDropped, 'no drop happened under the cap').toBe(0);
    // the plant only moved by photo/burn — it never paid a seed cost
    expect(plant.energy).toBeGreaterThan(energyBefore);
  });
});

describe('round12 seeds: diet gating on seed eating', () => {
  it('a carnivore leaves an overlapping seed untouched (no food, no carry)', () => {
    const w = new World(103, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({ diet: 0.9 }, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    const e0 = f.energy;
    w.spawnSeed(640, 360, parent.genome, 10, parent.id);
    w.step();
    expect(w.seeds, 'the carnivore did not eat the seed').toHaveLength(1);
    expect(w.seeds[0].energy).toBe(10); // the seed is not even nibbled
    expect(f.energy, 'basal only — no seed energy moved').toBeCloseTo(e0 - basalCost(f.mass, DT, DEFAULT_CONFIG), 9);
    expect(f.foodEnergy).toBe(0);
    expect(f.carriedSeed, 'nothing rides in the gut').toBeNull();
  });

  it('an omnivore banks half of the eaten share; the carried share rides whole', () => {
    const w = new World(104, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({ diet: 0.5 }, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    const e0 = f.energy;
    w.spawnSeed(640, 360, parent.genome, 10, parent.id);
    w.step();
    expect(w.seeds, 'the omnivore ate the seed').toHaveLength(0);
    // round-19 economics: only the instant 25% food share is diet-scaled —
    // the omnivore banks 10 * 0.25 * 0.5 = 1.25 now; the gut carries the FULL
    // 75% share (7.5) regardless of diet (the seed itself is intact)
    const eaten = 1.25;
    const carried = 7.5;
    expect(f.energy + f.tissueEnergy).toBeCloseTo(e0 - basalCost(f.mass, DT, DEFAULT_CONFIG) + eaten, 9);
    expect(f.foodEnergy).toBeCloseTo(eaten, 9);
    expect(f.carriedSeed, 'the gut carries the full carried share').not.toBeNull();
    expect(f.carriedSeed!.energy).toBeCloseTo(carried, 9);
    expect(f.carriedSeed!.parentId).toBe(parent.id);
  });

  it('a herbivore gains the full eaten share and carries the full carried share', () => {
    const w = new World(105, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const parent = w.spawnPlant(100, WORLD_H, plantGenome());
    const f = w.spawnFish(640, 360, fishGenome({ diet: 0.1 }, [], { 26: -100, 27: -100 }));
    f.energy = 0.5 * f.maxEnergy;
    const e0 = f.energy;
    w.spawnSeed(640, 360, parent.genome, 10, parent.id);
    w.step();
    expect(w.seeds).toHaveLength(0);
    const eaten = 2.5; // 10 * 0.25 * 1 (herbivores pay no foraging penalty)
    expect(f.energy + f.tissueEnergy).toBeCloseTo(e0 - basalCost(f.mass, DT, DEFAULT_CONFIG) + eaten, 9);
    expect(f.foodEnergy).toBeCloseTo(eaten, 9);
    expect(f.carriedSeed!.energy).toBeCloseTo(7.5, 9);
  });
});

describe('round7 seeds: seedDx/seedDy sensing (the last two fish inputs)', () => {
  /** Fish at (640, 360) with vision 0 (range 48 = 48 + 0*232), thinking on step 1. */
  function worldWithSeedAt(x: number, y: number): { w: World; f: Fish; seed: Seed | undefined } {
    const w = new World(101, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const holder = w.spawnPlant(100, WORLD_H, plantGenome());
    // parity: the two vents take ids 1-2, the plant id 3, so the fish (id 4,
    // even) thinks on tick 0 = step 1
    const f = w.spawnFish(640, 360, fishGenome({ vision: 0 }));
    const seed = x === y && x === -1 ? undefined : w.spawnSeed(x, y, holder.genome, 10, holder.id);
    return { w, f, seed };
  }

  function seedSlots(f: Fish): [number, number] {
    expect(f.brain.nodeIds[23], 'seedDx is input slot 23 (node id 24)').toBe(24);
    expect(f.brain.nodeIds[24], 'seedDy is input slot 24 (node id 25)').toBe(25);
    return [f.brain.activationArray[23], f.brain.activationArray[24]];
  }

  it('points at the closest seed in range, normalized by the vision range', () => {
    const { w, f } = worldWithSeedAt(652, 355); // +12 right, 5 up
    w.step();
    const [dx, dy] = seedSlots(f);
    expect(dx).toBeCloseTo(12 / 48, 6);
    expect(dy).toBeCloseTo(-5 / 48, 6);
  });

  it('a seed straight below reads (0, +1) at the range edge', () => {
    const { w, f } = worldWithSeedAt(640, 408); // 48 px below = the range edge
    w.step();
    const [dx, dy] = seedSlots(f);
    expect(dx).toBeCloseTo(0, 9);
    expect(dy).toBeCloseTo(1, 6);
  });

  it('with no seeds in range both slots read 0', () => {
    const { w, f } = worldWithSeedAt(-1, -1);
    w.step();
    const [dx, dy] = seedSlots(f);
    expect(dx).toBe(0);
    expect(dy).toBe(0);
    void w;
  });
});

describe('round7 seeds: plant brain shape (8 inputs / 4 outputs, dropSeed = node 12)', () => {
  it('IO.plant has 4 outputs ending in dropSeed (node id 12) and a spore can still be born fishless', () => {
    expect(IO.plant.outputs).toBe(4);
    expect(IO.plant.outputNames).toEqual(['grow', 'reproduce', 'toxin', 'dropSeed']);
    const w = new World(102, { ...QUIET, maxFish: 0, maxPlants: 4 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    // spore reproduction needs no fish: reproduce pinned high, energy rich
    const parent = w.spawnPlant(320, WORLD_H, plantGenome({}, [[2, 10, 10]], { 10: 5 }));
    parent.age = 60;
    parent.energy = parent.maxEnergy;
    const before = w.plants.length;
    for (let t = 0; t < 30 && w.plants.length === before; t++) w.step();
    expect(w.plants.length, 'a spore child was born without any fish').toBe(before + 1);
    const child = w.plants[w.plants.length - 1];
    expect(child.id).not.toBe(parent.id);
    // spore provision = plantSporeFraction * child maxEnergy
    // (centralized in plant.ts: maxEnergy = 16 * maxHeight, 80..360)
    const childMax = plantMaxEnergy(plantMaxHeight(child.genome.appearance.bushiness));
    expect(child.energy).toBeCloseTo(DEFAULT_CONFIG.plantSporeFraction * childMax, 6);
    // round-19 two-resource model: the child also banks the nutrient endowment
    expect(child.nutrient).toBeCloseTo(
      SEED_NUTRIENT_ENDOW * plantMaxNutrient(plantMaxHeight(child.genome.appearance.bushiness)),
      6,
    );
    expect(parent.offspring).toBe(1);
  });
});
