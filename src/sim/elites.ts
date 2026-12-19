import { WORLD_W } from '../core/config';
import type { Fish } from '../core/types';
import { cloneGenome, IO, isMotorGenome, LEGACY_FISH_IO, MOTOR, type Genome, type InnovationTracker } from './genome';
import type { Rng } from '../core/rng';
import { mutateGenome } from './brain/mutation';
import { createBrain } from './brain/brain';
import { compatibilityDistance } from './brain/species';

/**
 * Elite archive: per-diet-class hall of fame used to seed new fish (manual
 * spawns, immigrants, maintenance floors) so the population stays behaviorally
 * diverse instead of descending from whatever genome happened to spawn first.
 * Fish compete within diet bins, preserving distinct foraging strategies.
 */
export interface EliteEntry {
  genome: Genome;
  score: number;
  /** Stable across direct upgrades, retired on unrelated replacement or refresh. */
  lineId?: number;
}

// Compound to 1% loss per simulated minute. Age stored scores in place so
// admission, parent selection, refresh and saves all see the same ranking.
const SECOND_RETENTION = 0.99 ** (1 / 60);
const PLANT_TOXICITY_PENALTY = 40;

export function decayEliteScores(bin: EliteEntry[]): void {
  for (const entry of bin) {
    if (entry.score > 0) {
      // Exactly zero is reserved for unproven variants, never aged winners.
      entry.score = Math.max(Number.MIN_VALUE, entry.score * SECOND_RETENTION);
    } else if (entry.score < 0) {
      // A toxic plant can start negative. Age toward the lowest possible
      // plant score rather than improving its rank by approaching zero.
      entry.score -= Math.max(0, entry.score + PLANT_TOXICITY_PENALTY) * (1 - SECOND_RETENTION);
    }
  }
}

/** Compare only within the original archive (including diet and score type).
 * A line can have multiple generations alive: always beat its CURRENT score. */
function upgradeAncestor(bin: EliteEntry[], genome: Genome, score: number): boolean {
  if (genome.eliteOrigin === undefined) return false;
  const index = bin.findIndex(entry => entry.lineId === genome.eliteOrigin);
  if (index < 0 || score <= bin[index].score) return false;
  bin[index] = { genome, score, lineId: genome.eliteOrigin };
  return true;
}

/** Diet bins match the population counters and fish-eating gate. */
export const DIET_BIN_EDGES = [0.33, 0.67] as const;
export const REFRESH_IMMIGRANTS = 10;
export const ELITE_BIN_MAX = 50;       // lifetime performance slots per diet
export const BROOD_BIN_MAX = 10;       // additional offspring-success slots
export const ADULT_SECONDS = 10;
export const FLORA_BIN_MAX = 20;
/** Structural diversity required for flora and same-strategy fish peers. */
export const ELITE_MIN_DISTANCE = 1.0;

/** Mid-diet values for immigrants and mutations that cross a bin boundary. */
export const DIET_BIN_CENTERS = [0.15, 0.5, 0.85] as const;

export function dietBin(diet: number): number {
  return diet <= DIET_BIN_EDGES[0] ? 0 : diet <= DIET_BIN_EDGES[1] ? 1 : 2;
}

export const FISH_SCORE_VERSION = 3;
// Small weight mutations can flip a seek bit without changing the underlying
// controller. Bound both the family of related networks and the seek pattern.
const MAX_PER_FAMILY = 3;
const MAX_PER_STRATEGY = 3;
const REFRESH_COUNT = 3;
const REFRESH_MIN_PER_DIET = 20;
const FAMILY_DISTANCE = 0.75;

/** Movement cost scales as mass × speed², and mass as length². At equal
 * effort over equal time, length × distance gives equal travel credit. */
export function travelCredit(distance: number, size: number): number {
  return distance * (size / 30);
}

/** Half credit at one store eaten, 120 E delivered to young (about a
 * typical 30 px fish's litter), two minutes alive and one adjusted width. */
export function eliteScore(f: Pick<Fish, 'foodEnergy' | 'maxEnergy' | 'offspringEnergy' | 'weightedDistance' | 'age'>): number {
  return 40 * (f.foodEnergy / (f.foodEnergy + f.maxEnergy))
    + 30 * (f.offspringEnergy / (f.offspringEnergy + 120))
    + 20 * (f.age / (f.age + 120))
    + 10 * (f.weightedDistance / (f.weightedDistance + WORLD_W));
}

/** One record per spawning parent. Only keep its genome after death, while
 * the last juveniles are still growing. Birth ages are the parent's. */
export interface Brood {
  born: number;
  survivors: number;
  fed: number;
  firstAge: number | null;
  pending: { id: number; age: number }[];
  genome: Genome | null;
}

/** Count successful young, not births or time alive. The modest speed bonus
 * depends on when a survivor was born, never on when its parent died. */
export function broodScore(b: Brood): number {
  if (!b.survivors || b.firstAge === null) return 0;
  return 50 * b.survivors / (b.survivors + 2)
    + 25 * b.survivors / b.born
    + 15 * b.fed / (b.fed + 1)
    + 10 * 30 / (30 + b.firstAge);
}

/** Old save scores lack individual measurements. Preserve ranking
 * on a conservative scale, leaving room for proven fish from this tank. */
export function legacyFishScore(score: number): number {
  return score <= 0 ? 0 : 60 * (score / (score + 4000));
}

// Test brains against the same sequence of encounters, including changes
// for delta inputs. A fresh brain avoids touching any living fish's memory.
const sensorSamples: ReadonlyArray<Record<string, number>> = [
  { energyFrac: 0.5, depth: 0.5 },
  { energyFrac: 0.1, depth: 0.1, visFood: 0.9, bearFood: -0.5, visDragonfly: 0.9, visSmallFood: 0.4, energyTrend: -0.3,
    dragonflyPresent: 1, dragonflyY: -0.5, smallFoodPresent: 1, smallFoodX: 0.4 },
  { energyFrac: 0.3, depth: 0.9, visFood: 0.8, visCover: 0.9, plantDx: 0.6, plantDy: 0.3, visPlant: 0.8, plantEdibleEnergy: 1, plantInReach: 1,
    plantPresent: 1, plantX: 0.6, plantY: 0.3, shelterPresent: 1, shelterX: -0.4 },
  { energyFrac: 0.6, depth: 0.8, visPredator: 0.9, visCover: 0.8, bearCover: -0.5, visThreat: 0.9, threatApproaching: 0.7, recentDamage: 0.5,
    threatPresent: 1, threatX: 0.5, crowdPresent: 1, crowdY: -0.4 },
  { energyFrac: 0.9, depth: 0.6, visFood: 0.4, visPredator: 0.2, visCover: 0.1, seedDx: -0.5, seedDy: 0.4,
    kinDensity: 0.8, kinHeading: -0.6, bearKin: 0.7, kinProximity: 0.8, ownSpeed: 0.8, visPrey: 0.4, visBody: 0.2,
    preyPresent: 1, preyX: -0.4, kinPresent: 1, kinY: 0.7, bodyPresent: 1, bodyY: 0.2 },
];
const encounters = sensorSamples.map(sensors => Float32Array.from(IO.fish.inputNames, name => sensors[name] ?? 0));

// Archived genomes never mutate in place. Recompute lazily after save/load.
const strategies = new WeakMap<Genome, number>();

/** Usable seek actions plus whether the fish actively bites visible food.
 * Four usable seek bits alone limit a specialist diet to 16 × 3 = 48 slots. */
export function fishStrategy(genome: Genome): number {
  const cached = strategies.get(genome);
  if (cached !== undefined) return cached;
  const brain = createBrain(genome);
  const motors = isMotorGenome(genome);
  const out = new Float32Array(motors ? IO.fish.outputs : LEGACY_FISH_IO.outputs);
  const diet = genome.traits.diet;
  let mask = 0;
  for (const inputs of encounters) {
    brain.think(inputs, out);
    if (motors) {
      // Six bits per encounter, including both axes. Classify decisions,
      // not merely which positions are available to the gates.
      mask = (mask << 6) | +(out[MOTOR.x] > 0) | (+(out[MOTOR.y] > 0) << 1)
        | (+(out[MOTOR.thrust] > 0.5) << 2) | (+(out[MOTOR.brake] > 0.5) << 3)
        | (+(out[MOTOR.bite] > 0.5) << 4) | (+(out[MOTOR.reproduce] > 0.5) << 5);
      continue;
    }
    if (out[4] > 0.5) mask |= 1;
    if (out[5] > 0.5 && diet > DIET_BIN_EDGES[0]) mask |= 2;
    if (out[6] > 0.5) mask |= 4;
    if (out[7] > 0.5 && diet < DIET_BIN_EDGES[1]) mask |= 8;
    if (out[8] > 0.5 && diet < DIET_BIN_EDGES[1]) mask |= 16;
    if (out[9] > 0.5 && diet > DIET_BIN_EDGES[0]) mask |= 32;
    if (out[2] > 0.5 && inputs[0] > 0.5) mask |= 64;
    for (let i = 10; i < out.length; i++) {
      if (out[i] > 0.5 && (i !== 15 || diet > DIET_BIN_EDGES[0])) mask |= 1 << (i - 3);
    }
  }
  strategies.set(genome, mask);
  return mask;
}

/** Require 10 seconds of observation and either a quarter-store of food or
 * both feeding and reproduction. A newborn's inherited energy isn't a meal. */
export function eligibleFish(f: Fish): boolean {
  return f.age >= 10 && f.foodEnergy > 0 && (f.offspringEnergy > 0 || f.foodEnergy >= 0.25 * f.maxEnergy);
}

/** Follow chains of minor mutations too: a grandchild can be outside the
 * founder's distance threshold but still be close to its parent. */
function extendFamily(bin: EliteEntry[], relatives: Set<number>): void {
  for (const i of relatives) {
    for (let j = 0; j < bin.length; j++) {
      if (!relatives.has(j) && compatibilityDistance(bin[i].genome, bin[j].genome) <= FAMILY_DISTANCE) relatives.add(j);
    }
  }
}

/** Screen behavioral and structural similarity independently. New slots
 * require a different response or genuinely different wiring. An improved
 * variant has to beat its own peer by a meaningful margin. */
export function admitFishElite(bin: EliteEntry[], f: Fish): boolean {
  if (!eligibleFish(f)) return false;
  return admitRankedFish(bin, f.genome, eliteScore(f), ELITE_BIN_MAX);
}

export function admitBroodElite(bin: EliteEntry[], b: Brood): boolean {
  return b.genome !== null && b.survivors > 0 && admitRankedFish(bin, b.genome, broodScore(b), BROOD_BIN_MAX);
}

function admitRankedFish(bin: EliteEntry[], genome: Genome, score: number, capacity: number): boolean {
  if (upgradeAncestor(bin, genome, score)) return true;
  const strategy = fishStrategy(genome);
  // Sparse masks: at most 50 occupants across 16,384 possible strategies.
  const counts: Record<number, number> = { [strategy]: 0 };
  const relatives = new Set<number>();
  let peer = -1;
  for (let i = 0; i < bin.length; i++) {
    const other = fishStrategy(bin[i].genome);
    counts[other] = (counts[other] ?? 0) + 1;
    const distance = compatibilityDistance(genome, bin[i].genome);
    if (distance <= FAMILY_DISTANCE) relatives.add(i);
    if (other === strategy && distance <= ELITE_MIN_DISTANCE
      && (peer < 0 || bin[i].score < bin[peer].score)) peer = i;
  }
  extendFamily(bin, relatives);
  // Don't merge two large families via a bridge genome.
  if (relatives.size > MAX_PER_FAMILY) return false;
  const crowdedFamily = relatives.size >= MAX_PER_FAMILY;
  const crowdedStrategy = counts[strategy] >= MAX_PER_STRATEGY;
  if (peer < 0 && !crowdedFamily && !crowdedStrategy && bin.length < capacity) {
    bin.push({ genome, score });
    return true;
  }
  let replace = -1;
  for (let i = 0; i < bin.length; i++) {
    const other = fishStrategy(bin[i].genome);
    if (peer >= 0 && i !== peer) continue;
    if (crowdedFamily && !relatives.has(i)) continue;
    if (crowdedStrategy && other !== strategy) continue;
    // A ten-slot archive can easily fill with ten unique strategies. Allow
    // a new strategy to trade places with a singleton without losing variety.
    if (other !== strategy && counts[other] === 1 && (capacity === ELITE_BIN_MAX || counts[strategy] > 0)) continue;
    if (replace < 0 || bin[i].score < bin[replace].score) replace = i;
  }
  if (replace < 0) return false;
  const incumbent = bin[replace];
  // Novel strategies get a lower hurdle than another variation on a winner.
  const margin = counts[strategy] === 0 && !crowdedFamily ? 1 : 4;
  if (score < incumbent.score + margin) return false;
  bin[replace] = { genome, score };
  return true;
}

function fitsFamily(bin: EliteEntry[], genome: Genome): boolean {
  const family = new Set<number>();
  for (let i = 0; i < bin.length; i++) {
    if (compatibilityDistance(bin[i].genome, genome) <= FAMILY_DISTANCE) family.add(i);
  }
  extendFamily(bin, family);
  return family.size < MAX_PER_FAMILY;
}

/** Wait for all three diets. Rank before changing scores so one slot cannot
 * be picked three times. Rotate ties on successive immigrant milestones. */
export function refreshWeakestFish(bins: EliteEntry[][], round: number, rng: Rng, tracker: InnovationTracker, broods: EliteEntry[][]): void {
  if (bins.length !== DIET_BIN_CENTERS.length || bins.some(bin => bin.length < REFRESH_MIN_PER_DIET)) return;
  for (const [diet, bin] of bins.entries()) refresh(bin, diet, REFRESH_COUNT);
  for (const [diet, bin] of broods.entries()) if (bin.length) refresh(bin, diet, 1);

  function refresh(bin: EliteEntry[], diet: number, count: number): void {
    const offset = (round * count) % bin.length;
    const slots = bin.map((_, i) => (i + offset) % bin.length);
    slots.sort((a, b) => bin[a].score - bin[b].score);
    for (const slot of slots.slice(0, count)) mutateSlot(bin, slot, diet, rng, tracker);
  }
}

function mutateSlot(bin: EliteEntry[], slot: number, diet: number, rng: Rng, tracker: InnovationTracker): void {
  const source = bin[slot].genome;
  const peers = bin.filter((_, i) => i !== slot);
  for (let attempt = 0; ; attempt++) {
    const genome = cloneGenome(source);
    delete genome.eliteOrigin; // a refreshed slot starts a new competition
    mutateGenome(genome, rng, tracker, 4);
    genome.speciesId = 0;
    genome.traits.toxicity = 0;
    if (dietBin(genome.traits.diet) !== diet) genome.traits.diet = DIET_BIN_CENTERS[diet];
    if (attempt < 12) {
      const strategy = fishStrategy(genome);
      if (peers.filter(e => fishStrategy(e.genome) === strategy).length >= MAX_PER_STRATEGY) continue;
      if (!fitsFamily(peers, genome)) continue;
    } else {
      // Even if all new strategies are crowded, retain the 4x trait and
      // appearance mutations and reuse the original controller in this slot.
      const original = cloneGenome(source);
      genome.nodes = original.nodes;
      genome.connections = original.connections;
      genome.traits.diet = source.traits.diet;
    }
    bin[slot] = { genome, score: 0 };
    return;
  }
}

/** Repair legacy archives once, keeping the strongest distinct entries first.
 * Retain original slot order for the survivors. */
export function diversifyLegacyBin(bin: EliteEntry[]): void {
  const kept: EliteEntry[] = [];
  const counts: Record<number, number> = {};
  for (const entry of [...bin].sort((a, b) => b.score - a.score)) {
    const strategy = fishStrategy(entry.genome);
    if (counts[strategy] >= MAX_PER_STRATEGY) continue;
    if (!fitsFamily(kept, entry.genome)) continue;
    if (kept.some(e => fishStrategy(e.genome) === strategy && compatibilityDistance(e.genome, entry.genome) <= ELITE_MIN_DISTANCE)) continue;
    kept.push(entry);
    counts[strategy] = (counts[strategy] ?? 0) + 1;
  }
  for (let i = bin.length - 1; i >= 0; i--) if (!kept.includes(bin[i])) bin.splice(i, 1);
}

/** Each represented strategy gets one equal share of the first-parent draw.
 * Split that share by performance among its representatives. */
export function pickFishParent(bin: EliteEntry[], fraction: number): number {
  const totals = new Map<number, number>();
  for (const e of bin) {
    const strategy = fishStrategy(e.genome);
    totals.set(strategy, (totals.get(strategy) ?? 0) + 1 + Math.max(0, e.score));
  }
  let pick = fraction * totals.size;
  for (let i = 0; i < bin.length; i++) {
    const e = bin[i];
    pick -= (1 + Math.max(0, e.score)) / totals.get(fishStrategy(e.genome))!;
    if (pick < 0) return i;
  }
  return bin.length - 1;
}

/** Plant elite score: survival, spread, stature and seed output, minus an
 *  explicit toxicity penalty — herbivory must stay a viable strategy, so a
 *  toxic genome only dominates the archive when its other merits pay for the
 *  poison it puts into every bite (−40 energy-equivalents per toxicity unit). */
export function plantEliteScore(
  age: number,
  offspring: number,
  maxHeightReached: number,
  seedsDropped: number,
  toxicity: number,
): number {
  return 1.5 * age + 30 * offspring + 0.5 * maxHeightReached + 2 * seedsDropped
    - PLANT_TOXICITY_PENALTY * toxicity;
}

/** Coral elite score: survival, spread and stature. */
export function coralEliteScore(age: number, offspring: number, maxSize: number): number {
  return 1.5 * age + 30 * offspring + 1.5 * maxSize;
}

/**
 * Diversity gate: `candidate` must be significantly different (compatibility
 * distance > ELITE_MIN_DISTANCE) from every genome already in `bin`.
 */
export function eliteIsDiverse(candidate: Genome, bin: readonly EliteEntry[]): boolean {
  for (const m of bin) {
    if (compatibilityDistance(candidate, m.genome) <= ELITE_MIN_DISTANCE) return false;
  }
  return true;
}

/**
 * Flora admission: full bins swap out their lowest-scoring member, but only
 * when the newcomer both outscores it and clears the diversity gate against
 * every current member (including the one it would replace).
 */
export function eliteAdmit(
  bin: EliteEntry[],
  candidate: Genome,
  score: number,
): boolean {
  if (upgradeAncestor(bin, candidate, score)) return true;
  if (!eliteIsDiverse(candidate, bin)) return false;
  if (bin.length < FLORA_BIN_MAX) {
    bin.push({ genome: candidate, score });
    return true;
  }
  let worst = 0;
  for (let i = 1; i < bin.length; i++) {
    if (bin[i].score < bin[worst].score) worst = i;
  }
  if (score <= bin[worst].score) return false;
  bin[worst] = { genome: candidate, score };
  return true;
}
