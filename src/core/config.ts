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
  /**
   * Round-20 herbivore plant-foraging aid: plant-specific seek/sensing range
   * for `seekPlant` locks and the `plantDx`/`plantDy` directional plant
   * sensors of plant-eating fish (diet < 0.67), extended past the shared
   * `seekRange` so grazers can sense and reach clustered stands across the
   * tank (round-19 probes: median nearest plant stem 656 px vs a 400 px seek
   * range and a ~12 px bite reach — herbivore gross intake measured 0.00 E/s).
   * Fish-prey and dragonfly seek are untouched.
   */
  plantSeekRange: number;
  /** A non-hiding fish below idleSpeedThreshold for this many seconds dies. */
  idleDeathSeconds: number;
  /** Speed (px/s, from vx/vy) under which a non-hiding fish counts as idle. */
  idleSpeedThreshold: number;
  /** Per-diet immigration floors, sharing the overall fish cap. */
  minHerbivores: number;
  minOmnivores: number;
  minCarnivores: number;
  /** Continuous minimum plant population (maintenance top-up floor, live-editable). */
  minPlants: number;
  /** Ambient-energy grid cell size in px. */
  ambientCell: number;
  /** Background worm spawn interval (ticks) and cap. */
  wormInterval: number;
  dragonflyInterval: number;
  /**
   * Master switch for background dragonfly spawning (round-19 user toggle):
   * false stops NEW background dragonflies (manual cursor spawns and existing
   * ones are unaffected — they live out their TTL or get eaten). Worms are
   * untouched. Live-editable; defaults on.
   */
  dragonflySpawns: boolean;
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
  /**
   * Fraction of basal metabolism excreted as nutrient energy (fish still pays
   * 100% basal). Round-19: 0.5 -> 0.7 — fish are the extra ground-nutrient
   * source that lifts the flora's carrying capacity from ~100 (fishless) to
   * ~120-190 plants; the fish energy budget is untouched (they pay the same
   * basal either way), only where it goes changes.
   */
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
  // Round-20 herbivore plant-foraging aid (see the field doc above): the
  // measured median nearest-stem distance is 656 px, so the plant-specific
  // sensing/seek radius must exceed it; 900 px covers a stand from most of the
  // tank while the chase surge (35 px/s) still takes ~25 s to cross, so the
  // movement cost of a far lock is paid in full.
  plantSeekRange: 900,
  idleDeathSeconds: 20,
  idleSpeedThreshold: 1,
  minHerbivores: 10,
  minOmnivores: 10,
  minCarnivores: 10,
  minPlants: 18,
  ambientCell: 32,
  wormInterval: 1200,
  // One 400 E dragonfly every 12 simulated seconds. Depleted flies expire
  // after about 95 s, keeping the surface stream below its ten-fly cap.
  dragonflyInterval: 720,
  dragonflySpawns: true,
  basal: 0.05,
  // round-14 size doubling: plant mass doubled, and basal scales with
  // mass^0.75 (1.68x) — plantBasal drops by the same factor so the burn-to-
  // income ratio per genome is unchanged (0.004 / 1.68)
  // round-19: 0.0024 -> 0.0036 (1.5x). Part of the fishless carrying-capacity
  // retune: in a dense stand shade clamps income, and upkeep is what turns a
  // clamped plant from "slowly banks a spore anyway" into "runs at ~zero
  // surplus", so the stand thins toward the nutrient/upkeep equilibrium
  // (~200 plants) instead of saturating maxPlants. Open-ground plants still
  // earn 5-13 E/s against <=0.3 E/s of upkeep, and the grazer margins of the
  // round-19 income raise are untouched (sprout income 2.2 vs upkeep ~0.1).
  plantBasal: 0.0036,
  storagePerMass: 40,
  moveCostK: 0.0005,
  drag: 0.9,
  // round-14 tuning: the doubled stands shade each other harder, so the
  // fishless flora needs a higher per-plant income to hold ~200 plants.
  // Third pass: 24 starved plant ESTABLISHMENT on the dispersal-limited seeds
  // (424242 collapsed to 49, 777777 floor-rode at 18) while seed 20261 still
  // saturated the cap — its overshoot is a DENSE-stand effect, so it is
  // braked by shade strength below, not by global income.
  photo: 30,
  // round-19: 27 -> 30. Two raises ride along: the crown term gained a 0.45
  // floor (short plants earn far more, see world.ts) and the plant brain
  // reference size moved to the new 8-input fresh size (net +~5% for evolved
  // small-brain plants). Goal: a 12 px grazer taking small bites nets +0.3 E/s
  // while a mid/tall sunlit plant regenerates faster than the grazer drains,
  // and even a floor-height sprout out-earns one small grazer. Round-19
  // two-resource model: photo income is the plant's ONLY energy source (ground
  // uptake feeds the nutrient pool instead), so this coefficient also sets how
  // fast a grazed plant recovers and how hard the shade floor starves a dense
  // stand (the death side of the nutrient-set equilibrium); the anchor gene
  // shapes placement, not the count.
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
  // round-19: 0.25 -> 0.30. The spore is the fishless fallback and stays the
  // EXPENSIVE reproduction path (~1100 E + cRepro*mass per recruit for a mid
  // plant); the fish-carried seed (80 E per drop, 75% planted) is the cheap
  // fish-assisted strategy. Under the two-resource model a spore also pays the
  // SEED_NUTRIENT_ENDOW ground-nutrient endowment, so the shared ground flux —
  // not this provision — sets the recruitment cadence (see PLANT_NUTRIENT_*
  // constants in world.ts).
  plantSporeFraction: 0.3,
  coralSpacing: 14,
  floraAnchorGap: 2,
  // plant-vs-plant anchor spacing is no longer a config constant (round-19):
  // it is the evolvable plant appearance gene `anchor` (4 + 9*gene = 4..13 px,
  // see plantAnchorGap in entities/plant.ts); corals keep floraAnchorGap 2
  // against everything so they nest between the plants
  light: 1,
  cBite: 0.4,
  cRepro: 0.25,
  cToxin: 0.05,
  kLight: 2.2,
  ambientDecay: 0.9995,
  ambientDiffuse: 0.01,
  waterSettle: 0.05,
  theta: 0.35,
  excretionFrac: 0.35,
  excretaPerMass: 0.15,
  // round-19: 0.15 -> 0.20 -> 0.6 (two-resource model). This now fills the
  // plant's NUTRIENT pool (growth/reproduction capital), not its energy, so
  // the ground flux through this coefficient is the flora's carrying
  // capacity. At 0.2 the per-plant draw (~0.07 E/s: rate*local-ground with
  // root cells drained to ~1 E) captured only ~55% of the fishless flux and
  // the stand pinned at ~65-70; 0.6 lets the roots capture ~all of the shared
  // flux, putting the equilibrium at the ~100 (fishless) / ~200 (fish)
  // flux/upkeep split. Shade remains the local density brake.
  // round-20 P1a: 0.6 -> 0.25. Ground-budget probe (tmp/round20/probe-flux,
  // dragonfly-off 20k): the fish-present flux is ~55 E/s (coral detritus 36
  // from the fish-enriched reef, fish excreta ~6.5, corpses ~3, vents ~1.6)
  // while the STEADY demand of a 250-plant stand is only ~20 E/s (upkeep
  // 0.064 E/s/plant + tissue amortization) — the stand was cap/anchor-bound,
  // not flux-bound, so only cutting the ROOT CAPTURE (not the flux) brings
  // the fish-present equilibrium under 200. Measured: uptake 0.6 -> plant
  // tails 217-244 fish-on; 0.3 -> 230/176-204; 0.25 -> dragonfly-off settle
  // 152-183 (fish 60-63, all three diet classes). Tradeoff: fishless stands
  // thin ~100-130 -> ~45-55 (height mix survives; minPlants floor 18
  // unaffected). Second pass 0.25 -> 0.2: the test-writer's end-to-end PUBLIC
  // fish-on 60k tail was still 231-246 — fish-on sits right AT the flux
  // boundary and the dragonfly-leak channel proved non-binding (coral intake
  // saturates) — so -20% capture puts the fish-on tail under 200 with margin
  // while dragonfly-off (~125-155) and fishless (~38-46, >= 30 accepted) hold.
  plantUptake: 0.2,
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
  // Round-19: 0.75 -> 1.5. Measured flow decomposition (tmp/round19
  // probe-diag, seed 20261 fishless) showed the minShade floor only binding
  // the densest clusters: avgShade 0.063 at 262 plants, photo/s 81 E/s vs
  // basal 19 E/s — the best-lit subset kept banking recruits and the stand
  // climbed to the cap. A ~2x stronger per-neighbor attenuation saturates
  // the floor near the ~100-plant fishless target instead of near the cap;
  // the floor (plantMinShade) then makes dense-stand income lose to basal.
  // Round-20 height-asymmetric shade: 1.2 -> 2.4. The asymmetry multiplies
  // every neighbor pair by the vertical factor (0 for a shorter neighbor,
  // 0.25 at equal heights), which quartered the effective equal-height brake
  // (stands climbed 78 -> 113 and the tall bin stayed thin because the
  // flux-per-plant share never left the all-short trap); doubling the base
  // strength restores the equal-height brake to 0.6 effective (half the old
  // symmetric 1.2) and doubles the tall-over-short clearing that thins
  // canopies around tall crowns.
  plantShadeStrength: 2.4,
  // Round-19 carrying-capacity brake: 0.15 -> 0.005. This clamp is what makes
  // NUTRIENTS (not anchors) set the flora's population ceiling. In a dense
  // stand every plant's shade clamps at this floor, so its photosynthetic
  // income bottoms out AT OR BELOW its basal upkeep (crownLight ~0.19 measured
  // on evolved mid stands: floor income = photo*~0.19*minShade ~ 0.03-0.07 E/s
  // vs plantBasal upkeep ~0.07-0.11 E/s) — a dense-stand plant cannot bank the
  // ~1300 E spore provision from light alone and can only fund a recruit from
  // the SHARED ground-nutrient flux (plantUptake), which the stand's own size
  // divides. Fishless that flux is vents + coral metabolism (~100-plant
  // equilibrium); fish excreta/corpses roughly double it, lifting the same
  // world toward ~200 plants with fish. (0.03 and 0.01 were probed first:
  // both still cleared basal for evolved bright-crown stands — 0.03 pinned
  // the 320 cap by 50k, 0.01 still climbed 293 by 40k — so the floor sits at
  // ~0.005 where floor income ~0.05-0.08 E/s loses to basal upkeep.) Sparse
  // stands are unclamped (shade 1) so recovery is never blocked; shade stays
  // the local density brake.
  plantMinShade: 0.025,
  growthCostK: 3,
  coralGrowthCostK: 60,
  toxBasalK: 3.0,
  toxBasalScale: 1.0,
  resBasalK: 2.5,
  resBasalScale: 0.25,
  // round-19: 0.02 -> 0.1. Under the two-resource model the ground flux IS
  // the flora's carrying capacity, so plants must be able to REACH it: at
  // 0.02 the nutrient only spread ~+-160 px from its source before ground
  // decay ate it, plants captured ~20% of the flux (measured: 1.5 E/s of
  // ~7.4 E/s fishless) and the fishless stand pinned at ~28 (the flux-limited
  // equilibrium N* ~ flux*lifespan/spore-nutrient-endow ~ 7.4*6000/400).
  // Tank-wide spread lets the roots capture ~all of the flux, putting N* at
  // ~110 fishless; fish excreta/corpses roughly double the flux -> ~200.
  groundDiffuse: 0.1,
  groundDecay: 0.9998,
  groundCell: 16,
};

/**
 * GitHub/live app config: higher population ceilings so the public tank can
 * run denser populations. Starter/floor sizes are untouched — this raises the
 * caps only, so the default ecology is unchanged. Not the test default —
 * tests and old saves depend on DEFAULT_CONFIG staying as-is.
 * Round-20 P1a: maxCorals 240 -> 30. The ground-budget probe showed coral
 * detritus is the dominant fish-amplified ground flux (coral count, not size,
 * sets it: fishless ~12 corals vs fish-on 95 at the same body sizes), and the
 * fish-on stand stayed 217-244 at a 60-reef cap. 30 is the measured point
 * (the dragonfly-off cell, same levers: settle 152-183); DEFAULT stays 60.
 */
export const PUBLIC_CONFIG: Partial<WorldConfig> = {
  maxFish: 800,
  maxPlants: 320,
  maxCorals: 30,
  maxFoods: 480,
  maxCorpses: 240,
  maxSeeds: 320,
  minHerbivores: 10,
  minOmnivores: 10,
  minCarnivores: 10,
  minPlants: 18,
};

/** Split a legacy total evenly, or proportionally scale oversized floors.
 * Assign leftover slots to the largest remainders, with stable diet ties. */
export function fitFishFloors(config: WorldConfig, legacyTotal?: number): void {
  const keys = ['minHerbivores', 'minOmnivores', 'minCarnivores'] as const;
  const weights = keys.map(key => legacyTotal === undefined ? config[key] : 1);
  const total = weights[0] + weights[1] + weights[2];
  if (legacyTotal === undefined && total <= config.maxFish) return;
  const slots = Math.min(config.maxFish, legacyTotal ?? total);
  const shares = weights.map(weight => weight * slots / total);
  let left = slots;
  for (const [i, key] of keys.entries()) {
    config[key] = Math.floor(shares[i]);
    left -= config[key];
    shares[i] -= config[key];
  }
  while (left-- > 0) {
    const i = shares.indexOf(Math.max(...shares));
    config[keys[i]]++;
    shares[i] = -1;
  }
}
