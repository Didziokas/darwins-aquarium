/**
 * Round-19/20 regression pins that had no home in the round files:
 *
 * - the two-resource plant pool as a GROWTH gate: growth spends ground
 *   nutrient per px (PLANT_NUTRIENT_PER_PX 4) and stalls when the pool is
 *   empty even with a full energy bank and an active grow output, and a dying
 *   plant returns its whole nutrient pool to the ground cell at its x;
 * - the evolvable plant anchor gene: plantAnchorGap maps 0/0.5/1 to 4/8.5/13
 *   px (undefined = the 0.5 default) and an old save without the gene loads
 *   with the 0.5 default;
 * - the dragonflySpawns config toggle: default true, gates ONLY the
 *   background dragonfly spawns (worms unaffected), and round-trips through
 *   persistence (old saves without the key default true);
 * - shade height asymmetry: a SHORTER neighbor casts no shade at all, an
 *   equal-height neighbor casts the reduced SHADE_EQUAL_HEIGHT (0.25) density
 *   share, a taller neighbor shades via 0.25 + 0.75*rel (plantShadeStrength
 *   2.4, plantShadeRadius 48);
 * - the round-20 plantSeekRange (900): a herbivore's seekPlant lock reaches
 *   far past the shared seekRange (400) up to 900 px, while seekPrey keeps
 *   its 400 px gate and carnivores have no plant lock at all;
 * - seed-vs-spore parent efficiency: the fish-carried seed is the cheap path.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { groundAt } from '../src/sim/energy';
import { IO, LEGACY_FISH_IO, type AppearanceGenes, type Genome, type TraitGenes } from '../src/sim/genome';
import {
  plantAnchorGap, plantMaxEnergy, plantMaxHeight, plantMaxNutrient,
} from '../src/sim/entities/plant';
import { SEED_NUTRIENT_ENDOW } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';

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

function fishGenome(
  traits: Partial<TraitGenes>,
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i < 26 + LEGACY_FISH_IO.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  }
  return {
    type: 'fish', nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

// minFish: 0 keeps the round-21 baked-elite floor fill out of these fixtures:
// with the seed archive now admitting genome-less baked-elite fish at the
// default minFish=30 floor, the controlled-seek trajectories would be
// contaminated by immigrant fish. Floor-filling is disabled here on purpose.
const QUIET = {
  wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000,
  maxFish: 0, minFish: 0,
};

/** lightAt at a crown y (the photosynthesis light factor). */
function lightAtCrown(crownY: number, light: number): number {
  return Math.exp(-DEFAULT_CONFIG.kLight * crownY / WORLD_H) * light;
}

describe('round20 two-resource growth: the nutrient pool gates the build', () => {
  // grow output (node 9) driven hard off energyFrac (input 2)
  const growGenome = (): Genome => plantGenome(
    { bushiness: 0.5, surface: 0.5 },
    [[2, 9, 10]],
  );

  it('a plant with an active grow output but an empty nutrient pool never grows and pays no growth cost', { timeout: 30_000 }, () => {
    // light 0 + plantBasal 0: the ONLY energy flows are photosynthesis (0)
    // and the growth cost, so any height/energy change would be growth
    const w = new World(53, { ...QUIET, light: 0, plantBasal: 0 });
    const p = w.spawnPlant(320, WORLD_H, growGenome());
    p.energy = 1000; // energyFrac ~0.28 -> the grow output fires well above 0.5
    p.nutrient = 0;
    const h0 = p.height;
    let sawGrowSignal = false;
    for (let t = 0; t < 12; t++) {
      w.ground.values.fill(0); // fixture isolation: no uptake flux at the plant
      const hPrev = p.height;
      const ePrev = p.energy;
      w.step();
      if (p.out[0] > 0.5) sawGrowSignal = true;
      // the grow drive is active but the pool caps the build at 0 px
      expect(p.height, `tick ${w.tick}`).toBe(hPrev);
      expect(p.energy, `tick ${w.tick}`).toBe(ePrev);
      expect(p.nutrient).toBe(0);
    }
    expect(sawGrowSignal, 'the grow output was actually active (the stall is nutrient-caused)').toBe(true);
    expect(p.height).toBe(h0);
  });

  it('with nutrient scarce the build spends only the surplus above the survival reserve', { timeout: 30_000 }, () => {
    const w = new World(53, { ...QUIET, plantBasal: 0 });
    const p = w.spawnPlant(320, WORLD_H, growGenome());
    p.energy = 1000;
    p.nutrient = 1.04; // 0.04 above the reserve funds at most 0.01 px
    let pinned = false;
    for (let t = 0; t < 12 && !pinned; t++) {
      w.ground.values.fill(0); // fixture isolation: uptake stays 0 at x=320
      const hPrev = p.height;
      const ePrev = p.energy;
      const nPrev = p.nutrient;
      w.step();
      if (p.height > hPrev) {
        pinned = true;
        expect(groundAt(w.ground, p.x), 'fixture guard: no uptake at the plant').toBe(0);
        const grow = p.out[0];
        const mass = hPrev * (0.4 + 0.5 * 0.6); // built height (round-20)
        const upkeep = 0.0033 * Math.pow(mass, 0.75) * DT;
        const nMid = nPrev - upkeep;
        const dh = Math.min(2 * grow * DT, p.maxHeight - hPrev, (nMid - 1) / 4);
        expect(p.height - hPrev, 'grown exactly the nutrient-funded height').toBeCloseTo(dh, 12);
        expect(p.nutrient, 'the pool paid 4 E per grown px and kept the reserve').toBeCloseTo(1, 12);
        // energy ledger on the growth tick: photosynthesis (crown at the
        // pre-growth height, step 5) minus the growth cost. Round-20 P1/P2:
        // the cost is NO LONGER multiplied by lightAt — tissue is priced the
        // same in the dark, so zero-light growth still consumes energy; no
        // neighbors -> shade 1.
        const la = lightAtCrown(p.y - hPrev, DEFAULT_CONFIG.light);
        const photo = DEFAULT_CONFIG.photo * (0.5 + 0.5) * (0.5 + 0.5)
          * Math.min(2.2, 0.45 + hPrev / 180)
          * la * p.brain.efficiency * DT;
        const growthCost = DEFAULT_CONFIG.growthCostK * (0.5 + 0.5) * (0.5 + 0.5)
          * p.brain.efficiency * dh;
        expect(p.energy - ePrev, 'photo gain minus the growth cost').toBeCloseTo(photo - growthCost, 11);
      }
    }
    expect(pinned, 'the plant grew on its first think tick').toBe(true);
    // The reserve funds upkeep but cannot be spent on further growth.
    const h = p.height;
    w.ground.values.fill(0);
    w.step();
    expect(p.height).toBe(h);
  });

  it('zero-light growth still costs energy: the dark plant pays the full tissue price with no photosynthesis', { timeout: 30_000 }, () => {
    // Round-20 P1/P2 regression: the growth cost is NOT multiplied by lightAt.
    // In a zero-light world the ONLY energy flow is the growth cost, so the
    // plant must LOSE exactly growthCostK * (0.5+b) * (0.5+s) * shade * eff
    // * dh while it grows — growth in the dark is funded by stored energy,
    // never free.
    const w = new World(53, { ...QUIET, light: 0, plantBasal: 0 });
    const p = w.spawnPlant(320, WORLD_H, growGenome());
    p.energy = 1000;
    p.nutrient = 40; // pool/4 >> the per-tick drive: the grow output caps dh
    let pinned = false;
    for (let t = 0; t < 12 && !pinned; t++) {
      w.ground.values.fill(0); // fixture isolation: no uptake, no photo anyway
      const hPrev = p.height;
      const ePrev = p.energy;
      w.step();
      if (p.height > hPrev) {
        pinned = true;
        const grow = p.out[0];
        // no neighbors -> shade 1; the pool is large so the drive caps dh
        // (nMid = the pool after this tick's upkeep, as in the source order)
        const mass = hPrev * (0.4 + 0.5 * 0.6);
        const upkeep = 0.0033 * Math.pow(mass, 0.75) * DT;
        const dh = Math.min(2 * grow * DT, p.maxHeight - hPrev, (40 - upkeep) / 4);
        expect(p.height - hPrev, 'the plant grew in total darkness').toBeCloseTo(dh, 12);
        const cost = DEFAULT_CONFIG.growthCostK * (0.5 + 0.5) * (0.5 + 0.5)
          * p.brain.efficiency * dh;
        expect(p.energy, 'zero-light growth consumes energy').toBeLessThan(ePrev);
        expect(ePrev - p.energy, 'exactly the light-free tissue price')
          .toBeCloseTo(cost, 11);
      }
    }
    expect(pinned, 'the plant grew on its first think tick').toBe(true);
  });

  it('a dying plant returns its whole nutrient pool to the ground cell at its x', { timeout: 30_000 }, () => {
    const w = new World(53, { ...QUIET, light: 0, plantBasal: 0 });
    const p = w.spawnPlant(320, WORLD_H, plantGenome({}, []));
    p.energy = 0; // corpse energy 0 so the ground delta is the nutrient return alone
    p.nutrient = 3.5;
    w.ground.values.fill(0);
    const mass = p.height * (0.4 + 0 * 0.6);
    const upkeep = 0.0033 * Math.pow(mass, 0.75) * DT; // step 5 runs before the death pass
    w.step();
    expect(w.plants).toHaveLength(0);
    // the ground grid is float32: pin the frounded cell value exactly
    expect(groundAt(w.ground, p.x), 'whole pool minus one tick of upkeep returned to the ground')
      .toBe(Math.fround(3.5 - upkeep));
  });
});

describe('round20 anchor gene: mapping, default and persistence', () => {
  it('plantAnchorGap maps the gene 0/0.5/1 to 4/8.5/13 px and treats undefined as the 0.5 default', () => {
    expect(plantAnchorGap(0)).toBe(4);
    expect(plantAnchorGap(0.5)).toBe(8.5);
    expect(plantAnchorGap(1)).toBe(13);
    expect(plantAnchorGap(undefined)).toBe(8.5);
  });

  it('an old save whose plant genomes lack the anchor gene loads with the 0.5 default', () => {
    const w = new World(77, { maxFish: 0 });
    w.spawnPlant(320, WORLD_H, plantGenome({ anchor: 0.25, bushiness: 0.5 }, []));
    const doc = JSON.parse(serializeWorld(w)) as any;
    delete doc.plants[0].genome.appearance.anchor;
    const b = deserializeWorld(JSON.stringify(doc));
    expect(b.plants[0].genome.appearance.anchor).toBe(0.5);
    expect(plantAnchorGap(b.plants[0].genome.appearance.anchor)).toBe(8.5);
  });
});

describe('round20 dragonflySpawns toggle', () => {
  it('defaults to true in DEFAULT_CONFIG', () => {
    expect(DEFAULT_CONFIG.dragonflySpawns).toBe(true);
  });

  it('off: background dragonfly spawns never fire while worms keep spawning on their interval', () => {
    const w = new World(91, { wormInterval: 1, dragonflyInterval: 1, dragonflySpawns: false });
    let worms = 0;
    for (let t = 1; t <= 12; t++) {
      w.step();
      for (const fd of w.foods) {
        if (fd.foodKind === 'dragonfly') throw new Error(`dragonfly spawned at tick ${w.tick}`);
        else worms++;
      }
    }
    expect(worms, 'worms are unaffected by the toggle').toBeGreaterThan(0);
  });

  it('on (control): the same intervals do spawn dragonflies', () => {
    const w = new World(91, { wormInterval: 1, dragonflyInterval: 1 });
    let flies = 0;
    for (let t = 1; t <= 12; t++) {
      w.step();
      flies += w.foods.filter((fd) => fd.foodKind === 'dragonfly').length;
    }
    expect(flies).toBeGreaterThan(0);
  });

  it('persists as false, and an old save without the key loads true', () => {
    const w = new World(91, { dragonflySpawns: false });
    const doc = JSON.parse(serializeWorld(w)) as any;
    expect(doc.config.dragonflySpawns).toBe(false);
    const b = deserializeWorld(JSON.stringify(doc));
    expect(b.config.dragonflySpawns).toBe(false);
    delete doc.config.dragonflySpawns;
    const b2 = deserializeWorld(JSON.stringify(doc));
    expect(b2.config.dragonflySpawns, 'old saves default the toggle on').toBe(true);
  });
});

describe('round20 shade height asymmetry', () => {
  it('shorter neighbor: no shade; equal heights: the 0.25 density share; taller: 0.25 + 0.75*rel', { timeout: 30_000 }, () => {
    // Ratio method: plantBasal 0 so the net energy delta IS the photo gain;
    // the same plant A is measured alone, then with a neighbor B whose height
    // is rewritten between steps (shorter -> equal -> taller).
    const w = new World(61, { ...QUIET, plantBasal: 0 });
    const a = w.spawnPlant(320, WORLD_H, plantGenome({}, [])); // bushiness 0.5: maxH 220
    a.height = 200;
    w.ground.values.fill(0);
    let e0 = a.energy;
    w.step();
    const gainAlone = a.energy - e0;
    expect(gainAlone).toBeGreaterThan(0);

    const b = w.spawnPlant(344, WORLD_H, plantGenome({ bushiness: 0.65 }, [])); // maxH 262
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy); // the source's own distance form
    expect(d, 'fixture: the neighbor sits inside the 48 px shade radius').toBeLessThan(48);

    // shorter neighbor: rel < 0 -> vertical 0 -> NO shade at all
    b.height = 100;
    e0 = a.energy;
    w.step();
    expect(a.energy - e0, 'a strictly shorter neighbor casts no shade').toBeCloseTo(gainAlone, 11);

    // equal heights: the reduced SHADE_EQUAL_HEIGHT = 0.25 density share
    b.height = 200;
    e0 = a.energy;
    w.step();
    const shadeEqual = 1 - (b.height / 180) * (1 - d / 48) * DEFAULT_CONFIG.plantShadeStrength * 0.25;
    const gainEqual = a.energy - e0;
    expect(gainEqual, 'equal heights shade exactly by the 0.25 share')
      .toBeCloseTo(gainAlone * shadeEqual, 12);

    // taller neighbor: vertical = 0.25 + 0.75*rel, rel = (260-200)/260
    b.height = 260;
    e0 = a.energy;
    w.step();
    const rel = (260 - 200) / 260;
    const vertical = 0.25 + (1 - 0.25) * rel;
    const shadeTall = Math.max(
      0.025,
      1 - (260 / 180) * (1 - d / 48) * DEFAULT_CONFIG.plantShadeStrength * vertical,
    );
    const gainTall = a.energy - e0;
    expect(gainTall, 'a taller neighbor shades by 0.25 + 0.75*rel')
      .toBeCloseTo(gainAlone * shadeTall, 12);
    expect(gainTall, 'a taller neighbor shades harder than an equal one').toBeLessThan(gainEqual);
    expect(gainEqual, 'an equal neighbor shades while a shorter one does not').toBeLessThan(gainAlone);
  });
});

describe('round20 plantSeekRange 900: plant locks reach past the shared seekRange', () => {
  // Spawn-static fish still CRUISE (~0.4 px/tick in their spawn heading), so
  // every "no lock" pin is an identical-trajectory control over a SHORT
  // window (60 ticks: the cruise cannot carry the fish into lock range) with
  // the same seed, the same spawn and the same genome except the seek bias.
  // With no lock the bias is provably inert -> the trajectories are bit-equal.
  // Round-21 isolation: minFish 0 (in QUIET) and minPlants 0 keep the baked
  // elite floor immigrants/top-ups out — genome-less floor spawns are now
  // baked-elite recombinants whose evolved growers/hunters contaminate the
  // controlled trajectories (measured hover 198.7 px with floor plants vs
  // 24.3 px without).
  const finalPos = (bias33: number, diet: number, gap: number, plantX = 900, ticks = 60):
    { x: number; y: number } => {
    const w = new World(97, { ...QUIET, maxFish: 5, minPlants: 0, basal: 0, moveCostK: 0 });
    const p = w.spawnPlant(plantX, WORLD_H, plantGenome({}, []));
    const fx = p.x - gap;
    const fy = p.y - p.height; // foliage center: the seek target
    const f = w.spawnFish(fx, fy, fishGenome(
      { diet }, [], bias33 === 0 ? { 28: -100 } : { 33: bias33, 28: -100 },
    ));
    if (bias33 !== 0) f.out[7] = 1; // pre-seed seekPlant for tick 1 think parity
    for (let t = 0; t < ticks; t++) w.step();
    return { x: f.x, y: f.y };
  };

  it('a herbivore with seekPlant active approaches a plant 600 px away (beyond the 400 seekRange)', { timeout: 120_000 }, () => {
    const f = finalPos(5, 0, 600, 900, 1200);
    // rebuild the identical fixture to re-derive the foliage the fish chased
    const w = new World(97, { ...QUIET, maxFish: 5, minPlants: 0, basal: 0, moveCostK: 0 });
    const plant = w.spawnPlant(900, WORLD_H, plantGenome({}, []));
    const d = Math.hypot(f.x - plant.x, f.y - (plant.y - plant.height));
    expect(d, 'the 600 px gap closed to a hover at the foliage').toBeLessThan(150);
  });

  it('a plant beyond 900 px produces no lock: the trajectory is bit-identical to a fish without the seek bias', { timeout: 120_000 }, () => {
    // plant at 1400, fish 1000 px away: the 60-tick cruise cannot close into
    // the 900 px lock radius (the long-window version would chase once the
    // cruise drifts the fish inside the range — that is the 900 gate working)
    const withSeek = finalPos(5, 0, 1000, 1400, 60);
    const without = finalPos(0, 0, 1000, 1400, 60);
    expect(withSeek.x, 'no lock: identical trajectory').toBe(without.x);
    expect(withSeek.y, 'no lock: identical trajectory').toBe(without.y);
  });

  it('a carnivore has no plant lock at all: seekPlant bias changes nothing even at 300 px', { timeout: 120_000 }, () => {
    const withSeek = finalPos(5, 0.9, 300);
    const without = finalPos(0, 0.9, 300);
    expect(withSeek.x, 'carnivore: identical trajectory').toBe(without.x);
    expect(withSeek.y, 'carnivore: identical trajectory').toBe(without.y);
  });

  it('seekPrey keeps its 400 px gate: closing at 350 px, bit-identical trajectory at 600 px', { timeout: 120_000 }, () => {
    const run = (bias32: number, gap: number, ticks = 900): { x: number; y: number; preyX: number; preyY: number } => {
      // Isolate this pair so an immigrant cannot redirect the hunter.
      const w = new World(101, { ...QUIET, maxFish: 2, minPlants: 0, basal: 0, moveCostK: 0 });
      const hunter = w.spawnFish(600, 200, fishGenome(
        { diet: 0.9, size: 2, biteForce: 1 },
        [],
        bias32 === 0 ? { 28: -100 } : { 32: bias32, 28: -100 },
      ));
      if (bias32 !== 0) hunter.out[6] = 1; // seekPrey (out index 6 = node 32)
      const prey = w.spawnFish(600 + gap, 200, fishGenome({ diet: 0, size: 0.5 }, [], {}));
      for (let t = 0; t < ticks && prey.wounds === 0; t++) w.step();
      return { x: hunter.x, y: hunter.y, preyX: prey.x, preyY: prey.y };
    };
    // inside the unchanged 400 gate: the hunter closes on the prey
    const a = run(5, 350);
    const dA = Math.hypot(a.x - a.preyX, a.y - a.preyY);
    expect(dA, 'the hunter closed on the 350 px prey').toBeLessThan(100);
    // beyond it: no lock -> the biased hunter swims the exact same line as an
    // unbiased control (same seed, same cruise). The no-lock window is 360
    // ticks: even a worst-case ~1 px/tick opposing cruise cannot close a
    // 600 px gap into the 400 px gate within it, and the first immigration-
    // stream arrival (tick 600, an elite-derived genome since round 21) falls
    // OUTSIDE the window — so the control never has a second lockable target
    // and stays bit-identical regardless of the spawn RNG stream.
    const withSeek = run(5, 600, 360);
    const without = run(0, 600, 360);
    expect(withSeek.x, 'no prey lock: identical trajectory').toBe(without.x);
    expect(withSeek.y, 'no prey lock: identical trajectory').toBe(without.y);
  });
});

describe('round20 seed-vs-spore parent efficiency', () => {
  it('dropping a seed costs the parent strictly less energy than sporing the same child', { timeout: 30_000 }, () => {
    // Two identical parents in two identical worlds (same seed), one wired to
    // dropSeed (node 12), one to the spore reproduce output (node 10). Light 0
    // + plantBasal 0: the energy ledger is the reproduction cost alone. The
    // round-19 economics make the fish-carried seed the CHEAP high-cadence
    // path: seedCost = clamp(0.08*maxEnergy, 8, 80) vs the spore's
    // plantSporeFraction * child.maxEnergy + cRepro * mass.
    const SEED_RUN = (wired: 10 | 12): { parentCost: number; viaSeed: boolean } => {
      const w = new World(67, { ...QUIET, light: 0, plantBasal: 0 });
      const parent = w.spawnPlant(320, WORLD_H, plantGenome(
        { bushiness: 0.5, surface: 0.5, anchor: 0 }, [[2, wired, 10]],
      ));
      parent.age = 60; // compare costs after the juvenile period
      parent.energy = 3000; // >= seedCost*3 and any repro threshold
      const e0 = parent.energy;
      for (let t = 0; t < 8; t++) {
        w.step();
        if (wired === 12 ? w.seeds.length > 0 : w.plants.length > 1) break;
      }
      return { parentCost: e0 - parent.energy, viaSeed: w.seeds.length > 0 };
    };
    const seed = SEED_RUN(12);
    const spore = SEED_RUN(10);
    expect(seed.viaSeed, 'the seed path released a drifting seed').toBe(true);
    // the seed parent pays exactly the clamped seed cost (0.08*3520 -> 80)
    expect(seed.parentCost).toBeCloseTo(80, 9);
    // the spore parent pays the (sparse-discounted) provision + cRepro*mass
    // for the same child genome — several times the seed cost
    expect(spore.parentCost).toBeGreaterThan(seed.parentCost * 3);
    // analytically the seed path dominates outright: even the maximal seed
    // cost + maximal endowment is below the cheapest possible spore provision
    const maxSeedNutrient = SEED_NUTRIENT_ENDOW * plantMaxNutrient(plantMaxHeight(1));
    expect(80 + maxSeedNutrient)
      .toBeLessThan(DEFAULT_CONFIG.plantSporeFraction * plantMaxEnergy(80));
  });
});
