/**
 * Round-12 feeding contract, end to end:
 * - Diet gates partition the sources: flora (plants, corals) and drifting
 *   seeds need diet < 0.67 (strict); foods (worms, dragonflies) and fish prey
 *   need diet > 0.33. Herbivore (0.1): flora + seeds only. Omnivore (0.5):
 *   every source. Carnivore (0.9): foods + fish only.
 * - Omnivores take half transfers from coral, worms, dragonflies and seeds.
 *   Plant bites transfer a full mouthful at a 10% effort premium.
 * - The base bite cost is cBite * mass * (1 + 2 * biteForce). A
 *   targetless attempt (no edible target in range) pays NOTHING and sets NO
 *   cooldown — there is no whiff cost anymore.
 * - seekPrey AUTO-BITES inside the normal bite range with no bite output:
 *   full bite cost, size-dependent recovery, contract damage, hidden prey excluded.
 * - An omnivore biting exposed prey in thin foliage also gets 25% of the
 *   regular plant-bite transfer.
 * - Kill rewards (step 14): carnivores take half the carcass value at full
 *   rate, omnivores at 65%; a herbivore kill pays NOTHING and the carcass
 *   takes the normal corpse path.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { ambientAt, basalCost, moveCost } from '../src/sim/energy';
import { IO, LEGACY_FISH_IO } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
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

function plantGenome(appearance: Partial<AppearanceGenes> = {}): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.plant.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.plant.inputs + 1; i <= IO.plant.inputs + IO.plant.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: 0 });
  }
  return {
    type: 'plant', nodes, connections: [],
    traits: { ...ZERO_TRAITS }, appearance: { ...ZERO_APPEARANCE, ...appearance }, speciesId: 0,
  };
}

function coralGenome(traits: Partial<TraitGenes> = {}): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'coral', nodes, connections: [],
    traits: { ...ZERO_TRAITS, ...traits }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

/** All-zero biases: outputs are exactly tanh(0) = 0 -> a stationary, inert fish. */
const INERT_OUTPUTS: Record<number, number> = {
  26: 0, 27: 0, 28: 0, 29: 0, 30: 0, 31: 0, 32: 0, 33: 0, 34: 0,
};

const BITE_BIAS: Record<number, number> = { ...INERT_OUTPUTS, 28: 5 };
const SEEK_PREY_BIAS: Record<number, number> = { ...INERT_OUTPUTS, 32: 5 };
const SEEK_PREY_OUT = 6; // out slot of output node 32

type Source = 'worm' | 'dragonfly' | 'plant' | 'coral' | 'fish';
const FLOOR_SOURCES: readonly Source[] = ['worm', 'plant', 'coral'];

function attemptCost(f: ReturnType<World['spawnFish']>): number {
  return DEFAULT_CONFIG.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);
}

/**
 * One bite-probe tick: a dummy (parity id 3) + a bite-pinned biter (id 4,
 * thinks and bites on step 1) next to exactly one target. Floor targets get
 * the biter resting exactly on the sim's floor rest so no clamp snap bills
 * movement cost. Returns the post-step state plus the target's pre-step
 * energy for cap math.
 */
function biteProbe(
  seed: number,
  diet: number,
  source: Source,
): {
  w: World;
  biter: ReturnType<World['spawnFish']>;
  target?: ReturnType<World['spawnWorm']> | ReturnType<World['spawnPlant']> | ReturnType<World['spawnCoral']>;
  victim?: ReturnType<World['spawnFish']>;
  targetStart: number;
} {
  const isFloor = FLOOR_SOURCES.includes(source);
  const w = new World(seed, { ...QUIET, maxFish: source === 'fish' ? 3 : 2 });
  w.spawnFish(20, 20, fishGenome({}));
  const biter = w.spawnFish(320, isFloor ? 0 : 180, fishGenome(
    { diet, size: 0.5 }, [], BITE_BIAS,
  ));
  if (isFloor) biter.y = w.groundY(320) - biter.size / 2 - 1;
  biter.energy = 0.5 * biter.maxEnergy;
  let target: ReturnType<World['spawnWorm']> | ReturnType<World['spawnPlant']> | ReturnType<World['spawnCoral']> | undefined;
  let victim: ReturnType<World['spawnFish']> | undefined;
  if (source === 'worm') target = w.spawnWorm(323);
  else if (source === 'dragonfly') target = w.spawnDragonfly(323, 180);
  else if (source === 'plant') target = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0.5 }));
  else if (source === 'coral') target = w.spawnCoral(320, WORLD_H, coralGenome());
  else {
    victim = w.spawnFish(323, 180, fishGenome({ size: 0 }, [], INERT_OUTPUTS));
    victim.energy = 0.5 * victim.maxEnergy;
  }
  const targetStart = target ? target.energy : 0;
  w.step();
  return { w, biter, target, victim, targetStart };
}

describe('round12: the three diet gates partition the sources', () => {
  it('a herbivore (diet 0.1) bites plants and corals only — worms, dragonflies and fish are gated out', () => {
    for (const source of ['plant', 'coral'] as const) {
      const { biter } = biteProbe(3001, 0.1, source);
      expect(biter.foodEnergy, `${source} transfers to a herbivore`).toBeGreaterThan(0);
    }
    for (const source of ['worm', 'dragonfly'] as const) {
      const { biter } = biteProbe(3001, 0.1, source);
      expect(biter.foodEnergy, `${source} is refused (foods need diet > 0.33)`).toBe(0);
    }
    const { victim } = biteProbe(3001, 0.1, 'fish');
    expect(victim!.wounds, 'fish prey is refused (needs diet > 0.33)').toBe(0);
  });

  it('an omnivore (diet 0.5) eats from every source', () => {
    for (const source of ['plant', 'coral', 'worm', 'dragonfly'] as const) {
      const { biter } = biteProbe(3002, 0.5, source);
      expect(biter.foodEnergy, `${source} transfers to an omnivore`).toBeGreaterThan(0);
    }
    const { victim, biter } = biteProbe(3002, 0.5, 'fish');
    expect(victim!.wounds, 'fish prey is bitten (damaged)').toBeGreaterThan(0);
    expect(biter.foodEnergy, 'fish bites yield a partial meal').toBeGreaterThan(0);
  });

  it('a carnivore (diet 0.9) bites worms, dragonflies and fish — never plants, corals or seeds', () => {
    for (const source of ['worm', 'dragonfly'] as const) {
      const { biter } = biteProbe(3003, 0.9, source);
      expect(biter.foodEnergy, `${source} transfers to a carnivore`).toBeGreaterThan(0);
    }
    const { victim, biter } = biteProbe(3003, 0.9, 'fish');
    expect(victim!.wounds, 'fish prey is bitten (damaged)').toBeGreaterThan(0);
    expect(biter.foodEnergy, 'fish bites yield a partial meal').toBeGreaterThan(0);
    for (const source of ['plant', 'coral'] as const) {
      const { biter: b2 } = biteProbe(3003, 0.9, source);
      expect(b2.foodEnergy, `${source} is refused (flora needs diet < 0.67)`).toBe(0);
    }
    // the seed gate on the passive path: a carnivore overlapping a seed leaves it
    const w = new World(3003, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 100, fishGenome({ diet: 0.9 }, [], INERT_OUTPUTS));
    const seed = w.spawnSeed(f.x, f.y, plantGenome(), 12, 999);
    seed.vx = 0;
    seed.vy = 0;
    w.step();
    expect(w.seeds.some((s) => s.id === seed.id), 'the carnivore leaves the seed untouched').toBe(true);
    expect(f.foodEnergy).toBe(0);
  });
});

describe('round12: omnivore intake matches the amount removed from each target', () => {
  const seed = 3010;
  const fullTransfer = (biter: ReturnType<World['spawnFish']>): number =>
    DEFAULT_CONFIG.cBite * biter.mass * (1 + 2 * biter.genome.traits.biteForce) * 2;

  it('plant: both diets take the same mouthful, but the omnivore spends 10% more', () => {
    const { biter, target } = biteProbe(seed, 0.5, 'plant');
    const herbivore = biteProbe(seed, 0.1, 'plant');
    const expected = fullTransfer(biter) * 0.6;
    expect(biter.foodEnergy).toBeCloseTo(expected, 9);
    expect(biter.foodEnergy).toBe(herbivore.biter.foodEnergy);
    expect(target!.energy).toBe(herbivore.target!.energy);
    expect(herbivore.biter.energy + herbivore.biter.tissueEnergy - biter.energy - biter.tissueEnergy)
      .toBeCloseTo(0.1 * attemptCost(biter), 9);
    // plant-only control: the plant's own one-tick economy, subtracted out
    const bare = new World(seed, { ...QUIET, maxFish: 0, maxPlants: 2 });
    const barePlant = bare.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 0.5 }));
    bare.step();
    expect(barePlant.energy - target!.energy).toBeCloseTo(expected, 9);
  });

  it.each([[0.1, 2.5], [0.5, 2.75]])('diet %s pays for a quarter bite and banks only the surplus after toxins', (diet, cost) => {
    const w = new World(seed, { ...QUIET, maxFish: 2, basal: 0, moveCostK: 0, photo: 0, plantBasal: 0, cBite: 1 });
    w.spawnFish(20, 20, fishGenome({}));
    const f = w.spawnFish(320, 0, fishGenome({ diet, size: 0.5, biteForce: 0, resistance: 0.5 }, [], BITE_BIAS));
    f.y = w.groundY(320) - f.size / 2 - 1;
    w.config.cBite = 10 / f.mass;
    const plant = w.spawnPlant(320, WORLD_H, plantGenome());
    plant.height = 20;
    plant.energy = 3;
    plant.toxicity = 0.1;
    const before = f.energy;
    w.step();
    const surplus = 3 - cost - 0.15;
    expect(f.foodEnergy).toBeCloseTo(3, 9);
    expect(plant.energy).toBeCloseTo(0, 9);
    expect(f.energy - before).toBeCloseTo(0.8 * surplus, 9);
    expect(f.tissueEnergy).toBeCloseTo(0.2 * surplus, 9);
  });

  it('coral: gain = exactly half the full transfer; the coral loses exactly that', () => {
    const { biter, target } = biteProbe(seed, 0.5, 'coral');
    expect(biter.foodEnergy).toBeCloseTo(fullTransfer(biter) * 0.5, 9);
    const bare = new World(seed, { ...QUIET, maxFish: 0, maxCorals: 2 });
    const bareCoral = bare.spawnCoral(320, WORLD_H, coralGenome());
    bare.step();
    expect(bareCoral.energy - target!.energy).toBeCloseTo(fullTransfer(biter) * 0.5, 9);
  });

  it('worm: gain = exactly half the full transfer; the worm loses exactly that (plus its own leak)', () => {
    const { biter, target, targetStart } = biteProbe(seed, 0.5, 'worm');
    expect(biter.foodEnergy).toBeCloseTo(fullTransfer(biter) * 0.5, 9);
    const bare = new World(seed, { ...QUIET, maxFish: 0, maxFoods: 8 });
    const bareWorm = bare.spawnWorm(323);
    bare.step();
    // foods leak a fraction of their REMAINING energy per tick, so the bitten
    // worm ends at control * (1 - transfer/start) exactly
    expect(target!.energy)
      .toBeCloseTo(bareWorm.energy * (1 - (fullTransfer(biter) * 0.5) / targetStart), 9);
  });

  it('dragonfly: gain = exactly half the full transfer; the fly loses exactly that (plus its own leak)', () => {
    const { biter, target, targetStart } = biteProbe(seed, 0.5, 'dragonfly');
    expect(biter.foodEnergy).toBeCloseTo(fullTransfer(biter) * 0.5, 9);
    const bare = new World(seed, { ...QUIET, maxFish: 0, maxFoods: 8 });
    const bareFly = bare.spawnDragonfly(323, 180);
    bare.step();
    expect(target!.energy)
      .toBeCloseTo(bareFly.energy * (1 - (fullTransfer(biter) * 0.5) / targetStart), 9);
  });

  it('seed (passive overlap): the diet class scales only the 25% eaten share — the gut carries the full 75%', () => {
    // round-19 seed economics: seed energy 12 -> 25% eaten share = 3 (scaled
    // by the diet class), the 75% carried share (9) rides whole for every
    // seed-eater
    for (const [diet, credit] of [[0.2, 3], [0.5, 1.5]] as const) {
      const w = new World(seed, { ...QUIET, maxFish: 1 });
      const f = w.spawnFish(320, 100, fishGenome({ diet }, [], INERT_OUTPUTS));
      const s = w.spawnSeed(f.x, f.y, plantGenome(), 12, 999);
      s.vx = 0;
      s.vy = 0;
      w.step();
      expect(w.seeds, `diet ${diet} eats the seed`).toHaveLength(0);
      expect(f.foodEnergy, `diet ${diet} banks ${credit} of 12`).toBe(credit);
      expect(f.carriedSeed!.energy, `diet ${diet} gut carries the full 75%`).toBe(9);
    }
  });
});

describe('round12: the bite attempt costs the full formula only when a target is bitten', () => {
  // each case: one bite-pinned biter, one step, no seek outputs -> stationary,
  // so the ledger is exactly basal (refused target) or basal + attempt cost
  // (connected bite). Round-13 tuning: an inedible target is NEVER found by
  // findEdible, so the whiff regime is gone — refusal costs nothing.
  function costCase(seed: number, diet: number, source: Source): ReturnType<World['spawnFish']> {
    return biteProbe(seed, diet, source).biter;
  }

  it('a herbivore next to an inedible worm pays NOTHING: no cost, no cooldown', () => {
    const biter = costCase(3020, 0.1, 'worm');
    const expected = 0.5 * biter.maxEnergy
      - basalCost(biter.mass, DT, DEFAULT_CONFIG);
    expect(biter.energy, 'basal only — the refused bite is free').toBeCloseTo(expected, 9);
    expect(biter.cooldown, 'the refused bite never engaged the cooldown').toBe(0);
    expect(biter.foodEnergy).toBe(0);
  });

  it('an omnivore biting fish prey pays the full attempt cost before feeding', () => {
    const biter = costCase(3020, 0.5, 'fish');
    const expected = 0.5 * biter.maxEnergy
      - basalCost(biter.mass, DT, DEFAULT_CONFIG)
      - attemptCost(biter);
    expect(biter.foodEnergy).toBeGreaterThan(0);
    expect(biter.energy).toBeCloseTo(expected + biter.foodEnergy, 9);
    expect(biter.cooldown).toBeGreaterThan(0);
  });

  it('a carnivore next to an inedible plant pays NOTHING: no cost, no cooldown', () => {
    const biter = costCase(3020, 0.9, 'plant');
    const expected = 0.5 * biter.maxEnergy
      - basalCost(biter.mass, DT, DEFAULT_CONFIG);
    expect(biter.energy, 'basal only — the refused bite is free').toBeCloseTo(expected, 9);
    expect(biter.cooldown, 'the refused bite never engaged the cooldown').toBe(0);
    expect(biter.foodEnergy).toBe(0);
  });
});

describe('round12: seekPrey auto-bite — cost, cooldown, damage, no bite output', () => {
  it('an in-range lock auto-bites: full cost, recovery, contract damage and a partial meal', () => {
    const w = new World(3030, { ...QUIET, maxFish: 2 });
    // seeker size trait 0.5 -> size 26: the prey (size 12) passes the 0.75x
    // gate (cap 19.5) and the bite range is 24.8
    const seeker = w.spawnFish(300, 100, fishGenome(
      { diet: 0.9, size: 0.5 }, [], SEEK_PREY_BIAS,
    ));
    seeker.out[SEEK_PREY_OUT] = 1; // pre-seed: seeker id 3 does not think on tick 0
    // prey 8 px away: inside the bite range, stationary
    const prey = w.spawnFish(308, 100, fishGenome({ size: 0 }, [], INERT_OUTPUTS));
    const start = 0.5 * seeker.maxEnergy;
    w.step();
    expect(seeker.out[2], 'the bite output never fired').toBeLessThan(0.5);
    expect(seeker.cooldown, 'short recovery on smaller prey').toBe(3);
    const damage = (2 + 8 * seeker.genome.traits.biteForce) * (1 + seeker.size / 32);
    expect(prey.wounds, 'contract damage (one heal tick already applied)').toBeCloseTo(damage, 2);
    expect(seeker.foodEnergy).toBeCloseTo(0.045 * 0.5 * prey.maxEnergy, 9);
    // ledger: bite cost in movement, then basal + displacement-billed move
    const expected = start + seeker.foodEnergy
      - attemptCost(seeker)
      - (basalCost(seeker.mass, DT, DEFAULT_CONFIG) + moveCost(seeker, DT, DEFAULT_CONFIG));
    expect(seeker.energy).toBeCloseTo(expected, 9);
  });
});

describe('round12: hidden prey are excluded from both bite paths', () => {
  // bushiness 1 -> height 144, foliage radius 40: a size-12 fish at the foliage
  // center is hidden (cover 4.8 >= 0.6 + 1.2). Fish spawn before the plant so
  // the prey (id 4, even) computes hiding on tick 0, BEFORE any bite resolves.
  function hiddenWorld(outputBias: Record<number, number>, preSeedSlot: number): {
    predator: ReturnType<World['spawnFish']>;
    prey: ReturnType<World['spawnFish']>;
  } {
    const w = new World(3040, { ...QUIET, maxFish: 2, maxPlants: 2 });
    const predator = w.spawnFish(306, 0, fishGenome({ diet: 0.9, size: 1, perception: 0 }, [], outputBias));
    const prey = w.spawnFish(320, 0, fishGenome({ size: 0, camouflage: 1 }, [], INERT_OUTPUTS));
    w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    const crownY = w.groundY(320) - 144;
    predator.y = crownY;
    prey.y = crownY;
    predator.out[preSeedSlot] = 1;
    w.step();
    return { predator, prey };
  }

  it('the manual bite path refuses a hidden prey: no wound, no cost, no cooldown', () => {
    const { predator, prey } = hiddenWorld(BITE_BIAS, 2);
    expect(prey.hiding, 'the prey really is hidden').toBe(true);
    expect(prey.wounds, 'the hidden prey is NOT bitten on the manual path').toBe(0);
    // round-13 tuning: findEdible never returns the hidden prey, so no bite
    // happens — and a bite that never happens pays nothing (no whiff cost)
    const expected = 0.5 * predator.maxEnergy
      - basalCost(predator.mass, DT, DEFAULT_CONFIG);
    expect(predator.energy, 'the refused attempt costs nothing').toBeCloseTo(expected, 9);
    expect(predator.cooldown, 'no cooldown without a bite').toBe(0);
  });

  it('seekPrey ignores the same hidden fish even inside bite range', () => {
    const { predator, prey } = hiddenWorld(SEEK_PREY_BIAS, SEEK_PREY_OUT);
    expect(prey.hiding, 'the prey really is hidden').toBe(true);
    expect(prey.wounds).toBe(0);
    expect(predator.cooldown).toBe(0);
    expect(predator.preyEnergy).toBe(0);
    expect(predator.distance).toBe(0);
    expect(predator.out[2], 'still no bite output').toBeLessThan(0.5);
  });
});

describe('round12: collateral from biting exposed prey in thin foliage', () => {
  const seed = 3050;
  function setup(diet: number): { plant: ReturnType<World['spawnPlant']>; seeker: ReturnType<World['spawnFish']>; prey: ReturnType<World['spawnFish']> } {
    const w = new World(seed, { ...QUIET, maxFish: 2, maxPlants: 2 });
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    const crownY = w.groundY(320) - 144;
    const seeker = w.spawnFish(290, crownY, fishGenome(
      { diet, size: 1 }, [], SEEK_PREY_BIAS,
    ));
    seeker.out[SEEK_PREY_OUT] = 1;
    // Inside the 40 px radius but 34 px from the crown: insufficient to hide.
    const prey = w.spawnFish(286, crownY, fishGenome({ size: 0 }, [], INERT_OUTPUTS));
    w.step();
    w.step();
    return { plant, seeker, prey };
  }
  function plantOnly(): number {
    const w = new World(seed, { ...QUIET, maxFish: 0, maxPlants: 2 });
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    w.step();
    w.step();
    return plant.energy;
  }

  it('only omnivores also graze when they attack a visible fish', () => {
    const bare = plantOnly();
    // seeker size gene 1 (biteForce 0) -> adult size 40, mass = 40^2 * 0.01
    // (scale-match tuning: the fish mass scale halved) -> base 12.8
    const base = DEFAULT_CONFIG.cBite * (40 * 40 * 0.01) * (1 + 2 * 0) * 2; // 12.8
    for (const [diet, factor] of [[0.9, 0], [0.5, 0.25], [0.2, 0]] as const) {
      const { plant, seeker, prey } = setup(diet);
      expect(prey.hiding).toBe(false);
      expect(prey.wounds > 0).toBe(diet > 0.33);
      const loss = bare - plant.energy;
      expect(loss, `diet ${diet}: collateral = ${factor} of the regular plant-bite transfer`)
        .toBeCloseTo(base * factor, 9);
      const meal = 0.045 * 0.5 * prey.maxEnergy * (diet > 0.67 ? 1 : diet > 0.33 ? 0.65 : 0);
      expect(seeker.foodEnergy, `diet ${diet}: collateral plus fish meal`).toBeCloseTo(base * factor + meal, 9);
    }
  });
});

describe('round12: kill rewards — carnivore full, omnivore 65%, herbivore nothing (corpse path)', () => {
  /**
   * Chase a stationary prey with seekPrey auto-bite until it dies; return the
   * killer, earlier meals and remaining energy after independent counters.
   */
  function killRun(seed: number, diet: number): {
    killer: ReturnType<World['spawnFish']>;
    tissue: number;
    meals: number;
    carcassEnergy: number;
    corpsesAfter: number;
  } {
    const w = new World(seed, { ...QUIET, maxFish: 2, maxCorals: 0 });
    const killer = w.spawnFish(300, 100, fishGenome(
      { diet, size: 1 }, [], SEEK_PREY_BIAS,
    ));
    killer.out[SEEK_PREY_OUT] = 1;
    const prey = w.spawnFish(330, 100, fishGenome({ size: 0 }, [], INERT_OUTPUTS));
    prey.tissueEnergy = 4;
    let meals = 0;
    for (let t = 0; t < 900; t++) {
      if (!w.fish.includes(prey)) break;
      meals = killer.foodEnergy;
      w.step();
    }
    expect(w.fish.includes(prey), 'the prey died inside the window').toBe(false);
    return {
      killer,
      meals,
      tissue: prey.tissueEnergy,
      carcassEnergy: Math.max(0, prey.energy),
      corpsesAfter: w.corpses.length,
    };
  }

  it.each([0.2, 0.5, 0.9])('coral cover stops sustained pursuit by diet %s', diet => {
    const w = new World(3060, { ...QUIET, maxFish: 2, maxCorals: 2 });
    const coral = w.spawnCoral(330, WORLD_H, coralGenome({ size: 1 }));
    const hunter = w.spawnFish(coral.x - 30, coral.y - 25, fishGenome({ diet, size: 1, perception: 0 }, [], SEEK_PREY_BIAS));
    const prey = w.spawnFish(coral.x, coral.y - 25, fishGenome({ camouflage: 1 }, [], INERT_OUTPUTS));
    for (let t = 0; t < 300; t++) w.step();
    expect(prey.hiding).toBe(true);
    expect(w.fish).toContain(prey);
    expect(prey.wounds).toBe(0);
    expect(hunter.preyEnergy).toBe(0);
  });

  it('a herbivore kill pays tissue and 75% of remaining energy, no corpse', () => {
    const { killer, meals, tissue, carcassEnergy, corpsesAfter } = killRun(3061, 0.9);
    const expected = meals + tissue + 0.75 * carcassEnergy;
    expect(killer.foodEnergy).toBeCloseTo(expected, 9);
    expect(corpsesAfter, 'a predation kill dissolves (no corpse)').toBe(0);
  });

  it('an omnivore assimilates 65% of the carnivore formula, no corpse', () => {
    const { killer, meals, tissue, carcassEnergy, corpsesAfter } = killRun(3062, 0.5);
    const expected = meals + (tissue + 0.75 * carcassEnergy) * 0.65;
    expect(killer.foodEnergy).toBeCloseTo(expected, 9);
    expect(corpsesAfter).toBe(0);
  });
});

/**
 * Round-20 P1 final: food decay leaks into the water cell at the food's OWN
 * position (worms always did; dragonflies previously leaked straight into the
 * BOTTOM water cell under their x — a fish-present-only ground-flux amplifier
 * that subsidized the reef from uneaten flies). The leak is the only ambient
 * injection in a quiet fishless world, so the grid total pins the leak amount
 * exactly: total = leaked * ambientDecay (decay runs after the diffusion).
 */
describe('round20 P1 final: food decay leaks at the food\'s own position', () => {
  it('replaces a half-spent dragonfly between scheduled spawns and recycles the remainder once', () => {
    const w = new World(141, { maxFish: 0, maxPlants: 0, maxCorals: 0, maxFoods: 1,
      dragonflyInterval: 480, ambientDiffuse: 0, ambientDecay: 1, waterSettle: 0 });
    for (const vent of [...w.vents]) w.removeVent(vent.id);
    const spent = w.spawnDragonfly(640, 100);
    spent.energy = 200;
    w.step();
    expect(w.foods).toHaveLength(1);
    expect(w.foods[0].id).not.toBe(spent.id);
    expect(w.foods[0].energy).toBe(400);
    expect(ambientAt(w.ambient, spent.x, spent.y)).toBeCloseTo(200, 4);
    expect(w.ambient.values.reduce((total, x) => total + x, 0)).toBeCloseTo(200, 4);
  });

  it('keeps refreshing a fishless surface on schedule after the first ten spawns', () => {
    const w = new World(142, { maxFish: 0, maxPlants: 0, maxCorals: 0, wormInterval: 1_000_000 });
    let newest = 0;
    for (let interval = 0; interval < 12; interval++) {
      for (let tick = 0; tick < w.config.dragonflyInterval; tick++) w.step();
      const fly = w.foods[w.foods.length - 1];
      expect(fly.id).toBeGreaterThan(newest);
      expect(fly.energy).toBe(400);
      expect(w.foods.every(fd => fd.energy > 200)).toBe(true);
      newest = fly.id;
    }
    w.config.dragonflySpawns = false;
    for (let tick = 0; tick < 96 * 60; tick++) w.step();
    expect(w.foods).toHaveLength(0);
  }, 30_000);

  it('a decaying dragonfly leaks into its own top-band cell, never the bottom cell under its x', () => {
    const w = new World(3120, {
      ...QUIET, maxFish: 0, maxPlants: 0, maxCorals: 0,
    });
    const fly = w.spawnDragonfly(640, 180); // mid top-band cell, center-ish
    const e0 = fly.energy;
    expect(e0).toBe(400);
    w.step();
    const leaked = e0 * 0.04 * DT; // dragonfly decay, per second
    // the fly's post-step position cell received the leak
    expect(ambientAt(w.ambient, fly.x, fly.y), 'the leak landed at the fly')
      .toBeGreaterThan(0);
    // the old bug: the whole leak went to the BOTTOM water cell under fly.x
    expect(ambientAt(w.ambient, fly.x, WORLD_H - 1), 'the bottom cell stays empty')
      .toBe(0);
    // conservation: the leaked energy (minus one grid decay tick) stacks on
    // the valley vents' own per-tick injection, measured by a bare same-seed
    // control world (the only other ambient source in a fishless world)
    const bare = new World(3120, {
      ...QUIET, maxFish: 0, maxPlants: 0, maxCorals: 0,
    });
    bare.step();
    let ventTotal = 0;
    for (const v of bare.ambient.values) ventTotal += v;
    let total = 0;
    for (const v of w.ambient.values) total += v;
    expect(total).toBeCloseTo(ventTotal + leaked * DEFAULT_CONFIG.ambientDecay, 5);
    // the fly itself paid exactly the leak
    expect(fly.energy).toBeCloseTo(e0 - leaked, 9);
  });

  it('a decaying worm leaks into its own bottom cell (unchanged behavior, pinned for symmetry)', () => {
    const w = new World(3121, {
      ...QUIET, maxFish: 0, maxPlants: 0, maxCorals: 0,
    });
    const worm = w.spawnWorm(640);
    const e0 = worm.energy;
    w.step();
    const leaked = e0 * 0.05 * DT;
    expect(ambientAt(w.ambient, worm.x, worm.y), 'the leak landed at the worm')
      .toBeGreaterThan(0);
    expect(ambientAt(w.ambient, worm.x, 6), 'the top band stays empty under a worm')
      .toBe(0);
    // conservation against the same-seed bare control (vent injection)
    const bare = new World(3121, {
      ...QUIET, maxFish: 0, maxPlants: 0, maxCorals: 0,
    });
    bare.step();
    let ventTotal = 0;
    for (const v of bare.ambient.values) ventTotal += v;
    let total = 0;
    for (const v of w.ambient.values) total += v;
    expect(total).toBeCloseTo(ventTotal + leaked * DEFAULT_CONFIG.ambientDecay, 5);
  });
});
