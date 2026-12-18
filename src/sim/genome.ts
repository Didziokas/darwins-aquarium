import type { Rng } from '../core/rng';
import type { CreatureKind } from '../core/types';

export interface NodeGene { id: number; type: 'input' | 'hidden' | 'output'; bias: number }
export interface ConnGene { innovation: number; from: number; to: number; weight: number; enabled: boolean }
export interface TraitGenes {
  size: number;        // founders 0..1; fish can evolve above 1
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
  /** 0 favors carnivore prey, 0.5 nearest, 1 favors herbivores. */
  preyPreference?: number;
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
  /**
   * 0..1 (plants only) -> heritable anchor spacing 4..13 px (see
   * plantAnchorGap in entities/plant.ts): how far a strain keeps its kind
   * from the next plant anchor, so plant strains evolve sparser or denser
   * placement. Fish and corals ignore it.
   * Optional in the TYPE only so pre-round-19 hand-built genomes (tests,
   * legacy in-memory construction) still typecheck: randomGenome always sets
   * it and old v10 saves default to 0.5 (8.5 px) via APPEARANCE_DEFAULTS;
   * plantAnchorGap treats undefined as that default.
   */
  anchor?: number;
}
export interface Genome {
  type: CreatureKind;
  nodes: NodeGene[];
  connections: ConnGene[];
  traits: TraitGenes;
  appearance: AppearanceGenes;
  speciesId: number;   // 0 until the species registry assigns one
  /** Source archive line, inherited by cloning but never by crossover. */
  eliteOrigin?: number;
}
export interface InnovationTracker {
  next: number;
  byKey: Map<string, number>;
  /** Optional per-world mutation policy. Never serialized as genome data. */
  onFishMutation?: (g: Genome, rng: Rng, scale: number) => void;
}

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

// Node IDs are genetic history: do not shift 26..35 or renumber innovation keys.
export const OLD_FISH_INPUTS = 25;
export const OLD_FISH_OUTPUTS = 10;
export const FISH_OUTPUT_START = 26;
export const FISH_EXTRA_START = 43;
export const FISH_CONNECTION_LIMIT = 200;
export const FISH_HIDDEN_LIMIT = 16;
export const FISH_DELTA_LIMIT = 12;

export function inputId(kind: CreatureKind, index: number): number {
  return kind === 'fish' && index >= OLD_FISH_INPUTS ? FISH_EXTRA_START + index - OLD_FISH_INPUTS : index + 1;
}

export function inputIndex(kind: CreatureKind, id: number): number {
  if (kind !== 'fish' || id <= OLD_FISH_INPUTS) return id - 1;
  return id >= FISH_EXTRA_START ? OLD_FISH_INPUTS + id - FISH_EXTRA_START : -1;
}

export function outputStart(kind: CreatureKind): number {
  return kind === 'fish' ? FISH_OUTPUT_START : IO[kind].inputs + 1;
}

export const IO: Record<CreatureKind, { inputs: number; outputs: number; inputNames: string[]; outputNames: string[] }> = {
  fish: {
    inputs: 55,
    outputs: 17,
    inputNames: [
      'visFood', 'visPredator', 'visCover', 'visCoral', 'visMate',
      'bearFood', 'bearPredator', 'bearCover', 'bearCoral', 'bearMate',
      'energyFrac', 'ageFrac', 'ambientDensity', 'localToxicity', 'neighborDensity', 'hiding',
      'visSimilar', 'edgeProximity',
      'plantDx', 'plantDy', 'coralDx', 'coralDy', 'depth',
      'seedDx', 'seedDy',
      'visPlant', 'bearPlant', 'visPrey', 'bearPrey', 'visDragonfly', 'bearDragonfly',
      'visBody', 'bearBody', 'visSmallFood', 'bearSmallFood',
      'plantEdibleEnergy', 'plantToxicity', 'plantInReach', 'woundFraction', 'recentDamage',
      'energyTrend', 'preySizeRatio', 'preyWounds', 'threatApproaching', 'ownSpeed',
      'feedingCooldown', 'kinDensity', 'bearKin', 'groundDistance', 'visThreat', 'bearThreat',
      'kinHeading', 'kinProximity', 'threatDensity', 'coralToxicity',
    ],
    outputNames: ['thrust', 'turn', 'bite', 'reproduce', 'seekHide', 'seekDragonfly', 'seekPrey', 'seekPlant', 'seekSeed', 'seekBodies',
      'fleeThreat', 'seekKin', 'alignKin', 'avoidCrowd', 'seekMate', 'seekSmallFood', 'brake'],
  },
  plant: {
    // Round-19 symbiosis pass: three faunal sensors widen the plant IO from
    // 5 inputs to 8 (fishProximity / fishDensity / coralProximity). Node ids
    // are positional: inputs 1..8, outputs 9..12 — old v10 saves carry
    // 5-input genomes whose outputs sit at 6..9 and are renumbered in place by
    // the persistence loader (see migratePlantGenomeIo in ui/persistence.ts).
    inputs: 8,
    outputs: 4,
    inputNames: [
      'lightCrown', 'energyFrac', 'sizeFrac', 'crowding', 'ambientToxicity',
      'fishProximity', 'fishDensity', 'coralProximity',
    ],
    outputNames: ['grow', 'reproduce', 'toxin', 'dropSeed'],
  },
  coral: {
    inputs: 5,
    outputs: 3,
    inputNames: ['ambientDensity', 'energyFrac', 'sizeFrac', 'crowding', 'nearbyFish'],
    outputNames: ['grow', 'spawnLarvae', 'stingPulse'],
  },
};

/** Old genomes gain disconnected sensors and neutral actions exactly once.
 * Do not resurrect any old nodes lost through natural mutation. */
export function extendFishBrain(g: Genome): void {
  const ids = new Set(g.nodes.map(n => n.id));
  for (let id = FISH_OUTPUT_START + OLD_FISH_OUTPUTS; id < FISH_EXTRA_START + IO.fish.inputs - OLD_FISH_INPUTS; id++) {
    if (!ids.has(id)) g.nodes.push({ id, type: id < FISH_EXTRA_START ? 'output' : 'input', bias: 0 });
  }
  g.nodes.sort((a, b) => a.id - b.id);
}

/** Upgrade only pre-scavenging networks. The extra output is appended to the
 * existing layout, so all earlier input, output and hidden IDs remain valid.
 * Hungry founders begin looking for bodies at roughly 17% energy. */
export function addBodyOutput(g: Genome, hungerDrive = true): void {
  if (g.type !== 'fish' || g.nodes.some(n => n.id === 35)) return;
  const hunger = hungerDrive && g.nodes.some(n => n.type === 'input' && n.id === 11);
  g.nodes.push({ id: 35, type: 'output', bias: hunger ? 0.8 : 0 });
  g.nodes.sort((a, b) => a.id - b.id);
  if (hunger) {
    // Shared reserved innovation keeps this edge aligned across old lineages.
    g.connections.push({ innovation: 1_000_035, from: 11, to: 35, weight: -1.5, enabled: true });
  }
}

/**
 * Heritable brain-size efficiency (replaces the legacy efficiency gene):
 * smaller nets are more efficient, scaling logarithmically so doubling brain
 * size lowers eta by 0.35 instead of halving it. Clamped to [0.5, 1.5].
 */
export const BRAIN_REF_SIZE: Record<CreatureKind, number> = { fish: 100, plant: 24, coral: 13 };
// plant reference 16 -> 24 (round-19): the three added faunal sensors raise a
// fresh bootstrap plant from ~16 to ~24 nodes+edges, which alone would drop
// its fresh brain efficiency from ~1.0 to ~0.82 (a 18% photosynthesis cut on
// every newly spawned plant). Re-anchoring the reference at the new fresh size
// keeps fresh-genome eta ~1.0 and modestly lifts evolved small-brain plants
// instead (part of the round-19 plant-income raise); fish/coral unchanged.

export function brainEfficiency(kind: CreatureKind, nodeCount: number, enabledEdgeCount: number): number {
  const size = Math.max(1, nodeCount + enabledEdgeCount);
  const eta = 1.0 - 0.35 * Math.log2(size / BRAIN_REF_SIZE[kind]);
  return Math.min(1.5, Math.max(0.5, eta));
}

export const TRAIT_KEYS: readonly Exclude<keyof TraitGenes, 'efficiency'>[] = ['size', 'toxicity', 'resistance', 'vision', 'repro', 'reproEnergy', 'young', 'lifespan', 'diet', 'biteForce', 'defense', 'mutation', 'preyPreference'];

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
  preyPreference: 0.5,
};
export const APPEARANCE_KEYS: readonly (keyof AppearanceGenes)[] = [
  'hue', 'bodyDepth', 'taper', 'tailKind', 'tailLen', 'dorsal', 'finSize',
  'patternKind', 'patternHue', 'eyeSize', 'plantLeaf', 'bushiness', 'coralShape', 'surface',
  'anchor',
];

/**
 * Appearance defaults for saves written before an appearance gene existed
 * (applied by the persistence validateGenome path, like TRAIT_DEFAULTS):
 * the round-19 plant anchor gene defaults to the range midpoint (0.5 -> an
 * 8.5 px plant anchor gap) so migrated stands keep their historical density.
 */
export const APPEARANCE_DEFAULTS: Partial<Record<keyof AppearanceGenes, number>> = {
  anchor: 0.5,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function randomGenome(type: CreatureKind, rng: Rng, tracker: InnovationTracker): Genome {
  const io = IO[type];
  const first = outputStart(type);
  const nodes: NodeGene[] = [];
  for (let i = 0; i < io.inputs; i++) {
    nodes.push({ id: inputId(type, i), type: 'input', bias: rng.gauss(0, 0.3) });
  }
  for (let i = 0; i < io.outputs; i++) {
    nodes.push({ id: first + i, type: 'output', bias: rng.gauss(0, 0.3) });
  }
  if (type === 'fish') nodes.sort((a, b) => a.id - b.id);
  const connections: ConnGene[] = [];
  // Keep the initial wiring sparse (~90 edges), with room for bootstrap priors.
  const density = type === 'fish' ? 0.095 : 0.35;
  for (let i = 0; i < io.inputs; i++) {
    const from = inputId(type, i);
    for (let o = 0; o < io.outputs; o++) {
      if (rng.next() < density && (type !== 'fish' || connections.length < 160)) {
        connections.push({
          innovation: innovationFor(tracker, from, first + o),
          from,
          to: first + o,
          weight: clamp(rng.gauss(0, 1), -4, 4),
          enabled: true,
        });
      }
    }
  }
  const traits = {} as TraitGenes;
  // Mutation starts at 1x; only fish draw a prey preference.
  for (const key of TRAIT_KEYS) {
    traits[key] = key === 'mutation' || (key === 'preyPreference' && type !== 'fish') ? 0.5 : rng.next();
  }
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
    eliteOrigin: g.eliteOrigin,
  };
}

/**
 * Stage 2 moved genome mutation into brain/mutation.ts (real NEAT structural
 * mutation); re-exported here for Stage-1 import compatibility.
 */
export { mutateGenome } from './brain/mutation';
