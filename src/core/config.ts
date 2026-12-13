/** World and simulation tunables. All distances in source pixels. */

export const WORLD_W = 2560;
export const WORLD_H = 1440;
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
  /** Master switch for elite-archive spawning (see the per-type toggles). */
  eliteSpawning: boolean;
  /** Genome-less fish spawns draw recombined archive elites when on. */
  eliteFish: boolean;
  /** Genome-less plant spawns draw recombined archive elites when on. */
  elitePlants: boolean;
  /** Genome-less coral spawns draw recombined archive elites when on. */
  eliteCorals: boolean;
  /** Max target distance in px for all seek behaviors (no target in range: no chase). */
  seekRange: number;
  /** A non-hiding fish below idleSpeedThreshold for this many seconds dies. */
  idleDeathSeconds: number;
  /** Speed (px/s, from vx/vy) under which a non-hiding fish counts as idle. */
  idleSpeedThreshold: number;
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
  /** Minimum anchor-x gap between ANY two flora (plants and corals share the ground). */
  floraAnchorGap: number;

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
  eliteSpawning: true,
  eliteFish: true,
  elitePlants: true,
  eliteCorals: true,
  // 2x the old 200: all seek behaviors range-gate at this on the 2x tank.
  seekRange: 400,
  idleDeathSeconds: 20,
  idleSpeedThreshold: 1,
  minFish: 30,
  ambientCell: 32,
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
  // coral establishment pass: healthy residents equilibrate at 0.1-0.3 energy
  // (intake ~= upkeep), right AT the old 0.1..0.3 repro window — the energy
  // gate rejected them forever and larvae almost never spawned (8 spawns in
  // 30k). The window moves down, mirroring the plantReproLo treatment.
  coralReproLo: 0.05,
  coralReproSpan: 0.1,
  coralCrowdRadius: 64,
  // raised from 4: with the looser repro window the reef boom-busts
  // (cCV 0.24) because the crowd valve trips before spawning damps naturally
  coralCrowdLimit: 6,
  // establishment pass: the settlement gates floor-rode the fishless reef at
  // MIN_CORALS (long-lived residents, larvae that never settle) — looser
  // water/spacing gates let larvae establish into a real stand
  coralWaterMin: 0.04,
  // growth gate down too: a settled juvenile in a moderately-fed cell
  // (0.15..0.3 ambient) must be allowed to grow — intake scales with size,
  // so growth is how a juvenile escapes the starvation bottleneck
  coralGrowthWaterMin: 0.15,
  // provisioning pass: settled larvae start near-starved and die before their
  // filter intake ramps up — a real provision bank lets juveniles grow through
  // the bottleneck; the cooldown stays long (1800) because with the lowered
  // repro window a fast valve boom-busts the water budget (cCV 0.24 at 900)
  coralLarvaEnergy: 12,
  coralReproCooldown: 1800,
  plantSporeFraction: 0.5,
  coralSpacing: 14,
  floraAnchorGap: 2,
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
  // coral establishment pass: the fishless reef was vent-input-limited at ~3
  // residents running at 0.01-0.3 energy (starving out after ~100 s) — a
  // stronger filter intake lifts the water-budget carrying capacity; plants
  // are untouched (they photosynthesize from light and feed on the ground grid)
  coralUptake: 14,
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
  groundCell: 16,
};

/**
 * GitHub/live app config: 4x the DEFAULT_CONFIG population ceilings so the
 * public tank can run denser populations. Starter/floor sizes are untouched —
 * this raises the caps only, so the default ecology is unchanged. Not the
 * test default — tests and old saves depend on DEFAULT_CONFIG staying as-is.
 */
export const PUBLIC_CONFIG: Partial<WorldConfig> = {
  maxFish: 800,
  maxPlants: 320,
  maxCorals: 240,
  maxFoods: 480,
  maxCorpses: 240,
  maxSeeds: 320,
  minFish: 30,
};
