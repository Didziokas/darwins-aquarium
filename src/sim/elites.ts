import { WORLD_W } from '../core/config';
import type { Fish } from '../core/types';
import { cloneGenome, IO, type Genome, type InnovationTracker } from './genome';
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
}

/** Diet bins match the population counters and fish-eating gate. */
export const DIET_BIN_EDGES = [0.33, 0.67] as const;
export const ELITE_BINS = 3;
export const ELITE_BIN_MAX = 20;       // genomes kept per bin
export const ELITE_PREPOPULATE = 10;   // seeded candidates per bin at construction
/** Structural diversity required when seeding archives and admitting flora. */
export const ELITE_MIN_DISTANCE = 1.0;

/** Bin centers used for prepopulated candidates (mid-diet of each class). */
export const DIET_BIN_CENTERS = [0.15, 0.5, 0.85] as const;

export function dietBin(diet: number): number {
  return diet <= DIET_BIN_EDGES[0] ? 0 : diet <= DIET_BIN_EDGES[1] ? 1 : 2;
}

export const FISH_SCORE_VERSION = 2;
// Small weight mutations can flip a seek bit without changing the underlying
// controller. Bound both the family of related networks and the seek pattern.
const MAX_PER_FAMILY = 3;
const MAX_PER_STRATEGY = 3;
const FAMILY_DISTANCE = 0.75;

/** Diminishing returns keep any one metric from dominating. Half credit at
 * one full energy store eaten, one two-fish litter, two minutes alive and
 * one tank width travelled. The four components total at most 100. */
export function eliteScore(f: Pick<Fish, 'foodEnergy' | 'maxEnergy' | 'offspring' | 'distance' | 'age'>): number {
  return 40 * (f.foodEnergy / (f.foodEnergy + f.maxEnergy))
    + 30 * (f.offspring / (f.offspring + 2))
    + 20 * (f.age / (f.age + 120))
    + 10 * (f.distance / (f.distance + WORLD_W));
}

/** Baked and old save scores lack individual measurements. Preserve ranking
 * on a conservative scale, leaving room for proven fish from this tank. */
export function legacyFishScore(score: number): number {
  return score <= 0 ? 0 : 60 * (score / (score + 4000));
}

// Test brains against the same sequence of encounters, including changes
// for delta inputs. A fresh brain avoids touching any living fish's memory.
const sensorSamples: ReadonlyArray<Record<string, number>> = [
  { energyFrac: 0.5, depth: 0.5 },
  { energyFrac: 0.1, depth: 0.1, visFood: 0.9, bearFood: -0.5 },
  { energyFrac: 0.3, depth: 0.9, visFood: 0.8, visCover: 0.9, plantDx: 0.6, plantDy: 0.3 },
  { energyFrac: 0.6, depth: 0.8, visPredator: 0.9, visCover: 0.8, bearCover: -0.5 },
  { energyFrac: 0.9, depth: 0.6, visFood: 0.4, visPredator: 0.2, visCover: 0.1, seedDx: -0.5, seedDy: 0.4 },
];
const encounters = sensorSamples.map(sensors => Float32Array.from(IO.fish.inputNames, name => sensors[name] ?? 0));

// Archived genomes never mutate in place. Recompute lazily after save/load.
const strategies = new WeakMap<Genome, number>();

/** Bit set of usable seek actions (cover, dragonfly, prey, plant, seed, bodies).
 * These are response probes, not a count of connections or a color bonus. */
export function fishStrategy(genome: Genome): number {
  const cached = strategies.get(genome);
  if (cached !== undefined) return cached;
  const brain = createBrain(genome);
  const out = new Float32Array(IO.fish.outputs);
  const diet = genome.traits.diet;
  let mask = 0;
  for (const inputs of encounters) {
    brain.think(inputs, out);
    if (out[4] > 0.5) mask |= 1;
    if (out[5] > 0.5 && diet > DIET_BIN_EDGES[0]) mask |= 2;
    if (out[6] > 0.5) mask |= 4;
    if (out[7] > 0.5 && diet < DIET_BIN_EDGES[1]) mask |= 8;
    if (out[8] > 0.5 && diet < DIET_BIN_EDGES[1]) mask |= 16;
    if (out[9] > 0.5 && diet > DIET_BIN_EDGES[0]) mask |= 32;
  }
  strategies.set(genome, mask);
  return mask;
}

/** Require 10 seconds of observation and either a quarter-store of food or
 * both feeding and reproduction. A newborn's inherited energy isn't a meal. */
export function eligibleFish(f: Fish): boolean {
  return f.age >= 10 && f.foodEnergy > 0 && (f.offspring > 0 || f.foodEnergy >= 0.25 * f.maxEnergy);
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
  const score = eliteScore(f);
  const strategy = fishStrategy(f.genome);
  const counts = new Uint8Array(64);
  const relatives = new Set<number>();
  let peer = -1;
  for (let i = 0; i < bin.length; i++) {
    const other = fishStrategy(bin[i].genome);
    counts[other]++;
    const distance = compatibilityDistance(f.genome, bin[i].genome);
    if (distance <= FAMILY_DISTANCE) relatives.add(i);
    if (other === strategy && distance <= ELITE_MIN_DISTANCE
      && (peer < 0 || bin[i].score < bin[peer].score)) peer = i;
  }
  extendFamily(bin, relatives);
  // Don't merge two large families via a bridge genome.
  if (relatives.size > MAX_PER_FAMILY) return false;
  const crowdedFamily = relatives.size >= MAX_PER_FAMILY;
  const crowdedStrategy = counts[strategy] >= MAX_PER_STRATEGY;
  if (peer < 0 && !crowdedFamily && !crowdedStrategy && bin.length < ELITE_BIN_MAX) {
    bin.push({ genome: f.genome, score });
    return true;
  }
  let replace = -1;
  for (let i = 0; i < bin.length; i++) {
    const other = fishStrategy(bin[i].genome);
    if (peer >= 0 && i !== peer) continue;
    if (crowdedFamily && !relatives.has(i)) continue;
    if (crowdedStrategy && other !== strategy) continue;
    if (other !== strategy && counts[other] === 1) continue;
    if (replace < 0 || bin[i].score < bin[replace].score) replace = i;
  }
  if (replace < 0) return false;
  const incumbent = bin[replace];
  // Novel strategies get a lower hurdle than another variation on a winner.
  const margin = counts[strategy] === 0 && !crowdedFamily ? 1 : 4;
  if (score < incumbent.score + margin) return false;
  bin[replace] = { genome: f.genome, score };
  return true;
}

/** Starter genomes already pass the stricter pairwise wiring gate. */
export function admitFishFounder(bin: EliteEntry[], genome: Genome, score: number): boolean {
  const strategy = fishStrategy(genome);
  if (bin.filter(e => fishStrategy(e.genome) === strategy).length >= MAX_PER_STRATEGY) return false;
  return eliteAdmit(bin, genome, score);
}

function fitsFamily(bin: EliteEntry[], genome: Genome): boolean {
  const family = new Set<number>();
  for (let i = 0; i < bin.length; i++) {
    if (compatibilityDistance(bin[i].genome, genome) <= FAMILY_DISTANCE) family.add(i);
  }
  extendFamily(bin, family);
  return family.size < MAX_PER_FAMILY;
}

/** Rotate ties across all three diets. Mutate a copy: an archive entry can
 * share its genome with the species registry or a saved founder. */
export function refreshWeakestFish(bins: EliteEntry[][], round: number, rng: Rng, tracker: InnovationTracker): void {
  const tied: { bin: EliteEntry[]; slot: number; diet: number }[] = [];
  let lowest = Infinity;
  for (const [diet, bin] of bins.entries()) {
    for (const [slot, entry] of bin.entries()) {
      if (entry.score > lowest) continue;
      if (entry.score < lowest) tied.length = 0;
      lowest = entry.score;
      tied.push({ bin, slot, diet });
    }
  }
  if (!tied.length) return;
  const { bin, slot, diet } = tied[round % tied.length];
  const source = bin[slot].genome;
  const peers = bin.filter((_, i) => i !== slot);
  for (let attempt = 0; ; attempt++) {
    const genome = cloneGenome(source);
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
  const counts = new Uint8Array(64);
  for (const entry of [...bin].sort((a, b) => b.score - a.score)) {
    const strategy = fishStrategy(entry.genome);
    if (counts[strategy] >= MAX_PER_STRATEGY) continue;
    if (!fitsFamily(kept, entry.genome)) continue;
    if (kept.some(e => fishStrategy(e.genome) === strategy && compatibilityDistance(e.genome, entry.genome) <= ELITE_MIN_DISTANCE)) continue;
    kept.push(entry);
    counts[strategy]++;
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
    - 40 * toxicity;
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
 * Starter and flora admission: full bins swap out their lowest-scoring member, but only
 * when the newcomer both outscores it and clears the diversity gate against
 * every current member (including the one it would replace).
 */
export function eliteAdmit(
  bin: EliteEntry[],
  candidate: Genome,
  score: number,
): boolean {
  if (!eliteIsDiverse(candidate, bin)) return false;
  if (bin.length < ELITE_BIN_MAX) {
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
