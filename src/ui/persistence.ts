/**
 * World persistence: pure JSON serialize/deserialize plus DOM wrappers
 * (localStorage save/load, autosave, file export/import).
 *
 * The pure functions must not touch the DOM so they are testable in Node.
 * deserializeWorld restores tick, the RNG counter state, entity arrays and the
 * innovation tracker exactly; the scalar RNG state fully determines the stream
 * (gauss() keeps no cached spare). Every field is validated on load:
 * finite numbers, non-negative energies, in-range genes, graph-consistent
 * genomes and config-respecting caps, so a syntactically-valid corrupt save
 * fails with a descriptive error instead of injecting NaN into the sim.
 * deserializeWorld reaches three private World fields (nextId, births, deaths)
 * through a cast because the sim exposes no setters; restoring them is
 * required for id uniqueness and chronicle continuity.
 */
import { DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../core/config';
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';
import type { WorldConfig } from '../core/config';
import type { CarriedSeed, Coral, Corpse, Entity, Fish, Food, Plant, Seed, Vent } from '../core/types';
import type { Rng } from '../core/rng';
import { makeRng } from '../core/rng';
import { addBodyOutput, extendFishBrain, makeInnovationTracker, OLD_FISH_INPUTS, OLD_FISH_OUTPUTS,
  upgradeFishMotors, LEGACY_FISH_IO, isMotorGenome } from '../sim/genome';
import { PREY_FOCUS_TICKS, TISSUE_CAP } from '../sim/feeding';
import type { Genome, InnovationTracker, NodeGene } from '../sim/genome';
import { APPEARANCE_DEFAULTS, APPEARANCE_KEYS, IO, TRAIT_DEFAULTS, TRAIT_KEYS } from '../sim/genome';
import { createBrain } from '../sim/brain/brain';
import type { Brain } from '../sim/brain/brain';
import { limitRefreshSize } from '../sim/brain/mutation';
import { PANEL_CAP_MAX, SEED_NUTRIENT_ENDOW, World } from '../sim/world';
import { ADULT_SECONDS, BROOD_BIN_MAX, dietBin, diversifyLegacyBin, ELITE_BIN_MAX, FISH_SCORE_VERSION, FLORA_BIN_MAX, legacyFishScore, travelCredit } from '../sim/elites';
import { MAX_LIFT_SPEED } from '../sim/vent';
import { plantMaxHeight, plantMaxNutrient } from '../sim/entities/plant';

export const SAVE_VERSION = 10;
export const STORAGE_KEY = 'darwins-aquarium-save';
export const AUTOSAVE_KEY = 'darwins-aquarium-autosave';
export const AUTOSAVE_MS = 30_000;

const FOOD_KINDS = ['worm', 'dragonfly', 'larva'] as const;
const SEED_KINDS = ['seed'] as const;
const GENOME_TYPES = ['fish', 'plant', 'coral'] as const;
const NODE_TYPES = ['input', 'hidden', 'output'] as const;
const BOOLEAN_CONFIG_KEYS = ['eliteSpawning', 'eliteFish', 'elitePlants', 'eliteCorals', 'dragonflySpawns'] as const;

type BooleanConfigKey = (typeof BOOLEAN_CONFIG_KEYS)[number];

function isBooleanConfigKey(key: string): key is BooleanConfigKey {
  return (BOOLEAN_CONFIG_KEYS as readonly string[]).includes(key);
}

// ---- validation helpers ----------------------------------------------------

/** Every rejection is a descriptive Error; DOM wrappers turn it into a warning. */
function fail(what: string): never {
  throw new Error('save corrupt: ' + what);
}

function asObject(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(what + ' must be an object');
  return v as Record<string, unknown>;
}

function asArray(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) fail(what + ' must be an array');
  return v;
}

function finiteNum(v: unknown, what: string): number {
  if (v === undefined) fail('missing scalar field: ' + what);
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(what + ' must be a finite number');
  return v;
}

function intNum(v: unknown, what: string): number {
  const n = finiteNum(v, what);
  if (!Number.isSafeInteger(n)) fail(what + ' must be an integer');
  return n;
}

function nonNegNum(v: unknown, what: string): number {
  const n = finiteNum(v, what);
  if (n < 0) fail(what + ' must be >= 0');
  return n;
}

function posNum(v: unknown, what: string): number {
  const n = finiteNum(v, what);
  if (n <= 0) fail(what + ' must be > 0');
  return n;
}

function nonNegInt(v: unknown, what: string): number {
  const n = intNum(v, what);
  if (n < 0) fail(what + ' must be >= 0');
  return n;
}

/** Gene values outside [0,1] are clamped rather than rejected. */
function gene01(v: unknown, what: string): number {
  return Math.min(1, Math.max(0, finiteNum(v, what)));
}

function boolVal(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') fail(what + ' must be a boolean');
  return v;
}

function enumVal<T extends readonly string[]>(v: unknown, allowed: T, what: string): T[number] {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(what + ' must be one of ' + allowed.join('|'));
  }
  return v as T[number];
}

// ---- serialization ---------------------------------------------------------

function serializeGenome(g: Genome): unknown {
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
 * Delta-brain memory (previous thought's base inputs), serialized ONLY for
 * genomes that actually carry delta input nodes; JSON.stringify drops the
 * key when this returns undefined, so old saves and delta-free genomes stay
 * byte-compatible with the previous format.
 */
function serializeBrainPrev(brain: Brain): unknown {
  if (!brain.hasDelta || !brain.prevInputs) return undefined;
  return { inputs: Array.from(brain.prevInputs), hasPrev: brain.hasPrevThought };
}

/** Pure: world -> JSON string. No DOM use. */
export function serializeWorld(world: World): string {
  const stats = world.stats();
  const doc = {
    version: SAVE_VERSION,
    seed: world.config.seed,
    config: { ...world.config },
    tick: world.tick,
    immigrantCount: world.immigrantCount,
    lastRefill: world.lastRefill,
    rngState: world.rng.state(),
    innovation: {
      next: world.innovation.next,
      byKey: [...world.innovation.byKey.entries()] as [string, number][],
    },
    stats: { births: stats.births, deaths: stats.deaths },
    // The live counter, not max-id+1, keeps id allocation continuous after load.
    nextId: (world as unknown as { nextId: number }).nextId,
    // Archive order affects the next immigrant's genome. Missing archives start empty.
    fishScoreVersion: FISH_SCORE_VERSION,
    fishOutputs: IO.fish.outputs,
    dragonflyVersion: 2,
    archives: [...world.elites, world.plantElites, world.coralElites],
    broodElites: world.broodElites,
    broods: Array.from(world.broods, ([id, b]) => ({ id, ...b })),
    vents: world.vents.map((v) => ({ ...v })),
    ambient: {
      cols: world.ambient.cols,
      rows: world.ambient.rows,
      cell: world.ambient.cell,
      values: Array.from(world.ambient.values),
    },
    ground: {
      cols: world.ground.cols,
      cell: world.ground.cell,
      values: Array.from(world.ground.values),
    },
    foods: world.foods.map((f) => ({ ...f })),
    corpses: world.corpses.map((c) => ({ ...c })),
    fish: world.fish.map((f) => ({
      id: f.id, x: f.x, y: f.y, vx: f.vx, vy: f.vy, heading: f.heading,
      size: f.size, birthSize: f.birthSize, adultSize: f.adultSize,
      mass: f.mass, energy: f.energy, maxEnergy: f.maxEnergy,
      age: f.age, lifespan: f.lifespan, cooldown: f.cooldown,
      reproCooldown: f.reproCooldown, bites: f.bites,
      autoReproAt: f.autoReproAt,
      toxicity: f.toxicity, resistance: f.resistance, hiding: f.hiding,
      parentId: f.parentId,
      lineage: [...f.lineage],
      distance: f.distance, foodEnergy: f.foodEnergy, preyEnergy: f.preyEnergy, scavengedEnergy: f.scavengedEnergy,
      tissueEnergy: f.tissueEnergy,
      offspring: f.offspring, offspringEnergy: f.offspringEnergy, weightedDistance: f.weightedDistance,
      carriedSeed: f.carriedSeed === null ? null : {
        genome: serializeGenome(f.carriedSeed.genome),
        energy: f.carriedSeed.energy,
        nutrient: f.carriedSeed.nutrient,
        parentId: f.carriedSeed.parentId,
      },
      lastActivationTick: f.lastActivationTick, excreta: f.excreta,
      wounds: f.wounds, lastBiterId: f.lastBiterId, lastBiteTick: f.lastBiteTick,
      preyFocus: f.preyFocus,
      surfaceChase: f.surfaceChase, herbivoreChase: f.herbivoreChase,
      idleTime: f.idleTime, lastSpeed: f.lastSpeed, ventLift: f.ventLift,
      energyHistory: f.energyHistory,
      // Delta-brain memory: keeps evolved delta inputs correct across a save
      // (absent for delta-free genomes, so the JSON is unchanged for them).
      brainPrev: serializeBrainPrev(f.brain),
      // Last think outputs: fish that skip their next think tick (think gating)
      // keep moving on these, so they must survive the round trip bit-exactly.
      out: Array.from(f.out),
      genome: serializeGenome(f.genome),
    })),
    plants: world.plants.map((p) => ({
      id: p.id, x: p.x, y: p.y, height: p.height, maxHeight: p.maxHeight,
      energy: p.energy, maxEnergy: p.maxEnergy,
      nutrient: p.nutrient, nutrientMax: p.nutrientMax,
      starvationTicks: p.starvationTicks,
      age: p.age, lifespan: p.lifespan,
      foliageRadius: p.foliageRadius, cooldown: p.cooldown, toxicity: p.toxicity,
      seedCooldown: p.seedCooldown, offspring: p.offspring,
      maxHeightReached: p.maxHeightReached, seedsDropped: p.seedsDropped,
      swayPhase: p.swayPhase, out: Array.from(p.out),
      brainPrev: serializeBrainPrev(p.brain),
      genome: serializeGenome(p.genome),
    })),
    corals: world.corals.map((c) => ({
      id: c.id, x: c.x, y: c.y, size: c.size, energy: c.energy,
      maxEnergy: c.maxEnergy, age: c.age, lifespan: c.lifespan,
      cooldown: c.cooldown, stingCooldown: c.stingCooldown, toxicity: c.toxicity,
      pulsePhase: c.pulsePhase, offspring: c.offspring, maxSize: c.maxSize,
      out: Array.from(c.out),
      brainPrev: serializeBrainPrev(c.brain),
      genome: serializeGenome(c.genome),
    })),
    seeds: world.seeds.map((s) => ({
      id: s.id, kind: s.kind, x: s.x, y: s.y, vx: s.vx, vy: s.vy,
      energy: s.energy, nutrient: s.nutrient,
      genome: serializeGenome(s.genome), parentId: s.parentId,
      age: s.age, ttl: s.ttl,
    })),
  };
  return JSON.stringify(doc);
}

// ---- deserialization -------------------------------------------------------

/**
 * Round-19 plant-brain IO migration, applied in place with SAVE_VERSION kept
 * at 10. v10 saves were written while IO.plant had 5 inputs / 4 outputs:
 * input ids 1..5, output ids 6..9. The round-19 sensors widened the plant IO
 * to 8 inputs, which renumbers the outputs to 9..12 — compileNet maps node id
 * i to sensor i-1 and output slot i-inputs-1, so an unmigrated old genome
 * would misroute every plant output (id 9 "dropSeed" would evaluate as grow)
 * and the sim would read all-zero plant outputs. The migration, for PLANT
 * genomes only (plants, drifting seeds and fish-carried seeds):
 *   1. output nodes 6..9 -> 9..12 (bias travels with the node),
 *   2. connection endpoints through the same map (inputs 1..5, hidden 1000+,
 *      delta 10000+ ids are unaffected),
 *   3. input nodes 6..8 appended with bias 0 where missing (the new sensors
 *      start disconnected: neutral 0 = "no fish/coral nearby"),
 *   4. the caller pads a restored brainPrev.inputs from length 5 to 8 with
 *      zeros (padPlantBrainPrev below).
 * Detection (round-20 fix): an OLD plant genome has BOTH (a) no 'input' node
 * with id 6..8 (the round-19 sensors) and (b) no 'output' node with id >= 10.
 * The old single-signature test (outputs alone) misread a new-format genome
 * that structurally lost outputs 10..12 as pre-round-19 and remapped its
 * surviving output 9 to 12. Inputs 6..8 alone are not a safe discriminator
 * either — mutation's removeInputOrOutput can delete an input node — so the
 * test requires BOTH old signatures: a genome carrying ANY new-format input
 * (6..8) or ANY new-format output (>= 10) is never remapped. Residual risk:
 * a new genome that lost all three new inputs AND every output >= 10 (both
 * structurally possible but vanishingly rare) is indistinguishable from old
 * without a save-version bump.
 */
function migratePlantGenomeIo(genome: Genome): boolean {
  const hasNewInput = genome.nodes.some((n) => n.type === 'input' && n.id >= 6 && n.id <= 8);
  const hasNewOutput = genome.nodes.some((n) => n.type === 'output' && n.id >= 10);
  const old = !hasNewInput && !hasNewOutput;
  if (!old) return false;
  const remap = (id: number): number => (id >= 6 && id <= 9 ? id + 3 : id);
  for (const n of genome.nodes) n.id = remap(n.id);
  for (const c of genome.connections) {
    c.from = remap(c.from);
    c.to = remap(c.to);
  }
  for (let id = 6; id <= 8; id++) {
    if (genome.nodes.some((n) => n.id === id)) continue;
    // keep the node list sorted by id (insert before the first larger id)
    let at = 0;
    while (at < genome.nodes.length && genome.nodes[at].id < id) at++;
    genome.nodes.splice(at, 0, { id, type: 'input', bias: 0 });
  }
  return true;
}

/**
 * Pad a restored plant brainPrev.inputs from the old 5-input shape to the
 * round-19 8-input shape with zeros (the new sensors read "nothing nearby").
 * Applied only to migrated old genomes; a new-format genome's brainPrev must
 * already have the right length and stays strictly validated.
 */
function padPlantBrainPrev(raw: unknown, migrated: boolean): void {
  if (!migrated || raw === null || typeof raw !== 'object') return;
  const inputs = (raw as { inputs?: unknown }).inputs;
  if (!Array.isArray(inputs)) return;
  while (inputs.length < IO.plant.inputs) inputs.push(0);
}

/** validateGenome + round-19 plant IO migration (plants, seeds, carried seeds). */
function validatePlantGenome(raw: unknown, what: string): { genome: Genome; migrated: boolean } {
  const genome = validateGenome(raw, what, 'plant');
  return { genome, migrated: migratePlantGenomeIo(genome) };
}

function validateGenome(raw: unknown, what: string, expected: Genome['type']): Genome {
  const g = asObject(raw, what);
  const type = enumVal(g.type, GENOME_TYPES, what + '.type');
  if (type !== expected) fail(what + '.type must be ' + expected);
  const nodesRaw = asArray(g.nodes, what + '.nodes');
  const ids = new Set<number>();
  const nodes: NodeGene[] = nodesRaw.map((n, i) => {
    const o = asObject(n, what + '.nodes[' + i + ']');
    const id = intNum(o.id, what + '.nodes[' + i + '].id');
    if (id <= 0) fail(what + '.nodes[' + i + '].id must be > 0');
    if (ids.has(id)) fail(what + ' has duplicate node id ' + id);
    ids.add(id);
    return {
      id,
      type: enumVal(o.type, NODE_TYPES, what + '.nodes[' + i + '].type'),
      bias: finiteNum(o.bias, what + '.nodes[' + i + '].bias'),
    };
  });
  const connections = asArray(g.connections, what + '.connections').map((c, i) => {
    const o = asObject(c, what + '.connections[' + i + ']');
    const from = intNum(o.from, what + '.connections[' + i + '].from');
    const to = intNum(o.to, what + '.connections[' + i + '].to');
    if (!ids.has(from) || !ids.has(to)) {
      fail(what + '.connections[' + i + '] references missing node id ' + (!ids.has(from) ? from : to));
    }
    return {
      innovation: nonNegInt(o.innovation, what + '.connections[' + i + '].innovation'),
      from,
      to,
      weight: finiteNum(o.weight, what + '.connections[' + i + '].weight'),
      enabled: boolVal(o.enabled, what + '.connections[' + i + '].enabled'),
    };
  });
  const traitsRaw = asObject(g.traits, what + '.traits');
  const appearanceRaw = asObject(g.appearance, what + '.appearance');
  const traits = {} as Genome['traits'];
  for (const key of TRAIT_KEYS) {
    if (!(key in traitsRaw)) {
      // saves written before a gene existed default it (diet neutrality,
      // reproEnergy invest midpoint, the two-child minimum young litter)
      const dflt = TRAIT_DEFAULTS[key];
      if (dflt !== undefined) {
        traits[key] = dflt;
        continue;
      }
      fail(what + '.traits is missing ' + String(key));
    }
    if (key === 'size' && type === 'fish') {
      traits.size = Math.max(0, finiteNum(traitsRaw.size, what + '.traits.size'));
      if (!Number.isFinite((28 * traits.size + 20) ** 2)) fail(what + '.traits.size overflows mass');
    } else {
      traits[key] = gene01(traitsRaw[key], what + '.traits.' + key);
    }
  }
  const appearance = {} as Genome['appearance'];
  for (const key of APPEARANCE_KEYS) {
    if (!(key in appearanceRaw)) {
      // saves written before an appearance gene existed default it (the
      // round-19 plant anchor gene defaults to the 8.5 px midpoint, see
      // APPEARANCE_DEFAULTS in genome.ts)
      const dflt = APPEARANCE_DEFAULTS[key];
      if (dflt !== undefined) {
        appearance[key] = dflt;
        continue;
      }
      fail(what + '.appearance is missing ' + String(key));
    }
    appearance[key] = gene01(appearanceRaw[key], what + '.appearance.' + key);
  }
  const eliteOrigin = optionalLineId(g.eliteOrigin, what + '.eliteOrigin');
  return { type, nodes, connections, traits, appearance, speciesId: 0, eliteOrigin };
}

function optionalLineId(raw: unknown, what: string): number | undefined {
  if (raw === undefined) return undefined;
  const id = intNum(raw, what);
  if (!Number.isSafeInteger(id) || id < 1) fail(what + ' must be a positive safe integer');
  return id;
}

function validateConfig(raw: unknown): WorldConfig {
  const o = raw === undefined || raw === null ? {} : asObject(raw, 'config');
  const out = {} as WorldConfig & { minFish?: number };
  for (const [key, value] of Object.entries(o)) {
    if (key === 'seed') out.seed = intNum(value, 'config.seed');
    else if (isBooleanConfigKey(key)) out[key] = boolVal(value, 'config.' + key);
    else out[key as keyof WorldConfig] = finiteNum(value, 'config.' + String(key)) as never;
  }
  if (out.light !== undefined) out.light = gene01(out.light, 'config.light');
  // Clamp the population caps to the World scratch size (0..PANEL_CAP_MAX =
  // 5000): a hand-edited save with a cap above it would overflow the typed
  // scratch arrays. The floors stay <= their caps when both are present.
  const capKeys = ['maxFish', 'maxPlants', 'maxCorals', 'maxFoods', 'maxCorpses', 'maxSeeds',
    'minFish', 'minHerbivores', 'minOmnivores', 'minCarnivores', 'minPlants'] as const;
  for (const key of capKeys) {
    const v = out[key];
    if (v !== undefined) out[key] = Math.max(0, Math.min(PANEL_CAP_MAX, Math.floor(v)));
  }
  // Only older saves use the combined floor. World splits it after applying defaults.
  if (out.minHerbivores !== undefined || out.minOmnivores !== undefined || out.minCarnivores !== undefined) delete out.minFish;
  out.minPlants = Math.min(out.minPlants ?? DEFAULT_CONFIG.minPlants, out.maxPlants ?? DEFAULT_CONFIG.maxPlants);
  return out;
}

function validateVent(raw: unknown, i: number): Vent {
  const o = asObject(raw, 'vents[' + i + ']');
  return {
    id: intNum(o.id, 'vents[' + i + '].id'),
    kind: 'vent',
    x: finiteNum(o.x, 'vents[' + i + '].x'),
    y: finiteNum(o.y, 'vents[' + i + '].y'),
    strength: nonNegNum(o.strength, 'vents[' + i + '].strength'),
    radius: posNum(o.radius, 'vents[' + i + '].radius'),
  };
}

function validateFood(raw: unknown, i: number): Food {
  const o = asObject(raw, 'foods[' + i + ']');
  return {
    id: intNum(o.id, 'foods[' + i + '].id'),
    kind: 'food',
    foodKind: enumVal(o.foodKind, FOOD_KINDS, 'foods[' + i + '].foodKind'),
    x: finiteNum(o.x, 'foods[' + i + '].x'),
    y: finiteNum(o.y, 'foods[' + i + '].y'),
    vx: finiteNum(o.vx, 'foods[' + i + '].vx'),
    vy: finiteNum(o.vy, 'foods[' + i + '].vy'),
    energy: nonNegNum(o.energy, 'foods[' + i + '].energy'),
    age: nonNegNum(o.age, 'foods[' + i + '].age'),
    ttl: nonNegNum(o.ttl, 'foods[' + i + '].ttl'),
  };
}

function validateCorpse(raw: unknown, i: number): Corpse {
  const o = asObject(raw, 'corpses[' + i + ']');
  const key = `corpses[${i}].body`;
  const body = o.body === undefined ? undefined : asObject(o.body, key);
  return {
    body: body && {
      size: posNum(body.size, key + '.size'), left: boolVal(body.left, key + '.left'),
      initialEnergy: posNum(body.initialEnergy, key + '.initialEnergy'),
      genome: validateGenome(body.genome, key + '.genome', 'fish'),
    },
    id: intNum(o.id, 'corpses[' + i + '].id'),
    kind: 'corpse',
    x: finiteNum(o.x, 'corpses[' + i + '].x'),
    y: finiteNum(o.y, 'corpses[' + i + '].y'),
    energy: nonNegNum(o.energy, 'corpses[' + i + '].energy'),
    age: nonNegNum(o.age, 'corpses[' + i + '].age'),
    ttl: nonNegNum(o.ttl, 'corpses[' + i + '].ttl'),
  };
}

/** Last-think output vector: fixed length per kind, finite values. */
function validateOut(raw: unknown, n: number, what: string): Float32Array {
  const arr = asArray(raw, what);
  if (arr.length !== n) fail(what + ' has length ' + arr.length + ', expected ' + n);
  return Float32Array.from(arr.map((v, j) => finiteNum(v, what + '[' + j + ']')));
}

/**
 * Restores the delta-brain memory serialized by serializeBrainPrev. Absent
 * (old saves, or delta-free genomes) leaves the freshly created brain in its
 * first-thought state (delta = 0). If a hand-edited save pairs brainPrev with
 * a genome that has no delta nodes, the field is ignored ENTIRELY — there is
 * nowhere to restore it, so it is not even shape-validated (checked before
 * any parse below).
 */
function validateBrainPrev(raw: unknown, brain: Brain, inputCount: number, what: string): void {
  if (raw === undefined || raw === null) return;
  if (!brain.hasDelta || !brain.prevInputs) return; // delta-free genome: ignore the field
  const o = asObject(raw, what + '.brainPrev');
  const inputs = asArray(o.inputs, what + '.brainPrev.inputs');
  if (inputs.length !== inputCount) {
    fail(what + '.brainPrev.inputs has length ' + inputs.length + ', expected ' + inputCount);
  }
  const values = inputs.map((v, j) => finiteNum(v, what + '.brainPrev.inputs[' + j + ']'));
  if (typeof o.hasPrev !== 'boolean') fail(what + '.brainPrev.hasPrev must be a boolean');
  brain.prevInputs.set(values);
  brain.hasPrevThought = o.hasPrev;
}

function validateCarriedSeed(raw: unknown, what: string): CarriedSeed | null {
  if (raw === undefined || raw === null) return null;
  const o = asObject(raw, what);
  const parentId = o.parentId === undefined ? -1 : intNum(o.parentId, what + '.parentId');
  if (parentId < -1) fail(what + '.parentId must be >= -1');
  // a carried seed is always a plant genome: apply the round-19 IO migration
  const { genome } = validatePlantGenome(o.genome, what + '.genome');
  return {
    genome,
    energy: nonNegNum(o.energy, what + '.energy'),
    // round-19: the ground-nutrient establishment endowment (old saves lack
    // it; default to the seed-endowment share of the seedling's pool)
    nutrient: o.nutrient === undefined
      ? plantMaxNutrient(plantMaxHeight(genome.appearance.bushiness)) * SEED_NUTRIENT_ENDOW
      : nonNegNum(o.nutrient, what + '.nutrient'),
    parentId,
  };
}

function validateSeed(raw: unknown, i: number): Seed {
  const o = asObject(raw, 'seeds[' + i + ']');
  const parentId = o.parentId === undefined ? -1 : intNum(o.parentId, 'seeds[' + i + '].parentId');
  if (parentId < -1) fail('seeds[' + i + '].parentId must be >= -1');
  // seeds are always plant genomes: apply the round-19 IO migration
  const { genome } = validatePlantGenome(o.genome, 'seeds[' + i + '].genome');
  return {
    id: intNum(o.id, 'seeds[' + i + '].id'),
    kind: enumVal(o.kind, SEED_KINDS, 'seeds[' + i + '].kind'),
    x: finiteNum(o.x, 'seeds[' + i + '].x'),
    y: finiteNum(o.y, 'seeds[' + i + '].y'),
    vx: finiteNum(o.vx, 'seeds[' + i + '].vx'),
    vy: finiteNum(o.vy, 'seeds[' + i + '].vy'),
    energy: nonNegNum(o.energy, 'seeds[' + i + '].energy'),
    // round-19: the ground-nutrient establishment endowment (old saves lack
    // it; default to the seed-endowment share of the seedling's pool)
    nutrient: o.nutrient === undefined
      ? plantMaxNutrient(plantMaxHeight(genome.appearance.bushiness)) * SEED_NUTRIENT_ENDOW
      : nonNegNum(o.nutrient, 'seeds[' + i + '].nutrient'),
    genome,
    parentId,
    age: nonNegNum(o.age, 'seeds[' + i + '].age'),
    ttl: nonNegNum(o.ttl, 'seeds[' + i + '].ttl'),
  };
}

function validateFish(raw: unknown, i: number, legacy: boolean, expand: boolean, migrate: boolean): Fish {
  const o = asObject(raw, 'fish[' + i + ']');
  const genome = validateGenome(o.genome, 'fish[' + i + '].genome', 'fish');
  if (legacy) addBodyOutput(genome);
  if (expand) {
    extendFishBrain(genome);
    const outputs = asArray(o.out, `fish[${i}].out`);
    if (outputs.length === OLD_FISH_OUTPUTS || (legacy && outputs.length === 9)) {
      while (outputs.length < LEGACY_FISH_IO.outputs) outputs.push(0);
    }
  }
  if (migrate) upgradeFishMotors(genome);
  const brain = createBrain(genome);
  const motors = isMotorGenome(genome);
  const io = motors ? IO.fish : LEGACY_FISH_IO;
  const saved = validateOut(o.out, migrate ? LEGACY_FISH_IO.outputs : io.outputs, `fish[${i}].out`);
  // Carry over the old motor state until the next staggered thought. Do not
  // reinterpret an old turn or reproduction output as a compass coordinate.
  const out = migrate ? Float32Array.of(0, 0, saved[0], saved[16], saved[2], saved[3]) : saved;
  validateBrainPrev(o.brainPrev, brain, expand ? OLD_FISH_INPUTS : migrate ? LEGACY_FISH_IO.inputs : io.inputs, 'fish[' + i + ']');
  const history = o.energyHistory === undefined ? [] : asArray(o.energyHistory, `fish[${i}].energyHistory`);
  if (history.length > 7) fail('fish energy history too long');
  // Saves predating parent links (and founders) carry -1.
  const parentId = o.parentId === undefined ? -1 : intNum(o.parentId, 'fish[' + i + '].parentId');
  if (parentId < -1) fail('fish[' + i + '].parentId must be >= -1');
  // Lineage postdates the v10 format: old saves default to a founder lineage.
  const id = intNum(o.id, 'fish[' + i + '].id');
  let lineage: number[] | undefined;
  if (o.lineage !== undefined) {
    lineage = asArray(o.lineage, 'fish[' + i + '].lineage')
      .map((v, j) => intNum(v, 'fish[' + i + '].lineage[' + j + ']'));
  }
  const size = nonNegNum(o.size, 'fish[' + i + '].size');
  const distance = o.distance === undefined ? 0 : nonNegNum(o.distance, `fish[${i}].distance`);
  const maxEnergy = posNum(o.maxEnergy, `fish[${i}].maxEnergy`);
  // Past meals have already been spent or credited. Never backfill tissue.
  const tissueEnergy = o.tissueEnergy === undefined ? 0 : nonNegNum(o.tissueEnergy, `fish[${i}].tissueEnergy`);
  if (tissueEnergy > TISSUE_CAP * maxEnergy) fail(`fish[${i}].tissueEnergy exceeds capacity`);
  const cooldown = nonNegInt(o.cooldown, `fish[${i}].cooldown`);
  // Old saves had a single timer: values over 20 could only be litter recovery.
  const oldLitter = o.reproCooldown === undefined && cooldown > 20;
  const wounds = nonNegNum(o.wounds, `fish[${i}].wounds`);
  const lastBiterId = intNum(o.lastBiterId, `fish[${i}].lastBiterId`);
  const lastBiteTick = nonNegInt(o.lastBiteTick, `fish[${i}].lastBiteTick`);
  let preyFocus: Fish['preyFocus'];
  if (o.preyFocus !== undefined) {
    const focus = asObject(o.preyFocus, `fish[${i}].preyFocus`);
    const target = nonNegInt(focus.id, `fish[${i}].preyFocus.id`);
    const ticks = nonNegInt(focus.ticks, `fish[${i}].preyFocus.ticks`);
    if (!target || target === id || !ticks || ticks > PREY_FOCUS_TICKS) fail(`invalid fish[${i}].preyFocus`);
    preyFocus = { id: target, ticks };
  }
  const bites = o.bites === undefined
    ? (o.reproCooldown === undefined && wounds > 0 && lastBiterId > 0
        ? [{ id: lastBiterId, tick: lastBiteTick, damage: wounds }] : undefined)
    : asArray(o.bites, `fish[${i}].bites`).map((rawHit, j) => {
      const key = `fish[${i}].bites[${j}]`;
      const hit = asObject(rawHit, key);
      return { id: nonNegInt(hit.id, key + '.id'), tick: nonNegInt(hit.tick, key + '.tick'),
        damage: posNum(hit.damage, key + '.damage') };
    });
  return {
    id,
    kind: 'fish',
    parentId,
    lineage: lineage ?? [id],
    x: finiteNum(o.x, 'fish[' + i + '].x'),
    y: finiteNum(o.y, 'fish[' + i + '].y'),
    vx: finiteNum(o.vx, 'fish[' + i + '].vx'),
    vy: finiteNum(o.vy, 'fish[' + i + '].vy'),
    heading: finiteNum(o.heading, 'fish[' + i + '].heading'),
    size,
    // Growth fields postdate the growth feature; old saves default both to
    // the saved size so loaded adults never grow.
    birthSize: o.birthSize === undefined ? size : nonNegNum(o.birthSize, 'fish[' + i + '].birthSize'),
    adultSize: o.adultSize === undefined ? size : nonNegNum(o.adultSize, 'fish[' + i + '].adultSize'),
    mass: nonNegNum(o.mass, 'fish[' + i + '].mass'),
    energy: nonNegNum(o.energy, 'fish[' + i + '].energy'),
    energyHistory: history.map(value => nonNegNum(value, `fish[${i}].energyHistory`)),
    maxEnergy, tissueEnergy,
    age: nonNegNum(o.age, 'fish[' + i + '].age'),
    lifespan: posNum(o.lifespan, 'fish[' + i + '].lifespan'),
    genome,
    brain,
    cooldown: oldLitter ? 0 : cooldown,
    reproCooldown: o.reproCooldown === undefined ? (oldLitter ? cooldown : 0) : nonNegInt(o.reproCooldown, `fish[${i}].reproCooldown`),
    // Round-20 overflow-birth cooldown (absolute tick); pre-round-20 saves
    // default to 0 (immediately eligible).
    autoReproAt: o.autoReproAt === undefined ? 0 : nonNegInt(o.autoReproAt, 'fish[' + i + '].autoReproAt'),
    toxicity: gene01(o.toxicity, 'fish[' + i + '].toxicity'),
    resistance: gene01(o.resistance, 'fish[' + i + '].resistance'),
    hiding: boolVal(o.hiding, 'fish[' + i + '].hiding'),
    lastActivationTick: nonNegInt(o.lastActivationTick, 'fish[' + i + '].lastActivationTick'),
    // Older saves predate excreta; default to an empty gut.
    excreta: o.excreta === undefined ? 0 : nonNegNum(o.excreta, 'fish[' + i + '].excreta'),
    wounds, lastBiterId, lastBiteTick, bites, preyFocus,
    // Idle-watch fields postdate v9 saves; both start at zero on load.
    idleTime: o.idleTime === undefined ? 0 : nonNegNum(o.idleTime, 'fish[' + i + '].idleTime'),
    lastSpeed: o.lastSpeed === undefined ? 0 : nonNegNum(o.lastSpeed, 'fish[' + i + '].lastSpeed'),
    surfaceChase: o.surfaceChase === undefined ? false : boolVal(o.surfaceChase, `fish[${i}].surfaceChase`),
    herbivoreChase: o.herbivoreChase === undefined ? false : boolVal(o.herbivoreChase, `fish[${i}].herbivoreChase`),
    ventLift: o.ventLift === undefined ? 0 : Math.min(MAX_LIFT_SPEED, nonNegNum(o.ventLift, 'fish[' + i + '].ventLift')),
    // Lifetime perf stats postdate v5 saves; default them to a clean slate.
    distance,
    // Old saves have raw distance but no record of energy delivered at past births.
    weightedDistance: o.weightedDistance === undefined ? travelCredit(distance, size) : nonNegNum(o.weightedDistance, `fish[${i}].weightedDistance`),
    offspringEnergy: o.offspringEnergy === undefined ? 0 : nonNegNum(o.offspringEnergy, `fish[${i}].offspringEnergy`),
    foodEnergy: o.foodEnergy === undefined ? 0 : nonNegNum(o.foodEnergy, 'fish[' + i + '].foodEnergy'),
    preyEnergy: o.preyEnergy === undefined ? 0 : nonNegNum(o.preyEnergy, 'fish[' + i + '].preyEnergy'),
    scavengedEnergy: o.scavengedEnergy === undefined ? 0 : nonNegNum(o.scavengedEnergy, `fish[${i}].scavengedEnergy`),
    offspring: o.offspring === undefined ? 0 : nonNegInt(o.offspring, 'fish[' + i + '].offspring'),
    carriedSeed: validateCarriedSeed(o.carriedSeed, 'fish[' + i + '].carriedSeed'),
    out,
  };
}

function validatePlant(raw: unknown, i: number): Plant {
  const o = asObject(raw, 'plants[' + i + ']');
  // round-19: plant genomes migrate from the old 5-input IO in place, and a
  // migrated genome's restored delta memory is padded 5 -> 8 with zeros before
  // the strict length validation
  const { genome, migrated } = validatePlantGenome(o.genome, 'plants[' + i + '].genome');
  padPlantBrainPrev(o.brainPrev, migrated);
  const brain = createBrain(genome);
  validateBrainPrev(o.brainPrev, brain, IO.plant.inputs, 'plants[' + i + ']');
  // round-19 two-resource model: the ground-nutrient pool. Old saves lack
  // both fields — nutrientMax derives from the saved maxEnergy (the same
  // 0.5 ratio as plantMaxNutrient) and nutrient defaults to half the pool
  // (the fresh-spawn default in makePlant), keeping SAVE_VERSION 10.
  const maxEnergy = posNum(o.maxEnergy, 'plants[' + i + '].maxEnergy');
  const nutrientMax = o.nutrientMax === undefined
    ? maxEnergy * 0.5
    : posNum(o.nutrientMax, 'plants[' + i + '].nutrientMax');
  const nutrient = o.nutrient === undefined
    ? nutrientMax * 0.5
    : nonNegNum(o.nutrient, 'plants[' + i + '].nutrient');
  return {
    id: intNum(o.id, 'plants[' + i + '].id'),
    kind: 'plant',
    x: finiteNum(o.x, 'plants[' + i + '].x'),
    y: finiteNum(o.y, 'plants[' + i + '].y'),
    height: nonNegNum(o.height, 'plants[' + i + '].height'),
    maxHeight: posNum(o.maxHeight, 'plants[' + i + '].maxHeight'),
    energy: nonNegNum(o.energy, 'plants[' + i + '].energy'),
    maxEnergy,
    nutrientMax,
    nutrient,
    starvationTicks: o.starvationTicks === undefined ? 0 : nonNegInt(o.starvationTicks, 'plants[' + i + '].starvationTicks'),
    age: nonNegNum(o.age, 'plants[' + i + '].age'),
    lifespan: posNum(o.lifespan, 'plants[' + i + '].lifespan'),
    foliageRadius: nonNegNum(o.foliageRadius, 'plants[' + i + '].foliageRadius'),
    genome,
    brain,
    cooldown: nonNegInt(o.cooldown, 'plants[' + i + '].cooldown'),
    seedCooldown: nonNegInt(o.seedCooldown, 'plants[' + i + '].seedCooldown'),
    toxicity: gene01(o.toxicity, 'plants[' + i + '].toxicity'),
    offspring: nonNegInt(o.offspring, 'plants[' + i + '].offspring'),
    maxHeightReached: nonNegNum(o.maxHeightReached, 'plants[' + i + '].maxHeightReached'),
    seedsDropped: nonNegInt(o.seedsDropped, 'plants[' + i + '].seedsDropped'),
    swayPhase: finiteNum(o.swayPhase, 'plants[' + i + '].swayPhase'),
    out: validateOut(o.out, IO.plant.outputs, 'plants[' + i + '].out'),
  };
}

function validateCoral(raw: unknown, i: number): Coral {
  const o = asObject(raw, 'corals[' + i + ']');
  const genome = validateGenome(o.genome, 'corals[' + i + '].genome', 'coral');
  const brain = createBrain(genome);
  validateBrainPrev(o.brainPrev, brain, IO.coral.inputs, 'corals[' + i + ']');
  return {
    id: intNum(o.id, 'corals[' + i + '].id'),
    kind: 'coral',
    x: finiteNum(o.x, 'corals[' + i + '].x'),
    y: finiteNum(o.y, 'corals[' + i + '].y'),
    size: nonNegNum(o.size, 'corals[' + i + '].size'),
    energy: nonNegNum(o.energy, 'corals[' + i + '].energy'),
    maxEnergy: posNum(o.maxEnergy, 'corals[' + i + '].maxEnergy'),
    age: nonNegNum(o.age, 'corals[' + i + '].age'),
    lifespan: posNum(o.lifespan, 'corals[' + i + '].lifespan'),
    genome,
    brain,
    cooldown: nonNegInt(o.cooldown, 'corals[' + i + '].cooldown'),
    stingCooldown: nonNegInt(o.stingCooldown, 'corals[' + i + '].stingCooldown'),
    toxicity: gene01(o.toxicity, 'corals[' + i + '].toxicity'),
    pulsePhase: finiteNum(o.pulsePhase, 'corals[' + i + '].pulsePhase'),
    offspring: nonNegInt(o.offspring, 'corals[' + i + '].offspring'),
    maxSize: nonNegNum(o.maxSize, 'corals[' + i + '].maxSize'),
    out: validateOut(o.out, IO.coral.outputs, 'corals[' + i + '].out'),
  };
}

/**
 * Pure: JSON string -> World. Throws a descriptive Error ("save corrupt: ...")
 * on invalid input or an unsupported save version; DOM wrappers catch and warn
 * instead of crashing the app.
 */
export function deserializeWorld(json: string): World {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error('save corrupt: invalid JSON (' + String(err) + ')');
  }
  const d = asObject(parsed, 'save');
  if (d.version !== SAVE_VERSION) {
    throw new Error('save corrupt: unsupported save version ' + String(d.version) + ' (expected ' + SAVE_VERSION + ')');
  }

  const seed = intNum(d.seed, 'seed');
  const tick = nonNegInt(d.tick, 'tick');
  const rngState = intNum(d.rngState, 'rngState');

  const cfg = validateConfig(d.config);
  // Update the previous default once, preserving custom intervals on reload.
  if (d.dragonflyVersion === undefined && cfg.dragonflyInterval === 720) {
    cfg.dragonflyInterval = DEFAULT_CONFIG.dragonflyInterval;
  }
  const capOf = (key: 'maxFish' | 'maxPlants' | 'maxCorals' | 'maxFoods' | 'maxCorpses' | 'maxSeeds'): number =>
    typeof cfg[key] === 'number' && Number.isFinite(cfg[key]) ? cfg[key] : DEFAULT_CONFIG[key];

  const legacy = d.fishOutputs === undefined || d.fishOutputs === 9;
  const expand = legacy || d.fishOutputs === OLD_FISH_OUTPUTS;
  const migrate = expand || d.fishOutputs === LEGACY_FISH_IO.outputs;
  if (!migrate && d.fishOutputs !== IO.fish.outputs) fail('unsupported fish output count');
  const fish = asArray(d.fish, 'fish').map((f, i) => validateFish(f, i, legacy, expand, migrate));
  const plants = asArray(d.plants, 'plants').map(validatePlant);
  const corals = asArray(d.corals, 'corals').map(validateCoral);
  const foods = asArray(d.foods, 'foods').map(validateFood);
  const corpses = asArray(d.corpses, 'corpses').map(validateCorpse);
  const seeds = asArray(d.seeds, 'seeds').map(validateSeed);
  const vents = asArray(d.vents, 'vents').map(validateVent);
  if (fish.length > capOf('maxFish')) fail(fish.length + ' fish exceeds maxFish ' + capOf('maxFish'));
  if (plants.length > capOf('maxPlants')) fail(plants.length + ' plants exceeds maxPlants ' + capOf('maxPlants'));
  if (corals.length > capOf('maxCorals')) fail(corals.length + ' corals exceeds maxCorals ' + capOf('maxCorals'));
  if (foods.length > capOf('maxFoods')) fail(foods.length + ' foods exceeds maxFoods ' + capOf('maxFoods'));
  if (corpses.length > capOf('maxCorpses')) fail(corpses.length + ' corpses exceeds maxCorpses ' + capOf('maxCorpses'));
  if (seeds.length > capOf('maxSeeds')) fail(seeds.length + ' seeds exceeds maxSeeds ' + capOf('maxSeeds'));

  const ambRaw = asObject(d.ambient, 'ambient');
  const cols = intNum(ambRaw.cols, 'ambient.cols');
  const rows = intNum(ambRaw.rows, 'ambient.rows');
  const cell = posNum(ambRaw.cell, 'ambient.cell');
  const valuesRaw = asArray(ambRaw.values, 'ambient.values');
  if (cols <= 0 || rows <= 0) fail('ambient grid must have positive dimensions');
  if (cell !== (cfg.ambientCell ?? DEFAULT_CONFIG.ambientCell)
    || cols !== Math.ceil(WORLD_W / cell) || rows !== Math.ceil(WORLD_H / cell)) {
    fail('ambient grid dimensions inconsistent with config.ambientCell');
  }
  if (valuesRaw.length !== cols * rows) {
    fail('ambient.values has length ' + valuesRaw.length + ', expected ' + cols * rows);
  }
  const ambientValues = valuesRaw.map((v, i) => nonNegNum(v, 'ambient.values[' + i + ']'));

  const grRaw = asObject(d.ground, 'ground');
  const gcols = intNum(grRaw.cols, 'ground.cols');
  const gcell = posNum(grRaw.cell, 'ground.cell');
  const groundValuesRaw = asArray(grRaw.values, 'ground.values');
  if (gcols <= 0) fail('ground grid must have a positive column count');
  if (gcols !== Math.ceil(WORLD_W / gcell)) {
    fail('ground.cols ' + gcols + ' inconsistent with ground.cell ' + gcell + ' (expected ' + Math.ceil(WORLD_W / gcell) + ')');
  }
  if (groundValuesRaw.length !== gcols) {
    fail('ground.values has length ' + groundValuesRaw.length + ', expected ' + gcols);
  }
  if (gcell !== (cfg.groundCell ?? DEFAULT_CONFIG.groundCell)) fail('ground.cell inconsistent with config.groundCell');
  const groundValues = groundValuesRaw.map((v, i) => nonNegNum(v, 'ground.values[' + i + ']'));

  const inn = asObject(d.innovation, 'innovation');
  const tracker: InnovationTracker = makeInnovationTracker();
  tracker.next = nonNegInt(inn.next, 'innovation.next');
  tracker.byKey = new Map(
    asArray(inn.byKey, 'innovation.byKey').map((e, i) => {
      const pair = asArray(e, 'innovation.byKey[' + i + ']');
      if (pair.length !== 2) fail('innovation.byKey[' + i + '] must be a [key, value] pair');
      if (typeof pair[0] !== 'string') fail('innovation.byKey[' + i + '] key must be a string');
      return [pair[0], nonNegInt(pair[1], 'innovation.byKey[' + i + '] value')] as [string, number];
    }),
  );

  const statsRaw = asObject(d.stats, 'stats');
  const births = nonNegInt(statsRaw.births, 'stats.births');
  const deaths = nonNegInt(statsRaw.deaths, 'stats.deaths');

  // Fallback for old saves without a serialized nextId: derived from the
  // validated arrays here (not from the world's arrays) so ordering cannot
  // matter.
  let savedMaxId = 0;
  const ids = new Set<number>();
  for (const group of [fish, plants, corals, foods, corpses, seeds, vents]) {
    for (const { id } of group) {
      if (id < 1 || ids.has(id)) fail('invalid or duplicate entity id ' + id);
      ids.add(id);
      savedMaxId = Math.max(savedMaxId, id);
    }
  }

  delete (cfg as { seed?: number }).seed; // the constructor re-applies the saved seed
  const world = new World(seed, cfg);
  world.tick = tick;
  world.immigrantCount = d.immigrantCount === undefined ? 0 : nonNegInt(d.immigrantCount, 'immigrantCount');
  if (d.lastRefill !== undefined) {
    const attempts = asArray(d.lastRefill, 'lastRefill');
    if (attempts.length !== world.lastRefill.length) fail('incorrect lastRefill count');
    attempts.forEach((value, i) => {
      const last = nonNegInt(value, `lastRefill[${i}]`);
      if (last > tick) fail('lastRefill exceeds world tick');
      world.lastRefill[i] = last;
    });
  }
  if (d.archives !== undefined) {
    // Version 2 already used the 100-point scale. Keep its saved rankings;
    // only living fish have enough data to calculate new scores.
    if (d.fishScoreVersion !== undefined && d.fishScoreVersion !== 2 && d.fishScoreVersion !== FISH_SCORE_VERSION) fail('unsupported fish score version');
    const archives = asArray(d.archives, 'archives');
    const bins = [...world.elites, world.plantElites, world.coralElites];
    if (archives.length !== bins.length) fail('incorrect archive count');
    bins.forEach((bin, i) => {
      const entries = asArray(archives[i], 'archive');
      const type = i < world.elites.length ? 'fish' : bin === world.plantElites ? 'plant' : 'coral';
      if (entries.length > (type === 'fish' ? ELITE_BIN_MAX : FLORA_BIN_MAX)) fail('archive too large');
      bin.length = 0;
      for (const raw of entries) {
        const entry = asObject(raw, 'archive entry');
        const score = finiteNum(entry.score, 'archive score');
        const genome = validateGenome(entry.genome, 'archive genome', type);
        if (legacy && type === 'fish') addBodyOutput(genome);
        if (expand && type === 'fish') extendFishBrain(genome);
        if (migrate && type === 'fish') upgradeFishMotors(genome);
        bin.push({
          genome,
          lineId: optionalLineId(entry.lineId, 'archive lineId'),
          score: type === 'fish' && d.fishScoreVersion === undefined ? legacyFishScore(score) : score,
        });
      }
      if (legacy && type === 'fish') diversifyLegacyBin(bin);
    });
  }

  // World.rng is readonly and the Rng interface has no setter, but makeRng(s)
  // starts exactly at counter state s, so seeding a fresh rng with the saved
  // state continues the same sequence (gauss() keeps no cached spare, so the
  // scalar state is complete).
  (world as { rng: Rng }).rng = makeRng(rngState);

  // nextId / births / deaths are private without setters; restore via cast so
  // ids stay unique after loading and the chronicle counters survive.
  const priv = world as unknown as { nextId: number; births: number; deaths: number };
  // The live counter is serialized since Stage 5; old saves without the field
  // fall back to max(saved ids) + 1.
  priv.nextId = d.nextId === undefined ? savedMaxId + 1 : nonNegInt(d.nextId, 'nextId');
  if (priv.nextId <= savedMaxId) fail('nextId must exceed every entity id');
  // Pre-tracking saves start both collections empty. Older births have no
  // reliable outcome history, so never infer successes or losses for them.
  if (d.broodElites !== undefined) {
    const bins = asArray(d.broodElites, 'broodElites');
    if (bins.length !== world.broodElites.length) fail('incorrect brood archive count');
    bins.forEach((raw, i) => {
      const entries = asArray(raw, 'brood archive');
      if (entries.length > BROOD_BIN_MAX) fail('brood archive too large');
      for (const value of entries) {
        const entry = asObject(value, 'brood archive entry');
        const genome = validateGenome(entry.genome, 'brood genome', 'fish');
        if (expand) extendFishBrain(genome);
        if (migrate) upgradeFishMotors(genome);
        const score = nonNegNum(entry.score, 'brood score');
        if (score > 100 || dietBin(genome.traits.diet) !== i) fail('invalid brood archive entry');
        world.broodElites[i].push({ genome, score, lineId: optionalLineId(entry.lineId, 'brood lineId') });
      }
    });
  }
  const lines = new Set<number>();
  for (const bin of [...world.elites, ...world.broodElites, world.plantElites, world.coralElites]) {
    for (const entry of bin) {
      // Older saves could repeatedly amplify a score-zero variant.
      if (entry.score === 0) limitRefreshSize(entry.genome);
      if (entry.lineId === undefined) continue;
      if (entry.lineId >= priv.nextId || lines.has(entry.lineId)) fail('invalid or duplicate archive lineId');
      lines.add(entry.lineId);
    }
  }
  if (d.broods !== undefined) {
    const living = new Map(fish.map(f => [f.id, f]));
    const tracked = new Set<number>();
    for (const raw of asArray(d.broods, 'broods')) {
      const b = asObject(raw, 'brood');
      const id = nonNegInt(b.id, 'brood.id');
      const born = nonNegInt(b.born, 'brood.born');
      const survivors = nonNegInt(b.survivors, 'brood.survivors');
      const fed = nonNegInt(b.fed, 'brood.fed');
      const firstAge = b.firstAge === null ? null : nonNegNum(b.firstAge, 'brood.firstAge');
      const genome = b.genome === null ? null : validateGenome(b.genome, 'brood parent', 'fish');
      if (expand && genome) extendFishBrain(genome);
      if (migrate && genome) upgradeFishMotors(genome);
      if (!id || id >= priv.nextId || world.broods.has(id) || (genome ? ids.has(id) : !living.has(id))) fail('invalid brood parent');
      const pending = asArray(b.pending, 'brood.pending').map(value => {
        const birth = asObject(value, 'brood birth');
        const childId = nonNegInt(birth.id, 'brood child');
        const child = living.get(childId);
        if (!child || child.parentId !== id || childId <= id || child.age >= ADULT_SECONDS || tracked.has(childId)) fail('invalid brood child');
        tracked.add(childId);
        return { id: childId, age: nonNegNum(birth.age, 'brood birth age') };
      });
      if (!born || fed > survivors || survivors + pending.length > born || (firstAge === null) !== (survivors === 0)
        || (genome && !pending.length)) fail('invalid brood outcomes');
      world.broods.set(id, { born, survivors, fed, firstAge, pending, genome });
    }
  }
  priv.births = births;
  priv.deaths = deaths;
  world.innovation = tracker;
  world.ambient = { cols, rows, cell, values: Float32Array.from(ambientValues) };
  world.ground = { cols: gcols, cell: gcell, values: Float32Array.from(groundValues) };

  // The constructor spawns a default vent; the save carries the live vent
  // list, so drop the default before restoring the saved ones.
  world.vents.length = 0;
  for (const v of vents) world.vents.push(v);
  for (const c of corpses) world.corpses.push(c);
  for (const fd of foods) world.foods.push(fd);
  for (const s of seeds) world.seeds.push(s);
  for (const f of fish) world.fish.push(f);
  for (const p of plants) world.plants.push(p);
  for (const c of corals) world.corals.push(c);

  // Re-cluster species for every genome (saved ids may not match a fresh registry).
  for (const e of allCreatures(world)) {
    e.genome.speciesId = 0;
    world.species.assign(e.genome);
  }
  return world;
}

function allCreatures(world: World): { genome: Genome }[] {
  const out: { genome: Genome }[] = [];
  for (const f of world.fish) out.push(f);
  for (const p of world.plants) out.push(p);
  for (const c of world.corals) out.push(c);
  return out;
}

// ---- DOM wrappers ---------------------------------------------------------

// Device saves share one localStorage quota. Larger schools with 93 sensors
// can exceed it even before the separate manual checkpoint is counted.
// Keep file exports and smaller device saves as ordinary JSON.
const PACKED = 'deflate:';
function deviceSave(json: string): string {
  if (json.length < 2_000_000) return json;
  const bytes = deflateSync(strToU8(json), { level: 1 });
  return PACKED + btoa(strFromU8(bytes, true));
}

/** Save to localStorage; warns (does not throw) if storage is unavailable. */
export function saveWorld(world: World, key = STORAGE_KEY): boolean {
  try {
    localStorage.setItem(key, deviceSave(serializeWorld(world)));
    return true;
  } catch (err) {
    console.warn('darwins-aquarium: save failed', err);
    return false;
  }
}

/** Load from localStorage; null (with a console warning) if absent or corrupt. */
export function loadWorld(key = STORAGE_KEY): World | null {
  let text: string | null = null;
  try {
    text = localStorage.getItem(key);
  } catch (err) {
    console.warn('darwins-aquarium: localStorage unavailable', err);
    return null;
  }
  if (text === null) return null;
  try {
    if (text.startsWith(PACKED)) text = strFromU8(inflateSync(strToU8(atob(text.slice(PACKED.length)), true)));
    return deserializeWorld(text);
  } catch (err) {
    console.warn('darwins-aquarium: save is corrupt or unsupported, ignoring it', err);
    return null;
  }
}

/** Autosave loop; returns a stop function. */
export function startAutosave(getWorld: () => World, onFailure: () => void): () => void {
  const id = window.setInterval(() => {
    if (!saveWorld(getWorld(), AUTOSAVE_KEY)) onFailure();
  }, AUTOSAVE_MS);
  return () => window.clearInterval(id);
}

/** Trigger a JSON file download via Blob + anchor. */
export function downloadJson(text: string, filename: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Read a user-selected file as text. */
export function readJsonFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('file read failed'));
    reader.readAsText(file);
  });
}

/** Floor clamp helper kept here so spawn clicks stay inside the tank. */
export function clampToTank(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.min(Math.max(x, 0), WORLD_W),
    y: Math.min(Math.max(y, 0), WORLD_H),
  };
}

/** Type guard used by the UI layers to distinguish creatures from scenery. */
export function isCreature(e: Entity): e is Fish | Plant | Coral {
  return e.kind === 'fish' || e.kind === 'plant' || e.kind === 'coral';
}
