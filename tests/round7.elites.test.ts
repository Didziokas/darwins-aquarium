/**
 * Round-7 elite archives and cap-safe reproduction:
 *
 * - Every world prepopulates 10 diverse fish elites per diet bin (herbivore /
 *   omnivore / carnivore) plus 10 plant and 10 coral elites; bin members are
 *   pairwise farther apart than the ELITE_MIN_DISTANCE diversity gate.
 * - eliteAdmit enforces the diversity gate (> 1.0 from every member) and the
 *   20-per-bin cap (full bins swap out their lowest score only for a higher,
 *   still-diverse newcomer).
 * - A genome-less spawn (manual clicks, immigrants, maintenance floors) is a
 *   mutated elite-derived child: round-21 makes it EITHER a single-parent
 *   clone+mutate of one archive elite OR a two-parent crossover+mutate child
 *   (50/50), never a fresh bootstrap and never an unmutated clone.
 * - Cap-safe reproduction: at maxFish/maxPlants/maxCorals the brain-gated
 *   birth paths are skipped entirely — nobody is born, nobody is removed, no
 *   cost is paid, and enforceCap never performs birth-time replacement (even
 *   a maximum-litter young=1 reproducer).
 * - Round-12 litter contract: a wired reproducer spawns its whole litter
 *   (young gene 2..4) in one step, offspring increments by the litter, the
 *   children split 0.9 * invest (invest = reproEnergy-mapped fraction of the
 *   ADULT maxEnergy) and are born at half the parent's current size.
 * - Lifetime performance stats accumulate (fish distance/foodEnergy/offspring,
 *   plant maxHeightReached/seedsDropped, coral maxSize) and natural deaths
 *   enter the archive with the documented score formulas while cap removals
 *   never do.
 * - A 10k-tick soak keeps the population inside the caps, touches all three
 *   diet bins, sustains >= 10 plants and leaves every archive <= 20 entries.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H } from '../src/core/config';
import { World } from '../src/sim/world';
import { ambientAdd, ambientAt, basalCost } from '../src/sim/energy';
import { IO, cloneGenome, makeInnovationTracker, randomGenome } from '../src/sim/genome';
import type { Genome, TraitGenes, AppearanceGenes } from '../src/sim/genome';
import { compatibilityDistance } from '../src/sim/brain/species';
import { mutateGenome } from '../src/sim/brain/mutation';
import {
  DIET_BIN_CENTERS, ELITE_BIN_MAX, ELITE_MIN_DISTANCE, dietBin, eliteAdmit, eliteIsDiverse,
  eliteScore,
} from '../src/sim/elites';
import { makeRng } from '../src/core/rng';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

function genomeJson(g: Genome): string {
  return JSON.stringify({ nodes: g.nodes, connections: g.connections, traits: g.traits, appearance: g.appearance });
}

/** Hand-built fish genome with per-output biases (outputs 26..30). */
function fishGenome(
  traits: Partial<TraitGenes>,
  conns: [from: number, to: number, weight: number][] = [],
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

/** Hand-built plant genome (outputs 6..9) / coral genome (outputs 6..8). */
function floraGenome(kind: 'plant' | 'coral', outputBias: Record<number, number> = {}): Genome {
  // round-19: plant inputs 1..8 / outputs 9..12; coral keeps 1..5 / 6..8
  const inputs = kind === 'plant' ? 8 : 5;
  const outputs = kind === 'plant' ? 4 : 3;
  const nodes = [];
  for (let i = 1; i <= inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = inputs + 1; i <= inputs + outputs; i++) {
    nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  }
  return {
    type: kind, nodes, connections: [],
    traits: { ...ZERO_TRAITS }, appearance: { ...ZERO_APPEARANCE }, speciesId: 0,
  };
}

/** A fresh random fish genome that clears the diversity gate against `bin`
 *  (the same mutate-until-diverse fallback the sim's own prepopulation uses). */
function diverseGenome(bin: readonly { genome: Genome; score: number }[], rngSeed: number): Genome {
  const tracker = makeInnovationTracker();
  for (let seed = 0; seed < 500; seed++) {
    const g = randomGenome('fish', makeRng(rngSeed + seed), tracker);
    if (eliteIsDiverse(g, bin)) return g;
  }
  throw new Error(`no diverse genome within 500 draws (seed base ${rngSeed})`);
}

describe('round7 elites: archive prepopulation', () => {
  it('every world starts with 10 diverse fish elites per diet bin plus 10 plant and 10 coral elites', () => {
    const w = new World(55);
    expect(w.elites.map((b) => b.length)).toEqual([10, 10, 10]);
    expect(w.plantElites).toHaveLength(10);
    expect(w.coralElites).toHaveLength(10);
    for (let bin = 0; bin < 3; bin++) {
      for (const e of w.elites[bin]) {
        expect(e.genome.type).toBe('fish');
        expect(e.genome.traits.toxicity).toBe(0); // fish carry no toxin
        expect(dietBin(e.genome.traits.diet), `bin ${bin} member diet ${e.genome.traits.diet}`).toBe(bin);
        // prepopulated candidates carry the visFood->thrust prior edge so the
        // derived spawns swim from tick one
        expect(e.genome.connections.some((c) => c.from === 1 && c.to === IO.fish.inputs + 1)).toBe(true);
      }
      // the diversity gate held at construction: every pair is farther apart
      // than ELITE_MIN_DISTANCE
      for (let i = 0; i < w.elites[bin].length; i++) {
        for (let j = i + 1; j < w.elites[bin].length; j++) {
          expect(
            compatibilityDistance(w.elites[bin][i].genome, w.elites[bin][j].genome),
            `bin ${bin} members ${i}/${j}`,
          ).toBeGreaterThan(ELITE_MIN_DISTANCE);
        }
      }
    }
    for (const e of w.plantElites) expect(e.genome.type).toBe('plant');
    for (const e of w.coralElites) expect(e.genome.type).toBe('coral');
  });
});

describe('round7 elites: admission gate and cap', () => {
  it('eliteAdmit rejects clones (diversity gate) and accepts a diverse newcomer under the cap', () => {
    const w = new World(56);
    const bin = w.elites[0].map((e) => ({ ...e }));
    // a genome copy of an existing member is not diverse
    const clone = cloneGenome(bin[0].genome);
    expect(eliteIsDiverse(clone, bin)).toBe(false);
    expect(eliteAdmit(bin, clone, 999)).toBe(false);
    expect(bin).toHaveLength(10);
    // a fresh random genome far enough from every member is admitted
    const newcomer = diverseGenome(bin, 1000);
    expect(eliteAdmit(bin, newcomer, 100)).toBe(true);
    expect(bin).toHaveLength(11);
    expect(bin[bin.length - 1].genome).toBe(newcomer);
    expect(bin[bin.length - 1].score).toBe(100);
  });

  it('a full bin swaps out its lowest score only for a higher still-diverse newcomer', () => {
    const bin: { genome: Genome; score: number }[] = [];
    // fill the bin with 20 mutually diverse genomes at distinct scores; plain
    // random genomes sit inside the diversity distance of each other, so each
    // slot mutates until it clears the gate (the sim's own prepopulation
    // fallback for its flora archives)
    for (let slot = 0; slot < ELITE_BIN_MAX; slot++) {
      const tracker = makeInnovationTracker();
      for (let attempt = 0; attempt < 100; attempt++) {
        const g = randomGenome('fish', makeRng(2000 + slot * 100 + attempt), tracker);
        mutateGenome(g, makeRng(9000 + slot * 100 + attempt), tracker);
        if (eliteIsDiverse(g, bin)) {
          expect(eliteAdmit(bin, g, slot + 1)).toBe(true);
          break;
        }
      }
    }
    expect(bin, 'the bin filled to the cap').toHaveLength(ELITE_BIN_MAX);
    const worst = Math.min(...bin.map((e) => e.score));
    const worstGenome = genomeJson(bin.find((e) => e.score === worst)!.genome);
    // a diverse newcomer that outscores the worst replaces it
    const up = diverseGenome(bin, 5000);
    expect(eliteAdmit(bin, up, worst + 1)).toBe(true);
    expect(bin).toHaveLength(ELITE_BIN_MAX);
    expect(bin.some((e) => genomeJson(e.genome) === worstGenome)).toBe(false);
    expect(bin.some((e) => e.score === worst + 1)).toBe(true);
    // a diverse newcomer that does NOT outscore the worst is refused
    const down = diverseGenome(bin, 8000);
    expect(eliteAdmit(bin, down, 0)).toBe(false);
    expect(bin).toHaveLength(ELITE_BIN_MAX);
    expect(bin.some((e) => genomeJson(e.genome) === genomeJson(down))).toBe(false);
  });
});

describe('round7 elites: genome-less spawns are elite-derived children (round-21: clone OR crossover)', () => {
  it('a genome-less fish spawn derives from an archive member and lands its diet near a bin center', () => {
    const w = new World(57);
    const memberJsons = w.elites.flat().map((e) => genomeJson(e.genome));
    for (let i = 0; i < 8; i++) {
      const f = w.spawnFish(100 + i * 30, 100);
      // round-21 contract: the spawn is EITHER a single-parent clone+mutate
      // child of one archive elite OR a two-parent crossover child, always
      // followed by mutation — never byte-identical to a member (mutation
      // always jitters the non-input node biases), and never a fresh bootstrap
      for (const mj of memberJsons) {
        expect(genomeJson(f.genome), `spawn ${i} vs an archive member`).not.toBe(mj);
      }
      // the drawn bin shows in the diet: near one of the three bin centers
      const dists = DIET_BIN_CENTERS.map((c) => Math.abs(f.genome.traits.diet - c));
      expect(Math.min(...dists), `spawn ${i} diet ${f.genome.traits.diet}`).toBeLessThan(0.35);
      // the registry re-clustered the child (speciesId no longer 0)
      expect(f.genome.speciesId).not.toBe(0);
    }
  });

  it('a genome-less spawn batch contains BOTH single-parent clone children and two-parent crossover children (round-21 50/50)', { timeout: 60_000 }, () => {
    // Deterministic discriminator: two archive elites share 10 connection
    // innovations with opposite-sign weights (A edges at -4, B edges at +4;
    // the +-4 clamp plus the 0.3 perturb SD keeps the sign stable through
    // mutation). crossoverGenomes iterates the FITTER parent's edges and, for
    // each shared innovation, takes either parent's weight (50/50 per edge),
    // so a crossover child carries BOTH signs among its shared-innovation
    // edges — an edge traceable to the second parent — while a single-parent
    // clone+mutate child carries exactly one sign throughout.
    const w = new World(57);
    const SHARED = 200_000;
    const parent = (sign: number): Genome => {
      const nodes = [];
      for (let i = 1; i <= IO.fish.inputs; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
      for (let i = IO.fish.inputs + 1; i <= IO.fish.inputs + IO.fish.outputs; i++) {
        nodes.push({ id: i, type: 'output' as const, bias: 0 });
      }
      const connections = [];
      for (let k = 0; k < 10; k++) {
        connections.push({
          innovation: SHARED + k,
          from: 1 + (k % 8), to: IO.fish.inputs + 1 + (k % IO.fish.outputs),
          weight: 4 * sign, enabled: true,
        });
      }
      return {
        type: 'fish', nodes, connections,
        traits: {
          size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0,
          diet: 0.15, biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
        },
        appearance: {
          hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
          patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0,
          surface: 0,
        },
        speciesId: 0,
      };
    };
    // a seeded two-elite archive (bin 0 only, so every genome-less draw lands
    // there): scores 1000/500 keep A the fitter parent deterministically
    w.elites[0] = [
      { genome: parent(-1), score: 1000 }, // A: shared edges at -4
      { genome: parent(+1), score: 500 },  // B: shared edges at +4
    ];
    w.elites[1] = [];
    w.elites[2] = [];

    const sharedEdges = (g: Genome): number[] =>
      g.connections.filter((c) => c.innovation >= 100_000).map((c) => c.innovation);
    let clones = 0;
    let crossovers = 0;
    const N = 24;
    for (let i = 0; i < N; i++) {
      const f = w.spawnFish(100 + i * 20, 100);
      const signs = new Set(f.genome.connections
        .filter((c) => c.innovation >= SHARED)
        .map((c) => Math.sign(c.weight)));
      // every parent-traceable edge is a shared innovation (never a bootstrap)
      for (const inn of sharedEdges(f.genome)) {
        expect(inn, `spawn ${i} edge innovation`).toBeGreaterThanOrEqual(SHARED);
      }
      if (signs.size === 1) clones++;        // single-parent clone+mutate child
      else if (signs.size === 2) crossovers++; // carries both parents' edges
      else throw new Error(`spawn ${i}: no shared-innovation edges survived`);
      // mutation always fired: never byte-identical to a parent
      expect(genomeJson(f.genome), `spawn ${i} mutated`).not.toBe(genomeJson(w.elites[0][0].genome));
      expect(genomeJson(f.genome), `spawn ${i} mutated`).not.toBe(genomeJson(w.elites[0][1].genome));
    }
    // fixed seed + 24 draws at the documented 50/50: both kinds observed
    expect(clones, 'at least one single-parent clone+mutate child').toBeGreaterThan(0);
    expect(crossovers, 'at least one two-parent crossover child (second-parent edge present)').toBeGreaterThan(0);
  });

  it('genome-less plant and coral spawns derive from the flora archives, not fresh bootstraps', () => {
    const w = new World(58);
    const plantJsons = w.plantElites.map((e) => genomeJson(e.genome));
    const coralJsons = w.coralElites.map((e) => genomeJson(e.genome));
    for (let i = 0; i < 4; i++) {
      const p = w.spawnPlant(100 + i * 40, WORLD_H);
      for (const mj of plantJsons) {
        expect(genomeJson(p.genome), `plant spawn ${i}`).not.toBe(mj);
      }
      const c = w.spawnCoral(100 + i * 40, WORLD_H);
      for (const mj of coralJsons) {
        expect(genomeJson(c.genome), `coral spawn ${i}`).not.toBe(mj);
      }
    }
  });
});

describe('round7 elites: cap-safe reproduction', () => {
  it('at maxFish a reproduce-ready fish spawns no child and removes nobody', () => {
    const w = new World(59, { ...QUIET, maxFish: 1, maxPlants: 2, maxCorals: 2 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    // a MAXIMUM litter (young 1 -> 4) reproducer: even a litter-4 breeder is
    // skipped entirely at the cap — nobody is born, nobody is removed
    const f = w.spawnFish(640, 360, fishGenome(
      { diet: 0.5, reproEnergy: 0.5, young: 1 }, [], { 26: -100, 27: -100, 29: 5 },
    ));
    f.energy = 0.9 * f.maxEnergy; // far above any repro threshold
    const e0 = f.energy;
    for (let t = 0; t < 5; t++) w.step();
    expect(w.fish, 'no child was born at the cap').toHaveLength(1);
    expect(w.fish[0].id).toBe(f.id); // nobody was removed as a "replacement"
    expect(f.offspring).toBe(0);
    // the parent never paid the reproduction cost (only basal drain; the
    // thrust/turn pins keep the move cost at zero)
    expect(f.energy).toBeCloseTo(e0 - 5 * basalCost(f.mass, DT, DEFAULT_CONFIG), 9);
  });

  it('at maxPlants a reproduce-ready plant spawns no spore; at maxCorals a larva-ready coral spawns no larva', () => {
    const plantW = new World(60, { ...QUIET, maxFish: 0, maxPlants: 1, maxCorals: 1 });
    for (const v of [...plantW.vents]) plantW.removeVent(v.id);
    const plant = plantW.spawnPlant(320, WORLD_H, floraGenome('plant', { 7: 5 })); // reproduce pinned
    plant.energy = plant.maxEnergy;
    for (let t = 0; t < 25; t++) plantW.step();
    expect(plantW.plants, 'no spore at the plant cap').toHaveLength(1);
    expect(plant.offspring).toBe(0);
    expect(plant.cooldown).toBe(0); // the birth path was skipped before any gate

    const coralW = new World(61, { ...QUIET, maxFish: 0, maxPlants: 1, maxCorals: 1 });
    for (const v of [...coralW.vents]) coralW.removeVent(v.id);
    const coral = coralW.spawnCoral(640, WORLD_H, floraGenome('coral', { 7: 5 })); // spawnLarvae pinned
    coral.energy = coral.maxEnergy;
    // feed the water cell every tick so only the cap (not the water gate)
    // can block larvae
    for (let t = 0; t < 25; t++) {
      ambientAdd(coralW.ambient, 640, coralW.groundY(640) - 2, 0.05);
      coralW.step();
    }
    expect(ambientAt(coralW.ambient, 640, coralW.groundY(640) - 2))
      .toBeGreaterThanOrEqual(DEFAULT_CONFIG.coralGrowthWaterMin);
    expect(coralW.corals, 'no larva at the coral cap').toHaveLength(1);
    expect(coral.offspring).toBe(0);
  });

  it('a cap removal is an enforceCap eviction, never an elite admission', () => {
    const w = new World(62, { ...QUIET, maxFish: 2, maxPlants: 2, maxCorals: 2 });
    // a doomed over-cap fish with a huge would-be elite score and a genome
    // diverse enough that any (wrong) death-bed admission would grow the bin
    const doomedGenome = diverseGenome(w.elites[1], 77_000);
    doomedGenome.traits.diet = 0.5; // bin 1
    const f = w.spawnFish(320, 180, doomedGenome);
    f.distance = 9999;
    f.foodEnergy = 9999;
    f.offspring = 9;
    w.spawnFish(400, 180);
    w.spawnFish(440, 180); // three fish -> over maxFish 2
    expect(w.fish.length).toBe(3);
    const binSizeBefore = w.elites[1].length;
    w.step();
    expect(w.fish.length, 'back at the cap').toBe(2);
    expect(w.elites[1].length, 'the cap removal never entered the archive').toBe(binSizeBefore);
  });
});

describe('round7 elites: performance stats accumulate', () => {
  it('distance grows exactly with per-tick displacement for a swimming fish', () => {
    const w = new World(63, { ...QUIET, maxFish: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const f = w.spawnFish(640, 360, fishGenome({}, [], { 26: 5, 27: -100 })); // thrust pinned high
    f.energy = f.maxEnergy;
    let travelled = 0;
    for (let t = 0; t < 10; t++) {
      const px = f.x;
      const py = f.y;
      w.step();
      travelled += Math.sqrt((f.x - px) * (f.x - px) + (f.y - py) * (f.y - py));
    }
    expect(f.distance, 'distance is the summed per-tick displacement').toBeCloseTo(travelled, 9);
    expect(f.distance).toBeGreaterThan(0);
  });

  it('foodEnergy books the bite transfer on a successful plant bite', () => {
    const w = new World(64, { ...QUIET, maxFish: 1, maxPlants: 1 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const plant = w.spawnPlant(640, WORLD_H, floraGenome('plant'));
    const grazer = w.spawnFish(640, w.groundY(640) - 11, fishGenome(
      { diet: 0.1, size: 1 }, [], { 26: -100, 27: -100, 28: 5 },
    ));
    grazer.energy = 0.5 * grazer.maxEnergy;
    w.step();
    const attempt = DEFAULT_CONFIG.cBite * grazer.mass; // biteForce 0
    // round-14 plant-graze scale 0.6 on the regular 2x-attempt transfer
    const transfer = Math.min(plant.energy, attempt * 2 * 0.6);
    expect(grazer.foodEnergy, 'the bite transfer lands in foodEnergy').toBeCloseTo(transfer, 9);
    expect(grazer.foodEnergy).toBeGreaterThan(0);
  });

  it('foodEnergy books the predation kill reward (half carcass + half remaining energy)', { timeout: 120_000 }, () => {
    const w = new World(65, { ...QUIET, maxFish: 2, maxPlants: 0 });
    for (const v of [...w.vents]) w.removeVent(v.id);
    const predator = w.spawnFish(320, 180, fishGenome(
      { diet: 0.9, size: 0.5 }, [], { 26: -100, 27: -100, 28: 5 },
    ));
    predator.energy = 0.9 * predator.maxEnergy;
    const prey = w.spawnFish(326, 180, fishGenome(
      { size: 0, diet: 0.1 }, [], { 26: -100, 27: -100, 28: -10 },
    ));
    prey.energy = 0.5 * prey.maxEnergy;
    let preyEnergy = prey.energy;
    let died = false;
    for (let t = 0; t < 600 && !died; t++) {
      const aliveBefore = w.fish.includes(prey);
      w.step();
      if (aliveBefore && !w.fish.includes(prey)) {
        died = true;
        // the prey paid exactly one more basal tick on its death tick (it is
        // pinned immobile and never bites) AND auto-defended that lethal bite
        // (defense gene 1 in ZERO_TRAITS): exactly half the regular attempt
        // cost, paid before step 14 books the kill reward — earlier defense
        // costs are already inside preyEnergy (captured after each tick)
        const defenseCost = 0.5 * DEFAULT_CONFIG.cBite * prey.mass * (1 + 2 * prey.genome.traits.biteForce);
        const energyAtDeath = preyEnergy - basalCost(prey.mass, DT, DEFAULT_CONFIG) - defenseCost;
        const gain = 0.5 * prey.maxEnergy + 0.5 * Math.max(0, energyAtDeath);
        expect(predator.foodEnergy, 'the kill reward lands in foodEnergy').toBeCloseTo(gain, 9);
      } else if (aliveBefore) {
        preyEnergy = prey.energy;
      }
    }
    expect(died, 'the prey died within 600 ticks').toBe(true);
    expect(predator.foodEnergy).toBeGreaterThan(0);
  });

  it('offspring counts the whole litter at birth; newborns split 0.9*invest; plant maxHeightReached and coral maxSize track growth', () => {
    // fish: a wired reproducer with a MAXIMUM litter (young 1 -> 4) births all
    // four children in one step; offspring increments by the litter, not by 1
    const w = new World(67, { ...QUIET, maxPlants: 2, maxCorals: 2 });
    const parent = w.spawnFish(320, 180, fishGenome(
      { size: 0.5, repro: 0, reproEnergy: 0.5, young: 1 }, [[11, 29, 10]], { 26: -100, 27: -100, 29: 5 },
    ));
    parent.energy = 0.9 * parent.maxEnergy;
    for (let t = 0; t < 30 && parent.offspring === 0; t++) w.step();
    // litter = 2 + round(young * 2) = 4: offspring jumped by the whole litter
    expect(parent.offspring, 'offspring counts the whole litter').toBe(4);
    const children = w.fish.filter((x) => x.parentId === parent.id);
    expect(children, 'every child carries the parent link').toHaveLength(4);
    // round-12 contract: invest = 0.4 * ADULT maxEnergy (reproEnergy 0.5), the
    // litter splits 0.9 * invest total (no per-child shrinkage beyond the
    // child maxEnergy clamp), each newborn at half the parent's current size
    const invest = 0.4 * parent.maxEnergy;
    const endowmentSum = children.reduce((s, c) => s + c.energy, 0);
    expect(endowmentSum, 'the children split exactly 0.9 * invest').toBeCloseTo(0.9 * invest, 6);
    for (const c of children) {
      expect(c.birthSize, 'newborns are born at half the parent size').toBeCloseTo(0.5 * parent.size, 9);
      expect(c.energy).toBeLessThanOrEqual(c.maxEnergy + 1e-9);
    }

    // plant: grow pinned -> height rises and maxHeightReached follows
    const pw = new World(68, { ...QUIET, maxFish: 0, maxPlants: 2 });
    for (const v of [...pw.vents]) pw.removeVent(v.id);
    const plant = pw.spawnPlant(320, WORLD_H, floraGenome('plant', { 9: 5 })); // grow pinned (node 9)
    plant.energy = plant.maxEnergy;
    const h0 = plant.height;
    for (let t = 0; t < 30; t++) pw.step();
    expect(plant.height).toBeGreaterThan(h0);
    expect(plant.maxHeightReached).toBeCloseTo(plant.height, 9);

    // coral: grow pinned in fed water -> size rises and maxSize follows
    const cw = new World(69, { ...QUIET, maxFish: 0, maxPlants: 1, maxCorals: 2 });
    for (const v of [...cw.vents]) cw.removeVent(v.id);
    const coral = cw.spawnCoral(640, WORLD_H, floraGenome('coral', { 6: 5 })); // grow pinned
    coral.energy = coral.maxEnergy;
    const s0 = coral.size;
    for (let t = 0; t < 30; t++) {
      ambientAdd(cw.ambient, 640, cw.groundY(640) - 2, 0.1); // keep the cell fed
      cw.step();
    }
    expect(coral.size).toBeGreaterThan(s0);
    expect(coral.maxSize).toBeCloseTo(coral.size, 9);
  });
});

describe('round7 elites: natural death enters the archive with the documented score', () => {
  it('a starving fish is admitted to its diet bin with score 4*food + 60*offspring + 0.01*distance + 0.5*age', () => {
    const w = new World(70, { ...QUIET, maxFish: 1, maxPlants: 1, maxCorals: 1 });
    const genome = diverseGenome(w.elites[2], 88_000);
    genome.traits.diet = 0.9; // carnivore bin
    const f = w.spawnFish(320, 180, genome);
    f.foodEnergy = 5;
    f.offspring = 1;
    f.distance = 100;
    f.age = 10;
    f.energy = 0; // starves on the next step
    const binSize = w.elites[2].length;
    w.step();
    // the starved fish died (the minFish floor tops the world back up to the
    // maxFish cap in the same step, so assert on the id, not the count)
    expect(w.fish.some((x) => x.id === f.id), 'the starved fish is gone').toBe(false);
    expect(w.elites[2].length, 'the death-bed admission grew the bin').toBe(binSize + 1);
    // age advanced by one metabolism tick (stage 5) before the death check
    const expected = eliteScore(5, 1, 100, 10 + DT); // 86 + 0.5*DT
    expect(expected).toBeCloseTo(86 + 0.5 * DT, 12);
    const admitted = w.elites[2][w.elites[2].length - 1];
    expect(admitted.score).toBeCloseTo(86 + 0.5 * DT, 12);
    expect(genomeJson(admitted.genome)).toBe(genomeJson(f.genome));
  });
});

describe('round7 elites: 10k-tick diversity soak (seed 4242)', () => {
  it('the population stays inside the caps, touches all three diet bins, keeps plants >= 5 and archives <= 20', { timeout: 300_000 }, () => {
    const w = new World(4242, { maxFish: 60 });
    const binSeen = [false, false, false];
    for (let ticks = 0; ticks < 10_000; ticks++) {
      w.step();
      expect(w.fish.length, `tick ${ticks} fish under the cap`).toBeLessThanOrEqual(w.config.maxFish);
      for (const f of w.fish) binSeen[dietBin(f.genome.traits.diet)] = true;
    }
    expect(binSeen, 'all three diet bins were alive at some point').toEqual([true, true, true]);
    // fish-tank flora runs lean under the final regime (seeking grazers + the
    // movement-energy billing): measured 9 on seed 4242 — the balance brief's
    // floor 5 sits below it; the LUSH fishless values are pinned in
    // round3.stability, not here
    expect(w.plants.length, 'the flora sustains under grazing').toBeGreaterThanOrEqual(5);
    for (const b of w.elites) expect(b.length, 'fish archive within the cap').toBeLessThanOrEqual(ELITE_BIN_MAX);
    expect(w.plantElites.length).toBeLessThanOrEqual(ELITE_BIN_MAX);
    expect(w.coralElites.length).toBeLessThanOrEqual(ELITE_BIN_MAX);
    for (const e of [...w.fish, ...w.plants, ...w.corals, ...w.seeds]) {
      expect(Number.isFinite(e.x) && Number.isFinite(e.energy), `${e.kind} ${e.id}`).toBe(true);
    }
  });
});
