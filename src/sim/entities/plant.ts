import type { Plant } from '../../core/types';
import type { Rng } from '../../core/rng';
import type { Genome } from '../genome';
import { createBrain } from '../brain/brain';

/** Plant max height from the bushiness gene: 80..360 px (doubled from 40..180). */
export function plantMaxHeight(bushiness: number): number {
  return 80 + bushiness * 280;
}

/**
 * Plant anchor spacing from the evolvable anchor gene (round-19): 4 + 9*gene
 * = 4..13 px minimum x distance this plant's genome requires between its own
 * anchor and any other plant anchor (per-pair: an anchor is free for a
 * candidate when its distance to every resident plant clears
 * max(candidate gap, resident gap), so both strains' space needs are
 * respected). Corals keep the fixed 2 px floraAnchorGap against everything,
 * so they still nest between plants. The gene is heritable and mutable like
 * any appearance gene; fish and corals ignore it.
 */
export function plantAnchorGap(anchor: number | undefined): number {
  return 4 + (anchor ?? 0.5) * 9;
}

/** Plant energy pool from max height (2x the old 8*maxHeight flora scale-match). */
export function plantMaxEnergy(maxHeight: number): number {
  return 16 * maxHeight;
}

/**
 * Plant ground-nutrient pool from max height (round-19 two-resource model):
 * half the energy pool, so the ground-nutrient flux (not light) governs how
 * much growth and reproduction the stand can fund. Centralized next to
 * plantMaxEnergy so world.ts and persistence cannot drift.
 */
export function plantMaxNutrient(maxHeight: number): number {
  return plantMaxEnergy(maxHeight) * 0.5;
}

export function makePlant(id: number, x: number, y: number, genome: Genome, rng: Rng): Plant {
  const maxHeight = plantMaxHeight(genome.appearance.bushiness);
  const height = maxHeight * 0.4;
  const maxEnergy = plantMaxEnergy(maxHeight);
  const nutrientMax = plantMaxNutrient(maxHeight);
  return {
    id,
    kind: 'plant',
    x, y,
    height,
    maxHeight,
    energy: maxEnergy * 0.5,
    maxEnergy,
    // fresh spawns start half-banked (mirrors the energy pool); spore/seed
    // children override this with their (smaller) establishment endowment
    nutrient: nutrientMax * 0.5,
    nutrientMax,
    age: 0,
    // 10x the previous range (360-900 s -> 3600-9000 s) per user request.
    lifespan: 3600 + genome.traits.lifespan * 5400,
    foliageRadius: 4 + height * 0.25,
    genome,
    brain: createBrain(genome),
    out: new Float32Array(4),
    cooldown: 0,
    seedCooldown: 0,
    toxicity: genome.traits.toxicity,
    swayPhase: rng.float(0, Math.PI * 2),
    offspring: 0,
    maxHeightReached: height,
    seedsDropped: 0,
  };
}
