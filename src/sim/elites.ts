import { WORLD_W } from '../core/config';
import type { Fish } from '../core/types';
import { IO, type Genome } from './genome';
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

/** Diet bins: herbivore (<0.33), omnivore (0.33..0.67), carnivore (>0.67). */
export const DIET_BIN_EDGES = [0.33, 0.67] as const;
export const ELITE_BINS = 3;
export const ELITE_BIN_MAX = 20;       // genomes kept per bin
export const ELITE_PREPOPULATE = 10;   // seeded candidates per bin at construction
/** Structural diversity required when seeding archives and admitting flora. */
export const ELITE_MIN_DISTANCE = 1.0;

/** Bin centers used for prepopulated candidates (mid-diet of each class). */
export const DIET_BIN_CENTERS = [0.15, 0.5, 0.85] as const;

export function dietBin(diet: number): number {
  return diet < DIET_BIN_EDGES[0] ? 0 : diet <= DIET_BIN_EDGES[1] ? 1 : 2;
}

export const FISH_SCORE_VERSION = 2;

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
  { energyFrac: 0.2, depth: 0.1, visFood: 0.9, bearFood: -0.5 },
  { energyFrac: 0.3, depth: 0.9, visFood: 0.8, visCover: 0.9, plantDx: 0.6, plantDy: 0.3 },
  { energyFrac: 0.6, depth: 0.8, visPredator: 0.9, visCover: 0.8, bearCover: -0.5 },
  { energyFrac: 0.9, depth: 0.6, visFood: 0.4, visPredator: 0.2, visCover: 0.1, seedDx: -0.5, seedDy: 0.4 },
];
const encounters = sensorSamples.map(sensors => Float32Array.from(IO.fish.inputNames, name => sensors[name] ?? 0));

// Archived genomes never mutate in place. Recompute lazily after save/load.
const strategies = new WeakMap<Genome, number>();

/** Bit set of usable seek actions (cover, dragonfly, prey, plant, seed).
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
  }
  strategies.set(genome, mask);
  return mask;
}

/** Require 10 seconds of observation and either a quarter-store of food or
 * both feeding and reproduction. A newborn's inherited energy isn't a meal. */
export function eligibleFish(f: Fish): boolean {
  return f.age >= 10 && f.foodEnergy > 0 && (f.offspring > 0 || f.foodEnergy >= 0.25 * f.maxEnergy);
}

/** Only evaluate natural deaths. Near relatives with the same strategy
 * compete for one slot; new responses matter even with similar wiring. */
export function admitFishElite(bin: EliteEntry[], f: Fish): boolean {
  if (!eligibleFish(f)) return false;
  const score = eliteScore(f);
  const strategy = fishStrategy(f.genome);
  let closest = -1;
  let nearest = ELITE_MIN_DISTANCE;
  const counts = new Uint8Array(32);
  for (let i = 0; i < bin.length; i++) {
    const other = fishStrategy(bin[i].genome);
    counts[other]++;
    if (other !== strategy) continue;
    const distance = compatibilityDistance(f.genome, bin[i].genome);
    if (distance <= nearest) {
      closest = i;
      nearest = distance;
    }
  }
  let replace = closest;
  if (replace < 0 && bin.length < ELITE_BIN_MAX) {
    bin.push({ genome: f.genome, score });
    return true;
  }
  if (replace < 0) {
    // Keep at least one representative of each response. A newcomer can
    // displace its own strategy's champion but not another's last member.
    for (let i = 0; i < bin.length; i++) {
      const other = fishStrategy(bin[i].genome);
      if (other !== strategy && counts[other] === 1) continue;
      if (replace < 0 || bin[i].score < bin[replace].score) replace = i;
    }
  }
  if (replace < 0 || score <= bin[replace].score) return false;
  bin[replace] = { genome: f.genome, score };
  return true;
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
