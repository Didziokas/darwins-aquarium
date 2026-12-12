import type { Rng } from '../core/rng';
import type { CreatureKind } from '../core/types';

export interface NodeGene { id: number; type: 'input' | 'hidden' | 'output'; bias: number }
export interface ConnGene { innovation: number; from: number; to: number; weight: number; enabled: boolean }
export interface TraitGenes {
  size: number;        // 0..1 gene -> px length 6..40
  efficiency: number;  // 0..1 -> swim efficiency 0.5..1.5
  toxicity: number;    // 0..1
  resistance: number;  // 0..1
  vision: number;      // 0..1 -> vision range 24..140 px
  repro: number;       // 0..1 -> reproduction energy threshold 0.4..0.9 of max
  lifespan: number;    // 0..1 -> 60..240 s
  diet: number;        // 0..1 herbivore..carnivore; plants eaten below 0.67, fish prey above 0.33
  biteForce: number;   // 0..1 -> bite damage (2 + 8*bf) and bite cost cBite*mass*(1 + 2*bf)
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

export const TRAIT_KEYS: readonly (keyof TraitGenes)[] = ['size', 'efficiency', 'toxicity', 'resistance', 'vision', 'repro', 'lifespan', 'diet', 'biteForce'];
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
  for (const key of TRAIT_KEYS) traits[key] = rng.next();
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
