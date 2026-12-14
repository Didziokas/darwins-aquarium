import raw from './seed-elites.json';
import { hash32, makeRng } from '../core/rng';
import { addBodyOutput, cloneGenome, IO, type Genome, type TraitGenes } from './genome';

/** One baked elite: the evolved genome and the score it earned in the offline
 *  observation world (0 for a designed founder that never lived). */
export interface SeedEliteEntry {
  score: number;
  genome: Genome;
}

/** Give each founder a heritable look without drawing from the world's RNG.
 * Keep bushiness, surface and anchor intact: these also control plant biology. */
export function seededFounder(source: Genome, seed: number, bin: number, slot: number): Genome {
  const genome = cloneGenome(source);
  const rng = makeRng(hash32(seed, 0x5ca1e, bin, slot));
  const a = genome.appearance;
  a.hue = rng.next();
  a.patternKind = rng.next();
  a.patternHue = rng.next();
  if (genome.type === 'fish') {
    a.bodyDepth = rng.next();
    a.taper = rng.next();
    a.tailKind = rng.next();
    a.tailLen = rng.next();
    a.dorsal = rng.next();
    a.finSize = rng.next();
    a.eyeSize = rng.next();
  } else if (genome.type === 'plant') {
    a.plantLeaf = rng.next();
  } else {
    a.coralShape = rng.next();
  }
  return genome;
}

/**
 * Startup hall of fame, with new experimental fish alongside the round 21 data.
 * The JSON is produced by the
 * throwaway generator under `tmp/round21/` and bundled by Vite; the runtime
 * never evolves these — it only admits them into the elite archives, so the
 * first generation already knows how to graze, hide, hunt, seed and build reef.
 *
 * `fish` is indexed by diet bin (0 herbivore <=0.33, 1 omnivore <=0.67,
 * 2 carnivore). Every baked genome has speciesId 0 and connection innovation
 * numbers >= 100000, which the runtime mutation tracker (starting at 0) can
 * never mint, so crossover cannot false-match a baked edge.
 */
export interface SeedEliteData {
  version: number;
  fish: [SeedEliteEntry[], SeedEliteEntry[], SeedEliteEntry[]];
  plants: SeedEliteEntry[];
  corals: SeedEliteEntry[];
}

const data = raw as unknown as SeedEliteData;

type Sensor = 'visFood' | 'visPredator' | 'visCover' | 'bearFood' | 'bearCover' | 'bearPredator' | 'energyFrac' | 'depth' | 'localToxicity';
type Action = 'thrust' | 'turn' | 'bite' | 'reproduce' | 'seekHide' | 'seekPlant' | 'seekSeed' | 'seekDragonfly' | 'seekPrey' | 'seekBodies';
type Drive = [bias: number, inputs: Partial<Record<Sensor, number>>];

/** Use the existing IO and mutation pipeline. These unranked founders get no
 * special treatment after seeding. Shared edges have matching innovations. */
function specialist(base: Genome, traits: Partial<TraitGenes>, drives: Partial<Record<Action, Drive>>): SeedEliteEntry {
  const genome = cloneGenome(base);
  Object.assign(genome.traits, traits);
  const { inputNames, outputNames } = IO.fish;
  genome.nodes = inputNames.map((_, i) => ({ id: i + 1, type: 'input', bias: 0 }));
  genome.connections = [];
  const network: Partial<Record<Action, Drive>> = {
    thrust: [0.65, { visFood: 0.8 }], turn: [0.15, { bearFood: 1.8 }],
    bite: [-0.5, { visFood: 2 }], reproduce: [-1.6, { energyFrac: 3 }], ...drives,
  };
  for (const [i, name] of outputNames.entries()) {
    const to = inputNames.length + i + 1;
    const [bias, inputs] = network[name as Action] ?? [-1, {}];
    genome.nodes.push({ id: to, type: 'output', bias });
    for (const [sensor, weight] of Object.entries(inputs)) {
      const from = inputNames.indexOf(sensor) + 1;
      genome.connections.push({ innovation: 2_000_000 + from * 100 + to, from, to, weight, enabled: true });
    }
  }
  return { score: 0, genome };
}

function fishEntries(bin: number): SeedEliteEntry[] {
  const baked = entries(data.fish[bin]);
  const design = (slot: number, traits: Partial<TraitGenes>, drives: Partial<Record<Action, Drive>>) =>
    specialist(baked[slot].genome, traits, drives);
  if (bin === 0) {
    // Alternate seed collection and grazing with depth, or hide from threats while collecting seeds.
    baked.push(design(0, { size: 0.16, resistance: 0.64 }, {
      seekSeed: [1.3, { depth: -1.6 }], seekPlant: [-0.4, { depth: 1.8 }],
      bite: [1.2, { localToxicity: -1.3 }], turn: [0.1, { bearPredator: -2.4 }],
    }), design(1, { size: 0.08, vision: 0.86 }, {
      seekHide: [-0.2, { visPredator: 2.8 }], seekSeed: [1.2, { visPredator: -2.5 }],
      thrust: [0.4, { visFood: 0.5, visPredator: 1.6 }],
    }));
  } else if (bin === 1) {
    // Deep-water recycler and surface insect/seed specialist.
    baked.push(design(0, { size: 0.25, resistance: 0.81 }, {
      seekBodies: [1.4, { energyFrac: -1.9 }], seekPlant: [0.1, { depth: 1.6, energyFrac: -0.5 }],
      bite: [1.4, { localToxicity: -1.7 }],
    }), design(1, { size: 0.13, vision: 0.94 }, {
      seekDragonfly: [1.6, { depth: -2.5 }], seekSeed: [-0.5, { depth: 2.1 }],
      turn: [-0.15, { bearPredator: -1.6, bearFood: 1.4 }],
    }));
  } else {
    // A cover ambusher and a scavenger that switches to hunting after feeding.
    baked.push(design(0, { biteForce: 0.97, vision: 0.95 }, {
      seekHide: [1.4, { visFood: -3 }], seekPrey: [-0.6, { visFood: 3.2 }],
      turn: [0.1, { bearCover: 2 }],
      thrust: [0.6, { visFood: 2.6, visCover: -1.2 }],
    }), design(1, { size: 0.36, biteForce: 0.85 }, {
      seekBodies: [1.6, { energyFrac: -2.4 }],
      seekPrey: [-0.9, { energyFrac: 2.5, depth: 0.6 }],
      seekDragonfly: [1.6, { depth: -2.2, energyFrac: 0.25 }],
      turn: [0.1, { bearFood: 2.5, bearPredator: -0.5 }],
    }));
  }
  return baked;
}

function entries(value: unknown): SeedEliteEntry[] {
  if (!Array.isArray(value)) return [];
  const out: SeedEliteEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const e = item as { score?: unknown; genome?: unknown };
    if (!e.genome || typeof e.genome !== 'object') continue;
    const genome = cloneGenome(e.genome as Genome);
    // Keep a mix of specialists and hungry scavengers in each starting diet.
    // All get the new output, but only half start with the hunger reflex.
    addBodyOutput(genome, out.length >= value.length / 2);
    out.push({
      score: typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : 0,
      genome,
    });
  }
  return out;
}

export const SEED_ELITES: SeedEliteData = {
  version: typeof data.version === 'number' ? data.version : 1,
  fish: [fishEntries(0), fishEntries(1), fishEntries(2)],
  plants: entries(data.plants),
  corals: entries(data.corals),
};
