import type { Rng } from '../core/rng';
import type { CreatureKind } from '../core/types';

export interface NodeGene { id: number; type: 'input' | 'hidden' | 'output'; bias: number }
export interface ConnGene { innovation: number; from: number; to: number; weight: number; enabled: boolean }
export interface TraitGenes {
  size: number;        // 0..1 gene -> px length 6..40
  /** Legacy heritable gene: no longer mutated/read; kept optional so old saves parse. */
  efficiency?: number;
  toxicity: number;    // 0..1
  resistance: number;  // 0..1
  vision: number;      // 0..1 -> vision range 24..140 px
  repro: number;       // 0..1 -> reproduction energy threshold 0.4..0.9 of max
  /** 0..1 -> reproduction invest fraction 20%..60% of adult maxEnergy per litter. */
  reproEnergy: number;
  /** 0..1 -> litter size 2..4 (round(young * 2) + 2); one child is a clone. */
  young: number;
  lifespan: number;    // 0..1 -> 60..240 s
  diet: number;        // 0..1 herbivore..carnivore; plants eaten below 0.67, fish prey above 0.33
  biteForce: number;   // 0..1 -> bite damage (2 + 8*bf) and bite cost cBite*mass*(1 + 2*bf)
  /** 0..1 fish-only -> probability of automatically counter-biting a fish that bites this fish. */
  defense: number;
  /** 0..1 mutation level: 0 = all children clones, 0.5 = current rates, 1 = 2x rates. */
  mutation: number;
}
export interface AppearanceGenes {
  hue: number;            // 0..1 selects palette family
  bodyDepth: number;      // 0..1
  taper: number;          // 0..1
  tailKind: number;       // 0..1 -> forked/fan/rounded
  tailLen: number;        // 0..1
  dorsal: number;         // 0..1 fin height
  finSize: number;        // 0..1
  patternKind: number;    // 0..1 -> none/stripes/spots
  patternHue: number;     // 0..1 accent selection
  eyeSize: number;        // 0..1
  plantLeaf: number;      // 0..1 (plants)
  bushiness: number;      // 0..1
  coralShape: number;     // 0..1 branch/fan/knob
  surface: number;        // 0..1 -> photosynthesis surface factor
}
export interface Genome {
  type: CreatureKind;
  nodes: NodeGene[];
  connections: ConnGene[];
  traits: TraitGenes;
  appearance: AppearanceGenes;
  speciesId: number;   // 0 until the species registry assigns one
}
export interface InnovationTracker { next: number; byKey: Map<string, number> }

export function makeInnovationTracker(): InnovationTracker {
  return { next: 0, byKey: new Map() };
}

export function innovationFor(t: InnovationTracker, from: number, to: number): number {
  const key = from + '->' + to;
  const existing = t.byKey.get(key);
  if (existing !== undefined) return existing;
  const n = t.next++;
  t.byKey.set(key, n);
  return n;
}

/** Delta-input node ids start here: id 10000+i mirrors base sensor i (0-based). */
export const DELTA_INPUT_ID_START = 10000;

/** Node id of the delta input for base sensor `baseIndex` (0-based). */
export function deltaInputNodeId(baseIndex: number): number {
  return DELTA_INPUT_ID_START + baseIndex;
}

/** True when `id` is a delta-input node id (10000 or above). */
export function isDeltaInputId(id: number): boolean {
  return id >= DELTA_INPUT_ID_START;
}

/** 0-based sensor index of a delta-input id, or -1 when `id` is not one. */
export function deltaInputIndex(id: number): number {
  const i = id - DELTA_INPUT_ID_START;
  return i >= 0 ? i : -1;
}

export const IO: Record<CreatureKind, { inputs: number; outputs: number; inputNames: string[]; outputNames: string[] }> = {
  fish: {
    inputs: 25,
    outputs: 9,
    inputNames: [
      'visFood', 'visPredator', 'visCover', 'visCoral', 'visMate',
      'bearFood', 'bearPredator', 'bearCover', 'bearCoral', 'bearMate',
      'energyFrac', 'ageFrac', 'ambientDensity', 'localToxicity', 'neighborDensity', 'hiding',
      'visSimilar', 'edgeProximity',
      'plantDx', 'plantDy', 'coralDx', 'coralDy', 'depth',
      'seedDx', 'seedDy',
    ],
    outputNames: ['thrust', 'turn', 'bite', 'reproduce', 'seekHide', 'seekDragonfly', 'seekPrey', 'seekPlant', 'seekSeed'],
  },
  plant: {
    inputs: 5,
    outputs: 4,
    inputNames: ['lightCrown', 'energyFrac', 'sizeFrac', 'crowding', 'ambientToxicity'],
    outputNames: ['grow', 'reproduce', 'toxin', 'dropSeed'],
  },
  coral: {
    inputs: 5,
    outputs: 3,
    inputNames: ['ambientDensity', 'energyFrac', 'sizeFrac', 'crowding', 'nearbyFish'],
    outputNames: ['grow', 'spawnLarvae', 'stingPulse'],
  },
};

/**
 * Heritable brain-size efficiency (replaces the legacy efficiency gene):
 * smaller nets are more efficient, scaling logarithmically so doubling brain
 * size lowers eta by 0.35 instead of halving it. Clamped to [0.5, 1.5].
 */
export const BRAIN_REF_SIZE: Record<CreatureKind, number> = { fish: 100, plant: 16, coral: 13 };

export function brainEfficiency(kind: CreatureKind, nodeCount: number, enabledEdgeCount: number): number {
  const size = Math.max(1, nodeCount + enabledEdgeCount);
  const eta = 1.0 - 0.35 * Math.log2(size / BRAIN_REF_SIZE[kind]);
  return Math.min(1.5, Math.max(0.5, eta));
}

export const TRAIT_KEYS: readonly Exclude<keyof TraitGenes, 'efficiency'>[] = ['size', 'toxicity', 'resistance', 'vision', 'repro', 'reproEnergy', 'young', 'lifespan', 'diet', 'biteForce', 'defense', 'mutation'];

/**
 * Trait defaults for saves written before a trait existed (validated saves
 * predate the diet, reproEnergy, young, defense and mutation genes): diet
 * defaults to dietary neutrality, reproEnergy to the invest midpoint, young to
 * a two-child litter (the minimum), defense to always-defend (the pre-defense
 * behavior), mutation to the current 1x rate (0.5).
 * Applied by the persistence validateGenome path.
 */
export const TRAIT_DEFAULTS: Partial<Record<Exclude<keyof TraitGenes, 'efficiency'>, number>> = {
  diet: 0.5,
  reproEnergy: 0.5,
  young: 0,
  defense: 1,
  mutation: 0.5,
};
export const APPEARANCE_KEYS: readonly (keyof AppearanceGenes)[] = [
  'hue', 'bodyDepth', 'taper', 'tailKind', 'tailLen', 'dorsal', 'finSize',
  'patternKind', 'patternHue', 'eyeSize', 'plantLeaf', 'bushiness', 'coralShape', 'surface',
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function randomGenome(type: CreatureKind, rng: Rng, tracker: InnovationTracker): Genome {
  const io = IO[type];
  const nodes: NodeGene[] = [];
  for (let i = 0; i < io.inputs; i++) {
    nodes.push({ id: i + 1, type: 'input', bias: rng.gauss(0, 0.3) });
  }
  for (let i = 0; i < io.outputs; i++) {
    nodes.push({ id: io.inputs + 1 + i, type: 'output', bias: rng.gauss(0, 0.3) });
  }
  const connections: ConnGene[] = [];
  for (let from = 1; from <= io.inputs; from++) {
    for (let o = 0; o < io.outputs; o++) {
      if (rng.next() < 0.35) {
        connections.push({
          innovation: innovationFor(tracker, from, io.inputs + 1 + o),
          from,
          to: io.inputs + 1 + o,
          weight: clamp(rng.gauss(0, 1), -4, 4),
          enabled: true,
        });
      }
    }
  }
  const traits = {} as TraitGenes;
  // mutation is the last TRAIT_KEY and starts at the historical 1x rate
  // without consuming an RNG draw, so the rest of the genome stream is
  // unchanged from the pre-mutation-gene worlds.
  for (const key of TRAIT_KEYS) traits[key] = key === 'mutation' ? 0.5 : rng.next();
  const appearance = {} as AppearanceGenes;
  for (const key of APPEARANCE_KEYS) appearance[key] = rng.next();
  return { type, nodes, connections, traits, appearance, speciesId: 0 };
}

export function cloneGenome(g: Genome): Genome {
  return {
    type: g.type,
    nodes: g.nodes.map((n) => ({ ...n })),
    connections: g.connections.map((c) => ({ ...c })),
    traits: { ...g.traits },
    appearance: { ...g.appearance },
    speciesId: g.speciesId,
  };
}

/**
 * Stage 2 moved genome mutation into brain/mutation.ts (real NEAT structural
 * mutation); re-exported here for Stage-1 import compatibility.
 */
export { mutateGenome } from './brain/mutation';
