import type { Genome } from './genome';
import { compatibilityDistance } from './brain/species';

/**
 * Elite archive: per-diet-class hall of fame used to seed new fish (manual
 * spawns, immigrants, maintenance floors) so the population stays behaviorally
 * diverse instead of descending from whatever genome happened to spawn first.
 * Entry is performance-gated (score below) and diversity-gated (NEAT
 * compatibility distance), one bin per diet class.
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
/** A genome joins a bin only if it is at least this far from every member. */
export const ELITE_MIN_DISTANCE = 1.0;

/** Bin centers used for prepopulated candidates (mid-diet of each class). */
export const DIET_BIN_CENTERS = [0.15, 0.5, 0.85] as const;

export function dietBin(diet: number): number {
  return diet < DIET_BIN_EDGES[0] ? 0 : diet <= DIET_BIN_EDGES[1] ? 1 : 2;
}

/**
 * Elite score: food energy and offspring dominate (what a fish did), distance
 * and age tie-break (exploration and survival).
 */
export function eliteScore(
  foodEnergy: number,
  offspring: number,
  distance: number,
  age: number,
): number {
  return 4 * foodEnergy + 60 * offspring + 0.01 * distance + 0.5 * age;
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
 * Insert or replace: full bins swap out their lowest-scoring member, but only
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
