/**
 * Round-20 overflow-eating reproduction: every EATING gain site credits its
 * gain through World.gainEnergy. A gain that fits inside maxEnergy is the
 * plain clamp; a gain that would overflow funds ONE mutated child (born at
 * half the parent's current size, parentId set) instead of being clamped
 * away — with EXACT energy conservation:
 *   childE    = min(child.maxEnergy, max(overflow, 0.15*child.maxEnergy), before + gain)
 *   parent    = min(maxEnergy, max(0, before + gain - childE))
 * The birth is gated by the parent's overflow cooldown (AUTO_REPRO_COOLDOWN
 * 600) and the fish cap; a blocked birth clamps as before. The overflow child
 * itself is born with the cooldown up front (a full-pool child must not
 * cascade a grandchild from a later eating site in the same tick), while the
 * regular reproduce-output pipeline (step 7) keeps its own cooldown and is
 * untouched. The defensive counter-bite is a wound refund, not food: an
 * omnivore's counter-bite transfer is stomach-capped and never an overflow
 * site.
 *
 * Gain site used throughout: the PASSIVE seed share (an overlapping
 * herbivore/omnivore consumes an overlapping seed with no bite output, no
 * cost, no cooldown — SEED_EATEN_SHARE 0.25, diet-unscaled for herbivores),
 * which lets the test place an exact gain at an exact tick.
 */
import { describe, expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { IO, type Genome, type TraitGenes, type AppearanceGenes } from '../src/sim/genome';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
  anchor: 0.5,
};

const QUIET = {
  wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000, basal: 0, moveCostK: 0,
  minFish: 0, // the per-tick fish floor would otherwise fill the world to maxFish
};

/** Static herbivore: no connections (all outputs 0), exact-clone mutation. */
function overflowParentGenome(): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: 0 });
  }
  return {
    type: 'fish', nodes, connections: [],
    traits: { ...ZERO_TRAITS, size: 1, biteForce: 0.5, diet: 0, mutation: 0 },
    appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

function seedGenome(): Genome {
  const nodes = [];
  for (let i = 1; i <= IO.plant.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = IO.plant.inputs + 1; i <= IO.plant.inputs + IO.plant.outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: 0 });
  }
  return {
    type: 'plant', nodes, connections: [],
    traits: { ...ZERO_TRAITS }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

/** Drop a drifting seed exactly on the fish (vx=vy=0) so the next step's
 *  passive-share path credits gain = SEED_EATEN_SHARE * energy = 0.25*energy. */
function feedSeed(w: World, f: { x: number; y: number }, energy: number): void {
  const s = w.spawnSeed(f.x, f.y, seedGenome(), energy, 999);
  s.vx = 0;
  s.vy = 0;
}

// size 1 + biteForce 0.5 -> adultSize 44 -> maxEnergy = 40 * 44^2 * 0.01 = 774.4
const PARENT_MAX = 40 * 44 * 44 * 0.01;

describe('round20 overflow eating: one child per overflow, exact conservation', () => {
  it('an overflowing gain spawns one exact-clone child and conserves energy exactly', () => {
    const w = new World(211, { ...QUIET, maxFish: 6 });
    const f = w.spawnFish(600, 200, overflowParentGenome());
    expect(f.maxEnergy).toBeCloseTo(PARENT_MAX, 9);
    f.energy = f.maxEnergy; // saturated: every gain overflows
    const before = f.energy;
    const seedEnergy = 4 * f.maxEnergy; // gain = P exactly (0.25 share)
    feedSeed(w, f, seedEnergy);
    const gain = 0.25 * seedEnergy;

    w.step();

    expect(w.fish, 'one overflow child').toHaveLength(2);
    const child = w.fish.find((x) => x !== f)!;
    expect(child.parentId).toBe(f.id);
    expect(child.birthSize).toBeCloseTo(0.5 * f.size, 9);
    // mutation 0 -> exact clone: the child carries the ADULT capacity even at
    // half birth size, so the whole overflow fits its pool
    expect(child.maxEnergy).toBe(f.maxEnergy);
    expect(child.tissueEnergy).toBe(0);
    expect(f.tissueEnergy).toBeCloseTo(gain * 0.2, 9);
    expect(child.energy).toBeCloseTo(gain * 0.8, 9);
    expect(f.offspringEnergy).toBe(child.energy);
    expect(f.energy).toBe(before);
    expect(f.energy + f.tissueEnergy + child.energy).toBeCloseTo(before + gain, 9);
    expect(f.offspring).toBe(1);
    expect(w.broods.get(f.id)?.pending.map(p => p.id)).toEqual([child.id]);
    // both parent and child carry the standard cooldown from the birth tick
    expect(f.autoReproAt).toBe(child.autoReproAt);
    expect(f.autoReproAt).toBe(w.tick + 600);
    // the seed is gone; the gut carries the 75% share
    expect(w.seeds).toHaveLength(0);
    expect(f.carriedSeed?.energy).toBeCloseTo(0.75 * seedEnergy, 9);
  });

  it('a tiny overflow still funds a viable child at the 0.15 maxEnergy floor, paid by the parent', () => {
    const w = new World(211, { ...QUIET, maxFish: 6 });
    const f = w.spawnFish(600, 200, overflowParentGenome());
    f.energy = f.maxEnergy;
    const before = f.energy;
    feedSeed(w, f, 0.4); // gain = 0.1: below MIN_OVERFLOW_ENDOW * child.maxEnergy
    w.step();
    expect(w.fish).toHaveLength(2);
    const child = w.fish.find((x) => x !== f)!;
    expect(child.energy).toBeCloseTo(0.15 * child.maxEnergy, 9);
    expect(f.offspringEnergy).toBe(child.energy);
    // the parent pays the top-up out of its own pool: exact conservation
    expect(f.energy + f.tissueEnergy + child.energy).toBeCloseTo(before + 0.1, 9);
    expect(f.energy).toBeLessThan(before);
  });

  it('the overflow cooldown blocks a birth: the gain clamps with no child and no counter change', () => {
    const w = new World(211, { ...QUIET, maxFish: 6 });
    const f = w.spawnFish(600, 200, overflowParentGenome());
    f.energy = f.maxEnergy;
    f.autoReproAt = w.tick + 100; // overflow birth on cooldown
    const cooldownAt = f.autoReproAt;
    feedSeed(w, f, 4 * f.maxEnergy);
    w.step();
    expect(w.fish).toHaveLength(1);
    expect(f.energy).toBe(f.maxEnergy);
    expect(f.offspring).toBe(0);
    expect(f.autoReproAt).toBe(cooldownAt);
    expect(w.seeds).toHaveLength(0);
  });

  it('the fish cap blocks a birth: clamp-only, no child', () => {
    const w = new World(211, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(600, 200, overflowParentGenome());
    f.energy = f.maxEnergy;
    feedSeed(w, f, 4 * f.maxEnergy);
    w.step();
    expect(w.fish).toHaveLength(1);
    expect(f.energy).toBe(f.maxEnergy);
    expect(f.offspring).toBe(0);
    expect(f.autoReproAt).toBe(0); // the clamp path never touches the cooldown
  });

  it('the overflow child is born with the cooldown up front (no same-tick cascade) and the parent can birth again after 600 ticks', { timeout: 60_000 }, () => {
    const w = new World(211, { ...QUIET, maxFish: 6 });
    const f = w.spawnFish(600, 200, overflowParentGenome());
    f.energy = f.maxEnergy;
    feedSeed(w, f, 4 * f.maxEnergy);
    w.step();
    expect(w.fish).toHaveLength(2);
    const cooldownAt = f.autoReproAt;
    // same tick would-be cascade + next-tick gain: both must clamp (the child
    // holds the cooldown too, and the parent's is running)
    feedSeed(w, f, 4 * f.maxEnergy);
    w.step();
    expect(w.fish, 'no cascade birth while the cooldown runs').toHaveLength(2);
    expect(f.offspring).toBe(1);
    // wait out the cooldown, then the parent births again from a new overflow.
    // (The tick-600 maintenance immigrant joins the world mid-wait with
    // parentId -1 — lineage assertions, not raw counts, below.)
    let guarded = 0;
    while (w.tick < cooldownAt && guarded < 2000) {
      // harmless clamped top-ups — but never on the tick whose step would
      // cross the cooldown (the gain would legitimately birth then)
      if (w.seeds.length === 0 && w.tick + 1 < cooldownAt) feedSeed(w, f, 0.4);
      w.step();
      guarded++;
    }
    expect(f.offspring, 'no cascade birth through the whole cooldown').toBe(1);
    feedSeed(w, f, 4 * f.maxEnergy);
    w.step();
    expect(w.fish.filter((x) => x.parentId === f.id), 'the parent overflow-births again after its cooldown')
      .toHaveLength(2);
    expect(f.offspring).toBe(2);
  });

  it('the regular reproduce-output pipeline ignores the overflow cooldown entirely', () => {
    const w = new World(211, { ...QUIET, maxFish: 4 });
    const nodes = [];
    for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
    for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
      nodes.push({ id: i, type: 'output' as const, bias: i === 29 ? 10 : 0 });
    }
    const g: Genome = {
      type: 'fish', nodes,
      connections: [{ innovation: 0, from: 11, to: 29, weight: 10, enabled: true }],
      traits: { ...ZERO_TRAITS, size: 0.5, repro: 0, mutation: 0 },
      appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
    };
    const f = w.spawnFish(600, 200, g);
    f.energy = 0.9 * f.maxEnergy;
    f.autoReproAt = w.tick + 500; // overflow path blocked...
    f.out[3] = 1; // pre-seed the reproduce output for tick-1 think parity
    w.step();
    // ...but the step-7 reproduce output still fires (litter of 2 at young 0)
    expect(w.fish.length).toBeGreaterThanOrEqual(3);
    expect(w.fish.filter((x) => x.parentId === f.id).length).toBeGreaterThanOrEqual(2);
  });

  it('the defensive counter-bite is stomach-capped and never an overflow birth site', () => {
    const w = new World(211, { ...QUIET, maxFish: 4 });
    // carnivore hunter (seekPrey wired high), omnivore victim one bite away
    const hunter = w.spawnFish(600, 200, (() => {
      const nodes = [];
      for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
      for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
        nodes.push({ id: i, type: 'output' as const, bias: i === 32 ? 5 : i === 28 ? -100 : 0 });
      }
      return {
        type: 'fish' as const, nodes, connections: [],
        traits: { ...ZERO_TRAITS, size: 2, biteForce: 1, diet: 0.9, mutation: 0 },
        appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
      };
    })());
    const victim = w.spawnFish(604, 200, (() => {
      const nodes = [];
      for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
      for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
        nodes.push({ id: i, type: 'output' as const, bias: 0 });
      }
      return {
        type: 'fish' as const, nodes, connections: [],
        traits: { ...ZERO_TRAITS, size: 1, biteForce: 1, diet: 0.5, defense: 1, mutation: 0 },
        appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
      };
    })());
    victim.energy = victim.maxEnergy - 5; // 5 E of stomach room
    hunter.out[6] = 1; // pre-seed seekPrey for tick-1 think parity
    w.step();
    // the counter-bite fired (both fish carry fresh wounds)...
    expect(victim.wounds).toBeGreaterThan(0);
    expect(hunter.wounds).toBeGreaterThan(0);
    // ...the defender PAID its (omnivore-tier) counter cost and gained the
    // 10%-base transfer, ending below maxEnergy — the transfer is capped by
    // the attacker's energy and the defender's stomach room, so it can never
    // overflow, and no overflow child is spawned
    const counterCost = 0.4 * victim.mass * (1 + 2 * 1) * 0.75;
    const transfer = 0.4 * victim.mass * (1 + 2 * 1) * 2 * 0.1;
    expect(hunter.foodEnergy).toBeGreaterThan(0);
    expect(victim.energy).toBeCloseTo(victim.maxEnergy - 5 - hunter.foodEnergy - counterCost + transfer, 9);
    expect(victim.energy).toBeLessThanOrEqual(victim.maxEnergy);
    expect(w.fish).toHaveLength(2);
    expect(victim.autoReproAt).toBe(0);
    // births == the two fixture spawns only: no overflow child anywhere
    expect(w.stats().births).toBe(2);
  });
});
