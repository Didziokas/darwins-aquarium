import type { GroundGrid, Plant } from '../../core/types';
import { hash32, type Rng } from '../../core/rng';
import { TICK_HZ } from '../../core/config';
import type { Genome } from '../genome';
import { createBrain } from '../brain/brain';
import { groundAdd } from '../energy';

export const PLANT_STARVATION_TICKS = 10 * TICK_HZ;
// Rebuild one nutrient unit before resuming growth. Otherwise the first tiny
// uptake can reset the clock and be spent on growth again in the same tick.
export const PLANT_RECOVERY_RESERVE = 1;

/** Root competition ramps up over the 50 plants before the target, then
 * continues rising. The editable population maximum is a separate limit. */
export const PLANT_SOFT_LIMIT = 180;
export function rootPressure(count: number): number {
  const load = Math.max(0, 1 + (count - PLANT_SOFT_LIMIT) / 50);
  return load * load;
}

/** Only built height earns a canopy advantage. */
export function canopyShare(height: number): number {
  return Math.min(1, Math.max(0, (height - 80) / 160));
}

const ROOT_FOOD = 0.10;
const ROOT_DAMAGE = 0.30;

function exposedEnergy(p: Plant): number {
  return Math.max(0, p.energy - 0.04 * canopyShare(p.height) * p.maxEnergy);
}

/** Sensors see only the edible portion of the bite. */
export function plantBiteEnergy(p: Plant, mouthful: number): number {
  if (p.energy <= 0) return 0;
  const exposed = exposedEnergy(p);
  if (exposed >= mouthful) return mouthful;
  return Math.min(p.energy, exposed + ROOT_FOOD * (mouthful - exposed));
}

/** Exposed tissue is fully edible. Of the remaining bite, roots lose 30%,
 * feeding the grazer first and returning only actual debris to the soil. */
export function grazePlant(p: Plant, mouthful: number, ground: GroundGrid): number {
  if (p.energy <= 0) return 0;
  const exposed = exposedEnergy(p);
  if (exposed >= mouthful) {
    p.energy -= mouthful;
    return mouthful;
  }
  const remaining = mouthful - exposed;
  const food = Math.min(p.energy, exposed + ROOT_FOOD * remaining);
  const damage = Math.min(p.energy, exposed + ROOT_DAMAGE * remaining);
  p.energy -= damage;
  if (damage > food) groundAdd(ground, p.x, damage - food);
  return food;
}

/** Root establishment has a fixed component even for the smallest strains.
 * These nutrients are spent by the parent, not handed to the child. */
export function propagationCost(plant: Plant, count: number): number {
  const pressure = rootPressure(count);
  if (!pressure) return 0;
  return pressure * (72 + (0.48 - 0.1 * canopyShare(plant.height)) * plant.nutrientMax);
}

/** Seconds until the first spore or seed is allowed. Stagger the initial
 * stand without consuming simulation RNG. ID and age survive save/load. */
export function plantMaturityRemaining(p: Plant): number {
  if (p.age >= 60) return 0;
  const ticks = 30 * TICK_HZ + hash32(p.id, 0x706c) % (30 * TICK_HZ);
  return Math.max(0, ticks - Math.round(p.age * TICK_HZ)) / TICK_HZ;
}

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
    starvationTicks: 0,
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
