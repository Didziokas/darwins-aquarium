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
  /** Counter-bite chance against attackers from 100% to 125% of current length. */
  defense: number;
  /** 0..1 mutation level: 0 = all children clones, 0.5 = current rates, 1 = 2x rates. */
  mutation: number;
  /** 0 favors carnivore prey, 0.5 nearest, 1 favors herbivores. */
  preyPreference?: number;
  /** Fish-only: concealment in shelter and ability to spot sheltered fish. */
  camouflage?: number;
  perception?: number;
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
export const LEGACY_OUTPUT_START = 26;
export const FISH_OUTPUT_START = 200;
export const FISH_EXTRA_START = 43;
export const GATE_START = 30;
export const GOALS = ['shelter', 'dragonfly', 'prey', 'plant', 'seed', 'body', 'threat', 'kin', 'alignment', 'crowd', 'mate', 'smallFood'] as const;
export const POSITION_START = 55;
export const HEADING_START = POSITION_START + GOALS.length * 3;
export const MOTOR = { x: 0, y: 1, thrust: 2, brake: 3, bite: 4, reproduce: 5 } as const;
// Node 29 and all its innovation keys survive the move to six outputs.
export const REPRODUCE_ID = 29;
export const LEGACY_FISH_IO = { inputs: 55, outputs: 17 };

export function gateIndex(id: number): number {
  return id >= GATE_START && id < GATE_START + GOALS.length ? id - GATE_START : -1;
}

/** Old, explicitly constructed networks can still be evaluated by the low-level
 * API. Founders, immigrants and imported historical tanks all use motors. */
export function isMotorGenome(g: Genome): boolean {
  return g.type === 'fish' && g.nodes.some(n => n.type === 'output' && n.id >= FISH_OUTPUT_START && n.id < FISH_OUTPUT_START + MOTOR.reproduce);
}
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

export function outputId(kind: CreatureKind, index: number): number {
  return kind === 'fish' && index === MOTOR.reproduce ? REPRODUCE_ID : outputStart(kind) + index;
}

export function outputIndex(kind: CreatureKind, id: number): number {
  if (kind === 'fish' && id === REPRODUCE_ID) return MOTOR.reproduce;
  const index = id - outputStart(kind);
  return kind === 'fish' && index >= MOTOR.reproduce ? -1 : index;
}

export const IO: Record<CreatureKind, { inputs: number; outputs: number; inputNames: string[]; outputNames: string[] }> = {
  fish: {
    inputs: HEADING_START + 2,
    outputs: 6,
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
      ...GOALS.flatMap(name => [`${name}X`, `${name}Y`, `${name}Present`]),
      'headingX', 'headingY',
    ],
    outputNames: ['faceX', 'faceY', 'thrust', 'brake', 'bite', 'reproduce'],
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
  for (let id = LEGACY_OUTPUT_START + OLD_FISH_OUTPUTS; id < FISH_EXTRA_START + LEGACY_FISH_IO.inputs - OLD_FISH_INPUTS; id++) {
    if (!ids.has(id)) g.nodes.push({ id, type: id < FISH_EXTRA_START ? 'output' : 'input', bias: 0 });
  }
  g.nodes.sort((a, b) => a.id - b.id);
}

/** Keep old innovations intact. Existing action neurons become internal
 * features; the old seek IDs are now the gates. Never draw from world RNG. */
export function upgradeFishMotors(g: Genome): void {
  if (g.type !== 'fish' || isMotorGenome(g)) return;
  const ids = new Set(g.nodes.map(n => n.id));
  for (const n of g.nodes) if (n.type === 'output' && n.id !== REPRODUCE_ID) n.type = 'hidden';
  for (let i = POSITION_START; i < IO.fish.inputs; i++) {
    const id = inputId('fish', i);
    if (!ids.has(id)) g.nodes.push({ id, type: 'input', bias: 0 });
  }
  for (let i = 0; i < GOALS.length; i++) {
    if (!ids.has(GATE_START + i)) g.nodes.push({ id: GATE_START + i, type: 'hidden', bias: 0 });
  }
  for (let i = 0; i < IO.fish.outputs; i++) {
    const id = outputId('fish', i);
    if (!ids.has(id)) g.nodes.push({ id, type: 'output', bias: 0 });
  }
  g.nodes.sort((a, b) => a.id - b.id);
  // Preserve learned thrust, braking and bite signals. Former auto-feeding
  // drives seed ordinary, mutable synapses into thrust and bite.
  const links = [[26, MOTOR.thrust, 1.5], [28, MOTOR.bite, 1.5], [42, MOTOR.brake, 1.5],
    [31, MOTOR.bite, 1.5], [32, MOTOR.bite, 1.5], [35, MOTOR.bite, 1.5]];
  for (let i = 0; i < GOALS.length; i++) links.push([GATE_START + i, MOTOR.thrust, 0.8]);
  // Make room for the primary adapters before attaching any of them. Drop
  // disabled genes first, then old turn edges. Protect reproduction wiring.
  const reserve = links.slice(0, 3).filter(([from]) => ids.has(from)).length;
  while (g.connections.length + reserve > FISH_CONNECTION_LIMIT) {
    let index = g.connections.findIndex(c => !c.enabled && c.to !== REPRODUCE_ID && c.from !== REPRODUCE_ID);
    if (index < 0) index = g.connections.findIndex(c => c.to === 27);
    if (index < 0) index = g.connections.findIndex(c => c.to !== REPRODUCE_ID && c.from !== REPRODUCE_ID);
    if (index < 0) break;
    g.connections.splice(index, 1);
  }
  for (const [i, [from, motor, weight]] of links.entries()) {
    if (!ids.has(from)) continue;
    if (g.connections.length >= FISH_CONNECTION_LIMIT) break;
    g.connections.push({ from, to: FISH_OUTPUT_START + motor, weight, innovation: 1_100_000 + i, enabled: true });
  }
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

export const FISH_ONLY_TRAITS = ['mutation', 'preyPreference', 'camouflage', 'perception'] as const;
export const TRAIT_KEYS: readonly Exclude<keyof TraitGenes, 'efficiency'>[] = ['size', 'toxicity', 'resistance', 'vision', 'repro', 'reproEnergy', 'young', 'lifespan', 'diet', 'biteForce', 'defense', ...FISH_ONLY_TRAITS];
export const FLORA_TRAIT_KEYS = TRAIT_KEYS.filter(key => !FISH_ONLY_TRAITS.some(k => k === key));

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
  camouflage: 0.5,
  perception: 0.5,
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
  const nodes: NodeGene[] = [];
  for (let i = 0; i < io.inputs; i++) {
    nodes.push({ id: inputId(type, i), type: 'input', bias: rng.gauss(0, 0.3) });
  }
  for (let i = 0; i < io.outputs; i++) {
    nodes.push({ id: outputId(type, i), type: 'output', bias: rng.gauss(0, 0.3) });
  }
  if (type === 'fish') {
    for (let i = 0; i < GOALS.length; i++) nodes.push({ id: GATE_START + i, type: 'hidden', bias: rng.gauss(0, 0.3) });
    nodes.sort((a, b) => a.id - b.id);
  }
  const connections: ConnGene[] = [];
  // Keep the initial wiring sparse (~90 edges), with room for bootstrap priors.
  const density = type === 'fish' ? 0.055 : 0.35;
  for (let i = 0; i < io.inputs; i++) {
    const from = inputId(type, i);
    for (let o = 0; o < io.outputs + (type === 'fish' ? GOALS.length : 0); o++) {
      if (rng.next() < density && (type !== 'fish' || connections.length < 160)) {
        const to = o < io.outputs ? outputId(type, o) : GATE_START + o - io.outputs;
        connections.push({
          innovation: innovationFor(tracker, from, to),
          from,
          to,
          weight: clamp(rng.gauss(0, 1), -4, 4),
          enabled: true,
        });
      }
    }
  }
  const traits = {} as TraitGenes;
  // Keep fish-only genes neutral in flora without consuming random draws.
  for (const key of FLORA_TRAIT_KEYS) traits[key] = rng.next();
  traits.mutation = 0.5;
  traits.preyPreference = type === 'fish' ? rng.next() : 0.5;
  const appearance = {} as AppearanceGenes;
  for (const key of APPEARANCE_KEYS) appearance[key] = rng.next();
  // Append new draws after the existing genes so a given parent's original
  // appearance and the two new spotting traits use distinct draws.
  traits.camouflage = type === 'fish' ? rng.next() : 0.5;
  traits.perception = type === 'fish' ? rng.next() : 0.5;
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
