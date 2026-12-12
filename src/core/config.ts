/** World and simulation tunables. All distances in source pixels. */

export const WORLD_W = 1280;
export const WORLD_H = 720;
export const TICK_HZ = 60;
export const DT = 1 / TICK_HZ;

export interface WorldConfig {
  seed: number;
  maxFish: number;
  maxPlants: number;
  maxCorals: number;
  maxFoods: number;
  maxCorpses: number;
  /** Maximum number of drifting plant seeds in flight. */
  maxSeeds: number;
  /** Continuous minimum fish population (top-up floor, live-editable). */
  minFish: number;
  /** Ambient-energy grid cell size in px. */
  ambientCell: number;
  /** Background worm spawn interval (ticks) and cap. */
  wormInterval: number;
  dragonflyInterval: number;
  /** Basal metabolism coefficient (fish; plants use plantBasal). */
  basal: number;
  /** Basal metabolism coefficient for plants (they do not swim). */
  plantBasal: number;
  /** Energy storage per unit mass. */
  storagePerMass: number;
  /** Kinetic->energy conversion coefficient (P = moveCostK * (1/eta) * 0.5 m v^2). */
  moveCostK: number;
  /** Quadratic drag coefficient. */
  drag: number;
  /** Photosynthesis coefficient. */
  photo: number;
  /** Global light level multiplier 0..1. */
  light: number;
  /** Bite transfer coefficient: max energy taken per bite = cBite * biter mass. */
  cBite: number;
  /** Reproduction cost coefficient (parent pays 2x, child starts with 1x). */
  cRepro: number;
  /** Toxicity upkeep / toxin-production coefficient. */
  cToxin: number;
  /** Light depth-attenuation constant (lightAt = exp(-kLight*y/H) * light). */
  kLight: number;
  /** Per-tick multiplicative decay of the ambient grid. */
  ambientDecay: number;
  /** Per-tick diffusion fraction toward each 4-neighbor. */
  ambientDiffuse: number;
  /** Per-tick fraction of each water cell settling into the cell directly below (bottom row keeps it). */
  waterSettle: number;
  /** Vision FOV half-angle (rad). */
  theta: number;
  /** Fraction of basal metabolism excreted as nutrient energy (fish still pays 100% basal). */
  excretionFrac: number;
  /** Accumulated excreta per unit mass that triggers evacuation into the ground grid. */
  excretaPerMass: number;
  /** Plant ambient-nutrient uptake coefficient at the root. */
  plantUptake: number;
  /** Coral filter-feeding uptake coefficient (fraction of local water energy taken per second). */
  coralUptake: number;
  /** Plant shading neighbor radius in px (crowded plants shade each other's crowns). */
  plantShadeRadius: number;
  /** Shading strength: how much each neighbor's height attenuates light. */
  plantShadeStrength: number;
  /** Lower clamp for the shade factor (a plant never gets less than this light share). */
  plantMinShade: number;
  /** Plant growth cost per px = growthCostK * (photosynthesis factors at the crown) (see world.ts). */
  growthCostK: number;
  /** Coral growth cost per px = coralGrowthCostK * (marginal water-uptake benefit per px). */
  coralGrowthCostK: number;
  /** Reproduction energy threshold floor/span as a fraction of maxEnergy, per kind. */
  plantReproLo: number;
  plantReproSpan: number;
  coralReproLo: number;
  coralReproSpan: number;
  /** Coral larva crowding: larvae are skipped while this many corals sit within the radius. */
  coralCrowdRadius: number;
  coralCrowdLimit: number;
  /**
   * Water-depletion gate: a larva may only settle where its own water cell
   * holds at least this much ambient energy, so larvae are not dropped into
   * cells that cannot feed them.
   */
  coralWaterMin: number;
  /**
   * Growth water gate: a coral only grows (permanent size, permanent basal
   * cost) while its local cell holds at least this much ambient energy, so
   * the reef does not grow big bodies into pulse-fed cells it cannot sustain.
   */
  coralGrowthWaterMin: number;
  /** Larva provisioning multiplier on the cRepro child energy (parent pays 2x). */
  coralLarvaEnergy: number;
  /** Coral reproduction cooldown in ticks (slower than the shared REPRO_COOLDOWN damps pulses). */
  coralReproCooldown: number;
  /** Spore provision as a fraction of the child's maxEnergy (parent pays it + cRepro*mass). */
  plantSporeFraction: number;
  /** Minimum floor distance between corals: larvae skip settlements any closer. */
  coralSpacing: number;

  /** Exponential basal-cost curve steepness for toxicity/resistance. */
  toxBasalK: number;
  /** Basal-cost multiplier scale for toxicity (at toxicity 1). */
  toxBasalScale: number;
  /** Exponential basal-cost curve steepness for resistance (separate from toxin). */
  resBasalK: number;
  /** Basal-cost multiplier scale for resistance (at resistance 1). */
  resBasalScale: number;
  /** Per-tick fraction of each ground-grid cell diffused toward each horizontal neighbor. */
  groundDiffuse: number;
  /** Per-tick retention fraction of the ground grid (same convention as ambientDecay: 1 = nothing lost). */
  groundDecay: number;
  /** Ground-grid column width in px. */
  groundCell: number;
}

export const DEFAULT_CONFIG: WorldConfig = {
  seed: 12345,
  maxFish: 200,
  maxPlants: 80,
  maxCorals: 60,
  maxFoods: 120,
  maxCorpses: 60,
  maxSeeds: 80,
  minFish: 30,
  ambientCell: 16,
  wormInterval: 1200,
  dragonflyInterval: 240,
  basal: 0.05,
  plantBasal: 0.004,
  storagePerMass: 40,
  moveCostK: 0.0005,
  drag: 0.9,
  photo: 17,
  plantReproLo: 0.04,
  plantReproSpan: 0.1,
  coralReproLo: 0.1,
  coralReproSpan: 0.2,
  coralCrowdRadius: 64,
  coralCrowdLimit: 4,
  coralWaterMin: 0.1,
  coralGrowthWaterMin: 0.3,
  coralLarvaEnergy: 4,
  coralReproCooldown: 1800,
  plantSporeFraction: 0.5,
  coralSpacing: 24,
  light: 1,
  cBite: 0.4,
  cRepro: 0.25,
  cToxin: 0.05,
  kLight: 2.2,
  ambientDecay: 0.9995,
  ambientDiffuse: 0.01,
  waterSettle: 0.05,
  theta: 0.35,
  excretionFrac: 0.5,
  excretaPerMass: 0.15,
  plantUptake: 0.1,
  coralUptake: 6,
  plantShadeRadius: 64,
  plantShadeStrength: 0.57,
  plantMinShade: 0.15,
  growthCostK: 3,
  coralGrowthCostK: 60,
  toxBasalK: 3.0,
  toxBasalScale: 1.0,
  resBasalK: 2.5,
  resBasalScale: 0.25,
  groundDiffuse: 0.02,
  groundDecay: 0.9998,
  groundCell: 8,
};
