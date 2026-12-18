/**
 * Round-13 AUTOMATIC BITE DEFENSE contract, pinned against the two offensive
 * bite sites (manual findEdible bite + seekPrey auto-bite), which share one
 * helper (World.applyFishBite):
 *
 * - When a fish is bitten by another FISH, it counter-bites on the spot if it
 *   is a herbivore or omnivore (diet <= 0.67), is off cooldown and has energy
 *   left, subject to the size gate and defense roll. No bite output is needed.
 *   Carnivores (diet > 0.67) never defend.
 * - The defender pays a DISCOUNTED bite cost: exactly half the regular
 *   attempt cost for herbivores (diet < 0.33), three quarters for omnivores.
 *   It engages recovery based on the defender's size, force and target.
 * - The counter deals the SAME damage formula as an offensive bite and sets
 *   the attacker's wounds / lastBiterId / lastBiteTick.
 * - Omnivore defenders additionally feed: exactly 10% of their regular bite
 *   transfer base cBite * mass * (1 + 2 * biteForce) * 2, taken from the
 *   attacker (capped by the attacker's remaining energy) and credited to the
 *   defender's foodEnergy.
 * - No chain: the defensive bite is terminal — it never re-enters the bite
 *   helper, so the attacker does not defend against it.
 * - Fish-only: the counter never targets plants/foods, so the auto-bite plant
 *   collateral stays exactly the attacker's own share; coral stings (energy
 *   drain, no bite) never trigger it.
 *
 * Wound-heal note: step 5 heals WOUND_HEAL_RATE (0.2/s) * dt BEFORE step 6,
 * so manually-bitten victims pin their contract damage exactly, while
 * auto-bite victims (bitten in step 4) show damage minus one heal tick.
 *
 * Recovery decrements for all fish before movement. The offensive meal
 * comes out of the defender's store before its counter-bite.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { basalCost, moveCost } from '../src/sim/energy';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';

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
  for (let i = 26; i <= 34; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

function plantGenome(appearance: Partial<AppearanceGenes>): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 9; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant', nodes, connections: [],
    traits: { ...ZERO_TRAITS }, appearance: { ...ZERO_APPEARANCE, ...appearance }, speciesId: 0,
  };
}

function coralGenome(toxicity: number): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'coral', nodes, connections: [],
    traits: { ...ZERO_TRAITS, toxicity }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

/** All-zero biases: outputs are exactly tanh(0) = 0 -> a stationary, inert fish. */
const INERT_OUTPUTS: Record<number, number> = {
  26: 0, 27: 0, 28: 0, 29: 0, 30: 0, 31: 0, 32: 0, 33: 0, 34: 0,
};
const SEEK_PREY_BIAS: Record<number, number> = { ...INERT_OUTPUTS, 32: 5 };
const SEEK_PREY_OUT = 6; // out slot of output node 32 (OUT_FISH_PREY)
const BITE_OUT = 2;      // out slot of output node 28 (OUT_FISH_BITE)

type FishT = ReturnType<World['spawnFish']>;

/** The offensive fish-bite damage formula (attacker's force and size). */
const biteDamage = (attacker: FishT): number =>
  (2 + 8 * attacker.genome.traits.biteForce) * (1 + attacker.size / 32);

/** The full offensive bite attempt cost (what the attacker pays per bite). */
const attemptCost = (f: FishT): number =>
  DEFAULT_CONFIG.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);

/** One heal tick of wounds (step 5 runs after the step-4 auto-bite). */
const HEAL_PER_TICK = 0.2 * DT;

/**
 * The defensive cost a defender pays for countering: the regular attempt
 * cost discounted by the defender's diet tier (herbivore 0.5, omnivore 0.75;
 * the tier split sits at diet 0.33, the fish-edibility threshold).
 */
const defenseCost = (defender: FishT, frac: number): number =>
  attemptCost(defender) * frac;

/** The omnivore defensive transfer base is the regular bite transfer base. */
const transferBase = (defender: FishT): number =>
  DEFAULT_CONFIG.cBite * defender.mass * (1 + 2 * defender.genome.traits.biteForce) * 2;

/**
 * Manual-bite probe: a parity dummy (id 3) + a bite-pinned attacker (id 4,
 * even: thinks and bites on step 1) next to an inert defender (id 5, odd:
 * never thinks on tick 0). Attacker at (320, 180), defender 3 px away at
 * (323, 180) — inside the bite radius, both stationary mid-water. The bite
 * resolves in step 6, after the step-5 heal, so wounds pin exactly.
 * Default pair for the ledger tests: 30 px attacker vs 24 px defender,
 * exactly at the upper edge of the defense roll. Same for autoBite.
 * `configure` runs after spawning, before the step.
 */
function manualBite(
  seed: number,
  attackerTraits: Partial<TraitGenes>,
  defenderTraits: Partial<TraitGenes>,
  configure?: (attacker: FishT, defender: FishT) => void,
): { w: World; attacker: FishT; defender: FishT } {
  const w = new World(seed, { ...QUIET, maxFish: 3 });
  w.spawnFish(20, 20, fishGenome({})); // parity dummy: ids 1-2 are the vents
  const attacker = w.spawnFish(320, 180, fishGenome({ biteForce: 0.5, ...attackerTraits }, { 28: 5 }));
  const defender = w.spawnFish(323, 180, fishGenome({ size: 12 / 28, ...defenderTraits }, INERT_OUTPUTS));
  attacker.energy = 0.5 * attacker.maxEnergy;
  defender.energy = 0.5 * defender.maxEnergy;
  configure?.(attacker, defender);
  w.step();
  return { w, attacker, defender };
}

/**
 * Auto-bite probe: an inert defender (id 3, odd) spawned FIRST, then a
 * seek-pinned seeker (id 4, even: thinks on step 1) 8 px away — inside the
 * seeker's bite radius and seek range.
 * The bite resolves in step 4, so victims show one
 * step-5 heal tick on their wounds.
 */
function autoBite(
  seed: number,
  seekerTraits: Partial<TraitGenes>,
  defenderTraits: Partial<TraitGenes>,
  configure?: (seeker: FishT, defender: FishT) => void,
): { w: World; seeker: FishT; defender: FishT } {
  const w = new World(seed, { ...QUIET, maxFish: 2 });
  const defender = w.spawnFish(308, 100, fishGenome({ size: 12 / 28, ...defenderTraits }, INERT_OUTPUTS));
  const seeker = w.spawnFish(300, 100, fishGenome({ biteForce: 0.5, ...seekerTraits }, SEEK_PREY_BIAS));
  seeker.energy = 0.5 * seeker.maxEnergy;
  defender.energy = 0.5 * defender.maxEnergy;
  configure?.(seeker, defender);
  w.step();
  return { w, seeker, defender };
}

describe('round50: counter-bite size limits', () => {
  it.each([
    [12, 0, true], [23.999, 0, true], [24, 0, false], [24, 1, true],
    [27, 0, false], [27, 1, true], [30, 1, true], [30.001, 1, false], [48, 1, false],
  ] as const)('attacker %s px vs 24 px with defense %s: counters = %s', (length, defense, expected) => {
    const attacker = { diet: 0.9, biteForce: 0, size: (length - 12) / 28 };
    for (const diet of [0.1, 0.5]) {
      const prey = { diet, defense };
      const manual = manualBite(5010, attacker, prey);
      const auto = autoBite(5010, attacker, prey);
      for (const [a, d] of [[manual.attacker, manual.defender], [auto.seeker, auto.defender]]) {
        expect(d.wounds).toBeGreaterThan(0);
        expect(a.wounds > 0).toBe(expected);
        expect(d.cooldown > 0).toBe(expected);
        expect(d.foodEnergy > 0).toBe(expected && diet === 0.5);
      }
    }
  });

  it('uses the juvenile’s current length and still respects diet and recovery', () => {
    const hunter = { diet: 0.9, size: 1 };
    const small = (f: FishT) => { f.size = f.birthSize = 12; f.mass = 1.44; };
    const result = autoBite(5020, hunter, { diet: 0.1, defense: 0 }, small);
    expect(result.seeker.adultSize).toBeGreaterThan(30);
    expect(result.seeker.wounds).toBeGreaterThan(0);
    expect(autoBite(5020, hunter, { diet: 0.9 }, small).seeker.wounds).toBe(0);
    expect(autoBite(5020, hunter, { diet: 0.1 }, (a, d) => { small(a); d.cooldown = 2; }).seeker.wounds).toBe(0);
  });
});

describe('round13 defense: herbivore defender (manual bite)', () => {
  it('counter-bites with exactly half cost, contract damage and zero gain; the attacker is wounded', () => {
    const { w, attacker, defender } = manualBite(3100, { diet: 0.9, size: 0.5 }, { diet: 0.1 });
    // the defender never produced a bite output — defense is automatic
    expect(defender.out[BITE_OUT], 'no bite output needed for the counter').toBeLessThan(0.5);
    // the bite landed: contract damage + attacker bookkeeping on the defender
    expect(defender.wounds, 'the attacker bite dealt contract damage').toBeCloseTo(biteDamage(attacker), 9);
    expect(defender.lastBiterId, 'the defender records its biter').toBe(attacker.id);
    expect(defender.lastBiteTick, 'the defender records the bite tick').toBe(w.tick);
    expect(defender.cooldown, 'the smaller defender recovers after 19 ticks').toBe(19);
    expect(defender.energy, 'defender pays exactly half the regular bite cost on top of basal')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.5) - attacker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy, 'a herbivore defense gains nothing').toBe(0);
    // the attacker took the counter: same damage formula, defender bookkeeping
    expect(attacker.wounds, 'the counter deals the same contract damage').toBeCloseTo(biteDamage(defender), 9);
    expect(attacker.lastBiterId).toBe(defender.id);
    expect(attacker.lastBiteTick).toBe(w.tick);
    // The herbivore counter does not claw back any of the bite meal.
    expect(attacker.energy, 'the herbivore counter transfers no energy')
      .toBeCloseTo(
        0.5 * attacker.maxEnergy
        - basalCost(attacker.mass, DT, DEFAULT_CONFIG)
        - attemptCost(attacker) + attacker.foodEnergy,
        9,
      );
    expect(attacker.foodEnergy).toBeGreaterThan(0);
  });
});

describe('round13 defense: herbivore defender (seekPrey auto-bite)', () => {
  it('the auto-bite triggers the same defense with no bite output on either side', () => {
    const { seeker, defender } = autoBite(3110, { diet: 0.9, size: 0.5 }, { diet: 0.1 });
    expect(seeker.out[BITE_OUT], 'the auto-bite needs no bite output').toBeLessThan(0.5);
    expect(defender.out[BITE_OUT], 'the defense needs no bite output').toBeLessThan(0.5);
    expect(seeker.cooldown, 'smaller prey takes less handling').toBe(12);
    // wounds: bitten in step 4, one step-5 heal tick already applied
    expect(defender.wounds).toBeCloseTo(biteDamage(seeker) - HEAL_PER_TICK, 9);
    expect(defender.cooldown).toBe(19);
    expect(defender.energy, 'defender: basal + move + exactly half the defense cost')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - moveCost(defender, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.5) - seeker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy).toBe(0);
    expect(seeker.wounds, 'the seeker took the counter (one heal tick applied)')
      .toBeCloseTo(biteDamage(defender) - HEAL_PER_TICK, 9);
    expect(seeker.energy, 'seeker: meal minus basal, movement and attempt cost')
      .toBeCloseTo(
        0.5 * seeker.maxEnergy
        - attemptCost(seeker)
        - basalCost(seeker.mass, DT, DEFAULT_CONFIG)
        - moveCost(seeker, DT, DEFAULT_CONFIG) + seeker.foodEnergy,
        9,
      );
    expect(seeker.foodEnergy).toBeGreaterThan(0);
  });
});

describe('round13 defense: omnivore defender', () => {
  it('counter-bites at exactly 3/4 cost and banks exactly 10% of its transfer base from the attacker', () => {
    const { attacker, defender } = manualBite(3120, { diet: 0.9, size: 0.5 }, { diet: 0.5 });
    const transfer = transferBase(defender) * 0.1;
    expect(defender.cooldown).toBe(19);
    expect(defender.energy, 'defender: basal, then 3/4 defense cost, then the banked transfer')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.75)
        + transfer - attacker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy, 'the defensive transfer is credited as food energy').toBeCloseTo(transfer, 9);
    expect(defender.wounds).toBeCloseTo(biteDamage(attacker), 9);
    expect(attacker.energy, 'the attacker pays the transfer on top of its own bite ledger')
      .toBeCloseTo(
        0.5 * attacker.maxEnergy
        - basalCost(attacker.mass, DT, DEFAULT_CONFIG)
        - attemptCost(attacker)
        - transfer + attacker.foodEnergy,
        9,
      );
    expect(attacker.wounds).toBeCloseTo(biteDamage(defender), 9);
    expect(attacker.foodEnergy, 'the offensive bite still feeds').toBeGreaterThan(0);
  });

  it('the auto-bite path feeds an omnivore defender identically', () => {
    const { seeker, defender } = autoBite(3121, { diet: 0.9, size: 0.5 }, { diet: 0.5 });
    const transfer = transferBase(defender) * 0.1;
    expect(defender.energy)
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - moveCost(defender, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.75)
        + transfer - seeker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy).toBeCloseTo(transfer, 9);
    expect(seeker.energy)
      .toBeCloseTo(
        0.5 * seeker.maxEnergy
        - attemptCost(seeker)
        - basalCost(seeker.mass, DT, DEFAULT_CONFIG)
        - moveCost(seeker, DT, DEFAULT_CONFIG)
        - transfer + seeker.foodEnergy,
        9,
      );
    expect(seeker.foodEnergy).toBeGreaterThan(0);
  });

  it('the transfer is capped by the attacker\'s remaining energy: the attacker ends at exactly 0', () => {
    // 0.05 remaining after the bite cost is far below the uncapped 10% share
    const { attacker, defender } = manualBite(
      3122, { diet: 0.9, size: 0.5 }, { diet: 0.5 },
      (a, d) => {
        const meal = 0.045 * (d.energy - basalCost(d.mass, DT, DEFAULT_CONFIG));
        a.energy = attemptCost(a) + basalCost(a.mass, DT, DEFAULT_CONFIG) - meal + 0.05;
      },
    );
    expect(attacker.energy, 'the cap drains the attacker to exactly 0').toBeCloseTo(0, 9);
    expect(defender.energy, 'the defender banks only what the attacker had left')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.75)
        + 0.05 - attacker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy).toBeCloseTo(0.05, 9);
  });

  it('a nearly-full defender still banks the FULL 10%: the defense cost reopens stomach room before the cap is computed', () => {
    // the cap reads maxEnergy - energy AFTER the defense cost is subtracted,
    // so room always exceeds the 10% share (0.75x cost > 0.2x base) — pinned
    // as implemented
    const { attacker, defender } = manualBite(
      3123, { diet: 0.9, size: 0.5 }, { diet: 0.5 },
      (_a, d) => { d.energy = d.maxEnergy - 0.01; },
    );
    const transfer = transferBase(defender) * 0.1;
    expect(defender.foodEnergy, 'not capped to the 0.01 free slot').toBeCloseTo(transfer, 9);
    expect(defender.energy).toBeCloseTo(
      defender.maxEnergy - 0.01
      - basalCost(defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(defender, 0.75)
      + transfer - attacker.foodEnergy,
      9,
    );
    expect(attacker.energy + attacker.tissueEnergy)
      .toBeCloseTo(
        0.5 * attacker.maxEnergy
        - basalCost(attacker.mass, DT, DEFAULT_CONFIG)
        - attemptCost(attacker)
        - transfer + attacker.foodEnergy,
        9,
      );
  });
});

describe('round13 defense: carnivores never defend', () => {
  it('a bitten carnivore pays nothing, cools down nothing and wounds the attacker in no way', () => {
    const { attacker, defender } = manualBite(3130, { diet: 0.9, size: 0.5 }, { diet: 0.9 });
    expect(defender.wounds, 'the carnivore was still bitten').toBeCloseTo(biteDamage(attacker), 9);
    expect(defender.cooldown, 'no defensive cooldown').toBe(0);
    expect(defender.energy, 'basal and the meal, no defense cost')
      .toBeCloseTo(0.5 * defender.maxEnergy - basalCost(defender.mass, DT, DEFAULT_CONFIG) - attacker.foodEnergy, 9);
    expect(defender.foodEnergy).toBe(0);
    expect(attacker.wounds, 'no counter-wounds').toBe(0);
    expect(attacker.lastBiterId, 'no counter bookkeeping (0 = unset; fish ids start at 3)').toBe(0);
    expect(attacker.energy, 'just basal + the bite cost')
      .toBeCloseTo(
        0.5 * attacker.maxEnergy - basalCost(attacker.mass, DT, DEFAULT_CONFIG) - attemptCost(attacker) + attacker.foodEnergy,
        9,
      );
  });

  it('diet boundaries: 0.67 defends (0.75 cost), 0.68 does not; the cost tier splits at 0.33 (0.32 and 0.33 half, 0.34 three quarters)', () => {
    // gate boundary: the defense gate is diet <= 0.67
    const omniEdge = manualBite(3131, { diet: 0.9, size: 0.5 }, { diet: 0.67 });
    expect(omniEdge.defender.cooldown).toBe(19);
    expect(omniEdge.attacker.wounds).toBeCloseTo(biteDamage(omniEdge.defender), 9);
    // a 0.67 defender is still an omnivore: 0.75 cost AND the 10% transfer
    expect(omniEdge.defender.energy).toBeCloseTo(
      0.5 * omniEdge.defender.maxEnergy
      - basalCost(omniEdge.defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(omniEdge.defender, 0.75)
      + transferBase(omniEdge.defender) * 0.1 - omniEdge.attacker.foodEnergy,
      9,
    );
    expect(omniEdge.defender.foodEnergy).toBeCloseTo(transferBase(omniEdge.defender) * 0.1, 9);
    const carnEdge = manualBite(3132, { diet: 0.9, size: 0.5 }, { diet: 0.68 });
    expect(carnEdge.defender.cooldown).toBe(0);
    expect(carnEdge.attacker.wounds).toBe(0);
    expect(carnEdge.defender.energy).toBeCloseTo(
      0.5 * carnEdge.defender.maxEnergy - basalCost(carnEdge.defender.mass, DT, DEFAULT_CONFIG) - carnEdge.attacker.foodEnergy,
      9,
    );
    // cost-tier boundary inside the defenders: 0.32 AND 0.33 pay half; only
    // diet above 0.33 pays the omnivore 3/4 tier (the tier test is
    // diet <= 0.33, the fish-edibility threshold — a diet-0.33 fish cannot
    // eat fish yet and still counts as a herbivore defender)
    const herbEdge = manualBite(3133, { diet: 0.9, size: 0.5 }, { diet: 0.32 });
    expect(herbEdge.defender.energy).toBeCloseTo(
      0.5 * herbEdge.defender.maxEnergy
      - basalCost(herbEdge.defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(herbEdge.defender, 0.5) - herbEdge.attacker.foodEnergy,
      9,
    );
    const tierEdge = manualBite(3134, { diet: 0.9, size: 0.5 }, { diet: 0.33 });
    expect(tierEdge.defender.energy).toBeCloseTo(
      0.5 * tierEdge.defender.maxEnergy
      - basalCost(tierEdge.defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(tierEdge.defender, 0.5) - tierEdge.attacker.foodEnergy,
      9,
    );
    const omniTier = manualBite(3135, { diet: 0.9, size: 0.5 }, { diet: 0.34 });
    expect(omniTier.defender.energy).toBeCloseTo(
      0.5 * omniTier.defender.maxEnergy
      - basalCost(omniTier.defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(omniTier.defender, 0.75)
      + transferBase(omniTier.defender) * 0.1 - omniTier.attacker.foodEnergy,
      9,
    );
  });
});

describe('round13 defense: no chain', () => {
  it('an omnivore defender counters an omnivore attacker and the attacker does NOT counter the defensive bite', () => {
    const { attacker, defender } = manualBite(3140, { diet: 0.5, size: 0.5 }, { diet: 0.5 });
    const transfer = transferBase(defender) * 0.1;
    // exactly one wound event per fish: a chained counter would double the
    // defender's wounds (the attacker "defending" its own defensive bite)
    expect(defender.wounds, 'exactly the attacker bite, no counter-counter').toBeCloseTo(biteDamage(attacker), 9);
    expect(attacker.wounds, 'exactly the defensive counter').toBeCloseTo(biteDamage(defender), 9);
    // exactly one transfer and one defense cost — no second round
    expect(defender.foodEnergy).toBeCloseTo(transfer, 9);
    expect(defender.energy).toBeCloseTo(
      0.5 * defender.maxEnergy
      - basalCost(defender.mass, DT, DEFAULT_CONFIG)
      - defenseCost(defender, 0.75)
      + transfer - attacker.foodEnergy,
      9,
    );
    expect(attacker.foodEnergy, 'the attacker banks only the offensive meal').toBeCloseTo(
      0.65 * 0.045 * (0.5 * defender.maxEnergy - basalCost(defender.mass, DT, DEFAULT_CONFIG)), 9);
    expect(attacker.energy).toBeCloseTo(
      0.5 * attacker.maxEnergy
      - basalCost(attacker.mass, DT, DEFAULT_CONFIG)
      - attemptCost(attacker)
      - transfer + attacker.foodEnergy,
      9,
    );
  });
});

describe('round13 defense: gates', () => {
  it('a defender already on cooldown does not counter (cooldown keeps draining, no cost, no counter-wounds)', () => {
    const { attacker, defender } = manualBite(
      3150, { diet: 0.9, size: 0.5 }, { diet: 0.1 },
      (_a, d) => { d.cooldown = 5; },
    );
    expect(defender.wounds, 'still bitten').toBeCloseTo(biteDamage(attacker), 9);
    expect(attacker.wounds, 'no counter while the defender cools down').toBe(0);
    expect(defender.energy, 'no defense cost').toBeCloseTo(
      0.5 * defender.maxEnergy - basalCost(defender.mass, DT, DEFAULT_CONFIG) - attacker.foodEnergy,
      9,
    );
    expect(defender.foodEnergy).toBe(0);
    expect(defender.cooldown, 'the preset cooldown just drained one tick (5 -> 4), never reset').toBe(4);
  });

  it('a defender with no energy left is never bitten at all (the bite is refused), so it never counters', () => {
    const { w, attacker, defender } = manualBite(
      3151, { diet: 0.9, size: 0.5 }, { diet: 0.1 },
      (_a, d) => { d.energy = 0; },
    );
    // the manual/auto call sites refuse a <= 0-energy target BEFORE the bite
    // AND before the attempt cost: no wounds, no defense, no defensive cost,
    // and the attacker pays nothing but basal (pinned as implemented: the
    // refusal `continue` precedes the cost/cooldown lines) — the starving
    // defender dies in step 14
    expect(defender.wounds).toBe(0);
    expect(defender.cooldown).toBe(0);
    expect(attacker.wounds).toBe(0);
    expect(attacker.cooldown, 'no bite attempt engaged a cooldown').toBe(0);
    expect(attacker.energy, 'the refused bite costs the attacker nothing but basal')
      .toBeCloseTo(
        0.5 * attacker.maxEnergy - basalCost(attacker.mass, DT, DEFAULT_CONFIG),
        9,
      );
    expect(w.fish.includes(defender), 'the energy-0 defender died of starvation this tick').toBe(false);
  });

  it('the seekPrey auto-bite also refuses a <= 0-energy target before cost/cooldown', () => {
    const { w, seeker, defender } = autoBite(
      3153, { diet: 0.9, size: 0.5 }, { diet: 0.1 },
      (_s, d) => { d.energy = 0; },
    );
    // parity with the manual path: a dying target must not engage the bite —
    // the seeker steers/surges but pays only basal + move, no attempt cost
    expect(defender.wounds, 'the dying fish took no fresh wounds').toBe(0);
    expect(defender.cooldown, 'no defense triggered').toBe(0);
    expect(seeker.cooldown, 'no bite attempt engaged a cooldown').toBe(0);
    expect(seeker.wounds, 'no counter-wounds').toBe(0);
    expect(seeker.energy, 'no auto-bite cost: basal + move only')
      .toBeCloseTo(
        0.5 * seeker.maxEnergy
        - basalCost(seeker.mass, DT, DEFAULT_CONFIG)
        - moveCost(seeker, DT, DEFAULT_CONFIG),
        9,
      );
    expect(seeker.foodEnergy).toBe(0);
    expect(w.fish.includes(defender), 'the energy-0 defender died of starvation this tick').toBe(false);
  });

  it('an attacker whose own bite cost drops it to <= 0 still wounds the defender, and the defender still pays and cools down — but deals no counter-wounds and no transfer', () => {
    // pinned as implemented: the wound + defense happen before the
    // attacker-energy check, so the defense cost and cooldown are spent even
    // though the counter-wound and transfer are skipped
    const { w, attacker, defender } = manualBite(
      3152, { diet: 0.9, size: 0.5 }, { diet: 0.5 },
      (a) => { a.energy = 0.1 * attemptCost(a); },
    );
    expect(defender.wounds, 'the dying attacker still lands its bite').toBeCloseTo(biteDamage(attacker), 9);
    expect(defender.cooldown, 'the defense still engaged (cost paid)').toBe(19);
    expect(defender.energy, 'the defense cost is paid, but the skip-wound return preempts the transfer')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.75) - attacker.foodEnergy,
        9,
      );
    expect(defender.foodEnergy, 'no transfer from a <= 0-energy attacker').toBe(0);
    expect(attacker.wounds, 'no counter-wounds on a <= 0-energy attacker').toBe(0);
    expect(attacker.energy, 'basal + bite cost drove it negative')
      .toBeCloseTo(0.1 * attemptCost(attacker) - basalCost(attacker.mass, DT, DEFAULT_CONFIG) - attemptCost(attacker) + attacker.foodEnergy, 9);
    expect(w.fish.includes(attacker), 'the attacker starved to death this tick').toBe(false);
  });
});

describe('round13 defense: hidden defenders and fish-only targets', () => {
  it('a hidden hunter that initiates an attack can still be counter-bitten', () => {
    // bushiness 1 -> height 144, foliage radius 40: a size-12 fish at the
    // foliage center is hidden (cover 4.8 >= 0.6 + 1.2). Predator spawned
    // first (id 3, pre-seeded seek output), prey id 4 (even) computes hiding
    // on tick 0, BEFORE the step-4 bite.
    const w = new World(3160, { ...QUIET, maxFish: 2, maxPlants: 2 });
    const predator = w.spawnFish(320, 0, fishGenome({ diet: 0.9, size: 1, biteForce: 0.5 }, SEEK_PREY_BIAS));
    const prey = w.spawnFish(354, 0, fishGenome({ diet: 0.1, size: 24 / 28 }, INERT_OUTPUTS));
    w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    const crownY = w.groundY(320) - 144;
    predator.y = crownY;
    prey.y = crownY;
    predator.out[SEEK_PREY_OUT] = 1;
    w.step();
    expect(predator.hiding).toBe(true);
    expect(prey.hiding).toBe(false);
    expect(prey.wounds, 'the exposed defender was bitten')
      .toBeCloseTo(biteDamage(predator) - HEAL_PER_TICK, 9);
    expect(prey.cooldown).toBe(23);
    expect(prey.energy, 'defender paid the half defense cost')
      .toBeCloseTo(
        0.5 * prey.maxEnergy
        - basalCost(prey.mass, DT, DEFAULT_CONFIG)
        - moveCost(prey, DT, DEFAULT_CONFIG)
        - defenseCost(prey, 0.5) - predator.foodEnergy,
        9,
      );
    expect(prey.foodEnergy).toBe(0);
    expect(predator.wounds, 'the hidden attacker took counter damage')
      .toBeCloseTo(biteDamage(prey) - HEAL_PER_TICK, 9);
    expect(predator.energy, 'carnivore attacker: no collateral, fish meal only')
      .toBeCloseTo(
        0.5 * predator.maxEnergy
        - attemptCost(predator)
        - basalCost(predator.mass, DT, DEFAULT_CONFIG)
        - moveCost(predator, DT, DEFAULT_CONFIG) + predator.foodEnergy,
        9,
      );
    expect(predator.foodEnergy).toBeCloseTo(0.045 * 0.5 * prey.maxEnergy, 9);
  });

  it('the counter adds no plant collateral: the plant pays exactly the attacker\'s own omnivore share, nothing for the defense', () => {
    function setup(): { plant: FishT extends never ? never : ReturnType<World['spawnPlant']>; seeker: FishT; prey: FishT } {
      const w = new World(3161, { ...QUIET, maxFish: 2, maxPlants: 2 });
      const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
      const crownY = w.groundY(320) - 144;
      const seeker = w.spawnFish(290, crownY, fishGenome({ diet: 0.5, size: 1, biteForce: 0.5 }, SEEK_PREY_BIAS));
      const prey = w.spawnFish(286, crownY, fishGenome({ diet: 0.1, size: 24 / 28 }, INERT_OUTPUTS));
      // One bite and counter in thin cover, followed by recovery.
      w.step();
      w.step();
      return { plant, seeker, prey };
    }
    function plantOnly(): number {
      const w = new World(3161, { ...QUIET, maxFish: 0, maxPlants: 2 });
      const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
      w.step();
      w.step();
      return plant.energy;
    }
    const bare = plantOnly();
    const { plant, seeker, prey } = setup();
    expect(prey.hiding, 'thin foliage leaves the defender exposed').toBe(false);
    // the attacker's own collateral: omnivore factor 0.25 of its transfer base
    const collateral = 0.25 * DEFAULT_CONFIG.cBite * seeker.mass * (1 + 2 * seeker.genome.traits.biteForce) * 2;
    expect(bare - plant.energy, 'the plant lost exactly the attacker share — the defensive counter took nothing')
      .toBeCloseTo(collateral, 9);
    expect(seeker.foodEnergy, 'the seeker banks the collateral and fish meal').toBeCloseTo(
      collateral + 0.65 * 0.045 * 0.5 * prey.maxEnergy, 9);
    expect(prey.foodEnergy, 'the herbivore defender gained nothing').toBe(0);
    expect(seeker.wounds, 'the defender countered (one heal tick per step)')
      .toBeCloseTo(biteDamage(prey) - 2 * HEAL_PER_TICK, 9);
  });

  it('a coral sting drains energy but never triggers defense: no wounds, no cooldown, no defense cost', () => {
    const w = new World(3162, { ...QUIET, maxFish: 1 });
    const coral = w.spawnCoral(400, WORLD_H, coralGenome(0.8));
    const fish = w.spawnFish(coral.x, 0, fishGenome({ diet: 0.1 }, INERT_OUTPUTS));
    fish.y = w.groundY(coral.x) - fish.size / 2 - 1; // floor rest, overlapping the coral
    const start = 0.5 * fish.maxEnergy;
    w.step();
    // the sting fired: exactly toxicity * (1 - resistance) * 0.01 * factor(1) * dt
    const sting = coral.toxicity * (1 - fish.resistance) * 0.01 * DT;
    expect(fish.energy, 'basal plus the sting drain — and no defensive bite cost')
      .toBeCloseTo(start - basalCost(fish.mass, DT, DEFAULT_CONFIG) - sting, 9);
    expect(fish.wounds, 'a sting is not a bite: no wounds, no counter target').toBe(0);
    expect(fish.cooldown, 'no defensive cooldown').toBe(0);
    expect(fish.foodEnergy).toBe(0);
  });
});

describe('round13 defense: evolvable defense chance', () => {
  it('defense 0 never counters: no cost, no cooldown, no counter-wounds, no draw', () => {
    const { attacker, defender } = manualBite(3180, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 0 });
    expect(defender.wounds, 'still bitten').toBeCloseTo(biteDamage(attacker), 9);
    expect(defender.cooldown, 'no defensive cooldown').toBe(0);
    expect(defender.energy, 'basal and meal only')
      .toBeCloseTo(0.5 * defender.maxEnergy - basalCost(defender.mass, DT, DEFAULT_CONFIG) - attacker.foodEnergy, 9);
    expect(defender.foodEnergy).toBe(0);
    expect(attacker.wounds, 'no counter-wounds').toBe(0);
    expect(attacker.lastBiterId, 'no counter bookkeeping').toBe(0);
  });

  it('defense 1 always counters, whatever the rng would say (five seeds)', () => {
    for (const seed of [3181, 3182, 3183, 3184, 3185]) {
      const { attacker, defender } = manualBite(seed, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 1 });
      expect(defender.cooldown, `seed ${seed}: the defense engaged`).toBe(19);
      expect(attacker.wounds, `seed ${seed}: the counter landed`).toBeCloseTo(biteDamage(defender), 9);
      expect(defender.energy, `seed ${seed}: exactly the half cost`)
        .toBeCloseTo(
          0.5 * defender.maxEnergy - basalCost(defender.mass, DT, DEFAULT_CONFIG) - defenseCost(defender, 0.5) - attacker.foodEnergy,
          9,
        );
    }
  });

  it('defense 0.5 over 40 seeded bites triggers about half (deterministic seed set, no flake)', () => {
    // every bite is a full manualBite world at a fixed seed: the whole sample
    // is bit-reproducible run to run, only the claim is statistical
    const N = 40;
    let defended = 0;
    for (let s = 0; s < N; s++) {
      const { defender } = manualBite(3200 + s, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 0.5 });
      if (defender.cooldown > 0) defended++;
    }
    // a fair coin over 40 draws: sd ~3.2, so 14..26 (35%..65%) is a ~5-sigma band
    expect(defended, 'about half of the seeded bites countered').toBeGreaterThanOrEqual(14);
    expect(defended).toBeLessThanOrEqual(26);
    // 40 full Worlds; the default 5 s vitest timeout is marginal under load
  }, 30_000);

  it('a FAILED roll consumes nothing: the failing seed pays no cost, sets no cooldown, deals no counter-wound', () => {
    // classify the fixed seed window once, then pin both outcomes exactly
    let failedSeed = -1;
    let succeededSeed = -1;
    for (let s = 0; s < 40 && (failedSeed < 0 || succeededSeed < 0); s++) {
      const seed = 3200 + s;
      const { defender } = manualBite(seed, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 0.5 });
      if (defender.cooldown > 0 && succeededSeed < 0) succeededSeed = seed;
      if (defender.cooldown === 0 && failedSeed < 0) failedSeed = seed;
    }
    expect(failedSeed, 'the window contains a failed roll').toBeGreaterThanOrEqual(0);
    expect(succeededSeed, 'the window contains a successful roll').toBeGreaterThanOrEqual(0);

    const failed = manualBite(failedSeed, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 0.5 });
    expect(failed.defender.wounds, 'still bitten').toBeCloseTo(biteDamage(failed.attacker), 9);
    expect(failed.defender.cooldown, 'the failed roll set no cooldown').toBe(0);
    expect(failed.defender.energy, 'the failed roll paid no defense cost')
      .toBeCloseTo(0.5 * failed.defender.maxEnergy - basalCost(failed.defender.mass, DT, DEFAULT_CONFIG) - failed.attacker.foodEnergy, 9);
    expect(failed.defender.foodEnergy).toBe(0);
    expect(failed.attacker.wounds, 'no counter-wounds').toBe(0);
    expect(failed.attacker.lastBiterId).toBe(0);

    const ok = manualBite(succeededSeed, { diet: 0.9, size: 0.5 }, { diet: 0.1, defense: 0.5 });
    expect(ok.defender.cooldown).toBe(19);
    expect(ok.defender.energy, 'the successful roll pays exactly the half cost')
      .toBeCloseTo(
        0.5 * ok.defender.maxEnergy - basalCost(ok.defender.mass, DT, DEFAULT_CONFIG) - defenseCost(ok.defender, 0.5) - ok.attacker.foodEnergy,
        9,
      );
    expect(ok.attacker.wounds).toBeCloseTo(biteDamage(ok.defender), 9);
  });
});

describe('round13 defense: spawn order', () => {
  it('a defender gets the same recovery in either spawn order', () => {
    const a = autoBite(3170, { diet: 0.9, size: 0.5 }, { diet: 0.1 });
    expect(a.defender.cooldown).toBe(19);
    expect(a.seeker.wounds).toBeCloseTo(biteDamage(a.defender) - HEAL_PER_TICK, 9);
    const w = new World(3171, { ...QUIET, maxFish: 2 });
    const seeker = w.spawnFish(300, 100, fishGenome({ diet: 0.9, size: 0.5, biteForce: 0.5 }, SEEK_PREY_BIAS));
    const defender = w.spawnFish(308, 100, fishGenome({ diet: 0.1, size: 12 / 28 }, INERT_OUTPUTS));
    seeker.out[SEEK_PREY_OUT] = 1; // seeker id 3 (odd) does not think on tick 0
    seeker.energy = 0.5 * seeker.maxEnergy;
    defender.energy = 0.5 * defender.maxEnergy;
    w.step();
    expect(defender.cooldown).toBe(a.defender.cooldown);
    expect(seeker.wounds, 'the defense itself is identical in both orders')
      .toBeCloseTo(biteDamage(defender) - HEAL_PER_TICK, 9);
    expect(defender.wounds).toBeCloseTo(biteDamage(seeker) - HEAL_PER_TICK, 9);
    expect(defender.energy, 'the defense cost does not depend on the order')
      .toBeCloseTo(
        0.5 * defender.maxEnergy
        - basalCost(defender.mass, DT, DEFAULT_CONFIG)
        - moveCost(defender, DT, DEFAULT_CONFIG)
        - defenseCost(defender, 0.5) - seeker.foodEnergy,
        9,
      );
  });
});
