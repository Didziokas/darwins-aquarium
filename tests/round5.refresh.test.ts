/**
 * Round-5 refresh coverage for the new sim contracts:
 *
 * - edgeProximity: the 18th fish input (node id 18, inputNames last) carries
 *   clamp(x / (WORLD_W/2) - 1, -1, 1) — -1 at the left wall, 0 at center,
 *   +1 at/past the right wall.
 * - Parent block: reproduction records child parentId = parent id; manual and
 *   immigrant spawns keep parentId -1; a parent never bites its own child
 *   (findEdible skips e.parentId === f.id) while an unrelated fish in the
 *   identical geometry does get bitten.
 * - Fish toxicity is inert: makeFish stores toxicity 0 regardless of the
 *   genome's toxin gene, a toxic-genome fish pays no basal upkeep, and a
 *   fish bite on a fish transfers no energy in either direction (so nothing
 *   can be poisoned through a fish bite).
 * - Exponential basal costs: plants pay toxBasalScale*(e^(toxBasalK*tox)-1)
 *   (20.09x at tox 1, 4.48x at 0.5, 1.82x at 0.2) and no resistance term;
 *   fish pay no toxin term and only resistance 0.25*(e^(resBasalK*res)-1)
 *   (3.796x at res 1 — measured against the shipped constants; the brief's
 *   "2.99x" does not match the function and the function wins).
 * - Plants: maxHeight spans 40..180 over the bushiness range, and the photo
 *   height term is the ABSOLUTE crown height min(2.2, height/90), so a taller
 *   plant photosynthesizes more at equal genes and conditions.
 * - Think cadence: plants and corals refresh their outputs only every
 *   PLANT_THINK_EVERY = 20 ticks (id % 20 === tick % 20); on non-think ticks
 *   the out vector is literally unchanged.
 * - Limits: DEFAULT_CONFIG.minFish is 30 (floor recovery pins live in
 *   behaviour/bigworld); the worm cap is 4 and the dragonfly cap 10.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { basalCost, plantBasalCost } from '../src/sim/energy';
import { makeFish } from '../src/sim/entities/fish';
import { makePlant } from '../src/sim/entities/plant';
import { IO, makeInnovationTracker, randomGenome } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import type { Fish } from '../src/core/types';
import { bootstrapGenome } from '../src/sim/genetics';
import { makeRng } from '../src/core/rng';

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
  for (let i = 1; i <= 18; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 19; i <= 23; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

function plantGenome(traits: Partial<TraitGenes>, appearance: Partial<AppearanceGenes> = {}, conns: Conn[] = []): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

function coralGenome(traits: Partial<TraitGenes> = {}, conns: Conn[] = []): Genome {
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

/** No background food spawns; exact fish counts via maxFish. */
const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

/** The two default vents take ids 1-2; a static dummy takes id 3 so the next
 * spawned fish (id 4, even) thinks on step 1. */
function spawnParityDummy(w: World): Fish {
  return w.spawnFish(20, 20, fishGenome({}));
}

/** Fish input slot 17 = edgeProximity (node id 18), read post-think. */
function edgeProximityOf(f: Fish): number {
  const map = f.brain.activationMap();
  expect(map.has(18), 'edgeProximity node id 18 exists').toBe(true);
  expect(f.brain.nodeIds[17]).toBe(18); // inputs occupy slots 0..17 in id order
  return f.brain.activationArray[17];
}

describe('round5: edgeProximity input', () => {
  it('is the 18th declared input, named last, with node id 18', () => {
    expect(IO.fish.inputNames).toHaveLength(18);
    expect(IO.fish.inputNames[17]).toBe('edgeProximity');
    const g = randomGenome('fish', makeRng(11), makeInnovationTracker());
    const inputs = g.nodes.filter((n) => n.type === 'input').map((n) => n.id);
    expect(inputs[inputs.length - 1]).toBe(18);
  });

  /** One step with the actor thinking on step 1; returns its edgeProximity. */
  function readAt(x: number): number {
    const w = new World(51, QUIET);
    spawnParityDummy(w);
    const f = w.spawnFish(x, 180, fishGenome({}));
    w.step();
    return edgeProximityOf(f);
  }

  it('reads -1 at the left wall, -0.5 at x=320, 0 at the center', () => {
    expect(readAt(0)).toBe(-1);
    expect(readAt(320)).toBeCloseTo(-0.5, 12);
    expect(readAt(WORLD_W / 2)).toBeCloseTo(0, 12);
  });

  it('clamps at +1 for a fish at/beyond the right wall', () => {
    // a fish placed at the right edge sits within a body length of x=WORLD_W,
    // where the raw value approaches 1; a fish forced past the wall (spawned
    // at x=2000, clamped back only AFTER the think) reads exactly +1
    expect(readAt(WORLD_W - 4)).toBeGreaterThan(0.98);
    expect(readAt(2000)).toBe(1);
  });
});

describe('round5: parent block (parentId)', () => {
  it('a reproducing parent records child parentId = parent id', () => {
    const w = new World(52, { ...QUIET, maxFish: 3 }); // dummy + parent + child
    spawnParityDummy(w);
    // input 11 = energyFrac -> output 22 = reproduce
    const parent = w.spawnFish(320, 180, fishGenome({ size: 0.5, repro: 0 }, [[11, 22, 10]]));
    parent.energy = 0.9 * parent.maxEnergy;
    w.step();
    expect(w.fish.length).toBe(3);
    const child = w.fish.find((f) => f !== parent && f.parentId === parent.id);
    expect(child, 'the newborn carries the parent id').toBeDefined();
  });

  it('manual spawns and floor immigrants keep parentId -1', () => {
    const w = new World(53, { ...QUIET, maxFish: 2 });
    spawnParityDummy(w);
    const manual = w.spawnFish(320, 180, fishGenome({}));
    expect(manual.parentId).toBe(-1);
    // immigrants come from the floor loop (maxFish 2, world below the floor)
    const g = randomGenome('fish', makeRng(4), makeInnovationTracker());
    w.spawnFish(600, 300, g); // fill maxFish with a manual spawn...
    w.config.maxFish = 200; // ...then let the floor bring in immigrants
    w.spawnImmigrantFish();
    const immigrants = w.fish.filter((f) => f.parentId === -1);
    expect(immigrants.length).toBeGreaterThanOrEqual(2);
    // no fish in this world has a non-negative parentId (no parent here)
    for (const f of w.fish) expect(f.parentId).toBe(-1);
  });

  it('a parent never bites its own child while an unrelated fish in the same spot does', () => {
    const damage = (childOfParent: boolean): { childWounds: number; parentEnergy: number } => {
      const w = new World(54, { ...QUIET, maxFish: 3 }); // dummy + parent + target
      spawnParityDummy(w);
      // carnivore parent, bite pinned high (output 21), zero thrust
      const parent = w.spawnFish(320, 180, fishGenome(
        { diet: 0.9, size: 0.5 }, [[1, 21, 5]], { 21: 5 },
      ));
      parent.energy = 0.9 * parent.maxEnergy;
      const targetGenome = fishGenome({ size: 0 });
      // same spawn spot both runs: next to the parent, inside bite range
      const child = childOfParent
        ? w.spawnFish(327, 180, targetGenome, parent.id)
        : w.spawnFish(327, 180, targetGenome);
      expect(child.parentId, childOfParent ? 'child of parent' : 'unrelated control')
        .toBe(childOfParent ? parent.id : -1);
      const before = parent.energy;
      w.step();
      return { childWounds: child.wounds, parentEnergy: parent.energy - before };
    };
    const related = damage(true);
    const unrelated = damage(false);
    expect(related.childWounds, 'the parent never wounds its own child').toBe(0);
    expect(unrelated.childWounds, 'an unrelated fish IS bitten in the identical geometry')
      .toBeGreaterThan(0);
  });

  it('a grown child can never be bitten by its parent either (the exclusion is on parentId, not age)', () => {
    const w = new World(55, { ...QUIET, maxFish: 3 });
    spawnParityDummy(w);
    const parent = w.spawnFish(320, 180, fishGenome(
      { diet: 0.9, size: 1 }, [[1, 21, 5]], { 21: 5 },
    ));
    parent.energy = 0.9 * parent.maxEnergy;
    // a "child" far past birth: parentId still links it to the parent. The
    // child (size 13) sits inside the parent's 0.75*24 = 18 prey gate, so the
    // parentId exclusion — not the size gate — is what keeps it unwounded.
    const child = w.spawnFish(321, 180, fishGenome({ size: 0.5 }), parent.id);
    child.age = 100_000; // long grown; the link alone must protect it
    w.step();
    expect(child.wounds, 'parentId blocks the bite regardless of age').toBe(0);
  });
});

describe('round5: fish toxicity is inert', () => {
  it('makeFish stores toxicity 0 even with the toxin gene maxed', () => {
    const g = fishGenome({ toxicity: 1 });
    expect(makeFish(1, 320, 180, g, makeRng(1)).toxicity).toBe(0);
  });

  it('a toxic-genome fish pays exactly the same basal cost as a toxin-free one', () => {
    // light 0: no photosynthesis interference; maxFish keeps the floor out
    const burn = (tox: number): number => {
      const w = new World(56, { ...QUIET, light: 0, maxFish: 1 });
      const f = w.spawnFish(320, 180, fishGenome({ toxicity: tox }));
      const before = f.energy;
      w.step();
      return before - f.energy;
    };
    const clean = burn(0);
    const toxic = burn(1);
    expect(toxic).toBeCloseTo(clean, 12); // no toxin upkeep term for fish
    expect(clean).toBeCloseTo(basalCost(makeFish(1, 320, 180, fishGenome({}), makeRng(1)).mass, DT, DEFAULT_CONFIG), 12);
  });

  it('a fish bite on a fish transfers no energy, so the biter is never poisoned', () => {
    // carnivore + toxic-gene prey: with fish toxicity inert the bite ledger is
    // identical to a toxin-free prey. Damage still flows (wounds).
    const run = (preyTox: number): { biterBurn: number; wounds: number } => {
      const w = new World(57, { ...QUIET, maxFish: 3 }); // dummy + biter + prey
      spawnParityDummy(w);
      const biter = w.spawnFish(320, 180, fishGenome(
        { diet: 0.9, size: 1 }, [[1, 21, 5]], { 21: 5 },
      ));
      biter.energy = 0.9 * biter.maxEnergy;
      const prey = w.spawnFish(327, 180, fishGenome({ size: 0, toxicity: preyTox }));
      expect(prey.toxicity, 'fish toxicity is always 0').toBe(0);
      const before = biter.energy;
      w.step();
      return { biterBurn: before - biter.energy, wounds: prey.wounds };
    };
    const plain = run(0);
    const marked = run(1); // the PREY genome says toxicity 1 — inert for fish
    expect(marked.wounds).toBeGreaterThan(0);
    expect(marked.biterBurn).toBeCloseTo(plain.biterBurn, 9); // no poison leak
  });
});

describe('round5: exponential basal costs', () => {
  /** One-step energy burn of a single plant with the given toxin/resistance
   * genes. Vents are removed so no uptake contaminates the burn; light 0
   * kills photosynthesis; the toxin output is unwired so toxicity stays put. */
  const plantBurn = (tox: number, res = 0): number => {
    const w = new World(58, { ...QUIET, light: 0, maxFish: 0, maxPlants: 1, maxCorals: 0 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const p = w.spawnPlant(320, WORLD_H, plantGenome({ toxicity: tox, resistance: res }, { bushiness: 0 }));
    expect(p.toxicity, 'the plant factory wires toxicity from the gene').toBe(tox);
    const before = p.energy;
    w.step();
    return before - p.energy;
  };

  it('a plant with toxicity 1 pays the 20.09x basal multiplier (e^3 term)', () => {
    const clean = plantBurn(0);
    const toxic = plantBurn(1);
    expect(toxic / clean).toBeCloseTo(1 + (Math.exp(3.0) - 1), 8); // 20.0855...
  });

  it('the plant toxin multiplier is 4.48x at tox 0.5 and 1.82x at tox 0.2', () => {
    expect(plantBurn(0.5) / plantBurn(0)).toBeCloseTo(1 + (Math.exp(1.5) - 1), 8); // 4.4817...
    expect(plantBurn(0.2) / plantBurn(0)).toBeCloseTo(1 + (Math.exp(0.6) - 1), 8); // 1.8221...
  });

  it('plants pay NO resistance term (resistance 1 costs the same as resistance 0)', () => {
    expect(plantBurn(0, 1) / plantBurn(0, 0)).toBeCloseTo(1, 12);
  });

  it('a coral with toxicity 1 pays the same 20.09x multiplier', () => {
    const coralBurn = (tox: number): number => {
      const w = new World(59, { ...QUIET, maxFish: 0, maxPlants: 0, maxCorals: 1 });
      for (const v of [...w.vents]) w.removeVent(v.id);
      const c = w.spawnCoral(320, WORLD_H, coralGenome({ toxicity: tox }));
      expect(c.toxicity, 'the coral factory wires toxicity from the gene').toBe(tox);
      const before = c.energy;
      w.step();
      return before - c.energy;
    };
    expect(coralBurn(1) / coralBurn(0)).toBeCloseTo(1 + (Math.exp(3.0) - 1), 8);
  });

  it('a fish with resistance 1 pays only the resistance term: 1 + 0.25*(e^2.5 - 1) ≈ 3.796x', () => {
    const fishBurn = (res: number): number => {
      const w = new World(60, { ...QUIET, light: 0, maxFish: 1 });
      const f = w.spawnFish(320, 180, fishGenome({ resistance: res }));
      const before = f.energy;
      w.step();
      return before - f.energy;
    };
    const clean = fishBurn(0);
    const resistant = fishBurn(1);
    // the shipped function: 1 + resBasalScale*(e^(resBasalK*res) - 1)
    // = 1 + 0.25*(e^2.5 - 1) = 3.7956... (the round-5 brief's "2.99x" does not
    // match the function; the pinned value below is the function's)
    expect(resistant / clean).toBeCloseTo(1 + 0.25 * (Math.exp(2.5) - 1), 9);
    // and a toxic fish with resistance 0 pays no toxin term on top
    const w = new World(61, { ...QUIET, light: 0, maxFish: 1 });
    const f = w.spawnFish(320, 180, fishGenome({ toxicity: 1, resistance: 0 }));
    const before = f.energy;
    w.step();
    expect(before - f.energy).toBeCloseTo(clean, 12);
  });
});

describe('round5: plant size and photosynthesis geometry', () => {
  it('maxHeight spans 40..180 over the bushiness range (40 + 140*bushiness)', () => {
    for (const [bush, expected] of [[0, 40], [0.25, 75], [0.5, 110], [1, 180]] as const) {
      const p = makePlant(1, 100, WORLD_H, plantGenome({}, { bushiness: bush }), makeRng(1));
      expect(p.maxHeight, `bushiness ${bush}`).toBeCloseTo(expected, 9);
      expect(p.height, `bushiness ${bush} starts at 0.4*maxHeight`).toBeCloseTo(expected * 0.4, 9);
      expect(p.maxEnergy, `maxEnergy 8*maxHeight`).toBeCloseTo(8 * expected, 9);
    }
  });

  it('a taller crown photosynthesizes more than a short one at equal genes and light', () => {
    /** One-step energy delta of a fishless, ventless world's plant with the
     * crown forced to `height`: photosynthesis minus the (height-independent)
     * basal cost. */
    const run = (height: number): { gain: number; y: number; mass: number; maxH: number } => {
      const w = new World(62, { ...QUIET, maxFish: 0 });
      for (const v of [...w.vents]) w.removeVent(v.id); // no uptake: photo only
      const p = w.spawnPlant(320, WORLD_H, plantGenome(
        { efficiency: 0.5 }, { bushiness: 0.5, surface: 0.5 },
      ));
      p.energy = 0;
      p.height = height; // test-level crown geometry; all other factors equal
      const before = p.energy;
      w.step();
      return { gain: p.energy - before, y: p.y, mass: p.maxHeight * (0.4 + 0.5 * 0.6), maxH: p.maxHeight };
    };
    // min(2.2, height/90): short crown 45 -> 0.5, tall crown 180 -> 2.0
    const short = run(45);
    const tall = run(180);
    expect(tall.gain).toBeGreaterThan(short.gain);
    // exact contract: gain = photo*(0.5+bush)*(0.5+surface)*min(2.2, h/90)
    //   * lightAt(y - h)*(0.5+eff)*dt - plantBasalCost(mass)^basalMultiplier
    // (single plant: shade factor 1)
    const photo = (r: ReturnType<typeof run>, h: number): number =>
      DEFAULT_CONFIG.photo * (0.5 + 0.5) * (0.5 + 0.5)
      * Math.min(2.2, h / 90)
      * Math.exp(-DEFAULT_CONFIG.kLight * (r.y - h) / WORLD_H) * DEFAULT_CONFIG.light
      * (0.5 + 0.5) * DT;
    const cost = plantBasalCost(short.mass, DT, DEFAULT_CONFIG)
      * (1 + DEFAULT_CONFIG.toxBasalScale * (Math.exp(DEFAULT_CONFIG.toxBasalK * 0) - 1));
    expect(tall.gain).toBeCloseTo(photo(tall, 180) - cost, 12);
    expect(short.gain).toBeCloseTo(photo(short, 45) - cost, 12);
  });
});

describe('round5: plant and coral think cadence (every 20 ticks)', () => {
  it('a plant refreshes its out vector only on ticks where id % 20 === tick % 20', () => {
    const w = new World(63, QUIET);
    const p = w.spawnPlant(320, WORLD_H, plantGenome({}, {}, [[2, 8, 3]])); // energyFrac -> toxin
    p.energy = 0.02 * p.maxEnergy; // photosynthesis drives a per-tick energyFrac drift
    // the plant's energy changes every tick, so its toxin output would drift
    // every tick if the brain thought every tick
    const outs: number[] = [];
    const changeTicks: number[] = [];
    let prev = p.out[2];
    for (let t = 1; t <= 45; t++) {
      w.step();
      outs.push(p.out[2]);
      if (p.out[2] !== prev) {
        changeTicks.push(t);
        prev = p.out[2];
      }
    }
    expect(changeTicks.length, 'the plant thought at least twice in 45 ticks').toBeGreaterThanOrEqual(2);
    for (let i = 1; i < changeTicks.length; i++) {
      expect(changeTicks[i] - changeTicks[i - 1], 'exactly 20 ticks between thinks').toBe(20);
    }
    // phase: this.tick == step-1, so thinks land on steps where
    // (step - 1) % 20 === p.id % 20
    for (const t of changeTicks) {
      expect((t - 1) % 20, `change at step ${t} on the plant's cadence phase`).toBe(p.id % 20);
    }
    expect(outs.every((v) => Number.isFinite(v))).toBe(true);
  });

  it('a coral refreshes its out vector on the same 20-tick cadence', () => {
    const w = new World(64, QUIET);
    const c = w.spawnCoral(320, WORLD_H, coralGenome({}, [[2, 8, 3]])); // energyFrac -> stingPulse
    const changeTicks: number[] = [];
    let prev = c.out[2];
    for (let t = 1; t <= 45; t++) {
      w.step();
      if (c.out[2] !== prev) {
        changeTicks.push(t);
        prev = c.out[2];
      }
    }
    expect(changeTicks.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < changeTicks.length; i++) {
      expect(changeTicks[i] - changeTicks[i - 1], 'exactly 20 ticks between thinks').toBe(20);
    }
    for (const t of changeTicks) {
      expect((t - 1) % 20, `change at step ${t} on the coral's cadence phase`).toBe(c.id % 20);
    }
  });
});

describe('round5: limits in config', () => {
  it('minFish is 30 (the fish floor recovers to 30, not 60)', () => {
    expect(DEFAULT_CONFIG.minFish).toBe(30);
  });

  it('background food caps are worm 4 / dragonfly 10 (spawn intervals 1200/240)', () => {
    expect(DEFAULT_CONFIG.wormInterval).toBe(1200);
    expect(DEFAULT_CONFIG.dragonflyInterval).toBe(240);
    // behavioral cap pins live in round3.economy ('worms cap at 4 / flies 10')
    // and behaviour ('accumulates >= 5 flies (cap 10) while worms stay <= 4')
  });

  it('bootstrap fish keep spawning with the toxin gene present but the fish toxicity field 0', () => {
    const rng = makeRng(88);
    const tracker = makeInnovationTracker();
    let sawToxinGene = false;
    for (let i = 0; i < 40; i++) {
      const g = bootstrapGenome('fish', rng, tracker);
      if (g.traits.toxicity > 0.5) sawToxinGene = true;
      const f = makeFish(1000 + i, 320, 180, g, makeRng(1));
      expect(f.toxicity, `fish ${i}`).toBe(0);
    }
    expect(sawToxinGene, 'the toxin gene still varies in the bootstrap population').toBe(true);
  });
});
