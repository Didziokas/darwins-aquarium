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
  /** Continuous minimum plant population (maintenance top-up floor, live-editable). */
  minPlants: number;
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
  minPlants: 18,
  ambientCell: 32,
  wormInterval: 1200,
  dragonflyInterval: 240,
  basal: 0.05,
  // round-14 size doubling: plant mass doubled, and basal scales with
  // mass^0.75 (1.68x) — plantBasal drops by the same factor so the burn-to-
  // income ratio per genome is unchanged (0.004 / 1.68)
  plantBasal: 0.0024,
  storagePerMass: 40,
  moveCostK: 0.0005,
  drag: 0.9,
  // round-14 tuning: the doubled stands shade each other harder, so the
  // fishless flora needs a higher per-plant income to hold ~200 plants.
  // Third pass: 24 starved plant ESTABLISHMENT on the dispersal-limited seeds
  // (424242 collapsed to 49, 777777 floor-rode at 18) while seed 20261 still
  // saturated the cap — its overshoot is a DENSE-stand effect, so it is
  // braked by shade strength below, not by global income.
  photo: 27,
  plantReproLo: 0.04,
  plantReproSpan: 0.1,
  // coral establishment pass: healthy residents equilibrate at 0.1-0.3 energy
  // (intake ~= upkeep), right AT the old 0.1..0.3 repro window — the energy
  // gate rejected them forever and larvae almost never spawned (8 spawns in
  // 30k). The window moves down, mirroring the plantReproLo treatment.
  coralReproLo: 0.05,
  coralReproSpan: 0.1,
  // round-14: kept at 64 (the doubled bodies reach the valve sooner at the
  // same radius, so the effective crowding doubled without touching the knob)
  coralCrowdRadius: 64,
  // round-14: the valve is what sets a DENSE reef's equilibrium (corals sit
  // on a 1-D shoreline, so limit 8 within 64px packs a stand at ~16-21px
  // spacing — seed 20261 saturated ~118 corals, far above the 35-70 band).
  // Limit 3 brakes only saturated reefs (sparse reefs of 6-35 residents sit
  // well under ~2.4 expected neighbors within the radius and never bind).
  coralCrowdLimit: 3,
  // establishment pass: the settlement gates floor-rode the fishless reef at
  // MIN_CORALS (long-lived residents, larvae that never settle) — looser
  // water/spacing gates let larvae establish into a real stand
  coralWaterMin: 0.04,
  // growth gate: a settled juvenile in a well-fed cell must be allowed to
  // grow — intake scales with size, so growth is how a juvenile escapes the
  // starvation bottleneck. Round-14: raised from 0.15 so only richly fed
  // cells fund permanent size — doubled bodies burn 2.8x, and stands of many
  // SMALL corals hold more residents than a few giants on the same flux.
  coralGrowthWaterMin: 0.22,
  // provisioning pass: settled larvae start near-starved and die before their
  // filter intake ramps up — a real provision bank lets juveniles grow through
  // the bottleneck; the cooldown stays long (1800) because with the lowered
  // repro window a fast valve boom-busts the water budget (cCV 0.24 at 900)
  coralLarvaEnergy: 12,
  // round-14: 1800 -> 1000. Doubled bodies reproduce from a quadrupled pool,
  // so the wall-clock cooldown doubles implicitly; 1000 ticks keeps the
  // larvae-per-resident cadence of the old ~50-stand target.
  coralReproCooldown: 1000,
  plantSporeFraction: 0.25,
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
  plantUptake: 0.15,
  // coral establishment pass: the fishless reef was vent-input-limited at ~3
  // residents running at 0.01-0.3 energy (starving out after ~100 s) — a
  // stronger filter intake lifts the water-budget carrying capacity; plants
  // are untouched (they photosynthesize from light and feed on the ground grid)
  // round-14 tuning: doubled coral bodies quadrupled their energy pools and
  // burn; a stronger filter intake lets the reef capture more of each pulsed
  // feed (dragonfly/worm decay + vents) before it diffuses away. Third pass:
  // 31 collapsed the marginal 424242 reef to the floor, so 34 is restored —
  // dense-reef overshoot is braked by the crowd valve below instead.
  coralUptake: 34,
  // round-14: 64 -> 48 — the doubled canopies overlap the old radius much
  // sooner, so a 200-plant stand was shade-floor-bound at ~50; the tighter
  // radius restores the old relative spacing
  plantShadeRadius: 48,
  // round-14 fifth pass: the pass-3 pair (0.75/0.15) was the best fishless
  // point (20261 at 282/106, off the cap); the establishment failures it
  // caused on the sparse seeds are addressed by the density-dependent
  // recruitment aid in world.ts, not by more global income knobs
  plantShadeStrength: 0.75,
  // lowered from 0.25 (third pass): the clamp keeps a shaded plant alive, but
  // a lower clamp lets a saturated stand thin itself toward the band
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
  minPlants: 18,
};
