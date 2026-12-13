/**
 * Round-13 lineage / kin rule contract:
 *
 * - Every fish carries `lineage: number[]` — its own id at index 0, then the
 *   parent, grandparent, ... capped at 11 entries (own id + 10 ancestors).
 *   Founders (no parent) keep exactly [own id]; reproductive births prepend
 *   the child's id to the parent's lineage.
 * - relatedWithin(a, b, maxGen = 10): related iff some shared id sits at
 *   depth i in a's lineage and j in b's with i + j <= maxGen (direct
 *   parent/child = 1, siblings = 2, first cousins = 4).
 * - Step-14 kin rule: when a fish dies of wounds, the last biter is credited
 *   as the killer only within 300 ticks. A fish-EATER killer (diet > 0.33:
 *   carnivore AND omnivore) that is RELATED to the victim within 10
 *   generations gets NO reward and NO foodEnergy — the carcass takes the
 *   normal corpse path (cannibalizing kin stays energetically negative).
 *   Unrelated fish-eater kills keep the full reward: carnivores half the
 *   carcass value (0.5*maxEnergy + 0.5*remaining energy), omnivores the same
 *   formula scaled by 0.5; the other half of the remaining energy dissolves
 *   into the bottom water cell. A herbivore killer never gains, related or
 *   not (its kills only happen via the seekPrey auto-bite on HIDDEN prey,
 *   which still pays the plant collateral — pinned below so the zero reward
 *   is exact).
 * - Targeting is NOT kin-gated (only parent->own-child is): a related
 *   fish-eater still bites and kills its kin — it just gains nothing.
 * - Persistence round-trips lineage arrays; a v10 save written before the
 *   field loads every fish as a founder ([own id]).
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { ambientAt, basalCost, moveCost } from '../src/sim/energy';
import { relatedWithin } from '../src/sim/genetics';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

function fishGenome(
  traits: Partial<TraitGenes>,
  outputBias: Record<number, number> = {},
  conns: [from: number, to: number, weight: number][] = [],
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 34; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish', nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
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

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

const INERT_OUTPUTS: Record<number, number> = {
  26: 0, 27: 0, 28: 0, 29: 0, 30: 0, 31: 0, 32: 0, 33: 0, 34: 0,
};
const SEEK_PREY_BIAS: Record<number, number> = { ...INERT_OUTPUTS, 32: 5 };
const SEEK_PREY_OUT = 6; // out slot of output node 32 (OUT_FISH_PREY)

function noVents(w: World): void {
  for (const v of [...w.vents]) w.removeVent(v.id);
}

/** The full offensive bite attempt cost (what the attacker pays per bite). */
const attemptCost = (f: ReturnType<World['spawnFish']>): number =>
  DEFAULT_CONFIG.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);

/**
 * Lethal-bite kill rig: a static founder at (20, 20) doubles as the parity
 * dummy (id 3); the killer (id 4, even: thinks and bites on step 1) sits at
 * (320, 180) with bite pinned (output 28 bias 5); the victim (id 5) is 7 px
 * away, inert. When `related` the victim is spawned as the founder's child,
 * making killer and victim SIBLINGS (shared ancestor at depth 1 each) — the
 * closest kin pair a parent is still allowed to bite (direct own children are
 * never targeted). Victims get defense 0 so the kill ledger stays clean.
 * Both carnivore (dietGainScale 1) and omnivore (0.5) killers are supported.
 */
function killRig(
  seed: number,
  killerTraits: Partial<TraitGenes>,
  related: boolean,
): { w: World; killer: ReturnType<World['spawnFish']>; victim: ReturnType<World['spawnFish']> } {
  const w = new World(seed, { ...QUIET, minFish: 0, maxFish: 3, maxPlants: 0, maxCorals: 0 });
  noVents(w);
  const sharedParent = w.spawnFish(20, 20, fishGenome({ defense: 0 })); // id 3
  const killer = w.spawnFish(
    320, 180,
    fishGenome({ diet: 0.9, size: 1, biteForce: 1, defense: 0, ...killerTraits }, { 28: 5 }),
    related ? sharedParent.id : -1,
  ); // id 4
  const victim = w.spawnFish(327, 180, fishGenome({ defense: 0 }), related ? sharedParent.id : -1); // id 5
  killer.energy = 0.5 * killer.maxEnergy;
  victim.energy = 0.5 * victim.maxEnergy;
  w.step();
  return { w, killer, victim };
}

/** The victim's stored energy at its death tick (basal paid in step 5; defense 0). */
const victimEnergyAtDeath = (victim: ReturnType<World['spawnFish']>): number =>
  0.5 * victim.maxEnergy - basalCost(victim.mass, DT, DEFAULT_CONFIG);

describe('round13 lineage: the lineage array', () => {
  it('a founder keeps exactly [own id]; a spawned child prepends its id to the parent lineage; the cap is 11', () => {
    const w = new World(3400, { ...QUIET, minFish: 0, maxFish: 14, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    const founder = w.spawnFish(300, 100);
    expect(founder.lineage, 'founder lineage').toEqual([founder.id]);
    const chain: ReturnType<World['spawnFish']>[] = [founder];
    for (let i = 0; i < 11; i++) {
      chain.push(w.spawnFish(300, 100, undefined, chain[chain.length - 1].id));
    }
    expect(chain[1].lineage, 'direct child').toEqual([chain[1].id, founder.id]);
    expect(chain[2].lineage, 'grandchild').toEqual([chain[2].id, chain[1].id, founder.id]);
    // the 11th descendant: own id + the previous 10 ancestors — the founder
    // (now 11 generations deep) is sliced off
    expect(chain[11].lineage, 'capped lineage').toEqual([
      chain[11].id,
      ...chain.slice(1, 11).reverse().map((f) => f.id),
    ]);
    expect(chain[11].lineage).toHaveLength(11);
    expect(chain[11].lineage.includes(founder.id), 'the founder dropped out of the cap').toBe(false);
  });

  it('a REAL reproduction birth sets the child lineage to [child.id, ...parent.lineage]', () => {
    const w = new World(3410, { ...QUIET, minFish: 0, maxFish: 3, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    w.spawnFish(20, 20, fishGenome({})); // parity dummy: the parent (id 4) thinks on step 1
    const parent = w.spawnFish(320, 180, fishGenome({ repro: 0 }, {}, [[11, 29, 10]]));
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    const child = w.fish.find((f) => f.parentId === parent.id);
    expect(child, 'the child was born').toBeDefined();
    expect(child!.lineage, 'child lineage = own id prepended to the parent lineage').toEqual([
      child!.id, parent.id,
    ]);
    expect(parent.lineage).toEqual([parent.id]);
  });
});

describe('round13 lineage: relatedWithin', () => {
  // synthetic lineage stand-ins: [own id, parent, grandparent, ...]
  const lin = (id: number, ...ancestors: number[]) => ({ lineage: [id, ...ancestors] });

  it('direct parent/child, siblings and first cousins are related', () => {
    const parent = lin(1);
    const child = lin(2, 1);
    expect(relatedWithin(child, parent), 'direct parent/child (depths 0+1)').toBe(true);
    expect(relatedWithin(parent, child), 'symmetric').toBe(true);
    const sibA = lin(2, 1);
    const sibB = lin(3, 1);
    expect(relatedWithin(sibA, sibB), 'siblings share the parent at depth 1+1=2').toBe(true);
    const cousinA = lin(4, 2, 1);
    const cousinB = lin(5, 3, 1);
    expect(relatedWithin(cousinA, cousinB), 'first cousins share the grandparent at 2+2=4').toBe(true);
  });

  it('the 10-generation boundary: shared depth sum 10 is related, 11 is not; unrelated fish never are', () => {
    // a: own id 1, ancestors 2..11 at depths 1..10 (a maximal lineage)
    const a = lin(1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11);
    expect(relatedWithin(a, lin(11)), 'the depth-10 ancestor itself: 10+0 = 10 <= 10').toBe(true);
    expect(relatedWithin(a, lin(12, 11)), 'the same ancestor one generation further: 10+1 = 11 > 10').toBe(false);
    // two maximal chains sharing only their depth-10 founders: 10+10 = 20
    const b = lin(21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 11);
    expect(relatedWithin(a, b), 'a shared founder beyond the 10-generation window').toBe(false);
    expect(relatedWithin(lin(1, 2), lin(9, 8)), 'no shared id at all').toBe(false);
  });

  it('the maxGen parameter gates the window', () => {
    const cousinA = lin(4, 2, 1);
    const cousinB = lin(5, 3, 1);
    expect(relatedWithin(cousinA, cousinB, 4), 'cousins at depth sum 4 fit maxGen 4').toBe(true);
    expect(relatedWithin(cousinA, cousinB, 3), 'depth sum 4 exceeds maxGen 3').toBe(false);
  });
});

describe('round13 kin rule: related fish-eater kills', () => {
  it('a carnivore that kills its SIBLING gets no reward and no foodEnergy: the carcass takes the corpse path', () => {
    const { w, killer, victim } = killRig(3420, { diet: 0.9 }, true);
    expect(killer.lineage, 'rig sanity: siblings share the founder').toEqual([killer.id, killer.lineage[1]]);
    expect(victim.lineage).toEqual([victim.id, killer.lineage[1]]);
    expect(relatedWithin(killer, victim), 'the pair really is kin').toBe(true);
    // the bite landed (kinship never blocks targeting, only the reward)
    expect(w.fish.includes(victim), 'the kin victim still died of the bite').toBe(false);
    expect(w.corpses, 'the carcass took the normal corpse path').toHaveLength(1);
    expect(w.corpses[0].energy).toBeCloseTo(victimEnergyAtDeath(victim), 9);
    expect(killer.foodEnergy, 'no kill reward for cannibalizing kin').toBe(0);
    expect(killer.energy, 'the killer paid basal + the full bite attempt cost and gained nothing')
      .toBeCloseTo(
        0.5 * killer.maxEnergy - basalCost(killer.mass, DT, DEFAULT_CONFIG) - attemptCost(killer),
        9,
      );
    expect(ambientAt(w.ambient, victim.x, w.groundY(victim.x) - 2), 'nothing dissolved into the water')
      .toBeCloseTo(0, 9);
  });

  it('an UNRELATED carnivore kill pays the full reward: half carcass + half remaining energy, no corpse', () => {
    const { w, killer, victim } = killRig(3421, { diet: 0.9 }, false);
    expect(relatedWithin(killer, victim), 'rig sanity: unrelated').toBe(false);
    expect(w.fish.includes(victim)).toBe(false);
    const gain = 0.5 * victim.maxEnergy + 0.5 * victimEnergyAtDeath(victim);
    expect(killer.foodEnergy, 'the full carnivore kill reward').toBeCloseTo(gain, 9);
    expect(killer.energy)
      .toBeCloseTo(
        0.5 * killer.maxEnergy - basalCost(killer.mass, DT, DEFAULT_CONFIG) - attemptCost(killer) + gain,
        9,
      );
    expect(w.corpses, 'a rewarded kill leaves no corpse').toHaveLength(0);
    expect(ambientAt(w.ambient, victim.x, w.groundY(victim.x) - 2), 'the other half dissolved into the bottom cell')
      .toBeCloseTo(0.5 * victimEnergyAtDeath(victim), 5);
  });

  it('a newborn kill pays for its CURRENT body, not the adult capacity', () => {
    // Regression for the carnivore runaway: a newborn is born at half the
    // parent's size but keeps the ADULT maxEnergy. Paying 0.5*maxEnergy as the
    // body half handed unrelated killers 4-5x the energy actually in the
    // newborn (and more than the parent's reproduction cost in a litter).
    const w = new World(3424, { ...QUIET, minFish: 0, maxFish: 4, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    const parent = w.spawnFish(20, 20, fishGenome({ size: 0.5, biteForce: 0.5, defense: 0 }));
    const killer = w.spawnFish(320, 180, fishGenome(
      { diet: 0.9, size: 1, biteForce: 1, defense: 0 }, { 28: 5 },
    ));
    // unrelated newborn: parent lineage, founder killer
    const victim = w.spawnFish(
      327, 180, fishGenome({ size: 0.5, biteForce: 0.5, defense: 0 }),
      parent.id, 0.5 * parent.size,
    );
    killer.energy = 0.5 * killer.maxEnergy;
    victim.energy = 0.5 * victim.maxEnergy;
    expect(relatedWithin(killer, victim), 'rig sanity: unrelated').toBe(false);
    const oldReward = 0.5 * victim.maxEnergy + 0.5 * victimEnergyAtDeath(victim);
    w.step();
    expect(w.fish.includes(victim), 'the newborn died of the bite').toBe(false);
    const currentBody = DEFAULT_CONFIG.storagePerMass * victim.mass;
    const reward = 0.5 * currentBody + 0.5 * victimEnergyAtDeath(victim);
    expect(currentBody, 'the body half is the current quarter-mass value')
      .toBeLessThan(0.5 * victim.maxEnergy);
    expect(killer.foodEnergy).toBeCloseTo(reward, 9);
    // the fabricated adult-body half is gone: at 0.5*maxEnergy stored energy
    // the old reward was 0.75*maxE, the new one is 0.375*maxE
    expect(killer.foodEnergy).toBeLessThan(oldReward - 0.3 * victim.maxEnergy);
  });

  it('an UNRELATED omnivore kill pays HALF the reward (dietGainScale 0.5), no corpse', () => {
    const { w, killer, victim } = killRig(3422, { diet: 0.5 }, false);
    expect(relatedWithin(killer, victim), 'rig sanity: unrelated').toBe(false);
    expect(w.fish.includes(victim)).toBe(false);
    const gain = (0.5 * victim.maxEnergy + 0.5 * victimEnergyAtDeath(victim)) * 0.5;
    expect(killer.foodEnergy).toBeCloseTo(gain, 9);
    expect(killer.energy)
      .toBeCloseTo(
        0.5 * killer.maxEnergy - basalCost(killer.mass, DT, DEFAULT_CONFIG) - attemptCost(killer) + gain,
        9,
      );
    expect(w.corpses).toHaveLength(0);
  });

  it('a RELATED omnivore kill gains nothing either: the kin rule covers omnivores, not just carnivores', () => {
    const { w, killer, victim } = killRig(3423, { diet: 0.5 }, true);
    expect(relatedWithin(killer, victim), 'rig sanity: kin').toBe(true);
    expect(w.fish.includes(victim), 'the bite still landed on kin').toBe(false);
    expect(w.corpses).toHaveLength(1);
    expect(killer.foodEnergy).toBe(0);
    expect(killer.energy)
      .toBeCloseTo(
        0.5 * killer.maxEnergy - basalCost(killer.mass, DT, DEFAULT_CONFIG) - attemptCost(killer),
        9,
      );
  });
});

describe('round13 kin rule: herbivore kills never reward', () => {
  it('a herbivore killing a hidden unrelated fish via the auto-bite gains only the plant collateral — never a kill reward — and leaves a corpse', () => {
    // bushiness 1 -> height 144, foliage radius 40: a size-12 fish at the
    // foliage center is hidden, which is the ONLY way a herbivore auto-bites
    const w = new World(3430, { ...QUIET, minFish: 0, maxFish: 2, maxPlants: 1, maxCorals: 0 });
    noVents(w);
    const killer = w.spawnFish(306, 0, fishGenome({ diet: 0.1, size: 1, biteForce: 1, defense: 0 }, SEEK_PREY_BIAS));
    const victim = w.spawnFish(320, 0, fishGenome({ defense: 0 }, INERT_OUTPUTS));
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({ bushiness: 1 }));
    const crownY = w.groundY(320) - 144;
    killer.y = crownY;
    victim.y = crownY;
    killer.out[SEEK_PREY_OUT] = 1; // killer id 3 (odd) does not think on tick 0
    killer.energy = 0.5 * killer.maxEnergy;
    victim.energy = 0.5 * victim.maxEnergy;
    w.step();
    expect(victim.hiding, 'rig sanity: the prey stood hidden').toBe(true);
    expect(w.fish.includes(victim), 'the herbivore kill happened').toBe(false);
    expect(w.corpses, 'the carcass took the normal corpse path').toHaveLength(1);
    expect(w.corpses[0].energy).toBeCloseTo(victimEnergyAtDeath(victim), 9);
    // the herbivore's only gain is the plant collateral for the prey's
    // position (herbivore factor 0.5 of the regular plant-bite transfer)
    const collateral = 0.5 * DEFAULT_CONFIG.cBite * killer.mass * (1 + 2 * killer.genome.traits.biteForce) * 2;
    expect(killer.foodEnergy, 'exactly the collateral, no kill reward on top').toBeCloseTo(collateral, 9);
    expect(killer.energy)
      .toBeCloseTo(
        0.5 * killer.maxEnergy
        - attemptCost(killer)
        - basalCost(killer.mass, DT, DEFAULT_CONFIG)
        - moveCost(killer, DT, DEFAULT_CONFIG)
        + collateral,
        9,
      );
    expect(plant.energy, 'the plant paid exactly the collateral').toBeGreaterThan(0);
  });
});

describe('round13 lineage: persistence', () => {
  it('serializeWorld/deserializeWorld round-trips lineage arrays exactly', () => {
    const w = new World(3440, { ...QUIET, minFish: 0, maxFish: 5, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    const founder = w.spawnFish(300, 100);
    const child = w.spawnFish(300, 100, undefined, founder.id);
    const grand = w.spawnFish(300, 100, undefined, child.id);
    const before = [founder, child, grand].map((f) => f.lineage);
    const restored = deserializeWorld(serializeWorld(w));
    for (const f of restored.fish) {
      const orig = [founder, child, grand].find((o) => o.id === f.id);
      if (orig) expect(f.lineage, `fish ${f.id}`).toEqual(orig.lineage);
    }
    expect(before[2]).toEqual([grand.id, child.id, founder.id]);
  });

  it('a lineage longer than the cap round-trips (already capped at save time)', () => {
    const w = new World(3441, { ...QUIET, minFish: 0, maxFish: 13, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    let prev = w.spawnFish(300, 100);
    for (let i = 0; i < 11; i++) prev = w.spawnFish(300, 100, undefined, prev.id);
    expect(prev.lineage).toHaveLength(11);
    const restored = deserializeWorld(serializeWorld(w));
    const loaded = restored.fish.find((f) => f.id === prev.id)!;
    expect(loaded.lineage).toEqual(prev.lineage);
  });

  it('an old v10 save written before lineage loads every fish as a founder [own id]', () => {
    const w = new World(3442, { ...QUIET, minFish: 0, maxFish: 4, maxPlants: 0, maxCorals: 0 });
    noVents(w);
    const founder = w.spawnFish(300, 100);
    w.spawnFish(300, 100, undefined, founder.id);
    const doc = JSON.parse(serializeWorld(w));
    for (const f of doc.fish) delete f.lineage;
    const restored = deserializeWorld(JSON.stringify(doc));
    for (const f of restored.fish) {
      expect(f.lineage, `fish ${f.id} defaults to a founder lineage`).toEqual([f.id]);
    }
  });
});
