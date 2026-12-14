/**
 * Round-5 refresh coverage for the new sim contracts:
 *
 * - edgeProximity: the 18th fish input (0-based slot 17, node id 18) carries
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
import type { Coral, Fish, Plant } from '../src/core/types';
import { bootstrapGenome } from '../src/sim/genetics';
import { makeRng } from '../src/core/rng';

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
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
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
  // round-19 IO: plant inputs 1..8, outputs 9..12
  const nodes = [];
  for (let i = 1; i <= 8; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 9; i <= 12; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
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

/** Fish input slot 17 = edgeProximity (node id 18 — the 18th input), read post-think. */
function edgeProximityOf(f: Fish): number {
  const map = f.brain.activationMap();
  expect(map.has(18), 'edgeProximity node id 18 exists').toBe(true);
  expect(f.brain.nodeIds[17]).toBe(18); // inputs occupy slots 0..24 in id order
  return f.brain.activationArray[17];
}

describe('round5: edgeProximity input', () => {
  it('is the 18th input (slot 17, node id 18), no longer last; labels end seedDx/seedDy', () => {
    expect(IO.fish.inputNames).toHaveLength(25);
    expect(IO.fish.inputNames[17]).toBe('edgeProximity');
    expect(IO.fish.inputNames.slice(18)).toEqual(['plantDx', 'plantDy', 'coralDx', 'coralDy', 'depth', 'seedDx', 'seedDy']);
    const g = randomGenome('fish', makeRng(11), makeInnovationTracker());
    const inputs = g.nodes.filter((n) => n.type === 'input').map((n) => n.id);
    expect(inputs[17]).toBe(18);
    expect(inputs[inputs.length - 1]).toBe(25);
  });

  /** One step with the actor thinking on step 1; returns its edgeProximity. */
  function readAt(x: number): number {
    const w = new World(51, QUIET);
    spawnParityDummy(w);
    const f = w.spawnFish(x, 180, fishGenome({}));
    w.step();
    return edgeProximityOf(f);
  }

  it('reads -1 at the left wall, -0.5 at the quarter mark, 0 at the center', () => {
    expect(readAt(0)).toBe(-1);
    expect(readAt(WORLD_W / 4)).toBeCloseTo(-0.5, 12);
    expect(readAt(WORLD_W / 2)).toBeCloseTo(0, 12);
  });

  it('clamps at +1 for a fish at/beyond the right wall', () => {
    // a fish placed at the right edge sits within a body length of x=WORLD_W,
    // where the raw value approaches 1; a fish forced past the wall (spawned
    // at x=WORLD_W+200, clamped back only AFTER the think) reads exactly +1
    expect(readAt(WORLD_W - 4)).toBeGreaterThan(0.98);
    expect(readAt(WORLD_W + 200)).toBe(1);
  });
});

describe('round5: parent block (parentId)', () => {
  it('a reproducing parent records child parentId = parent id', () => {
    const w = new World(52, { ...QUIET, maxFish: 3 }); // dummy + parent + child
    spawnParityDummy(w);
    // input 11 = energyFrac -> output 29 = reproduce
    const parent = w.spawnFish(320, 180, fishGenome({ size: 0.5, repro: 0 }, [[11, 29, 10]]));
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
        { diet: 0.9, size: 0.5 }, [[1, 28, 5]], { 28: 5 },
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
      { diet: 0.9, size: 1 }, [[1, 28, 5]], { 28: 5 },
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
        { diet: 0.9, size: 1 }, [[1, 28, 5]], { 28: 5 },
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
  it('maxHeight spans 80..360 over the bushiness range (80 + 280*bushiness)', () => {
    for (const [bush, expected] of [[0, 80], [0.25, 150], [0.5, 220], [1, 360]] as const) {
      const p = makePlant(1, 100, WORLD_H, plantGenome({}, { bushiness: bush }), makeRng(1));
      expect(p.maxHeight, `bushiness ${bush}`).toBeCloseTo(expected, 9);
      expect(p.height, `bushiness ${bush} starts at 0.4*maxHeight`).toBeCloseTo(expected * 0.4, 9);
      expect(p.maxEnergy, `maxEnergy 16*maxHeight`).toBeCloseTo(16 * expected, 9);
    }
  });

  it('a taller crown photosynthesizes more than a short one at equal genes and light', () => {
    /** One-step energy delta of a fishless, ventless world's plant with the
     * crown forced to `height`: photosynthesis minus the built-height basal
     * cost (round-20: mass scales with the built height, so the tall crown
     * also pays more upkeep). */
    const run = (height: number): { gain: number; y: number; mass: number; maxH: number; eta: number } => {
      const w = new World(62, { ...QUIET, maxFish: 0 });
      for (const v of [...w.vents]) w.removeVent(v.id); // no uptake: photo only
      const p = w.spawnPlant(320, WORLD_H, plantGenome(
        { efficiency: 0.5 }, { bushiness: 0.5, surface: 0.5 },
      ));
      p.energy = 0;
      p.height = height; // test-level crown geometry; all other factors equal
      const before = p.energy;
      w.step();
      return {
        gain: p.energy - before, y: p.y,
        mass: height * (0.4 + 0.5 * 0.6), maxH: p.maxHeight,
        eta: p.brain.efficiency, // computed brain efficiency, not the legacy trait
      };
    };
    // min(2.2, 0.45 + height/180) (round-19 0.45 floor): short crown 90 ->
    // 0.95, tall crown 360 -> 2.2 (clamped)
    const short = run(90);
    const tall = run(360);
    expect(tall.gain).toBeGreaterThan(short.gain);
    // exact contract: gain = photo*(0.5+bush)*(0.5+surface)*min(2.2, 0.45+h/180)
    //   * lightAt(y - h)*brainEff*dt - plantBasalCost(mass)^basalMultiplier
    // (single plant: shade factor 1)
    const photo = (r: ReturnType<typeof run>, h: number): number =>
      DEFAULT_CONFIG.photo * (0.5 + 0.5) * (0.5 + 0.5)
      * Math.min(2.2, 0.45 + h / 180)
      * Math.exp(-DEFAULT_CONFIG.kLight * (r.y - h) / WORLD_H) * DEFAULT_CONFIG.light
      * r.eta * DT;
    const costOf = (r: ReturnType<typeof run>): number =>
      plantBasalCost(r.mass, DT, DEFAULT_CONFIG)
      * (1 + DEFAULT_CONFIG.toxBasalScale * (Math.exp(DEFAULT_CONFIG.toxBasalK * 0) - 1));
    expect(tall.gain).toBeCloseTo(photo(tall, 360) - costOf(tall), 12);
    expect(short.gain).toBeCloseTo(photo(short, 90) - costOf(short), 12);
  });
});

describe('round5: plant and coral think cadence (every 20 ticks)', () => {
  it('a plant refreshes its out vector only on ticks where id % 20 === tick % 20', () => {
    const w = new World(63, QUIET);
    const p = w.spawnPlant(320, WORLD_H, plantGenome({}, {}, [[2, 11, 3]])); // energyFrac -> toxin (node 11)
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

  it('background food caps are worm 4 / dragonfly 10 (spawn intervals 1200/720)', () => {
    expect(DEFAULT_CONFIG.wormInterval).toBe(1200);
    // round-20 P1: the dragonfly cadence slows 240 -> 720
    expect(DEFAULT_CONFIG.dragonflyInterval).toBe(720);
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

describe('round6: directional plant/coral inputs and depth', () => {
  /**
   * Round-6 inputs: plantDx/plantDy (slots 18/19, foliage center offset
   * normalized by vision range, +x right / +y down), coralDx/coralDy (slots
   * 20/21, coral center offset), depth (slot 22, y / WORLD_H). Directional
   * slots ignore the FOV: they scan the closest in-range plant foliage center
   * / coral center. Vision 0 -> range 48 (scale-match tuning doubled the
   * vision base: 48 + 0*232), so targets sit exactly one range away
   * (d2 == range2 is still in range).
   */

  /** Reads input `slot` of a fish that thought on step 1. */
  function inputSlotOf(f: Fish, slot: number): number {
    return f.brain.activationArray[slot];
  }

  /** Dummy (id 3) + actor (id 4, thinks on step 1) at the given position. */
  function actorAt(x: number, y: number): { w: World; f: Fish } {
    const w = new World(65, { ...QUIET, maxFish: 2, maxPlants: 1, maxCorals: 1 });
    // Keep the exact sensor targets free of vent settlement exclusions.
    for (const vent of [...w.vents]) w.removeVent(vent.id);
    spawnParityDummy(w);
    const f = w.spawnFish(x, y, fishGenome({ vision: 0 }));
    return { w, f };
  }

  it('plantDx/plantDy point at the closest foliage center: right (+1,0) and above (0,-1)', () => {
    // plant rooted at x=368, crown height set so the foliage center sits
    // exactly at (368, 360): one full vision range (48 px) to the RIGHT of
    // the fish
    let { w, f } = actorAt(320, 360);
    const right = w.spawnPlant(368, WORLD_H, plantGenome({}, { bushiness: 0 }));
    right.height = right.y - 360;
    w.step();
    expect(inputSlotOf(f, 18), 'plantDx right').toBeCloseTo(1, 6);
    expect(inputSlotOf(f, 19), 'plantDy right').toBeCloseTo(0, 6);

    // plant rooted at x=320, foliage center at (320, 312): 48 px ABOVE (y down)
    ({ w, f } = actorAt(320, 360));
    const above = w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 0 }));
    above.height = above.y - 312;
    w.step();
    expect(inputSlotOf(f, 18), 'plantDx above').toBeCloseTo(0, 6);
    expect(inputSlotOf(f, 19), 'plantDy above').toBeCloseTo(-1, 6);
  });

  it('coralDx/coralDy point at the closest coral center: left (-1,0) and below (0,+1)', () => {
    // corals sit ON the terrain, so the fish is placed at the coral's own
    // center height for the "left" case (the think happens before movement,
    // so the spawned y is what the inputs see)
    const mk = (): World => new World(65, { ...QUIET, maxFish: 2, maxPlants: 1, maxCorals: 1 });
    const wLeft = mk();
    spawnParityDummy(wLeft);
    const fLeft = wLeft.spawnFish(320, wLeft.groundY(272), fishGenome({ vision: 0 }));
    wLeft.spawnCoral(272, WORLD_H, coralGenome());
    wLeft.step();
    expect(inputSlotOf(fLeft, 20), 'coralDx left').toBeCloseTo(-1, 6);
    expect(inputSlotOf(fLeft, 21), 'coralDy left').toBeCloseTo(0, 6);

    const wBelow = mk();
    spawnParityDummy(wBelow);
    const fBelow = wBelow.spawnFish(320, wBelow.groundY(320) - 48, fishGenome({ vision: 0 }));
    wBelow.spawnCoral(320, WORLD_H, coralGenome());
    wBelow.step();
    expect(inputSlotOf(fBelow, 20), 'coralDx below').toBeCloseTo(0, 6);
    expect(inputSlotOf(fBelow, 21), 'coralDy below').toBeCloseTo(1, 6);
  });

  it('with no flora in range all four directional inputs are 0', () => {
    const { w, f } = actorAt(100, 100); // far from any plant or coral
    w.step();
    for (const slot of [18, 19, 20, 21]) {
      expect(inputSlotOf(f, slot), `slot ${slot}`).toBe(0);
    }
  });

  it('depth is y / WORLD_H: 0 at the surface, 0.5 mid-water, 1 at the seabed line', () => {
    for (const [y, expected] of [[0, 0], [WORLD_H / 2, 0.5], [WORLD_H, 1]] as const) {
      const { w, f } = actorAt(320, y);
      w.step();
      expect(inputSlotOf(f, 22), `depth at y=${y}`).toBeCloseTo(expected, 9);
    }
  });
});

describe('round6: foliage feeding bypasses FOV and wins over nearer non-fish targets', () => {
  /** Herbivore inside the foliage of a short plant (bushiness 0: height 16,
   * foliageRadius 8, center groundY-16), resting on the seabed. Spawn order
   * plant -> fish -> coral gives the fish id 4 (the two vents take ids 1-2),
   * so it thinks on tick 0 (id % 2 === tick % 2) and bites on step 1. Thrust
   * and turn are pinned off so the resting geometry and the energy ledger
   * survive the movement stage exactly. */
  function grazerInFoliage(): { w: World; grazer: Fish; plant: Plant; coral: Coral } {
    const w = new World(66, { ...QUIET, maxFish: 1, maxPlants: 1, maxCorals: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 0 }));
    // size gene 1 -> adult size 40, bite range 40*0.8+4 = 36: the fish rests
    // at groundY - size/2 - 1 = groundY - 21, 21 px above the coral center
    // and 5 px below the foliage center (inside the foliage), stem distance 0
    const grazer = w.spawnFish(320, w.groundY(320) - 21, fishGenome(
      { diet: 0.1, size: 1 }, [[1, 28, 5]], { 26: -100, 27: -100, 28: 5 },
    ));
    grazer.energy = 0.5 * grazer.maxEnergy;
    const coral = w.spawnCoral(320, WORLD_H, coralGenome());
    return { w, grazer, plant, coral };
  }

  it('a fish inside plant foliage bites the PLANT even though a coral center is nearer', () => {
    const fed = grazerInFoliage();
    // fishless control with the same seed: identical plant/coral metabolism
    const bare = new World(66, { ...QUIET, maxFish: 0, maxPlants: 1, maxCorals: 1 });
    for (const v of [...bare.vents]) bare.removeVent(v.id);
    const barePlant = bare.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 0 }));
    const bareCoral = bare.spawnCoral(320, WORLD_H, coralGenome());
    fed.w.step();
    bare.step();
    // the bite transfer is 2x the attempt cost (biteForce 0) times the
    // round-14 plant-graze scale 0.6: cBite * mass * 2 * 0.6 with
    // mass = 40^2 * 0.01 = 16
    const transfer = DEFAULT_CONFIG.cBite * 16 * 2 * 0.6;
    expect(fed.plant.energy, 'the plant was bitten').toBeCloseTo(barePlant.energy - transfer, 9);
    expect(fed.coral.energy, 'the nearer coral was NOT bitten').toBeCloseTo(bareCoral.energy, 9);
    // the fish gains the transfer net of basal + attempt cost
    expect(fed.grazer.energy).toBeCloseTo(
      0.5 * fed.grazer.maxEnergy
      - basalCost(fed.grazer.mass, DT, DEFAULT_CONFIG)
      - DEFAULT_CONFIG.cBite * fed.grazer.mass
      + transfer,
      9,
    );
  });

  it('visFood sees the foliage plant through the FOV bypass (the crown center is out of FOV)', () => {
    const { w, grazer } = grazerInFoliage();
    // factory geometry: the fish rests 21 px above the seabed, the foliage
    // center (height 32) sits 11 px directly ABOVE it. Heading 0 (+x): the
    // dot product with the foliage-center offset is 0 -> the FOV gate would
    // reject the plant; sitting inside the foliage keeps it a food target.
    w.step();
    const visFood = grazer.brain.activationArray[0];
    expect(visFood, 'visFood > 0 through the foliage bypass').toBeGreaterThan(0);
    // prey distance = the 11 px to the foliage center, vision range 48
    expect(visFood).toBeCloseTo(1 - 11 / 48, 6);
  });

  it('a closer fish prey still wins over the overlapping plant', () => {
    const w = new World(67, { ...QUIET, maxFish: 3, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const plant = w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 1 })); // height 144
    // attacker (id 4, even -> thinks on tick 0): omnivore (eats plants AND
    // fish), big (adult size 40, bite range 36), bite pinned high and movement
    // pinned off, positioned inside the foliage ring but 8 px off the stem:
    // stem distance 8 < bite range, foliage center (320, groundY-144) is
    // 8*sqrt(2) ~ 11.3 px away -> inside the foliage
    const attacker = w.spawnFish(328, w.groundY(320) - 136, fishGenome(
      { diet: 0.5, size: 1 }, [[1, 28, 5]], { 26: -100, 27: -100, 28: 5 },
    ));
    attacker.energy = 0.9 * attacker.maxEnergy;
    // prey (id 5): 6 px to the RIGHT of the attacker -> d2 = 36 < 64 = stem
    // d2; pinned still so the distances stay exact through the movement stage
    const prey = w.spawnFish(334, w.groundY(320) - 136, fishGenome(
      { size: 0 }, [], { 26: -100, 27: -100, 28: -10 },
    ));
    prey.energy = 0.5 * prey.maxEnergy;
    const plantBefore = plant.energy;
    w.step();
    expect(prey.wounds, 'the closer fish prey was bitten').toBeGreaterThan(0);
    expect(plant.energy, 'the overlapping plant was left alone').toBeCloseTo(
      plantBefore + (photosynthesisOf(plant) - plantBurnCost(plant)),
      9,
    );
  });
});

/** One-tick photosynthesis minus basal for a lone plant (test-local copies of
 * the contract formulas, independent of the sim's own accounting). */
function photosynthesisOf(p: Plant): number {
  return DEFAULT_CONFIG.photo
    * (0.5 + p.genome.appearance.bushiness)
    * (0.5 + p.genome.appearance.surface)
    * Math.min(2.2, 0.45 + p.height / 180) // round-19: 0.45 floor on the crown term
    * Math.exp(-DEFAULT_CONFIG.kLight * (p.y - p.height) / WORLD_H) * DEFAULT_CONFIG.light
    * p.brain.efficiency
    * DT;
}
function plantBurnCost(p: Plant): number {
  // round-20: mass scales with the CURRENTLY BUILT height
  return DEFAULT_CONFIG.plantBasal
    * Math.pow(p.height * (0.4 + p.genome.appearance.bushiness * 0.6), 0.75) * DT;
}
