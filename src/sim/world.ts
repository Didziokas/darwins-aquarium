import { DT, DEFAULT_CONFIG, fitFishFloors, TICK_HZ, WORLD_H, WORLD_W } from '../core/config';
import type { WorldConfig } from '../core/config';
import type {
  AmbientGrid, CarriedSeed, Coral, Corpse, Fish, Food, GroundGrid, Plant, Seed, Vent, WorldStats,
} from '../core/types';
import { hash32, makeRng } from '../core/rng';
import { canSpot } from './spotting';
import type { Rng } from '../core/rng';
import {
  IO, makeInnovationTracker, MOTOR, POSITION_START, HEADING_START,
} from './genome';
import type { AppearanceGenes, Genome, InnovationTracker } from './genome';
import {
  bootstrapGenome, cloneGenome, crossoverGenomes, mutateGenome, offspringGenome, relatedWithin,
} from './genetics';
import {
  ADULT_SECONDS, BROOD_BIN_MAX, ELITE_BIN_MAX, admitBroodElite,
  DIET_BIN_CENTERS, admitFishElite, coralEliteScore, decayEliteScores, dietBin, eliteAdmit, pickFishParent, plantEliteScore,
  FISH_REFRESH_TICKS, refreshFishBins, travelCredit,
} from './elites';
import type { Brood, EliteEntry } from './elites';
import { SpeciesRegistry } from './brain/species';
import { discardPlantMutation } from './brain/mutation';
import type { SpeciesRosterEntry } from './brain/species';
import { makeCoral } from './entities/coral';
import { adultFishSize, makeFish } from './entities/fish';
import {
  canopyShare, grazePlant, makePlant, plantAnchorGap, plantBiteEnergy, plantMaturityRemaining, plantMaxEnergy, plantMaxHeight, plantMaxNutrient,
  propagationCost, rootPressure,
  PLANT_RECOVERY_RESERVE, PLANT_STARVATION_TICKS,
} from './entities/plant';
import { DRAGONFLY_DECAY, DRAGONFLY_DEPLETED, makeDragonfly, makeWorm } from './entities/food';
import { integrateFish, SpatialHash, StemIndex, wrapAngle } from './physics';
import {
  biteMeal, CORPSE_TISSUE_CAP, CREDIT_TICKS, feedingTicks, fishReach, fundTissue, grazingCost,
  healthThreshold, killStoreShare, PREY_FOCUS_TICKS, shareKill, wound,
} from './feeding';
import { applyVentLift, VENT_HALF_WIDTH } from './vent';
import {
  ambientAdd, ambientAt, basalCost, basalMultiplier, fishBasalCost, groundAdd, groundAt, lightAt, moveCost,
} from './energy';
import { groundY as groundYOf, makeTerrain } from './terrain';
import type { Terrain } from './terrain';

const TAU = Math.PI * 2;

// Output indices within IO[type].outputNames.
const OUT_GROW = 0;
const OUT_FISH_BITE = 2;
const OUT_FISH_REPRO = 3;
const OUT_FISH_SEEK = 4;
const OUT_FISH_DRAGON = 5;
const OUT_FISH_PREY = 6;
const OUT_FISH_PLANT = 7;
const OUT_FISH_SEED = 8;
const OUT_FISH_BODIES = 9;
const FLEE = 10, SEEK_KIN = 11, ALIGN_KIN = 12, AVOID_CROWD = 13;
const SEEK_MATE = 14, SEEK_SMALL = 15, BRAKE = 16;
const OUT_PLANT_REPRO = 1;
const OUT_PLANT_TOXIN = 2;
const OUT_PLANT_SEED = 3;
const OUT_CORAL_LARVAE = 1;
const OUT_CORAL_STING = 2;

/** A threat must be capable of eating this fish. Size alone is not a diet. */
function threatens(f: Fish, other: Fish): boolean {
  return other.id !== f.parentId && canEatFish(other.genome.traits.diet)
    && other.energy > 0 && other.wounds < healthThreshold(other);
}
// Diet gene thresholds: plants are edible below DIET_PLANT_MAX, fish prey above DIET_PREY_MIN.
const DIET_PLANT_MAX = 0.67;
const DIET_PREY_MIN = 0.33;
// Diet gates: what a fish may eat at all (findEdible, auto-bite, passive paths).
const canEatPlant = (diet: number): boolean => diet < DIET_PLANT_MAX;
const canEatFish = (diet: number): boolean => diet > DIET_PREY_MIN;
const canEatFood = (diet: number): boolean => diet > DIET_PREY_MIN; // worms + dragonflies
const canEatSeed = (diet: number): boolean => diet < DIET_PLANT_MAX;
// Worms, dragonflies, seeds and coral. Plants have a shared mouthful size.
const dietGainScale = (diet: number): number =>
  diet > DIET_PREY_MIN && diet <= DIET_PLANT_MAX ? 0.5 : 1;
// Omnivores grazing during a successful strike on exposed prey in thin foliage.
const PLANT_COLLATERAL = 0.25;
// Plant bite drain for both diets, as a fraction of the standard transfer: a
// grazed plant must still be able to bank the spore provision
// (plantSporeFraction * childMaxEnergy) or recruitment stops and the stand can
// only ride the maintenance floor forever. Fishless worlds are unaffected
// (nothing bites plants there).
const PLANT_GRAZE_SCALE = 0.6;
const MATE_ENERGY_FRACTION = 0.5;
const NEIGHBOR_DENSITY_NORM = 10; // this many neighbors in range saturates the input at 1
const CROWDING_NORM = 5;          // this many same-kind neighbors saturate crowding at 1
const REPRO_COOLDOWN = 600;
// Round-20 overflow reproduction: when an eating gain would push a fish past
// maxEnergy, the overflow funds ONE mutated child instead of being clamped
// away (energy-conserving: the parent keeps the share that fits, the child
// banks the overflow, and the parent tops up any shortfall to the child's
// minimum endowment). AUTO_REPRO_COOLDOWN (same cadence as REPRO_COOLDOWN)
// stops a saturated fish from spawning a child on every bite;
// MIN_OVERFLOW_ENDOW guarantees a viable child even when the overflow is tiny;
// the parent pays the part of that endowment that exceeds the unstoreable gain
// out of its own stored energy (so a nearly full fish can drop up to this
// fraction below its cap).
const AUTO_REPRO_COOLDOWN = 600;
const MIN_OVERFLOW_ENDOW = 0.15; // fraction of the child's maxEnergy
// Round-20 height-asymmetric shading: a shorter neighbor no longer shades a
// taller plant; a taller neighbor shades a shorter one at full strength; equal
// heights keep a reduced density shade (SHADE_EQUAL_HEIGHT). This lets tall
// crowns escape their short neighbors' symmetric shade (long runs previously
// collapsed to all-short stands) while tall-over-short shading still brakes
// dense canopies. The total attenuation per neighbor pair is therefore
// (height/180) * (1 - d/r) * strength * vertical, with vertical 0 for a
// strictly shorter neighbor, SHADE_EQUAL_HEIGHT at equal heights and up to ~1
// for a much taller one.
const SHADE_EQUAL_HEIGHT = 0.25;
const CORPSE_TTL = 900;
const BODY_TTL = 120; // seconds to leach a whole fish into the water
const CORPSE_SINK_SPEED = 40;     // px/s downward until the corpse lands on the floor
const ORGANIC_DECAY_RATE = 0.05;  // non-dragonfly food energy leaked per second
const WOUND_HEAL_RATE = 0.2;      // wounds healed per second
const WORM_CAP = 4;               // background worm cap (they spawn rarely now)
const DRAGONFLY_CAP = 15;         // background dragonfly cap
const DRAGONFLY_BAND_TOP = 6;     // dragonflies live in the top visual water band
const DRAGONFLY_BAND_BOTTOM = WORLD_H / 4;
const WORM_SINK_SPEED = 30;       // manual cursor worms sink to the seabed at this speed
const DRAGONFLY_CLIMB_SPEED = 20; // manual cursor dragonflies climb into the top band
const SEEK_TURN_GAIN = 3;        // proportional heading gain while chasing
const SEEK_TURN_BOOST = 4;       // chase turn-rate multiplier over the normal rate
const SEEK_SURGE_SPEED = 35;     // extra px/s toward the heading while chasing
// (70 measured 17.3 E/s seek vs 0.9 cruise at mass ~5 and collapsed the fish
// soaks; 40 measured 7.4 E/s and still left fish-world corals at 3-7, so the
// one allowed follow-up adjustment drops to 35: ~5.5 E/s, catches ~4 s)
const PLANT_SENSE_R = 40;
const CORAL_SENSE_R = 40;
// Round-19 plant faunal sensors (plant inputs 6..8): a plant is rooted, so it
// senses what walks/drifts past it instead of looking around.
const PLANT_FISH_SENSE_R = 200;   // fishProximity range (nearest fish)
const PLANT_FISH_DENSITY_R = 120; // fishDensity range (closeness-weighted count)
// A single fish resting on the plant (weighted count 1) already saturates
// half of fishDensity: with the fishDensity->dropSeed prior 1.2 the output
// crosses 0.5 from one grazer alone, so a lone visitor is enough of a
// dispersal cue (round-19 probe: with the initial norm 4, plants almost
// never fired dropSeed — 130 drops per 10k tank-wide — because one grazer
// only moved the input to 0.25).
const PLANT_FISH_DENSITY_NORM = 2;
const PLANT_CORAL_SENSE_R = 120;  // coralProximity range (nearest stinging neighbor)
const SPORE_SPREAD = 240; // wide dispersal (2x the old 120): spores must escape the parent's
// shade shadow, and the doubled canopies cast it twice as wide
// Seed economics (round-19): a fish-carried seed must beat the spore as the
// parent's reproductive strategy. Old numbers: drop cost clamp(0.12*maxEnergy,
// 16..120) (every plant's pool >= 1280 E -> always the 120 clamp), cooldown
// 900, split 50% eaten / 50% carried, planted child got 0.5*cost = 60 E —
// 60 E of offspring per 120 E per 15 s. New numbers: cost clamp(0.08*maxEnergy,
// 8..80) (again always the 80 clamp), cooldown 600, split 25% eaten / 75%
// carried, planted child gets the carried 0.75*cost = 60 E — the SAME child
// endowment per drop for 2/3 of the parent's cost, 1.5x more often: 60 E of
// offspring per 80 E per 10 s, i.e. 2.25x the old seed efficiency. Against the
// spore (provision 0.25*childMaxEnergy ~ 880 E + cRepro*mass ~ 39 E for a mid
// plant, one offspring per event): a seed offspring costs the parent ~1/11 of
// a spore offspring in energy and 2.25x less wall-clock. Energy conservation:
// the parent pays exactly `cost`, the fish eats 25% of it (scaled by its diet
// class) and the planted child banks the carried 75% — nothing minted. The
// ground-nutrient endowment (SEED_NUTRIENT_ENDOW of the child's nutrientMax)
// is paid by the parent for BOTH paths and rides the seed/carried seed whole.
const SEED_COOLDOWN = 600;       // ticks between seed drops on one plant
const SEED_TTL = 30;             // seconds a seed floats before decaying (=1800 ticks)
const SEED_COST_MIN = 8;         // clamp(0.08 * maxEnergy, 8, 80)
const SEED_COST_MAX = 80;
const SEED_EATEN_SHARE = 0.25;   // instant food share; the rest rides in the gut
const SEED_CARRIED_SHARE = 0.75; // gut share, planted whole on the next excretion
// At the soft limit, germination consumes 60% of a typical carried seed's
// own energy. Weaker seeds wait for space before taking root.
const ROOTING_COST = 0.6 * SEED_COST_MAX * SEED_CARRIED_SHARE;
// Round-19 two-resource model (nutrients are a SECOND required resource, not
// a second energy income): ground uptake fills the plant's `nutrient` pool —
// never its energy — and growth plus BOTH reproduction paths spend nutrient,
// so the shared ground flux sets the flora's carrying capacity (fishless
// vents/coral cycling ~100 plants; fish excreta/corpses lift it toward ~200).
const PLANT_NUTRIENT_PER_PX = 4; // nutrient E per px grown (round-20 keeps 4:
// the all-short collapse was caused by symmetric shade + full-genetic-mass
// upkeep, not by the build capital — with height-asymmetric shading and
// built-height mass the tall build cycle closes again at the original cost,
// and 4 is what holds the count equilibrium under 200 at long runs; at 2-3
// the count drifts up toward maxPlants as coral/fish flux accumulates)
// Nutrient upkeep: tissue maintenance also consumes ground nutrient (a 1/3
// fraction of the energy basal coefficient). Without a continuous burn the
// pools sequester their uptake and the stand takes generations to move; with
// it the ground flux F flows through the stand and the fishless equilibrium
// is N* ~ F / (upkeep + endow/lifespan) — measured F ~ 7.4 E/s (vents 10%
// ground share + coral basal detritus), upkeep ~0.05 E/s per plant,
// endow ~130 E, lifespan ~6000 s -> N* ~ 100 fishless; fish excreta/corpses
// roughly double F -> N* ~ 200 with fish. This burn is what makes NUTRIENTS
// (not anchors, not light) set the flora's carrying capacity.
// Round-20 P1a: 0.0033 kept. Probed 0.0036 (+9%): the fish-on equilibrium is
// recruitment/grazing-bound, not demand-bound — the dense-seed 60k tail came
// back 208 vs 193 (within the +-15-plant run chaos), so the burn raise bought
// nothing and only thinned fishless. The binding fish-present levers proved
// to be root capture (plantUptake) and the dragonfly bed-leak (see the food
// decay comment).
const PLANT_NUTRIENT_UPKEEP = 0.0033;
export const SEED_NUTRIENT_ENDOW = 0.08; // fraction of the child's nutrientMax that a
// spore parent pays (and the child banks) / a seed carries for its seedling —
// enough to establish, never enough to skip uptake
const LARVA_SPREAD = 200; // wide dispersal (2x the old 100): larvae do not pile onto the parent's water cells
// Anti-extinction maintenance: minimum populations and their check interval.
// The plant floor is config.minPlants (live-editable); the
// coral floor stays a constant. FLOOR_TOPUP_PER_PASS bounds the energy the
// floor injects per pass no matter how far below the floor the world sits:
// a high minPlants refills slowly (a few seedlings per 10 s) instead of
// materializing a free adult stand in one pass — measured pre-fix, a full
// top-up injected ~0.5 * maxEnergy per plant (~1.6-2.9k E each) and sustained
// runaway herbivore populations.
const MAINTENANCE_INTERVAL = 600;
const FLOOR_TOPUP_PER_PASS = 8;
// Density-dependent recruitment aid: below these reference densities the
// flora's own reproduction gate is discounted, because a sparse stand (or a
// heavily grazed one) can never bank the full spore provision
// (plantSporeFraction * childMaxEnergy ~ 1100 E) — measured: seeds whose
// sparse stands grow tall plants that never reproduce, floor-riding forever.
// The aid fades to zero at the reference density, so dense stands (which the
// shade brake and the coral crowd valve hold in the target band) get nothing.
// The seed still carries the FULL provision — the discounted share is an
// explicit external recruitment subsidy (drift from outside the tank), not a
// conserved transfer; it is bounded by the sparse stand's low spore cadence
// and fades to zero at the reference density, so no grazed tank can farm it
// into a runaway (adversarial 400-herbivore probe: peak 375 -> 82 fish).
const SPARSE_STAND_REF = 64;
const SPARSE_REEF_REF = 24;
const SPARSE_COST_DISCOUNT = 0.75;
// Two evenly spaced arrivals per refresh cycle, independent of diet floors.
const IMMIGRANT_INTERVAL = FISH_REFRESH_TICKS / 2;
const REFILL_INTERVAL = 5 * TICK_HZ;
const REFILL_CLEARANCE = 40;
const REFILL_SITES = 40;
type Diet = 0 | 1 | 2;
interface SpawnCandidate { genome: Genome; solo?: EliteEntry }
type FishSource = 'mixed' | 'ranked' | 'random';
const FISH_PER_PLANT_IMMIGRANT = 10;
const MIN_CORALS = 6;  // doubled from 3 (round 11)
// Default vents: two deterministic valley sites at least this far apart.
const VENT_SAMPLE_STEP = 4;
const VENT_SAMPLE_MARGIN = 40;
const VENT_MIN_SEPARATION = Math.round(WORLD_W * 0.25);
// Spatial grid resolution for fish-neighbor queries; flora/foods/seeds get
// their own coarser grids (see the index setup in step 2). Cell sizes doubled
// with the 2x tank so the per-column counts stay <= 32 (rowMask valid).
const SPATIAL_CELL = 96;
// Flora have bounded sizes; fish query radii use the actual largest fish.
const MAX_CORAL_SIZE = 60;  // 12 + size*48 (doubled from 6 + size*24)
const MAX_PLANT_HEIGHT = 360; // 80 + bushiness*280 (doubled from 40 + bushiness*140)
const MAX_FOLIAGE_RADIUS = 4 + MAX_PLANT_HEIGHT * 0.25; // 94
const SHELTER_CAPACITY = 3;
const SHELTER_DRAW_TICKS = 3 * TICK_HZ;
// Cell size for the flora/food/seed indexes.
const FLORA_CELL = 128;
// Bitset words covering an entity index: 32 entries per word.
const BIT_WORDS_PER = (n: number): number => ((n >>> 5) + 8);
// Extra scratch slots beyond the config caps (UI spawns between steps can
// push an array a little past its cap before the next step's enforceCap).
const SCRATCH_MARGIN = 64;
// Shared by the UI, save validation and spatial-query scratch buffers.
export const PANEL_CAP_MAX = 5000;
// Think staggering: fish brains every 2nd tick, plants/corals every 20th,
// both staggered by entity id so every tick processes a fixed subset.
const FISH_THINK_EVERY = 2;
const PLANT_THINK_EVERY = 20;
const WORLD_DIAGONAL = Math.hypot(WORLD_W, WORLD_H);

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function distToSegmentSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  const t = clamp(len2 > 0 ? ((px - ax) * abx + (py - ay) * aby) / len2 : 0, 0, 1);
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  return dx * dx + dy * dy;
}

/**
 * Plant mass for energy bookkeeping (the Plant type itself carries no mass
 * field). Round-20: mass scales with the CURRENTLY BUILT height, not the
 * genetic maxHeight — a tall-genome sprout has not built tall tissue yet, and
 * charging it the adult upkeep from birth (plus the 4x nutrient endowment and
 * the slow height/maxHeight uptake ramp) made tall genotypes unviable, which
 * is what drove long runs to the all-short collapse. Adult plants are
 * unchanged (height == maxHeight at full growth).
 */
function plantMass(p: Plant): number {
  return p.height * (0.4 + p.genome.appearance.bushiness * 0.6);
}

/**
 * Reproduction energy threshold: the repro trait maps to 0.25..0.6 of maxEnergy
 * for fish (lowered so evolution has room to explore reproduction instead of
 * starving at the old 0.4..0.9 bar); plants/corals reproduce clonally on a far
 * smaller energy income (photosynthesis / filter feeding), so their window sits
 * lower at 0.2..0.5 — otherwise they age out before ever reaching the
 * threshold (no-fish soak).
 */
function reproThreshold(e: Fish | Plant | Coral, config: WorldConfig): number {
  if (e.kind === 'fish') return (0.25 + 0.35 * e.genome.traits.repro) * e.maxEnergy;
  const lo = e.kind === 'coral' ? config.coralReproLo : config.plantReproLo;
  const span = e.kind === 'coral' ? config.coralReproSpan : config.plantReproSpan;
  return (lo + span * e.genome.traits.repro) * e.maxEnergy;
}

/** Circular distance of two 0..1 ring genes (hue-like), normalized to 0..1. */
function circDist(a: number, b: number): number {
  const d = Math.abs(a - b);
  return 2 * Math.min(d, 1 - d);
}

/**
 * Appearance distance between two fish for kin/shoal recognition: a weighted
 * mix of circular hue/pattern differences and linear shape differences,
 * normalized to 0..1 (0 = identical look). Similarity is 1 - this.
 */
function appearanceDistance(a: AppearanceGenes, b: AppearanceGenes): number {
  return 0.35 * circDist(a.hue, b.hue)
    + 0.10 * Math.abs(a.bodyDepth - b.bodyDepth)
    + 0.05 * Math.abs(a.taper - b.taper)
    + 0.15 * Math.abs(a.tailKind - b.tailKind)
    + 0.05 * Math.abs(a.tailLen - b.tailLen)
    + 0.20 * Math.abs(a.patternKind - b.patternKind)
    + 0.10 * circDist(a.patternHue, b.patternHue);
}

export class World {
  readonly config: WorldConfig;
  readonly rng: Rng;
  tick = 0;
  fish: Fish[] = [];
  plants: Plant[] = [];
  corals: Coral[] = [];
  foods: Food[] = [];
  vents: Vent[] = [];
  corpses: Corpse[] = [];
  ambient: AmbientGrid;
  ground: GroundGrid;
  /** Seabed ambient row per ambient column (terrain is fixed; cached once). */
  private ambientFloorRow: Int32Array;
  innovation: InnovationTracker;
  readonly terrain: Terrain;
  readonly species = new SpeciesRegistry();
  /** Elite archive, one bin per diet class (herbivore/omnivore/carnivore). */
  readonly elites: EliteEntry[][] = [[], [], []];
  readonly broodElites: EliteEntry[][] = [[], [], []];
  readonly broods = new Map<number, Brood>();
  /** Scheduled arrivals and diet top-ups only. Used for seedling arrivals. */
  immigrantCount = 0;
  /** Last maintenance attempt per diet, including attempts with no safe site. */
  readonly lastRefill: [number, number, number] = [0, 0, 0];
  /** Flora elite archives (stable, diverse stands / reef builders). */
  readonly plantElites: EliteEntry[] = [];
  readonly coralElites: EliteEntry[] = [];
  seeds: Seed[] = [];

  private nextId = 1;
  private births = 0;
  private deaths = 0;
  private fishById = new Map<number, Fish>();
  // Spatial indexes, rebuilt at the start of every step and storing entity
  // ARRAY indices (stable until the end-of-step death splices, which run after
  // every query); fishLiveHash is rebuilt after the movement sub-step and
  // holds live positions for the post-movement scans (coral stings, mate
  // search, seed eating).
  private fishHash: SpatialHash;
  private fishLiveHash: SpatialHash;
  private plantHash = new StemIndex(FLORA_CELL, PANEL_CAP_MAX + SCRATCH_MARGIN);
  // Roots are stationary. Cache just geometry, never heights: the growth
  // pass must see the latest height of each earlier neighbor in array order.
  private shadeX = new Float64Array(PANEL_CAP_MAX + SCRATCH_MARGIN);
  private shadeY = new Float64Array(PANEL_CAP_MAX + SCRATCH_MARGIN);
  private shadeStart = new Int32Array(PANEL_CAP_MAX + SCRATCH_MARGIN + 1);
  private shadeNeighbors: number[] = [];
  private shadeFalloff: number[] = [];
  private rootExposure: number[] = [];
  private shadeCount = -1;
  private shadeRadius = -1;
  private coralHash: SpatialHash;
  private foodHash: SpatialHash;
  private seedHash: SpatialHash;
  // reusable query scratch, sized from the config caps in the constructor
  // (the live limits panel allows caps up to 5000). plantCand/coralCand hold the
  // deduped, ascending-index forms used where scan order is observable.
  private fishQ: Int32Array;
  private coralQ: Int32Array;
  private foodQ: Int32Array;
  private seedQ: Int32Array;
  private plantCand: Int32Array;
  private coralCand: Int32Array;
  private coralBits: Uint32Array;
  // Scratch shared between cover passes. Slots hold fish array indices.
  private shelterSlots = new Int32Array(2 * (PANEL_CAP_MAX + SCRATCH_MARGIN) * SHELTER_CAPACITY);
  private shelterRank = new Uint32Array(PANEL_CAP_MAX + SCRATCH_MARGIN);
  // dragonflies swallowed this tick: they stay in the array (indices stable
  // for the hash) until step 8 removes them like any energy<=0 food, but
  // later seekers/biters must not see them. An epoch-stamped mark gives an
  // O(1) visibility test; the epoch wraps are guarded by a stamp reset.
  private foodEatenStamp: Uint32Array;
  private foodEpoch = 0;
  private fishInputs = new Float32Array(IO.fish.inputs);
  private foodDistances = new Float64Array(5);
  private foodIds = new Float64Array(5);
  private plantInputs = new Float32Array(IO.plant.inputs);
  private coralInputs = new Float32Array(IO.coral.inputs);
  private ambientScratch: Float32Array;
  private groundScratch: Float32Array;
  /** Vent fill pass-1 distance cache (block of ambient cells per vent). */
  private ventD = new Float64Array(4096);
  // kin-recognition scratch: top-5 nearest fish within vision range by squared
  // distance and their appearance similarity (0..1), reused across thinks
  private simD2 = new Float64Array(5);
  private simVal = new Float32Array(5);
  private simCount = 0;

  constructor(seed: number, options: Partial<WorldConfig> & { minFish?: number } = {}) {
    const { minFish, ...config } = options;
    this.config = { ...DEFAULT_CONFIG, ...config, seed };
    fitFishFloors(this.config, minFish);
    this.rng = makeRng(seed);
    this.innovation = makeInnovationTracker();
    this.terrain = makeTerrain(seed);
    const cols = Math.ceil(WORLD_W / this.config.ambientCell);
    const rows = Math.ceil(WORLD_H / this.config.ambientCell);
    this.ambient = { cols, rows, cell: this.config.ambientCell, values: new Float32Array(cols * rows) };
    this.ambientScratch = new Float32Array(cols * rows);
    this.ambientFloorRow = new Int32Array(cols);
    for (let cx = 0; cx < cols; cx++) {
      this.ambientFloorRow[cx] = Math.min(
        rows - 1,
        Math.floor(this.groundY((cx + 0.5) * this.config.ambientCell) / this.config.ambientCell),
      );
    }
    const gcols = Math.ceil(WORLD_W / this.config.groundCell);
    this.ground = { cols: gcols, cell: this.config.groundCell, values: new Float32Array(gcols) };
    this.groundScratch = new Float32Array(gcols);
    this.fishHash = new SpatialHash(SPATIAL_CELL);
    this.fishLiveHash = new SpatialHash(SPATIAL_CELL);
    this.coralHash = new SpatialHash(FLORA_CELL);
    this.foodHash = new SpatialHash(FLORA_CELL);
    this.seedHash = new SpatialHash(FLORA_CELL);
    // scratch sized for the limits panel's maximum cap (5000), not the
    // constructor config: the panel can raise caps after construction and the
    // buffers must never truncate query results or index stamps (< 1 MB total)
    const cap = PANEL_CAP_MAX;
    this.fishQ = new Int32Array(cap + SCRATCH_MARGIN);
    this.coralQ = new Int32Array(cap + SCRATCH_MARGIN);
    this.foodQ = new Int32Array(cap + SCRATCH_MARGIN);
    this.seedQ = new Int32Array(cap + SCRATCH_MARGIN);
    this.plantCand = new Int32Array(cap + SCRATCH_MARGIN);
    this.coralCand = new Int32Array(cap + SCRATCH_MARGIN);
    this.coralBits = new Uint32Array(BIT_WORDS_PER(cap));
    this.foodEatenStamp = new Uint32Array(cap + SCRATCH_MARGIN);
    // exactly two default vents, deterministically seated in floor valleys
    const sites = this.defaultVentSites();
    for (const x of sites) this.addVent(x);
  }

  /**
   * Two valley vent sites: local maxima of groundY (larger y = deeper), sampled
   * at 4 px with a 40 px edge margin. The deepest pair whose x positions are at
   * least a quarter of the world apart wins; if none qualifies, the deepest
   * valley in each half (kept 160 px clear of the midline) guarantees the
   * separation. No rng: stable for a given terrain.
   */
  private defaultVentSites(): number[] {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let x = VENT_SAMPLE_MARGIN; x <= WORLD_W - VENT_SAMPLE_MARGIN; x += VENT_SAMPLE_STEP) {
      xs.push(x);
      ys.push(this.groundY(x));
    }
    const valleys: { x: number; y: number }[] = [];
    for (let i = 1; i < ys.length - 1; i++) {
      if (ys[i] >= ys[i - 1] && ys[i] > ys[i + 1]) valleys.push({ x: xs[i], y: ys[i] });
    }
    valleys.sort((a, b) => b.y - a.y); // deepest first
    for (let i = 0; i < valleys.length; i++) {
      for (let j = i + 1; j < valleys.length; j++) {
        if (Math.abs(valleys[i].x - valleys[j].x) >= VENT_MIN_SEPARATION) {
          return [this.refineValley(valleys[i].x), this.refineValley(valleys[j].x)]
            .sort((a, b) => a - b);
        }
      }
    }
    const mid = WORLD_W / 2;
    const half = VENT_MIN_SEPARATION / 2;
    let left = valleys.find((v) => v.x <= mid - half);
    let right = valleys.find((v) => v.x >= mid + half);
    // degenerate terrains with no valley in a half: settle for the midpoints
    const lx = left ? this.refineValley(left.x) : mid - half;
    const rx = right ? this.refineValley(right.x) : mid + half;
    return [lx, rx].sort((a, b) => a - b);
  }

  /** Snap a sampled valley x to the deepest ground point within +-4 px (0.5 px steps). */
  private refineValley(x: number): number {
    let best = x;
    let bestY = this.groundY(x);
    for (let xi = x - 4; xi <= x + 4.001; xi += 0.5) {
      const y = this.groundY(xi);
      if (y > bestY) {
        bestY = y;
        best = xi;
      }
    }
    return best;
  }

  /** Terrain height (y of the sea floor) at world x, from the world's seed. */
  groundY(x: number): number {
    return groundYOf(this.terrain, x);
  }

  // ---- spatial index helpers ----

  private insertPlantStem(idx: number, p: Plant): void {
    this.plantHash.insert(idx, p.x, p.y, p.height);
  }

  /**
   * plantHash query deduped and returned in ascending plant-array-index order
   * in this.plantCand (count returned), for the consumers where scan order is
   * observable (hiding/shade sums, first-overlap-wins bites). The bitset is
   * self-deduping and allocation-free; ascending word/bit iteration produces
   * the index order without a sort.
   */
  private queryPlantsSorted(x: number, y: number, radius: number): number {
    return this.plantHash.query(x, y, radius, this.plantCand);
  }

  /** coralHash query deduped, ascending index order (see queryPlantsSorted). */
  private queryCoralsSorted(x: number, y: number, radius: number): number {
    const bits = this.coralBits;
    const words = (this.corals.length + 31) >>> 5;
    for (let w = 0; w < words; w++) bits[w] = 0;
    const n = this.coralHash.queryCount(x, y, radius, this.coralQ);
    for (let i = 0; i < n; i++) {
      const idx = this.coralQ[i];
      bits[idx >>> 5] |= 1 << (idx & 31);
    }
    const out = this.coralCand;
    let k = 0;
    for (let w = 0; w < words; w++) {
      let b = bits[w];
      while (b !== 0) {
        const bit = b & -b;
        out[k++] = (w << 5) | (31 - Math.clz32(bit));
        b ^= bit;
      }
    }
    return k;
  }

  /**
   * Was food `idx` swallowed by a seekDragonfly this tick? (Such foods keep
   * their array slot until step 8 removes them with the other energy<=0
   * foods, but they must be invisible from the swallow onward, exactly as
   * when the old code spliced them immediately. Foods zeroed by the ordinary
   * bite path keep NO mark and stay visible, as before.)
   */
  private isEatenFood(idx: number): boolean {
    return this.foodEatenStamp[idx] === this.foodEpoch;
  }

  // ---- spawning ----

  /** Keep untested genomes out of the strategy-balanced earned draw. */
  private fishCandidate(diet?: number, source: FishSource = 'mixed'): SpawnCandidate {
    if (!this.config.eliteSpawning || !this.config.eliteFish) {
      return { genome: bootstrapGenome('fish', this.rng, this.innovation) };
    }
    const diets = diet === undefined ? [0, 1, 2] : [diet];
    const available = (random: boolean) => diets.filter(i =>
      this.elites[i].some(e => (e.score === 0) === random) || this.broodElites[i].some(e => (e.score === 0) === random));
    const ranked = available(false), fresh = available(true);
    if (!ranked.length && !fresh.length) return { genome: bootstrapGenome('fish', this.rng, this.innovation) };
    const random = !ranked.length || (fresh.length > 0 && (source === 'random' || (source === 'mixed' && this.rng.next() < 0.5)));
    const pool = random ? fresh : ranked;
    let pick = this.rng.next() * pool.length;
    diet = pool[Math.floor(pick)];
    pick %= 1;
    // Keep scores comparable within a pairing. Reserve one in six draws for
    // offspring success once both tracks have candidates in the chosen diet.
    const matches = (entry: EliteEntry) => (entry.score === 0) === random;
    const regular = this.elites[diet].filter(matches), brood = this.broodElites[diet].filter(matches);
    const share = BROOD_BIN_MAX / (ELITE_BIN_MAX + BROOD_BIN_MAX);
    const bin = !regular.length || (brood.length && pick < share) ? brood : regular;
    if (regular.length && brood.length) pick = bin === brood ? pick / share : (pick - share) / (1 - share);
    if (!random) return this.recombineElitePair(bin, pickFishParent(bin, pick));
    // Test a random candidate directly. Its descendants can earn its slot.
    const entry = bin[Math.min(bin.length - 1, Math.floor(pick * bin.length))];
    return { genome: cloneGenome(entry.genome), solo: entry };
  }

  /** Only assign a line ID once placement succeeds. A rejected candidate
   * must not reserve the next entity's ID or inherit a viewer's name. */
  private acceptCandidate({ genome, solo }: SpawnCandidate): Genome {
    if (solo) {
      solo.lineId ??= this.nextId;
      genome.eliteOrigin = solo.lineId;
    }
    return genome;
  }

  /**
   * Genome for genome-less plant/coral spawns: 50% single-parent offspring
   * (one drawn elite cloned and mutated), 50% two
   * rank-biased elites from the type's archive recombined and mutated;
   * single-member archives only have the clone+mutate path. Bootstrap fallback
   * while the archive is empty. Plants draw both parents from the archive's
   * lower-toxicity half when there is one (toxicity stays opt-in for the
   * ecosystem; mutation still explores the trait afterwards).
   */
  private eliteFloraGenome(type: 'plant' | 'coral'): Genome {
    const typeOn = type === 'plant' ? this.config.elitePlants : this.config.eliteCorals;
    if (!this.config.eliteSpawning || !typeOn) {
      return bootstrapGenome(type, this.rng, this.innovation);
    }
    const bin = type === 'plant' ? this.plantElites : this.coralElites;
    if (bin.length === 0) return bootstrapGenome(type, this.rng, this.innovation);
    let pool = bin;
    if (type === 'plant' && bin.length >= 4) {
      const sorted = [...bin].sort(
        (a, b) => a.genome.traits.toxicity - b.genome.traits.toxicity,
      );
      pool = sorted.slice(0, Math.ceil(sorted.length / 2));
    }
    const first = Math.floor(this.rng.float(0, pool.length));
    return this.acceptCandidate(this.recombineElitePair(pool, first));
  }

  /** 50%: single-parent offspring — the drawn elite is cloned and mutated.
   *  The other 50%
   *  keeps the two rank-biased archive members -> crossover (fitter first) ->
   *  mutate path. Single-member bins only have the clone -> mutate path.
   *  speciesId 0 so the registry re-clusters the child either way. */
  private recombineElitePair(bin: EliteEntry[], first: number): SpawnCandidate {
    let child: Genome;
    let solo: EliteEntry | undefined;
    if (bin.length >= 2 && this.rng.float(0, 1) < 0.5) {
      const second = this.pickRankBiased(bin, first);
      // crossoverGenomes treats its first argument as the fitter parent
      const [fitter, other] = bin[first].score >= bin[second].score
        ? [bin[first].genome, bin[second].genome]
        : [bin[second].genome, bin[first].genome];
      child = crossoverGenomes(fitter, other, this.rng, this.innovation);
    } else {
      child = cloneGenome(bin[first].genome);
      solo = bin[first];
    }
    child.speciesId = 0;
    mutateGenome(child, this.rng, this.innovation);
    return { genome: child, solo };
  }

  /** Linear-rank selection among bin members except `exclude`: the best
   *  member weighs bin.length, the worst 1. */
  private pickRankBiased(bin: EliteEntry[], exclude: number): number {
    const order: number[] = [];
    for (let i = 0; i < bin.length; i++) order.push(i);
    order.sort((a, b) => bin[b].score - bin[a].score);
    let total = 0;
    for (let r = 0; r < order.length; r++) {
      if (order[r] !== exclude) total += order.length - r;
    }
    let pick = this.rng.float(0, total);
    for (let r = 0; r < order.length; r++) {
      if (order[r] === exclude) continue;
      pick -= order.length - r;
      if (pick < 0) return order[r];
    }
    return order.find((i) => i !== exclude) ?? exclude;
  }

  spawnFish(x: number, y: number, genome?: Genome, parentId = -1, birthSize?: number): Fish {
    const g = genome ?? this.acceptCandidate(this.fishCandidate());
    const f = makeFish(this.nextId++, x, y, g, this.rng, parentId, birthSize);
    // lineage for the kin rule: reproductive children prepend their own id to
    // the parent's lineage (capped at 10 ancestors); founders keep [id]
    if (parentId >= 0) {
      const parent = this.fish.find((p) => p.id === parentId);
      if (parent) f.lineage = [f.id, ...parent.lineage].slice(0, 11);
    }
    this.species.assign(g);
    this.fish.push(f);
    const idx = this.fish.length - 1;
    // visible to same-tick queries (seed eating sees step-7 newborns); both
    // hashes are rebuilt at the top of step anyway, so pre-step inserts are
    // harmless
    this.fishHash.insert(idx, f.x, f.y);
    this.fishLiveHash.insert(idx, f.x, f.y);
    this.births++;
    return f;
  }

  ventAtAnchor(x: number): boolean {
    for (const vent of this.vents) {
      if (Math.abs(vent.x - x) < VENT_HALF_WIDTH) return true;
    }
    return false;
  }

  /** A manually edited tank can have vents covering the entire seabed. */
  private hasFloraHabitat(): boolean {
    if (this.vents.length * 2 * VENT_HALF_WIDTH < WORLD_W) return true;
    for (let x = 0; x < WORLD_W; x++) if (!this.ventAtAnchor(x)) return true;
    return false;
  }

  /**
   * Flora anchor spacing (round-19 per-type, evolvable): plants and corals
   * all anchor on the ground. A PLANT anchor must clear, against every
   * resident plant, `max(candidate gap, resident gap)` where each gap is the
   * plant's own heritable anchor gene (plantAnchorGap: 4..13 px) — both
   * strains' space requirements are respected, so strains can evolve sparser
   * or denser placement. Against corals (and for CORAL candidates against
   * everything) the historical floraAnchorGap (2 px) applies, so corals nest
   * in the gaps between even densely anchored plants (the coral settlement
   * gate adds coralSpacing=14 between corals on top). Returns the requested
   * x when free, otherwise walks outward deterministically in
   * floraAnchorGap steps (+2, -2, +4, -4, ... up to the world edge) and
   * returns the first free anchor — the small step is what lets a coral slot
   * between two plants. Consumes no rng, so anchor resolution never disturbs
   * the world's random stream. The walk always succeeds while the flora caps
   * (maxPlants + maxCorals) stay well under WORLD_W / floraAnchorGap; the
   * trailing integer scan is a defensive fallback that keeps that guarantee
   * explicit. The anchors shape PLACEMENT only — the flora's population
   * equilibrium is set by nutrients/upkeep/repro economics, not here.
   */
  private freeFloraAnchor(x: number, type: 'plant' | 'coral', plantGap = 0): number {
    const floraGap = this.config.floraAnchorGap;
    const step = Math.max(1, floraGap);
    const blocked = (ax: number): boolean => {
      if (this.ventAtAnchor(ax)) return true;
      if (type === 'coral') {
        for (const c of this.corals) {
          if (Math.abs(c.x - ax) < floraGap) return true;
        }
        for (const p of this.plants) {
          if (Math.abs(p.x - ax) < floraGap) return true;
        }
        return false;
      }
      for (const p of this.plants) {
        if (Math.abs(p.x - ax) < Math.max(plantGap, plantAnchorGap(p.genome.appearance.anchor))) {
          return true;
        }
      }
      for (const c of this.corals) {
        if (Math.abs(c.x - ax) < floraGap) return true;
      }
      return false;
    };
    if (!blocked(x)) return x;
    for (let off = step; off <= WORLD_W; off += step) {
      const plus = x + off;
      if (plus < WORLD_W && !blocked(plus)) return plus;
      const minus = x - off;
      if (minus >= 0 && !blocked(minus)) return minus;
    }
    for (let ax = 0; ax < WORLD_W; ax++) {
      if (!blocked(ax)) return ax;
    }
    // At extreme density keep the historical spacing fallback, but never
    // put a root on a chimney, even when all other anchors are occupied.
    if (!this.ventAtAnchor(x)) return x;
    for (let ax = 0; ax < WORLD_W; ax++) if (!this.ventAtAnchor(ax)) return ax;
    throw new Error('No seabed available outside vents');
  }

  spawnPlant(x: number, _y: number, genome?: Genome, seedling = false): Plant {
    // genome first (the anchor gene lives on it), then the anchor walk — the
    // walk consumes no rng, so the random stream is in the same order as
    // before; the anchor always exists while the flora caps stay under
    // WORLD_W / floraAnchorGap
    const g = genome ?? this.eliteFloraGenome('plant');
    const ax = this.freeFloraAnchor(x, 'plant', plantAnchorGap(g.appearance.anchor));
    // plants root on the sea floor; the y parameter is kept for API compatibility
    const p = makePlant(this.nextId++, ax, this.groundY(ax), g, this.rng);
    if (seedling) {
      // Maintenance and immigrant seedlings start as small sprouts holding ~1% of
      // its energy pool. The floor is an extinction valve, not an energy
      // faucet — with seedling energy and the per-pass rate cap the injection
      // is bounded (<= FLOOR_TOPUP_PER_PASS * 0.01 * maxEnergy / 10 s), and a
      // bitten seedling yields almost nothing (the bite transfer is capped by
      // the target's remaining energy).
      p.height = p.maxHeight * 0.1;
      p.maxHeightReached = p.height;
      p.foliageRadius = 4 + p.height * 0.25;
      p.energy = Math.min(p.maxEnergy, p.maxEnergy * 0.01);
    }
    this.species.assign(g);
    this.plants.push(p);
    this.insertPlantStem(this.plants.length - 1, p);
    this.births++;
    return p;
  }

  spawnCoral(x: number, _y: number, genome?: Genome): Coral {
    const ax = this.freeFloraAnchor(x, 'coral');
    const g = genome ?? this.eliteFloraGenome('coral');
    // corals sit on the sea floor; the y parameter is kept for API compatibility
    const c = makeCoral(this.nextId++, ax, this.groundY(ax), g, this.rng);
    this.species.assign(g);
    this.corals.push(c);
    this.coralHash.insert(this.corals.length - 1, c.x, c.y);
    this.births++;
    return c;
  }

  /**
   * A plant releases a drifting seed at its foliage center: a mutated clone of
   * the plant's genome with the paid seed energy and the seedling's
   * ground-nutrient establishment endowment, drifting horizontally away.
   */
  spawnSeed(x: number, y: number, genome: Genome, energy: number, parentId: number, nutrient = 0): Seed {
    const dir = this.rng.float(0, 1) < 0.5 ? -1 : 1;
    const s: Seed = {
      id: this.nextId++, kind: 'seed',
      x, y,
      vx: dir * this.rng.float(6, 14),
      vy: this.rng.float(-2, 2),
      energy, age: 0, ttl: SEED_TTL,
      nutrient,
      genome, parentId,
    };
    this.seeds.push(s);
    return s;
  }

  /**
   * Initial and scheduled immigrants swim in from a screen edge toward a random
   * interior destination: heading and initial velocity aim at the target and
   * the normal brain/movement takes over on the next step — no extra per-tick
   * state or cost. Manual spawnFish(x, y, ...) keeps placing at the cursor.
   */
  spawnImmigrantFish(diet?: Diet, source: FishSource = 'mixed'): Fish {
    const tx = this.rng.float(40, WORLD_W - 40);
    const ty = this.rng.float(40, Math.max(41, this.groundY(tx) - 40));
    let edge = Math.floor(this.rng.float(0, 4)); // 0 left, 1 right, 2 top, 3 bottom
    const genome = this.acceptCandidate(this.fishCandidate(diet, source));
    // Mutation can cross a diet boundary. Correct only the new immigrant,
    // including when its archive is empty or elite spawning is disabled.
    if (diet !== undefined && dietBin(genome.traits.diet) !== diet) genome.traits.diet = DIET_BIN_CENTERS[diet];
    const f = this.spawnFish(0, 0, genome);
    // Only herbivores enter near the bottom by preference. All four edges
    // and the full water column are available to omnivores and carnivores.
    const herbivore = f.genome.traits.diet <= DIET_PREY_MIN;
    if (herbivore && edge === 2) edge = 3;
    const margin = Math.min(WORLD_W / 2, 2 + f.size / 2);
    if (edge === 0) f.x = margin;
    else if (edge === 1) f.x = WORLD_W - margin;
    else f.x = this.rng.float(Math.max(40, margin), WORLD_W - Math.max(40, margin));
    const low = herbivore ? 2 * WORLD_H / 3 : 0;
    const high = this.groundY(f.x);
    const inset = Math.min(margin, (high - low) / 2);
    const top = low + inset;
    const bottom = high - inset;
    if (edge === 2) f.y = top;
    else if (edge === 3) f.y = bottom;
    else f.y = this.rng.float(top, bottom);
    return this.launchImmigrant(f, tx, ty);
  }

  private launchImmigrant(f: Fish, tx: number, ty: number): Fish {
    f.heading = Math.atan2(ty - f.y, tx - f.x);
    const speed = this.rng.float(8, 22);
    f.vx = Math.cos(f.heading) * speed;
    f.vy = Math.sin(f.heading) * speed;
    this.immigrantCount++;
    // Both scheduled arrivals and diet top-ups count, even with empty archives.
    if (this.immigrantCount % FISH_PER_PLANT_IMMIGRANT === 0
      && this.plants.length < this.config.maxPlants && this.hasFloraHabitat()) {
      this.spawnPlant(this.rng.float(0, WORLD_W), WORLD_H, undefined, true);
    }
    return f;
  }

  /** Manual (cursor) spawns appear at the click point, then travel to their
   *  habitat region (worm sinks to the seabed, dragonfly rises into the top
   *  band); auto/maintenance spawns keep their native placement. */
  spawnWorm(x?: number, y?: number): Food {
    const fx = x ?? this.rng.float(0, WORLD_W);
    const fy = y !== undefined
      ? clamp(y, 0, WORLD_H)
      : this.groundY(fx) - 2; // worms are benthic: they sit just above the terrain
    const f = makeWorm(this.nextId++, fx, fy, this.rng);
    this.foods.push(f);
    return f;
  }

  spawnDragonfly(x?: number, y?: number): Food {
    const fx = x ?? this.rng.float(0, WORLD_W);
    const fy = y !== undefined
      ? clamp(y, 0, WORLD_H)
      : this.rng.float(DRAGONFLY_BAND_TOP, DRAGONFLY_BAND_BOTTOM);
    const f = makeDragonfly(this.nextId++, fx, fy, this.rng);
    this.foods.push(f);
    return f;
  }

  /** Free one food-cap slot deterministically: drop the oldest food. */
  private evictOldestFood(): void {
    const foods = this.foods;
    let idx = -1;
    let bestAge = -Infinity;
    for (let i = 0; i < foods.length; i++) {
      if (foods[i].age > bestAge) {
        bestAge = foods[i].age;
        idx = i;
      }
    }
    if (idx >= 0) foods.splice(idx, 1);
  }

  /**
   * Round-20 overflow eating: credit an EATING gain to a fish. When the gain
   * fits inside maxEnergy this is the plain clamp (as every gain site did
   * before). When the gain would overflow maxEnergy and the fish's overflow
   * birth cooldown has elapsed and the fish cap allows, the overflow funds ONE
   * mutated child (`offspringGenome`, mutation gene applies; an exact clone at
   * mutation 0) spawned beside the parent at half its current size, instead of
   * the energy being wasted at the clamp. Energy is conserved EXACTLY:
   *   childE = min(child.maxEnergy, max(overflow, MIN_OVERFLOW_ENDOW * child.maxEnergy), before + gain)
   *   parent  = min(maxEnergy, before + gain - childE)
   * so parentAfter + childE === before + gain whenever the child's pool can
   * hold the endowment (any excess the child cannot hold is lost — cap-safe,
   * like the old clamp). The parent pays the child's top-up above the overflow
   * out of its own stored energy, so a saturated fish drops below maxEnergy by
   * the top-up: birth is never free. The normal reproduce-output pipeline
   * (step 7) is untouched and does not share this cooldown. If the cap or the
   * cooldown blocks the birth, the gain clamps as before (excess lost).
   * When the overflow itself exceeds the child's whole pool (overflow >
   * child.maxEnergy), childE caps at child.maxEnergy and the excess is LOST —
   * cap-safe by construction (child at its own cap, parent clamped at max);
   * the parent stays at its maxEnergy, having paid nothing in that case.
   * Called from every eating gain site (bite transfer, passive seed share,
   * dragonfly swallow, predation kill reward, plant collateral).
   */
  private gainEnergy(f: Fish, gain: number): void {
    if (gain <= 0) return;
    if (f.energy + gain <= f.maxEnergy) {
      f.energy += gain;
      return;
    }
    const overflow = f.energy + gain - f.maxEnergy;
    if (this.tick < f.autoReproAt || this.fish.length >= this.config.maxFish) {
      f.energy = f.maxEnergy;
      return;
    }
    const child = this.spawnFish(
      f.x, f.y,
      offspringGenome(f.genome, null, this.rng, this.innovation),
      f.id,
      0.5 * f.size,
    );
    const childE = Math.min(
      child.maxEnergy,
      Math.max(overflow, MIN_OVERFLOW_ENDOW * child.maxEnergy),
      f.energy + gain,
    );
    f.energy = Math.min(f.maxEnergy, Math.max(0, f.energy + gain - childE));
    child.energy = childE;
    this.recordBirth(f, child);
    // A child born with a full pool must not overflow-spawn again in the same
    // tick from a later eating site; give it the standard cooldown up front.
    child.autoReproAt = this.tick + AUTO_REPRO_COOLDOWN;
    f.autoReproAt = this.tick + AUTO_REPRO_COOLDOWN;
  }

  /** Lifetime statistics count the whole meal, but only the spendable
   * portion can fill the stomach or fund an overflow birth. */
  private feed(f: Fish, transfer: number, paidCost = 0): void {
    f.foodEnergy += transfer;
    this.gainEnergy(f, fundTissue(f, transfer, paidCost));
  }

  addVent(x: number): Vent {
    // vent strength 7.0 (was 2.5): the doubled coral bodies burn ~2.8x more
    // (basal ~ mass^0.75, mass = size^2*0.02 with sizes doubled), so the
    // fishless reef needs a proportionally stronger water flux to hold a
    // ~50-resident stand. Round-19 two-resource model: 7 -> 10 — the ground
    // flux (10% of the vent) is the flora's carrying capacity and the water
    // plume (90%) feeds the coral reef; the measured fishless equilibrium sat
    // at ~70 plants / ~20 corals, below the ~100 plants / ~50 corals targets,
    // and a stronger vent lifts both (corals -> more basal detritus -> more
    // ground nutrient -> plants)
    const v: Vent = { id: this.nextId++, kind: 'vent', x, y: this.groundY(x), strength: 8, radius: 70 };
    this.vents.push(v);
    return v;
  }

  removeVent(id: number): void {
    const i = this.vents.findIndex((v) => v.id === id);
    if (i >= 0) this.vents.splice(i, 1);
  }

  stats(): WorldStats {
    let totalFishEnergy = 0;
    let herbivore = 0;
    let omnivore = 0;
    let carnivore = 0;
    for (const f of this.fish) {
      totalFishEnergy += f.energy;
      const bin = dietBin(f.genome.traits.diet);
      if (bin === 0) herbivore++;
      else if (bin === 1) omnivore++;
      else carnivore++;
    }
    return {
      tick: this.tick,
      fish: this.fish.length,
      plants: this.plants.length,
      corals: this.corals.length,
      foods: this.foods.length,
      corpses: this.corpses.length,
      births: this.births,
      deaths: this.deaths,
      totalFishEnergy,
      fishHerbivore: herbivore,
      fishOmnivore: omnivore,
      fishCarnivore: carnivore,
    };
  }

  /** FNV-1a over tick and entity ids/positions/energies, bit-exact via IEEE bits. */
  stateHash(): number {
    const buf = new Float64Array(1);
    const bits = new Uint32Array(buf.buffer);
    let h = 0x811c9dc5 | 0;
    const mix = (v: number): void => {
      buf[0] = v;
      h = Math.imul(h ^ bits[0], 16777619);
      h = Math.imul(h ^ bits[1], 16777619);
    };
    mix(this.tick);
    mix(this.immigrantCount);
    for (const tick of this.lastRefill) mix(tick);
    for (const [id, b] of this.broods) {
      mix(id); mix(b.born); mix(b.survivors); mix(b.fed); mix(b.firstAge ?? -1);
      for (const child of b.pending) { mix(child.id); mix(child.age); }
    }
    for (const f of this.fish) {
      mix(f.id); mix(f.x); mix(f.y); mix(f.vx); mix(f.vy); mix(f.ventLift); mix(f.heading); mix(f.energy);
      mix(f.autoReproAt); // round-20: overflow-repro cooldown state is sim state
      mix(f.cooldown); mix(f.reproCooldown); mix(f.wounds); mix(f.preyEnergy); mix(f.tissueEnergy);
      if (f.preyFocus) { mix(f.preyFocus.id); mix(f.preyFocus.ticks); }
      for (const sample of f.energyHistory) mix(sample);
      if (f.bites) for (const hit of f.bites) { mix(hit.id); mix(hit.tick); mix(hit.damage); }
    }
    for (const p of this.plants) {
      mix(p.id); mix(p.x); mix(p.y); mix(p.height); mix(p.energy);
      // round-19/20: the nutrient pool is real sim state (two-resource model) —
      // a hash blind to it can equalize worlds with different pools
      mix(p.nutrient); mix(p.nutrientMax); mix(p.starvationTicks);
    }
    for (const c of this.corals) { mix(c.id); mix(c.x); mix(c.y); mix(c.size); mix(c.energy); }
    for (const f of this.foods) { mix(f.id); mix(f.x); mix(f.y); mix(f.vx); mix(f.vy); mix(f.energy); }
    for (const s of this.seeds) { mix(s.id); mix(s.x); mix(s.y); mix(s.vx); mix(s.vy); mix(s.energy); }
    for (const v of this.vents) { mix(v.id); mix(v.x); mix(v.y); mix(v.strength); }
    for (const c of this.corpses) { mix(c.id); mix(c.x); mix(c.y); mix(c.energy); }
    return h >>> 0;
  }

  /** Last think output of an entity by output index (entity.out, written by think). */
  private lastOut(e: Fish | Plant | Coral, index: number): number {
    return e.out[index];
  }

  /** Species roster for the UI; extinct species are retired from the registry. */
  speciesRoster(): SpeciesRosterEntry[];
  speciesRoster(alive: readonly Genome[]): SpeciesRosterEntry[];
  speciesRoster(alive?: readonly Genome[]): SpeciesRosterEntry[] {
    const genomes = alive ?? [
      ...this.fish.map((f) => f.genome),
      ...this.plants.map((p) => p.genome),
      ...this.corals.map((c) => c.genome),
    ];
    return this.species.roster(genomes);
  }

  /**
   * Nearest fit mate for `f`: same kind, energyFrac > 0.5, inside its vision
   * range. Runs after the movement sub-step, so it reads fishLiveHash (live
   * positions; newborns are in the index but always fail the energy gate).
   */
  private findMate(f: Fish): Fish | undefined {
    // doubled with the 2x tank (was 24 + vision*116) so relative mate range is preserved
    const range = 48 + f.genome.traits.vision * 232;
    const range2 = range * range;
    let best: Fish | undefined;
    let bestD2 = Infinity;
    let bestId = 0;
    const qn = this.fishLiveHash.queryCount(f.x, f.y, range, this.fishQ);
    const fish = this.fish;
    for (let i = 0; i < qn; i++) {
      const e = fish[this.fishQ[i]];
      if (e === f || e.energy / e.maxEnergy <= MATE_ENERGY_FRACTION) continue;
      const dx = e.x - f.x;
      const dy = e.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > range2 || !canSpot(this.config.seed, this.tick, f, e)) continue;
      if (d2 < bestD2 || (d2 === bestD2 && e.id < bestId)) {
        bestD2 = d2;
        bestId = e.id;
        best = e;
      }
    }
    return best;
  }

  // ---- simulation step (fixed order, see INTERFACES.md) ----

  step(): void {
    const dt = DT;
    const tick = this.tick % FISH_THINK_EVERY;
    const plantTick = this.tick % PLANT_THINK_EVERY;

    // 1. tick++ (tick/plantTick above read the pre-increment value on purpose;
    //    cooldowns are decremented inside the later per-entity loops
    //    that first read them — movement/metabolism — one decrement per tick)
    this.tick++;

    // The saved world clock schedules aging, including after a reload. Do
    // this before this tick's immigrants and newly earned archive entries.
    if (this.tick % TICK_HZ === 0) {
      for (const bin of this.elites) decayEliteScores(bin);
      for (const bin of this.broodElites) decayEliteScores(bin);
      decayEliteScores(this.plantElites);
      decayEliteScores(this.coralElites);
    }

    // 2. perception: rebuild the spatial indexes (entity ARRAY indices —
    //    stable until the end-of-step death splices, which run after every
    //    query; plants inserted along their stem so crown and root queries
    //    both find them). Cover must be current even on a skipped brain tick.
    this.fishHash.clear();
    const fishArr = this.fish;
    for (let i = 0; i < fishArr.length; i++) {
      const f = fishArr[i];
      if (f.cooldown > 0) f.cooldown--;
      if (f.reproCooldown > 0) f.reproCooldown--;
      if ((this.tick + f.id) % (TICK_HZ / 2) === 0) {
        if (f.energyHistory.length === 7) f.energyHistory.shift();
        f.energyHistory.push(f.energy / f.maxEnergy);
      }
      if (f.bites && this.tick - f.lastBiteTick > CREDIT_TICKS) f.bites = undefined;
      if (f.preyFocus && --f.preyFocus.ticks <= 0) f.preyFocus = undefined;
      this.fishHash.insert(i, f.x, f.y);
    }
    const plantArr = this.plants;
    const coralArr = this.corals;
    const coverTop = this.indexCover();
    this.foodHash.clear();
    const foodArr = this.foods;
    for (let i = 0; i < foodArr.length; i++) {
      const fd = foodArr[i];
      this.foodHash.insert(i, fd.x, fd.y);
    }
    this.seedHash.clear();
    const seedArr = this.seeds;
    for (let i = 0; i < seedArr.length; i++) {
      const s = seedArr[i];
      this.seedHash.insert(i, s.x, s.y);
    }
    // new eaten-food epoch (wraps are guarded: reset the stamps so a stale
    // mark can never alias the fresh epoch)
    this.foodEpoch = (this.foodEpoch + 1) >>> 0;
    if (this.foodEpoch === 0) {
      this.foodEatenStamp.fill(0);
      this.foodEpoch = 1;
    }
    this.assignShelters(coverTop);

    // 3. brains think on staggered schedules (outputs persist between thinks)
    for (const f of this.fish) {
      if (f.id % FISH_THINK_EVERY === tick) this.thinkFish(f);
    }
    for (let i = 0; i < plantArr.length; i++) {
      const p = plantArr[i];
      if (p.id % PLANT_THINK_EVERY === plantTick) this.thinkPlant(p, i);
    }
    for (let i = 0; i < coralArr.length; i++) {
      const c = coralArr[i];
      if (c.id % PLANT_THINK_EVERY === plantTick) this.thinkCoral(c, i);
    }

    // 4. movement + drag + bounds every tick, using the last outputs
    //    Only the strongest intention with a valid target can steer or auto-bite.
    const time = this.tick / TICK_HZ;
    for (const f of this.fish) {
      const px = f.x;
      const py = f.y;
      const motors = f.out.length === IO.fish.outputs;
      let boost = 0;
      if (motors) {
        // The motors never see a target or its ID. Reuse the last neural
        // command between thoughts; no steering correction or automatic bite.
        this.steer(f, f.out[MOTOR.x], f.out[MOTOR.y], dt);
        const brake = Math.max(0, f.out[MOTOR.brake]);
        const drag = Math.max(0, 1 - 8 * brake * dt);
        f.vx *= drag; f.vy *= drag;
        const power = Math.max(0, f.out[MOTOR.thrust]) * (1 - brake);
        integrateFish(f, dt, this.config, power);
        boost = Math.max(0, 2 * power - 1);
      } else {
        // Explicit legacy controllers supplied through the low-level API.
        f.herbivoreChase = false;
        const intent = this.moveIntent(f, dt);
        f.surfaceChase = intent === OUT_FISH_DRAGON && f.y <= DRAGONFLY_BAND_BOTTOM;
        integrateFish(f, dt, this.config);
        if (intent > OUT_FISH_SEEK && intent !== BRAKE && intent !== ALIGN_KIN) boost = f.out[intent];
      }
      if (boost > 0) {
        const surge = SEEK_SURGE_SPEED * dt * boost;
        const halfX = Math.min(f.size, WORLD_W) / 2;
        const halfY = Math.min(f.size, WORLD_H) / 2;
        f.x = clamp(f.x + Math.cos(f.heading) * surge, halfX, WORLD_W - halfX);
        f.y = clamp(f.y + Math.sin(f.heading) * surge, halfY, WORLD_H - halfY);
      }
      // sea floor: the fish's lower edge rests on the terrain at its current x
      const floor = this.groundY(f.x) - 1;
      f.y = Math.min(f.y, floor - Math.min(f.size, floor) / 2);
      const moved = Math.sqrt((f.x - px) * (f.x - px) + (f.y - py) * (f.y - py));
      f.distance += moved;
      f.weightedDistance += travelCredit(moved, f.size);
      // effective speed of THIS tick (integration + surge + clamps): the
      // movement-energy charge in step 5 bills this, so the seek surge costs
      // energy like any other speed
      f.lastSpeed = moved / dt;
      // Apply the current after recording powered movement. Its velocity is
      // kept separate so neither this tick nor later ticks bill for drift.
      applyVentLift(f, this.vents, time, dt);
    }
    // Resolve the whole school together after movement, before direct bites.
    this.assignShelters(coverTop);
    const birthsAfterMovement = this.births;
    const deathsAfterMovement = this.deaths;
    this.fishLiveHash.clear();
    for (let i = 0; i < fishArr.length; i++) {
      const f = fishArr[i];
      this.fishLiveHash.insert(i, f.x, f.y);
      // idle watch: a non-hiding fish below the speed threshold accumulates
      // idle time and dies at idleDeathSeconds (step 14); movement or hiding
      // resets the timer
      if (f.hiding) f.idleTime = 0;
      else if (Math.sqrt(f.vx * f.vx + f.vy * f.vy) < this.config.idleSpeedThreshold) f.idleTime += dt;
      else f.idleTime = 0;
    }

    const canSettle = this.hasFloraHabitat();
    let largestFish = 0;
    // 5. metabolism (basal, scaled by toxin/resistance upkeep, + move); wounds
    //    heal; starvation/age/wound death resolves in step 14
    for (const f of this.fish) {
      f.age += dt;
      // growth: fish younger than 10 s grow linearly from birthSize to
      // adultSize (deterministic in age; maxEnergy stays the adult capacity);
      // recomputed mass feeds the basal cost below
      if (f.age < ADULT_SECONDS + dt) {
        const t = Math.min(1, f.age / ADULT_SECONDS);
        const s = f.birthSize + (f.adultSize - f.birthSize) * t;
        if (s !== f.size) {
          f.size = s;
          f.mass = s * s * 0.01;
        }
      }
      largestFish = Math.max(largestFish, f.size);
      const basal = fishBasalCost(f, dt, this.config);
      const cost = basal
        * basalMultiplier(f.toxicity, f.resistance, this.config)
        + moveCost(f, dt, this.config);
      f.energy -= cost;
      if (f.wounds > 0) f.wounds = Math.max(0, f.wounds - WOUND_HEAL_RATE * dt);
      if (!f.wounds && f.bites) f.bites = undefined;
      // fish pay 100% basal; a fraction of it accumulates as excreta and
      // dissolves into the ground grid once the mass-scaled threshold trips
      f.excreta += this.config.excretionFrac * basal;
      if (f.excreta >= this.config.excretaPerMass * f.mass) {
        // The seed pays the current rooting cost from its own energy, so a
        // backlog of carried seeds can't bypass competition.
        const rootingCost = f.carriedSeed ? ROOTING_COST * rootPressure(this.plants.length) : 0;
        if (f.carriedSeed && f.carriedSeed.energy > rootingCost && canSettle && this.plants.length < this.config.maxPlants) {
          const carried: CarriedSeed = f.carriedSeed;
          f.carriedSeed = null;
          const child = this.spawnPlant(f.x, 0, carried.genome);
          child.energy = Math.min(child.maxEnergy, carried.energy - rootingCost);
          child.nutrient = Math.min(child.nutrientMax, carried.nutrient ?? 0);
          const parent = this.plants.find((p) => p.id === carried.parentId);
          if (parent) parent.offspring++;
        }
        groundAdd(this.ground, f.x, f.excreta);
        f.excreta = 0;
      }
    }
    this.prepareShade();
    // At 180 plants, root competition consumes 0.05 nutrient/s per plant,
    // about the surplus a fully grown 80 px plant can harvest. Overcrowded
    // stands draw down stored reserves progressively faster above that point.
    const pressure = rootPressure(plantArr.length);
    const rootUpkeep = 0.05 * Math.min(1, pressure * pressure);
    // Above the target, scale additional losses to storage capacity so big
    // plants can't simply outlast every smaller strain on their larger tanks.
    // At 320 this draws down about 1% of a full reserve per second.
    const excessDrain = Math.max(0, pressure * pressure - 1) / 18000;
    for (let pi = 0; pi < plantArr.length; pi++) {
      const p = plantArr[pi];
      // fused from step 1 (first reads: step 7 repro, step 13 seeding)
      if (p.cooldown > 0) p.cooldown--;
      if (p.seedCooldown > 0) p.seedCooldown--;
      p.age += dt;
      // plants carry the toxicity upkeep term of the basal multiplier (no immune cost)
      const metabolicMass = Math.pow(plantMass(p), 0.75);
      const cost = this.config.plantBasal * metabolicMass * dt
        * basalMultiplier(p.toxicity, 0, this.config);
      // plant basal metabolism feeds the water grid at the plant position (10% lost)
      if (cost > 0) ambientAdd(this.ambient, p.x, p.y, cost * 0.9);
      // photosynthesis: scaled by foliage area proxy (bushiness), the
      // photosynthesis surface gene, ABSOLUTE crown height with a floor
      // (round-19: 0.45 + height/180, clamped at 2.2 — the pure height/180
      // term left a floor-height sprout earning ~0.6 E/s, which one small
      // grazer out-drained; the 0.45 floor lifts short plants ~3.5x while the
      // clamp keeps tall crowns unchanged, so shade remains the density
      // brake), the crown light level, the computed brain efficiency
      // (log-scaled brain size) as metabolic efficiency, plus the shade
      // factor from neighboring plants (density penalty); clamped at maxEnergy
      if (p.nutrient > 0 && !p.starvationTicks) {
        p.energy = Math.min(
          p.maxEnergy,
          p.energy + this.config.photo
            * (0.5 + p.genome.appearance.bushiness)
            * (0.5 + p.genome.appearance.surface)
            * Math.min(2.2, 0.45 + p.height / 180)
            * lightAt(p.y - p.height, this.config)
            * p.brain.efficiency
            * this.shadeOf(p, pi, this.config)
            * dt,
        );
      }
      // nutrient uptake from the ground grid at the root column
      // (fish excreta / coral metabolism -> ground -> plant roots). Round-19
      // two-resource model: this fills the plant's NUTRIENT pool only — never
      // its energy — so ground nutrients gate growth/reproduction while light
      // gates metabolism (see the PLANT_NUTRIENT_* constants above)
      // Fractional height alone favors dwarf strains: at 200 px a tall
      // plant used to draw less than its upkeep, even in rich soil. A built
      // canopy powers extra root uptake where the soil can actually supply it.
      const soil = groundAt(this.ground, p.x);
      // One full patch (16 units) can support up to a second root's worth
      // of uptake, tapering to zero as that patch is depleted.
      const canopy = canopyShare(p.height) * Math.min(1, soil / 16);
      const uptake = Math.min(
        soil,
        p.nutrientMax - p.nutrient,
        this.config.plantUptake
          * (0.5 + p.genome.appearance.bushiness)
          * (p.height / p.maxHeight + canopy)
          * dt,
      );
      if (uptake > 0) {
        groundAdd(this.ground, p.x, -uptake);
        p.nutrient += uptake;
      }
      // nutrient upkeep (round-19 two-resource model, see PLANT_NUTRIENT_UPKEEP):
      // tissue maintenance consumes ground nutrient at a fraction of the energy
      // basal coefficient — this keeps the ground flux FLOWING through the
      // stand instead of sequestering in full pools
      let upkeep = PLANT_NUTRIENT_UPKEEP * metabolicMass + rootUpkeep;
      if (excessDrain > 0) {
        // Reuse the local root neighborhood: isolated plants fare better
        // than those competing in a dense patch, irrespective of height.
        const neighbors = this.shadeStart[pi + 1] - this.shadeStart[pi];
        upkeep += excessDrain * p.nutrientMax * this.rootExposure[pi] * (0.6 + Math.min(1, neighbors / 8));
      }
      p.nutrient = Math.max(0, p.nutrient - upkeep * dt);
      p.energy -= cost;
    }
    for (const c of this.corals) {
      // fused from step 1 (first read: step 7 repro; stingCooldown has no readers)
      if (c.cooldown > 0) c.cooldown--;
      if (c.stingCooldown > 0) c.stingCooldown--;
      c.age += dt;
      const cost = basalCost(c.size * c.size * 0.02, dt, this.config)
        * basalMultiplier(c.toxicity, 0, this.config);
      // coral basal metabolism feeds the ground grid at its x (detritus for plants)
      if (cost > 0) groundAdd(this.ground, c.x, cost);
      c.energy -= cost;
    }

    // 6. Feeding: direct bites pay by force and mass, followed by coral stings.
    for (let i = 0, n = this.fish.length; i < n; i++) {
      const f = this.fish[i];
      const motors = f.out.length === IO.fish.outputs;
      if (this.lastOut(f, motors ? MOTOR.bite : OUT_FISH_BITE) <= 0.5 || f.cooldown > 0 || f.energy <= 0 || f.wounds >= healthThreshold(f)) continue;
      // Only a real meal or strike triggers feeding recovery.
      const target = this.findEdible(f, largestFish);
      // A hunter with both seek and bite active can tear through a nearby
      // shelter. This decision never queries the presence of a hidden fish.
      if (!target && (motors ? f.out[MOTOR.thrust] > 0.5 : f.out[OUT_FISH_PREY] > 0.5)
        && canEatFish(f.genome.traits.diet)) this.breakCover(f);
      if (!target || target.energy <= 0) continue;
      if (target.kind === 'fish') {
        this.applyFishBite(f, target);
      } else if (target.kind === 'corpse') {
        this.scavenge(f, target);
      } else if (motors && target.kind === 'food' && target.foodKind === 'dragonfly') {
        const gained = target.energy * dietGainScale(f.genome.traits.diet);
        target.energy = 0;
        f.cooldown = feedingTicks(f, 14);
        this.feed(f, gained);
      } else {
        const attempt = this.config.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);
        const portion = target.kind === 'food' ? (target.foodKind === 'dragonfly' ? 14 : 10) : f.size;
        f.cooldown = feedingTicks(f, portion);
        // A depleted plant charges only the fraction of a mouthful taken.
        // Both grazing effort and toxin exposure use the actual transfer.
        const scale = target.kind === 'plant' ? PLANT_GRAZE_SCALE : dietGainScale(f.genome.traits.diet);
        const full = attempt * 2 * scale;
        const transfer = target.kind === 'plant' ? grazePlant(target, full, this.ground) : Math.min(target.energy, full);
        const cost = target.kind === 'plant'
          ? grazingCost(f, attempt) * (transfer < full ? transfer / full : 1)
          : attempt;
        if (target.kind !== 'plant') target.energy -= transfer;
        const toxin = target.kind === 'food' ? 0 : target.toxicity * (1 - f.resistance) * transfer;
        f.energy -= cost + toxin;
        this.feed(f, transfer, cost + toxin);
      }
    }
    for (let i = 0, n = this.corals.length; i < n; i++) {
      const c = this.corals[i];
      if (c.toxicity <= 0 || c.energy <= 0) continue;
      // stingPulse > 0.5 doubles the sting factor for that tick (aggression)
      const factor = 1 + Math.max(0, this.lastOut(c, OUT_CORAL_STING));
      let stinging = false;
      // fish positions are LIVE here (post-movement): query fishLiveHash at
      // the max sting reach, then apply the exact overlap predicate
      const stingR = (c.size + largestFish) * 0.5;
      const qn = this.fishLiveHash.queryCount(c.x, c.y, stingR, this.fishQ);
      const fish = this.fish;
      for (let q = 0; q < qn; q++) {
        const e = fish[this.fishQ[q]];
        const dx = e.x - c.x;
        const dy = e.y - c.y;
        const overlap = (c.size + e.size) * 0.5;
        if (dx * dx + dy * dy >= overlap * overlap) continue;
        e.energy -= c.toxicity * (1 - e.resistance) * 0.01 * factor * dt;
        stinging = true;
      }
      if (stinging) c.energy -= 0.02 * factor * dt;
    }

    // 7. Reproduction (brain-gated), coral growth. Cap-safe: reproduction is
    //    skipped entirely at the cap — never spawn-then-drop-oldest, never a
    //    replacement (enforceCap only handles manual/initial over-spawns).
    for (let i = 0, n = this.fish.length; i < n; i++) {
      const f = this.fish[i];
      if (this.fish.length >= this.config.maxFish) break;
      // cheap gates first; mate/genome allocation only once they pass
      if (this.lastOut(f, f.out.length === IO.fish.outputs ? MOTOR.reproduce : OUT_FISH_REPRO) <= 0.5) continue;
      if (f.reproCooldown > 0 || f.cooldown > 0 || f.wounds >= healthThreshold(f)) continue;
      if (f.energy <= reproThreshold(f, this.config)) continue;
      // litter of 2..4 (young gene; two is the floor), invest 20%..60% of the
      // parent's ADULT maxEnergy; children are born at half the parent's
      // current size (task-1 growth plumbing) and split 90% of the invest as
      // their endowment. The first child is an EXACT clone of the spawning
      // parent (no mutation); the rest use the normal recombined/mutated path.
      const litter = 2 + Math.round(clamp(f.genome.traits.young, 0, 1) * 2);
      const room = this.config.maxFish - this.fish.length;
      if (room <= 0) break;
      const n = Math.min(litter, room);
      const invest = f.maxEnergy * (0.2 + 0.4 * clamp(f.genome.traits.reproEnergy, 0, 1));
      const cost = invest + this.config.cRepro * f.mass;
      if (f.energy <= cost) continue;
      const mate = this.findMate(f);
      const endowment = 0.9 * invest / n; // the full 0.9*invest total splits over the spawned children
      for (let c = 0; c < n; c++) {
        const g = c === 0
          ? cloneGenome(f.genome)
          : offspringGenome(f.genome, mate ? mate.genome : null, this.rng, this.innovation);
        const child = this.spawnFish(f.x, f.y, g, f.id, 0.5 * f.size);
        child.energy = Math.min(child.maxEnergy, endowment);
        this.recordBirth(f, child);
      }
      f.energy -= cost;
      f.reproCooldown = REPRO_COOLDOWN;
    }
    for (let i = 0, n = this.plants.length; i < n; i++) {
      const p = this.plants[i];
      if (!canSettle || this.plants.length >= this.config.maxPlants) break;
      if (this.lastOut(p, OUT_PLANT_REPRO) <= 0.5) continue;
      if (p.starvationTicks || p.energy <= reproThreshold(p, this.config)
        || p.cooldown !== 0 || plantMaturityRemaining(p) > 0) continue;
      const sparse = clamp(1 - this.plants.length / SPARSE_STAND_REF, 0, 1);
      const share = 1 - SPARSE_COST_DISCOUNT * sparse;
      const spore = this.fundPropagule(p, share);
      if (!spore) continue;
      const g = spore.genome;
      // Sparse stands receive a recruitment subsidy. The child always gets
      // the full provision and endowment; the parent pays its share plus
      // the cost of reproduction and any root competition surcharge.
      const childMaxEnergy = plantMaxEnergy(plantMaxHeight(g.appearance.bushiness));
      const provision = this.config.plantSporeFraction * childMaxEnergy;
      const cost = provision * share + this.config.cRepro * plantMass(p);
      if (p.energy <= cost) continue;
      const child = this.spawnPlant(
        clamp(p.x + this.rng.float(-SPORE_SPREAD, SPORE_SPREAD), 0, WORLD_W),
        p.y,
        g,
      );
      child.energy = provision;
      child.nutrient = spore.endowment;
      p.energy -= cost;
      p.nutrient -= spore.cost;
      p.cooldown = REPRO_COOLDOWN;
      p.offspring++;
    }
    for (let i = 0, n = this.corals.length; i < n; i++) {
      const c = this.corals[i];
      // water-depletion gate: no growth or larvae out of a starving cell (a
      // permanent size grown into a draining cell becomes a basal death trap)
      const fed = ambientAt(this.ambient, c.x, c.y) >= this.config.coralGrowthWaterMin;
      const grow = Math.max(0, this.lastOut(c, OUT_GROW));
      if (grow > 0 && c.size < MAX_CORAL_SIZE && fed) {
        const before = c.size;
        c.size = Math.min(MAX_CORAL_SIZE, c.size + 2 * grow * dt);
        if (c.size > c.maxSize) c.maxSize = c.size;
        // benefit-matched growth cost: coralGrowthCostK times the marginal
        // water-uptake benefit per px (coralUptake * ambient * 0.8 / 60 —
        // the denominator doubled with the doubled coral sizes, so a growth px
        // costs the same share of the uptake benefit it earns), so growing
        // pays back over the horizon encoded in coralGrowthCostK and corals
        // only grow where the water actually feeds them
        c.energy -= this.config.coralGrowthCostK
          * this.config.coralUptake
          * ambientAt(this.ambient, c.x, c.y)
          * 0.8 / MAX_CORAL_SIZE
          * (c.size - before);
      }
      // larvae drive OR saturation: the brain's larvae output is the usual
      // drive, but a coral above half energy splits regardless — surveys of
      // the fishless reef showed saturated non-spawning genotypes (their
      // larvae output pinned low by negative weights no bias prior can fix)
      // hoarding the vent input while the reef floor-rode at MIN_CORALS.
      // Strictly above the 0.5 spawn energy so a fresh coral must grow before
      // splitting; threshold is sensitive (0.6 reproduces the old
      // floor-riding trajectory). Spawning still pays the full provision and
      // respects cooldown/crowd/settlement gates.
      const saturated = c.energy > 0.5 * c.maxEnergy;
      if (this.lastOut(c, OUT_CORAL_LARVAE) <= 0.5 && !saturated) continue;
      if (!canSettle || this.corals.length >= this.config.maxCorals) continue;
      if (c.energy <= reproThreshold(c, this.config) || c.cooldown !== 0) continue;
      // negative density dependence: skip larvae while the neighborhood is
      // crowded, so the population settles below the cap instead of booming
      // into the water budget and crashing (dragonfly-rich water made the
      // boom-bust cycle visible on every seed)
      let crowd = 0;
      const crowdR2 = this.config.coralCrowdRadius * this.config.coralCrowdRadius;
      const cq = this.coralHash.queryCount(c.x, c.y, this.config.coralCrowdRadius, this.coralQ);
      for (let q = 0; q < cq; q++) {
        const idx = this.coralQ[q];
        if (idx === i) continue;
        const o = coralArr[idx];
        const ddx = o.x - c.x;
        const ddy = o.y - c.y;
        if (ddx * ddx + ddy * ddy <= crowdR2 && ++crowd >= this.config.coralCrowdLimit) break;
      }
      if (crowd >= this.config.coralCrowdLimit) continue;
      const childX = clamp(c.x + this.rng.float(-LARVA_SPREAD, LARVA_SPREAD), 0, WORLD_W);
      // settlement gate: newborn corals start near-starved, so a larva may
      // only settle where its own water cell can feed it and where it will
      // not immediately share that cell with an established neighbor (both
      // water-depletion density dependences act at the settlement site, not
      // the parent's)
      if (ambientAt(this.ambient, childX, c.y) < this.config.coralWaterMin) continue;
      let tooClose = false;
      for (let j = 0; j < this.corals.length; j++) {
        if (Math.abs(this.corals[j].x - childX) < this.config.coralSpacing) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      const g = offspringGenome(c.genome, null, this.rng, this.innovation);
      const child = this.spawnCoral(childX, c.y, g);
      const provision = this.config.coralLarvaEnergy * this.config.cRepro * c.size * c.size * 0.02;
      child.energy = provision;
      // sparse-reef aid (analogous to the plant spore discount): a sparse
      // reef's parents pay a discounted share while the child still banks the
      // full provision — the discounted share is ambient nutrient (see
      // SPARSE_REEF_REF above); dense reefs pay in full
      const sparse = clamp(1 - this.corals.length / SPARSE_REEF_REF, 0, 1);
      c.energy -= provision * 2 * (1 - SPARSE_COST_DISCOUNT * sparse);
      c.cooldown = this.config.coralReproCooldown;
      c.offspring++;
    }

    // 8. food drift/decay (leaks energy into the water grid); worms crawl
    //    along the floor, dragonflies hover in the top band
    let refreshFlies = 0;
    for (let i = this.foods.length - 1; i >= 0; i--) {
      const fd = this.foods[i];
      const prevX = fd.x;
      fd.x += fd.vx * dt;
      if (fd.x <= 0 || fd.x >= WORLD_W) {
        // clamp and reverse at the world edges instead of pinning
        fd.x = clamp(fd.x, 0, WORLD_W);
        fd.vx = -fd.vx;
      }
      if (fd.foodKind === 'worm') {
        // benthic crawl: hugs the terrain profile. A manual cursor drop far
        // above the seabed sinks at a constant speed until it lands; a crawl's
        // gap is just the terrain descent over the last step, which snaps
        // (exact terrain hugging, as the food-motion tests pin).
        const floorY = this.groundY(fd.x);
        const floor = floorY - 2;
        const descent = floorY - this.groundY(prevX);
        if (floor - fd.y > Math.max(WORM_SINK_SPEED * dt, descent)) {
          fd.y += WORM_SINK_SPEED * dt;
        } else {
          fd.y = floor;
        }
        fd.vy = 0;
      } else {
        // dragonflies fly: a manual cursor spawn below the top water band
        // first climbs into it, then hovers/bounces inside the band as usual
        if (fd.y > DRAGONFLY_BAND_BOTTOM) {
          fd.y = Math.max(DRAGONFLY_BAND_BOTTOM, fd.y - DRAGONFLY_CLIMB_SPEED * dt);
        } else {
          fd.y += fd.vy * dt;
          if (fd.y <= DRAGONFLY_BAND_TOP || fd.y >= DRAGONFLY_BAND_BOTTOM) {
            fd.y = clamp(fd.y, DRAGONFLY_BAND_TOP, DRAGONFLY_BAND_BOTTOM);
            fd.vy = -fd.vy;
          }
        }
      }
      fd.age += dt;
      const fly = fd.foodKind === 'dragonfly';
      const leaked = fd.energy * (fly ? DRAGONFLY_DECAY : ORGANIC_DECAY_RATE) * dt;
      fd.energy -= leaked;
      // Return the remainder to the same water cell on expiry. Removing
      // depleted flies before the spawn pass frees their slots immediately.
      ambientAdd(this.ambient, fd.x, fd.y, leaked);
      if (fd.energy <= (fly ? DRAGONFLY_DEPLETED : 0) || fd.age > fd.ttl) {
        // Swallowed flies have zero energy. They must wait for the usual
        // arrival interval, rather than funding an endless chain of meals.
        if (fly && fd.energy > 0 && fd.energy <= DRAGONFLY_DEPLETED) refreshFlies++;
        if (fd.energy > 0) ambientAdd(this.ambient, fd.x, fd.y, fd.energy);
        this.foods.splice(i, 1);
      }
    }

    // 8b. seeds drift (no gravity) and are eaten PASSIVELY by overlapping fish
    //     (no bite output, no bite cost): SEED_EATEN_SHARE of the energy is
    //     food now, the SEED_CARRIED_SHARE remainder rides in the gut until
    //     the next excretion plants it whole (see the seed-economics comment
    //     at the constants above). Expired seeds decay quarter/quarter into
    //     the water and ground grids.
    for (let i = this.seeds.length - 1; i >= 0; i--) {
      const s = this.seeds[i];
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (s.x <= 0 || s.x >= WORLD_W) {
        s.x = clamp(s.x, 0, WORLD_W);
        s.vx = -s.vx;
      }
      if (s.y <= 0 || s.y >= WORLD_H) {
        s.y = clamp(s.y, 0, WORLD_H);
        s.vy = -s.vy;
      }
      s.age += dt;
      let eaten = false;
      // fish positions are LIVE here (post-movement): query fishLiveHash at
      // the max fish size (the overlap radius), then pick the LOWEST array
      // index among qualifying fish — the first-break of the old full scan
      const qn = this.fishLiveHash.queryCount(s.x, s.y, largestFish, this.fishQ);
      const fish = fishArr;
      let eaterIdx = -1;
      for (let q = 0; q < qn; q++) {
        const idx = this.fishQ[q];
        if (eaterIdx >= 0 && idx > eaterIdx) continue;
        const f = fish[idx];
        // carnivores leave seeds untouched: seed eating is a herbivore/omnivore
        // dispersal partnership (they may still SENSE seeds via seedDx/seedDy)
        if (!canEatSeed(f.genome.traits.diet) || f.cooldown > 0 || f.energy <= 0 || f.wounds >= healthThreshold(f)) continue;
        const dx = f.x - s.x;
        const dy = f.y - s.y;
        if (dx * dx + dy * dy >= f.size * f.size) continue;
        if (eaterIdx < 0 || idx < eaterIdx) eaterIdx = idx;
      }
      if (eaterIdx >= 0) {
        const f = fish[eaterIdx];
        // the seed itself is intact: the carrier banks the full CARRIED share
        // regardless of diet, and the instant-food share is what the diet
        // class scales (omnivores gain only half of it — destruction, not
        // transfer, mirroring the old half/half omnivore penalty)
        const eatenShare = s.energy * SEED_EATEN_SHARE * dietGainScale(f.genome.traits.diet);
        f.cooldown = feedingTicks(f, 5);
        this.feed(f, eatenShare);
        if (!f.carriedSeed) {
          f.carriedSeed = {
            genome: s.genome,
            energy: s.energy * SEED_CARRIED_SHARE,
            // the establishment endowment rides in the gut with the carried share
            nutrient: s.nutrient,
            parentId: s.parentId,
          };
        }
        eaten = true;
      }
      if (eaten || s.age > s.ttl || s.energy <= 0) {
        // fishless decay is deliberately lean (25% of the energy, split
        // water/ground): seeds are a fish-powered dispersal strategy, and
        // generous decay was fertilizing ungrazed stands into coral-thugging
        // monocultures. The eaten path still credits eaten 25% + carried 75%.
        // The nutrient endowment is NOT lean: it returns to the ground whole
        // (it is establishment capital, not food) when no fish collects it.
        if (!eaten && s.energy > 0) {
          ambientAdd(this.ambient, s.x, s.y, s.energy * 0.125);
          groundAdd(this.ground, s.x, s.energy * 0.125);
        }
        if (!eaten && s.nutrient > 0) groundAdd(this.ground, s.x, s.nutrient);
        this.seeds.splice(i, 1);
      }
    }

    // 9. Fish bodies keep leaching into the water on the seabed. Ordinary
    // debris still splits between water and ground upon landing.
    for (let i = this.corpses.length - 1; i >= 0; i--) {
      const c = this.corpses[i];
      c.age += dt;
      const floorY = this.groundY(c.x) - 1 - (c.body ? c.body.size * 0.2 : 0);
      c.y = Math.min(c.y + CORPSE_SINK_SPEED * dt, floorY);
      if (c.body) {
        const released = c.age >= c.ttl ? c.energy : Math.min(c.energy, c.body.initialEnergy * dt / c.ttl);
        c.energy -= released;
        if (released > 0) ambientAdd(this.ambient, c.x, c.y, released);
        if (c.energy <= 0) this.corpses.splice(i, 1);
      } else if (c.y >= floorY || c.age > c.ttl) {
        const half = c.energy * 0.5;
        if (half > 0) {
          ambientAdd(this.ambient, c.x, c.y, half);
          groundAdd(this.ground, c.x, half);
        }
        this.corpses.splice(i, 1);
      }
    }

    // 10. water grid diffuse + decay, then coral absorption (filter feeding)
    // interior cells (all four neighbors in bounds) run branch-free; edges
    // keep the general branchy form with the same neighbor order (left,
    // right, up, down), so float results match the unsplit loop bit-for-bit.
    // Keep the intermediate float32 rounding of the raw diffuse value.
    const { cols, rows, values } = this.ambient;
    const diff = this.config.ambientDiffuse;
    const scratch = this.ambientScratch;
    if (rows >= 3 && cols >= 3) {
      for (let cy = 1; cy < rows - 1; cy++) {
        const row = cy * cols;
        for (let cx = 1; cx < cols - 1; cx++) {
          const i = row + cx;
          const v = values[i];
          const sum = values[i - 1] + values[i + 1] + values[i - cols] + values[i + cols];
          scratch[i] = Math.max(0, v + diff * (sum - 4 * v));
        }
      }
      for (let cx = 0; cx < cols; cx++) {
        // row 0: no up neighbor
        const i = cx;
        const v = values[i];
        let sum = 0;
        let n = 0;
        if (cx > 0) { sum += values[i - 1]; n++; }
        if (cx < cols - 1) { sum += values[i + 1]; n++; }
        sum += values[i + cols];
        n++;
        scratch[i] = Math.max(0, v + diff * (sum - n * v));
      }
      const lastRow = (rows - 1) * cols;
      for (let cx = 0; cx < cols; cx++) {
        // last row: no down neighbor
        const i = lastRow + cx;
        const v = values[i];
        let sum = 0;
        let n = 0;
        if (cx > 0) { sum += values[i - 1]; n++; }
        if (cx < cols - 1) { sum += values[i + 1]; n++; }
        sum += values[i - cols];
        n++;
        scratch[i] = Math.max(0, v + diff * (sum - n * v));
      }
      for (let cy = 1; cy < rows - 1; cy++) {
        // interior rows: first/last column only
        let i = cy * cols;
        let v = values[i];
        let sum = values[i + 1] + values[i - cols] + values[i + cols];
        scratch[i] = Math.max(0, v + diff * (sum - 3 * v));
        i += cols - 1;
        v = values[i];
        sum = values[i - 1] + values[i - cols] + values[i + cols];
        scratch[i] = Math.max(0, v + diff * (sum - 3 * v));
      }
    } else {
      for (let cy = 0; cy < rows; cy++) {
        for (let cx = 0; cx < cols; cx++) {
          const i = cy * cols + cx;
          const v = values[i];
          let sum = 0;
          let n = 0;
          if (cx > 0) { sum += values[i - 1]; n++; }
          if (cx < cols - 1) { sum += values[i + 1]; n++; }
          if (cy > 0) { sum += values[i - cols]; n++; }
          if (cy < rows - 1) { sum += values[i + cols]; n++; }
          scratch[i] = Math.max(0, v + diff * (sum - n * v));
        }
      }
    }
    const decay = this.config.ambientDecay;
    // settling: nutrients sink — each cell passes waterSettle of its content to
    // the cell directly below (mass-preserving), but only while that cell is
    // still water: settling stops at the seabed cell of each column, so water
    // pools just above the terrain under every column (bottom-heavy,
    // terrain-following) instead of draining into the cells under the sand
    const settle = this.config.waterSettle;
    // Fuse decay, copy and settling bottom-up. Round decay before moving
    // nutrient, exactly as if the decayed grid had been stored separately.
    for (let cx = 0; cx < cols; cx++) {
      const floor = this.ambientFloorRow[cx] * cols + cx;
      for (let i = floor; i < values.length; i += cols) values[i] = scratch[i] * decay;
      for (let i = floor - cols; i >= 0; i -= cols) {
        const v = Math.fround(scratch[i] * decay);
        const s = v * settle;
        values[i] = v - s;
        values[i + cols] += s;
      }
    }
    // Ground grid: horizontal diffusion + decay (single row: left/right only).
    const gvals = this.ground.values;
    const gscratch = this.groundScratch;
    const gdiff = this.config.groundDiffuse;
    const glast = gvals.length - 1;
    if (glast >= 2) {
      for (let i = 1; i < glast; i++) {
        const v = gvals[i];
        const sum = gvals[i - 1] + gvals[i + 1];
        gscratch[i] = Math.max(0, v + gdiff * (sum - 2 * v));
      }
      gscratch[0] = Math.max(0, gvals[0] + gdiff * (gvals[1] - gvals[0]));
      gscratch[glast] = Math.max(0, gvals[glast] + gdiff * (gvals[glast - 1] - gvals[glast]));
    } else {
      for (let i = 0; i < gvals.length; i++) {
        const v = gvals[i];
        let sum = 0;
        let n = 0;
        if (i > 0) { sum += gvals[i - 1]; n++; }
        if (i < glast) { sum += gvals[i + 1]; n++; }
        gscratch[i] = Math.max(0, v + gdiff * (sum - n * v));
      }
    }
    const gdecay = this.config.groundDecay;
    for (let i = 0; i < gvals.length; i++) gvals[i] = gscratch[i] * gdecay;
    for (const c of this.corals) {
      // filter feeding: uptake scales with surface area proxy (0.5 + size/60 —
      // the denominator doubled with the doubled coral sizes, so the
      // per-genome uptake multiplier matches the old 0.5 + size/30).
      // Satiation: a full coral stops filtering — an unsatiated full coral
      // keeps draining its cell and wastes the vent input, capping the reef's
      // carrying capacity (fishless reefs floor-rode at MIN_CORALS this way)
      const room = Math.max(0, (c.maxEnergy - c.energy) / 0.8);
      const pull = this.config.coralUptake * ambientAt(this.ambient, c.x, c.y)
        * (0.5 + c.size / MAX_CORAL_SIZE) * dt;
      const take = Math.min(pull, room);
      if (take > 0) {
        ambientAdd(this.ambient, c.x, c.y, -take);
        c.energy = Math.min(c.maxEnergy, c.energy + take * 0.8);
      }
    }

    // 11. vents pump water from the ground: 10% straight into the ground,
    //     90% into a compact water region around the vent mouth near the bed
    //     (the renderer plume visual stays as the water stream)
    for (const v of this.vents) {
      const total = v.strength * dt;
      groundAdd(this.ground, v.x, total * 0.1);
      const share = total * 0.9;
      const cell = this.config.ambientCell;
      const mouthY = v.y - 8;
      const c0 = Math.max(0, Math.floor((v.x - v.radius) / cell));
      const c1 = Math.min(cols - 1, Math.floor((v.x + v.radius) / cell));
      const r0 = Math.max(0, Math.floor((mouthY - v.radius) / cell));
      const r1 = Math.min(rows - 1, Math.floor((mouthY + v.radius) / cell));
      let wsum = 0;
      // the second pass reuses the pass-1 distances bit-identically instead
      // of recomputing them (sqrt is the expensive part of the vent fill)
      const vw = c1 - c0 + 1;
      const vh = r1 - r0 + 1;
      const cached = vw * vh <= this.ventD.length;
      let k = 0;
      for (let cy = r0; cy <= r1; cy++) {
        for (let cx = c0; cx <= c1; cx++) {
          const dx = (cx + 0.5) * cell - v.x;
          const dy = (cy + 0.5) * cell - mouthY;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (cached) this.ventD[k] = d;
          k++;
          if (d >= v.radius) continue;
          wsum += 1 - d / v.radius;
        }
      }
      if (wsum > 0) {
        k = 0;
        for (let cy = r0; cy <= r1; cy++) {
          for (let cx = c0; cx <= c1; cx++) {
            let d: number;
            if (cached) {
              d = this.ventD[k];
            } else {
              const dx = (cx + 0.5) * cell - v.x;
              const dy = (cy + 0.5) * cell - mouthY;
              d = Math.sqrt(dx * dx + dy * dy);
            }
            k++;
            if (d >= v.radius) continue;
            values[cy * cols + cx] += share * ((1 - d / v.radius) / wsum);
          }
        }
      }
    }

    // 12. background spawns on intervals with per-kind caps
    let worms = 0;
    let flies = 0;
    for (const fd of this.foods) {
      if (fd.foodKind === 'worm') worms++;
      else if (fd.foodKind === 'dragonfly') flies++;
    }
    if (this.tick % this.config.wormInterval === 0 && worms < WORM_CAP && this.foods.length < this.config.maxFoods) {
      this.spawnWorm();
    }
    if (this.config.dragonflySpawns) {
      const due = refreshFlies + (this.tick % this.config.dragonflyInterval === 0 ? 1 : 0);
      const arrivals = Math.min(due, DRAGONFLY_CAP - flies, this.config.maxFoods - this.foods.length);
      for (let i = 0; i < arrivals; i++) this.spawnDragonfly();
    }
    // anti-extinction maintenance: keep a minimal random-genome breeding
    // population. The plant/coral floors stay on the 600-tick interval; the
    // fish floor runs every tick at the END of the step (after step 14's
    // deaths and the caps), so no post-step snapshot ever reads below MIN_FISH.
    if (canSettle && this.tick % MAINTENANCE_INTERVAL === 0) {
      // Rate-capped seedling top-up: at most FLOOR_TOPUP_PER_PASS plants per
      // pass regardless of the shortfall, so the floor's energy injection
      // stays bounded at high minPlants (see FLOOR_TOPUP_PER_PASS above).
      let seeded = 0;
      while (seeded < FLOOR_TOPUP_PER_PASS
        && this.plants.length < this.config.minPlants
        && this.plants.length < this.config.maxPlants) {
        this.spawnPlant(this.rng.float(0, WORLD_W), WORLD_H, undefined, true);
        seeded++;
      }
      while (this.corals.length < MIN_CORALS && this.corals.length < this.config.maxCorals) {
        // floor reseeds settle only into viable water (same gate as larvae):
        // a coral dropped into a drained cell dies before it can ever spawn,
        // so the valve would churn without ever rebuilding the reef
        const x = this.rng.float(0, WORLD_W);
        if (ambientAt(this.ambient, x, WORLD_H) < this.config.coralWaterMin) break;
        this.spawnCoral(x, WORLD_H);
      }
    }

    // 13. plant growth, toxin production, foliage + sway updates
    // New spores and seedlings can contribute shade immediately.
    if (this.shadeCount !== this.plants.length) this.prepareShade();
    for (let pi = 0; pi < this.plants.length; pi++) {
      const p = this.plants[pi];
      const grow = Math.max(0, this.lastOut(p, OUT_GROW));
      if (p.nutrient > PLANT_RECOVERY_RESERVE && grow > 0 && p.height < p.maxHeight) {
        // round-19 two-resource model: growth spends BOTH resources — the
        // benefit-matched energy cost below AND a flat nutrient cost per px
        // (PLANT_NUTRIENT_PER_PX) drawn from the ground-fed nutrient pool.
        // Without nutrient the grow drive simply stalls (the pool, not the
        // brain, caps the build), so a dense stand cannot grow — only the
        // shared ground flux can fund new tissue.
        const dh = Math.min(
          2 * grow * dt,
          p.maxHeight - p.height,
          (p.nutrient - PLANT_RECOVERY_RESERVE) / PLANT_NUTRIENT_PER_PX,
        );
        if (dh > 0) {
          p.height += dh;
          if (p.height > p.maxHeightReached) p.maxHeightReached = p.height;
          // benefit-matched growth cost: like the photosynthesis rate per px
          // (shade * surface genes) scaled by growthCostK — growing a px costs
          // roughly what that px earns over the payback horizon encoded in
          // growthCostK, so no height is strictly dominant and crowded plants
          // do not grow into their own shade. Round-20 fix: the crown LIGHT
          // factor is NOT in the cost — a zero-light (deep-water) plant must
          // still pay energy to grow, otherwise growth there is energy-free
          // and only gated by nutrient.
          p.energy -= this.config.growthCostK
            * (0.5 + p.genome.appearance.bushiness)
            * (0.5 + p.genome.appearance.surface)
            * this.shadeOf(p, pi, this.config)
            * p.brain.efficiency
            * dh;
          p.nutrient -= PLANT_NUTRIENT_PER_PX * dh;
        }
      }
      p.foliageRadius = 4 + p.height * 0.25;
      const toxin = Math.max(0, this.lastOut(p, OUT_PLANT_TOXIN));
      if (toxin > 0) {
        // toxin production is free here; its cost is the exponential basal
        // multiplier applied to the accumulated toxicity in step 5
        p.toxicity = Math.min(1, p.toxicity + 0.02 * toxin * dt);
      } else if (p.toxicity > p.genome.traits.toxicity) {
        // toxicity is a maintained state, not a ratchet: without sustained
        // toxin output it decays back toward the genome's baseline, so whole
        // stands cannot lock at toxicity 1 and starve out herbivory
        p.toxicity = Math.max(p.genome.traits.toxicity, p.toxicity - 0.02 * dt);
      }
      // seed output: drop when the brain says so, the plant can comfortably
      // afford it, its seed cooldown has elapsed, and a seed slot is free
      // (cap-safe: no eviction, the plant just keeps its energy and retries).
      // Round-19: the seed also carries the seedling's ground-nutrient
      // establishment endowment, paid from the parent's nutrient pool.
      const seedCost = Math.min(SEED_COST_MAX, Math.max(SEED_COST_MIN, 0.08 * p.maxEnergy));
      if (!p.starvationTicks && this.lastOut(p, OUT_PLANT_SEED) > 0.5 && p.seedCooldown === 0
        && this.seeds.length < this.config.maxSeeds && p.energy >= seedCost * 3
        && plantMaturityRemaining(p) === 0) {
        const seed = this.fundPropagule(p, 1);
        if (seed) {
          p.energy -= seedCost;
          p.nutrient -= seed.cost;
          p.seedsDropped++;
          p.seedCooldown = SEED_COOLDOWN;
          this.spawnSeed(
            p.x,
            p.y - p.height,
            seed.genome,
            seedCost,
            p.id,
            seed.endowment,
          );
        }
      }
      // Check after all spending, including growth. Starving plants still
      // take up nutrients and pay upkeep while they rebuild their reserve.
      if (p.nutrient >= PLANT_RECOVERY_RESERVE) p.starvationTicks = 0;
      else if (p.nutrient <= 0 || p.starvationTicks > 0) p.starvationTicks++;
      p.swayPhase = (p.swayPhase + dt * 2) % TAU;
    }

    // Freeze eligibility before distributing any rewards. Simultaneous deaths
    // cannot revive each other or divert a share from surviving hunters.
    this.fishById.clear();
    for (const f of this.fish) {
      if (f.wounds < healthThreshold(f) && f.energy > 0 && f.age <= f.lifespan
        && (f.hiding || f.idleTime < this.config.idleDeathSeconds)) this.fishById.set(f.id, f);
    }
    for (let i = this.fish.length - 1; i >= 0; i--) {
      const f = this.fish[i];
      if (this.fishById.has(f.id)) continue;
      this.fish.splice(i, 1);
      this.deaths++;
      // Score every cause of death, including prey killed by another fish.
      this.considerElite(f);
      if (f.wounds >= healthThreshold(f) && shareKill(f, this.tick, this.fishById, this.creditPrey)) {
        // the remainder dissolves into the bottom water cell under the death
        // x — mid-water dumps showed up as vertical green columns unrelated
        // to the vents
        ambientAdd(this.ambient, f.x, this.groundY(f.x) - 2, (1 - killStoreShare(f)) * Math.max(0, f.energy));
      } else {
        // Idle removals and uncredited wound kills retain the debris path:
        // a kin kill must not become a second way to collect a kill reward.
        const natural = f.energy <= 0 || f.age > f.lifespan;
        const tissue = Math.min(f.tissueEnergy, CORPSE_TISSUE_CAP * f.maxEnergy);
        // Tissue beyond the scavenging limit returns to the water once.
        if (f.tissueEnergy > tissue) ambientAdd(this.ambient, f.x, this.groundY(f.x) - 2, f.tissueEnergy - tissue);
        const energy = Math.max(0, f.energy) + tissue;
        const edible = natural && energy > 0;
        this.corpses.push({
          id: this.nextId++, kind: 'corpse', x: f.x, y: f.y, energy, age: 0,
          ttl: edible ? BODY_TTL : CORPSE_TTL,
          body: edible ? {
            size: f.size, left: Math.cos(f.heading) < 0, initialEnergy: energy,
            genome: { ...f.genome, speciesId: 0, nodes: [], connections: [] },
          } : undefined,
        });
      }
    }
    for (let i = this.plants.length - 1; i >= 0; i--) {
      const p = this.plants[i];
      if (p.energy <= 0 || p.age > p.lifespan || p.starvationTicks >= PLANT_STARVATION_TICKS) {
        // natural deaths evaluate for the plant elite archive
        eliteAdmit(
          this.plantElites,
          p.genome,
          plantEliteScore(p.age, p.offspring, p.maxHeightReached, p.seedsDropped, p.toxicity),
        );
        // round-19 two-resource model: the stored nutrient is conservative —
        // it returns to the ground cell at the plant's x (the energy corpse
        // keeps its existing water/ground split below)
        if (p.nutrient > 0) groundAdd(this.ground, p.x, p.nutrient);
        this.plants.splice(i, 1);
        this.deaths++;
        this.corpses.push({
          id: this.nextId++, kind: 'corpse',
          x: p.x, y: p.y, energy: Math.max(0, p.energy), age: 0, ttl: CORPSE_TTL,
        });
      }
    }
    for (let i = this.corals.length - 1; i >= 0; i--) {
      const c = this.corals[i];
      if (c.energy <= 0 || c.age > c.lifespan) {
        // natural deaths evaluate for the coral elite archive
        eliteAdmit(this.coralElites, c.genome, coralEliteScore(c.age, c.offspring, c.maxSize));
        this.corals.splice(i, 1);
        this.deaths++;
        this.corpses.push({
          id: this.nextId++, kind: 'corpse',
          x: c.x, y: c.y, energy: Math.max(0, c.energy), age: 0, ttl: CORPSE_TTL,
        });
      }
    }
    this.enforcePopulationCaps();
    // A fatal bite, starvation or cap removal on the maturity tick counts as
    // a loss. Resolve only young still alive after all of those checks.
    if (this.broods.size) for (const f of this.fish) {
      if (f.parentId >= 0 && f.age >= ADULT_SECONDS && f.age < ADULT_SECONDS + dt) this.resolveYoung(f, true);
    }
    const scheduled = this.tick % IMMIGRANT_INTERVAL === 0;
    const refresh = this.tick % FISH_REFRESH_TICKS === 0;
    // Rank after the death sweep and before any arrivals. Fill legacy/sparse
    // lists at the first scheduled pass, even if the tank is at capacity.
    if (scheduled && this.config.eliteSpawning && this.config.eliteFish && this.config.maxFish > 0) {
      const rng = makeRng(hash32(this.config.seed, this.tick, 0x524546));
      refreshFishBins(this.elites, ELITE_BIN_MAX, refresh, rng, this.innovation);
      refreshFishBins(this.broodElites, BROOD_BIN_MAX, refresh, rng, this.innovation);
    }
    this.refillFishDiets();
    if (scheduled && this.fish.length < this.config.maxFish) {
      this.spawnImmigrantFish(undefined, refresh ? 'ranked' : 'random');
    }
    // Include newborns in the same draw as their parents on the birth tick.
    // Deaths can also vacate a slot or remove a shelter from the spatial index.
    if (this.births !== birthsAfterMovement || this.deaths !== deathsAfterMovement) {
      this.assignShelters(this.indexCover());
    }
    // Drop a lost target even when another movement intention won this tick.
    for (const f of this.fish) {
      if (f.preyFocus && !this.validFocus(f, this.fishById.get(f.preyFocus.id))) f.preyFocus = undefined;
    }
  }

  /** Probe before spawning, including against newborns and earlier arrivals
   * this tick. Cover and feeding cooldowns are only temporary protection. */
  private tryRefill(diet: Diet): void {
    this.lastRefill[diet] = this.tick;
    const candidate = this.fishCandidate(diet);
    const size = adultFishSize(candidate.genome);
    const margin = 2 + size / 2;
    const top = (diet === 0 ? 2 * WORLD_H / 3 : 0) + margin;
    if (margin * 2 >= WORLD_W) return;
    let best = REFILL_CLEARANCE;
    let site: { x: number; y: number } | undefined;
    for (let i = 0; i < REFILL_SITES; i++) {
      // Sample left, right, seabed and open water equally.
      const zone = i % 4;
      const x = zone === 0 ? margin : zone === 1 ? WORLD_W - margin : this.rng.float(margin, WORLD_W - margin);
      const bottom = this.groundY(x) - margin;
      if (bottom < top) continue;
      const y = zone === 2 ? bottom : this.rng.float(top, bottom);
      let clearance = Infinity;
      for (const predator of this.fish) {
        if (!canEatFish(predator.genome.traits.diet)) continue;
        const dx = predator.x - x, dy = predator.y - y;
        clearance = Math.min(clearance, Math.sqrt(dx * dx + dy * dy) - fishReach(predator.size, size));
        if (clearance <= best) break;
      }
      if (clearance > best) {
        site = { x, y };
        best = clearance;
        if (best === Infinity) break;
      }
    }
    if (!site) return;
    const genome = this.acceptCandidate(candidate);
    if (dietBin(genome.traits.diet) !== diet) genome.traits.diet = DIET_BIN_CENTERS[diet];
    const fish = this.spawnFish(site.x, site.y, genome);
    this.launchImmigrant(fish, WORLD_W / 2, WORLD_H / 2);
  }

  /** Only the first tick can fill the whole starting population. Later
   * shortages get one safe attempt per diet per interval, without catch-up. */
  private refillFishDiets(): void {
    const { maxFish, minHerbivores, minOmnivores, minCarnivores } = this.config;
    if (this.fish.length >= maxFish) return;
    const ready = (i: Diet) => !this.lastRefill[i] || this.tick - this.lastRefill[i] >= REFILL_INTERVAL;
    if (!ready(0) && !ready(1) && !ready(2)) return;
    let h = minHerbivores, o = minOmnivores, c = minCarnivores;
    for (const f of this.fish) {
      if (h <= 0 && o <= 0 && c <= 0) return;
      const bin = dietBin(f.genome.traits.diet);
      if (bin === 0) h--;
      else if (bin === 1) o--;
      else c--;
    }
    if (this.tick === 1) {
      while (this.fish.length < maxFish && (h > 0 || o > 0 || c > 0)) {
        const diet = h >= o && h >= c ? 0 : o >= c ? 1 : 2;
        this.spawnImmigrantFish(diet);
        this.lastRefill[diet] = this.tick;
        if (diet === 0) h--; else if (diet === 1) o--; else c--;
      }
      return;
    }
    const deficit = [h, o, c];
    const due = ([0, 1, 2] as const).filter(i => deficit[i] > 0 && ready(i));
    due.sort((a, b) => this.lastRefill[a] - this.lastRefill[b] || deficit[b] - deficit[a]);
    for (const diet of due) {
      if (this.fish.length >= maxFish) break;
      this.tryRefill(diet);
    }
  }

  /** Shared nutrient budget for spores and drifting seeds. Reprice each
   * attempt so births earlier this tick already affect the next parent. */
  private fundPropagule(p: Plant, share: number): { genome: Genome; endowment: number; cost: number } | null {
    const establishment = propagationCost(p, this.plants.length);
    const minimum = SEED_NUTRIENT_ENDOW * plantMaxNutrient(plantMaxHeight(0));
    if (p.nutrient < establishment + minimum * share) {
      // Crowded roots must fund establishment before mutation. For sparse
      // stands retain the existing mutation stream and innovation history.
      if (establishment > 0 || discardPlantMutation(p.genome, this.rng)) return null;
    }
    const genome = offspringGenome(p.genome, null, this.rng, this.innovation);
    const endowment = SEED_NUTRIENT_ENDOW * plantMaxNutrient(plantMaxHeight(genome.appearance.bushiness));
    const cost = endowment * share + establishment;
    return p.nutrient >= cost ? { genome, endowment, cost } : null;
  }

  private recordBirth(parent: Fish, child: Fish): void {
    parent.offspring++;
    parent.offspringEnergy += child.energy;
    let b = this.broods.get(parent.id);
    if (!b) {
      b = { born: 0, survivors: 0, fed: 0, firstAge: null, pending: [], genome: null };
      this.broods.set(parent.id, b);
    }
    b.born++;
    b.pending.push({ id: child.id, age: parent.age });
  }

  private resolveYoung(child: Fish, survived: boolean): void {
    const b = this.broods.get(child.parentId);
    if (!b) return;
    const index = b.pending.findIndex(p => p.id === child.id);
    if (index < 0) return; // already resolved, or born before tracking began
    const [birth] = b.pending.splice(index, 1);
    if (survived) {
      b.survivors++;
      if (child.foodEnergy > 0) b.fed++;
      b.firstAge ??= birth.age;
    }
    if (b.genome && !b.pending.length) this.finishBrood(child.parentId, b);
  }

  private finishBrood(id: number, b: Brood): void {
    if (b.genome && b.survivors) admitBroodElite(this.broodElites[dietBin(b.genome.traits.diet)], b);
    this.broods.delete(id);
  }

  /** Use the same qualification and competition rules on every exit. */
  private considerElite(f: Fish): void {
    admitFishElite(this.elites[dietBin(f.genome.traits.diet)], f);
    if (f.parentId >= 0) this.resolveYoung(f, false);
    const b = this.broods.get(f.id);
    if (!b) return;
    // The parent must have eaten, but may die before adulthood. Its own
    // lifespan and inherited starting energy never add to the brood score.
    if (f.foodEnergy <= 0) { this.broods.delete(f.id); return; }
    b.genome = f.genome;
    if (!b.pending.length) this.finishBrood(f.id, b);
  }

  /** Also called after a limits edit, so paused worlds can be saved immediately. */
  enforcePopulationCaps(): void {
    this.enforceCap(this.fish, this.config.maxFish);
    this.enforceCap(this.plants, this.config.maxPlants);
    this.enforceCap(this.corals, this.config.maxCorals);
    while (this.foods.length > this.config.maxFoods) this.evictOldestFood();
    this.enforceCap(this.corpses, this.config.maxCorpses);
  }

  private enforceCap(arr: { age: number }[], cap: number): void {
    while (arr.length > cap) {
      let oldest = 0;
      for (let i = 1; i < arr.length; i++) {
        if (arr[i].age > arr[oldest].age) oldest = i;
      }
      if (arr === this.fish) {
        this.considerElite(this.fish[oldest]);
      } else if (arr === this.corpses) {
        const c = this.corpses[oldest];
        if (c.body) ambientAdd(this.ambient, c.x, c.y, c.energy);
      }
      arr.splice(oldest, 1);
    }
  }

  // ---- perception helpers ----
  //
  // Perception is allocation-free: squared distances everywhere, Math.sqrt only
  // for values that are actually emitted (closeness/bearing), and spatial-hash
  // queries into preallocated typed-array scratch for flora/food/seed/fish
  // candidate discovery, each followed by the exact original predicate.
  // Nearest-selection breaks exact distance ties by lower entity id (or, where
  // the old scan kept the first array occurrence, by lower array index) so
  // results never depend on grid-iteration order. Fish think every 2nd tick and
  // plants/corals every 20th, staggered by id, so per-tick brain cost is
  // divided accordingly.

  private prepareShade(): void {
    const plants = this.plants;
    const r = this.config.plantShadeRadius;
    if (this.shadeCount === plants.length && this.shadeRadius === r) {
      let i = 0;
      while (i < plants.length && this.shadeX[i] === plants[i].x && this.shadeY[i] === plants[i].y) i++;
      if (i === plants.length) return;
    }
    this.shadeCount = plants.length;
    this.shadeRadius = r;
    let end = 0;
    for (let i = 0; i < plants.length; i++) {
      const p = plants[i];
      this.shadeX[i] = p.x;
      this.shadeY[i] = p.y;
      // Uneven substrate makes some root sites more exposed to competition.
      // A stand of equal-age clones shouldn't exhaust every reserve at once.
      this.rootExposure[i] = 0.25 + 1.5 * (hash32(this.config.seed, p.x, 0x726f) / 4294967296);
      this.shadeStart[i] = end;
      const count = this.queryPlantsSorted(p.x, p.y, r);
      for (let j = 0; j < count; j++) {
        const idx = this.plantCand[j];
        if (idx === i) continue;
        const dx = plants[idx].x - p.x;
        const dy = plants[idx].y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        this.shadeNeighbors[end] = idx;
        this.shadeFalloff[end++] = 1 - Math.sqrt(d2) / r;
      }
    }
    this.shadeStart[plants.length] = end;
  }

  /**
   * Aggregate shade from neighbors inside plantShadeRadius, height-ASYMMETRIC
   * (round 20): each neighbor attenuates light by
   * (height/180) * (1 - d/r) * strength * vertical, where vertical is 0 when
   * the neighbor is SHORTER (a short plant cannot shade a taller one), the
   * reduced SHADE_EQUAL_HEIGHT share at equal height (self/density shade), and
   * up to ~1 for a much taller neighbor. Without the asymmetry long runs
   * collapsed to all-short stands (short plants shaded each other symmetrically
   * as hard as tall ones, so height never paid). This is the plant-loop density
   * penalty — crowded canopies share light, so dense stands grow and reproduce
   * slower. Use the original ascending order for bit-exact floating sums.
   */
  private shadeOf(p: Plant, selfIdx: number, config: WorldConfig): number {
    const minShade = config.plantMinShade;
    let shade = 1;
    const n = this.shadeStart[selfIdx + 1];
    const plants = this.plants;
    for (let i = this.shadeStart[selfIdx]; i < n; i++) {
      const o = plants[this.shadeNeighbors[i]];
      if (o.height < p.height) continue;
      // once shade reaches the floor clamp, further neighbors cannot change the
      // clamped result — stop scanning (dense stands stay O(few) per plant)
      if (shade <= minShade) return minShade;
      // height-asymmetry factor: how much of this neighbor's shade reaches the
      // plant's crown (rel < 0: neighbor SHORTER -> no shade; rel 0: equal
      // heights -> the reduced SHADE_EQUAL_HEIGHT density shade; rel 1: much
      // taller -> full shade)
      const rel = (o.height - p.height) / Math.max(o.height, 1);
      const vertical = SHADE_EQUAL_HEIGHT + (1 - SHADE_EQUAL_HEIGHT) * rel;
      // height/180: doubled with the doubled plant heights so the relative
      // crown-height term is unchanged
      shade -= (o.height / 180) * this.shadeFalloff[i] * config.plantShadeStrength * vertical;
    }
    return Math.max(minShade, Math.min(1, shade));
  }

  private indexCover(): number {
    let top = WORLD_H;
    this.plantHash.clear();
    for (let i = 0; i < this.plants.length; i++) {
      const p = this.plants[i];
      this.insertPlantStem(i, p);
      top = Math.min(top, p.y - p.height - p.foliageRadius);
    }
    this.coralHash.clear();
    for (let i = 0; i < this.corals.length; i++) {
      const c = this.corals[i];
      this.coralHash.insert(i, c.x, c.y);
      top = Math.min(top, c.y - 2 * c.size);
    }
    return top;
  }

  /** Draw by stable ID, independent of fish order, age and lineage. Keep
   * the best three ranks per shelter without sorting or consuming sim RNG.
   * Reusing the draw for three seconds avoids flicker and survives reloads. */
  private assignShelters(coverTop: number): void {
    const round = Math.floor((this.tick - 1) / SHELTER_DRAW_TICKS);
    const slots = this.shelterSlots;
    slots.fill(-1, 0, (this.plants.length + this.corals.length) * SHELTER_CAPACITY);
    for (let i = 0; i < this.fish.length; i++) {
      const f = this.fish[i];
      f.hiding = false;
      if (f.y < coverTop) continue;
      const shelter = this.primaryShelter(f);
      if (shelter < 0) continue;
      const rank = hash32(this.config.seed, round, f.id);
      this.shelterRank[i] = rank;
      const start = shelter * SHELTER_CAPACITY;
      let worst = start;
      for (let j = start; j < start + SHELTER_CAPACITY; j++) {
        if (slots[j] < 0) { worst = j; break; }
        if (this.shelterRank[slots[j]] > this.shelterRank[slots[worst]]) worst = j;
      }
      const previous = slots[worst];
      if (previous >= 0) {
        if (rank >= this.shelterRank[previous]) continue;
        this.fish[previous].hiding = false;
      }
      slots[worst] = i;
      f.hiding = true;
    }
  }

  private shelterFull(index: number): boolean {
    // The draw fills slots left to right before replacing lower ranks.
    return this.shelterSlots[(index + 1) * SHELTER_CAPACITY - 1] !== -1;
  }

  /** Aggregate cover determines eligibility. In overlapping foliage each
   * fish competes for just the strongest contributor, with stable ID ties. */
  private primaryShelter(f: Fish): number {
    let cover = 0;
    let strongest = 0;
    let shelter = -1;
    let bestId = Infinity;
    const pn = this.queryPlantsSorted(f.x, f.y, MAX_FOLIAGE_RADIUS);
    const plants = this.plants;
    for (let i = 0; i < pn; i++) {
      const p = plants[this.plantCand[i]];
      const dx = f.x - p.x;
      const dy = f.y - (p.y - p.height); // foliage center, not the root
      const d = Math.sqrt(dx * dx + dy * dy);
      const contrib = (p.height / 30) * Math.max(0, 1 - d / p.foliageRadius);
      if (contrib <= 0) continue;
      cover += contrib;
      if (contrib > strongest || (contrib === strongest && p.id < bestId)) {
        strongest = contrib;
        bestId = p.id;
        shelter = this.plantCand[i];
      }
    }
    const cn = this.queryCoralsSorted(f.x, f.y, MAX_CORAL_SIZE * 2);
    const corals = this.corals;
    for (let i = 0; i < cn; i++) {
      const c = corals[this.coralCand[i]];
      const dx = f.x - c.x;
      const dy = f.y - c.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      const contrib = (c.size / 12) * Math.max(0, 1 - d / (c.size * 2));
      if (contrib <= 0) continue;
      cover += contrib;
      if (contrib > strongest || (contrib === strongest && c.id < bestId)) {
        strongest = contrib;
        bestId = c.id;
        shelter = plants.length + this.coralCand[i];
      }
    }
    return cover >= 0.6 + f.size / 20 ? shelter : -1;
  }

  private breakCover(f: Fish): void {
    const reach = f.size * 0.8 + 4;
    let nearest: Plant | Coral | undefined;
    let best = reach * reach;
    const pn = this.queryPlantsSorted(f.x, f.y, reach);
    for (let i = 0; i < pn; i++) {
      const p = this.plants[this.plantCand[i]];
      const d2 = (p.x - f.x) ** 2 + (p.y - p.height - f.y) ** 2;
      if (p.energy > 0 && d2 <= best) { nearest = p; best = d2; }
    }
    const cn = this.coralHash.queryCount(f.x, f.y, reach, this.coralQ);
    for (let i = 0; i < cn; i++) {
      const c = this.corals[this.coralQ[i]];
      const d2 = (c.x - f.x) ** 2 + (c.y - f.y) ** 2;
      if (c.energy > 0 && d2 <= best) { nearest = c; best = d2; }
    }
    if (!nearest) return;
    const cost = this.config.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce);
    f.energy -= cost;
    f.cooldown = feedingTicks(f, f.size);
    nearest.energy = Math.max(0, nearest.energy - 2 * cost);
  }

  private validFocus(f: Fish, prey: Fish | undefined): prey is Fish {
    if (!prey || prey === f || prey.energy <= 0 || prey.wounds >= healthThreshold(prey)) return false;
    if (!canSpot(this.config.seed, this.tick, f, prey)) return false;
    if (!canEatFish(f.genome.traits.diet) || prey.parentId === f.id || relatedWithin(f, prey)) return false;
    return (prey.x - f.x) ** 2 + (prey.y - f.y) ** 2 <= this.config.seekRange ** 2;
  }

  private findEdible(f: Fish, largestFish: number): Fish | Plant | Coral | Food | Corpse | undefined {
    // The direct bite runs after movement. Respect the same focus without
    // extending bite reach or spending the next strike on a passing fish.
    if (f.preyFocus) {
      const id = f.preyFocus.id;
      const prey = this.fish.find(e => e.id === id);
      if (!this.validFocus(f, prey)) f.preyFocus = undefined;
      else if (prey.age > 0 && (prey.x - f.x) ** 2 + (prey.y - f.y) ** 2 <= fishReach(f.size, prey.size) ** 2) return prey;
    }
    const range = f.size * 0.8 + 4;
    const range2 = range * range;
    let best: Fish | Plant | Coral | Food | Corpse | undefined;
    let bestD2 = Infinity;
    let bestId = 0;

    const diet = f.genome.traits.diet;
    const fn = canEatFood(diet) && this.foods.length > 0
      ? this.foodHash.queryCount(f.x, f.y, range, this.foodQ)
      : 0;
    const foods = this.foods;
    for (let i = 0; i < fn; i++) {
      const idx = this.foodQ[i];
      if (this.isEatenFood(idx)) continue;
      const t = foods[idx];
      if (f.out.length === IO.fish.outputs && t.energy <= 0) continue;
      const dx = t.x - f.x;
      const dy = t.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= range2 && (d2 < bestD2 || (d2 === bestD2 && t.id < bestId))) {
        bestD2 = d2;
        bestId = t.id;
        best = t;
      }
    }
    const cn = canEatPlant(diet) && this.corals.length > 0
      ? this.coralHash.queryCount(f.x, f.y, range, this.coralQ)
      : 0;
    const corals = this.corals;
    for (let i = 0; i < cn; i++) {
      const t = corals[this.coralQ[i]];
      const dx = t.x - f.x;
      const dy = t.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 <= range2 && (d2 < bestD2 || (d2 === bestD2 && t.id < bestId))) {
        bestD2 = d2;
        bestId = t.id;
        best = t;
      }
    }
    // plants are bitten at the stem (squared point-to-segment distance);
    // only plant-eaters (canEatPlant) bite plants
    let pn = 0;
    if (canEatPlant(diet)) {
      pn = this.queryPlantsSorted(f.x, f.y, range);
      const plants = this.plants;
      for (let i = 0; i < pn; i++) {
        const t = plants[this.plantCand[i]];
        const d2 = distToSegmentSq(f.x, f.y, t.x, t.y, t.x, t.y - t.height);
        if (d2 <= range2 && (d2 < bestD2 || (d2 === bestD2 && t.id < bestId)) && t.energy > 0) {
          bestD2 = d2;
          bestId = t.id;
          best = t;
        }
      }
    }
    const qn = !f.preyFocus && canEatFish(diet) ? this.fishLiveHash.queryCount(f.x, f.y, fishReach(f.size, largestFish), this.fishQ) : 0;
    const fish = this.fish;
    // Fish-eaters can bite any size, even if the target is also a threat.
    for (let i = 0; i < qn; i++) {
      const e = fish[this.fishQ[i]];
      if (e === f || e.age === 0 || e.energy <= 0 || e.wounds >= healthThreshold(e)) continue;
      // a parent never bites its own child (kills the replicate-then-eat loop)
      if (e.parentId === f.id) continue;
      if (f.out.length === IO.fish.outputs && relatedWithin(f, e)) continue;
      const dx = e.x - f.x;
      const dy = e.y - f.y;
      const d2 = dx * dx + dy * dy;
      const reach = fishReach(f.size, e.size);
      if (!canSpot(this.config.seed, this.tick, f, e)) continue;
      if (d2 <= reach * reach && (d2 < bestD2 || (d2 === bestD2 && e.id < bestId))) {
        bestD2 = d2;
        bestId = e.id;
        best = e;
      }
    }
    // an overlapping plant is FELT, not just seen: for herbivore-leaning fish,
    // a plant whose foliage contains the fish and whose stem is in bite range
    // wins over foods and corals even if those are nearer; a fish prey target
    // stays only when it is actually closer than that plant's stem
    // (candidates iterated in ascending array index, so the strict "first
    // overlap wins" tie rule matches the old full scan)
    if (canEatPlant(diet)) {
      const plants = this.plants;
      let overlap: Plant | undefined;
      let overlapD2 = Infinity;
      for (let i = 0; i < pn; i++) {
        const t = plants[this.plantCand[i]];
        const cdx = t.x - f.x;
        const cdy = t.y - t.height - f.y;
        if (cdx * cdx + cdy * cdy > t.foliageRadius * t.foliageRadius) continue;
        const d2 = distToSegmentSq(f.x, f.y, t.x, t.y, t.x, t.y - t.height);
        if (d2 > range2) continue;
        if (d2 < overlapD2 && t.energy > 0) {
          overlapD2 = d2;
          overlap = t;
        }
      }
      if (overlap && !(best && best.kind === 'fish' && bestD2 < overlapD2)) {
        best = overlap;
        bestD2 = overlapD2;
      }
    }
    if (canEatFish(diet)) {
      const body = this.nearestBody(f, range);
      if (body) {
        const d2 = (body.x - f.x) ** 2 + (body.y - f.y) ** 2;
        if (d2 < bestD2 || (d2 === bestD2 && body.id < bestId)) return body;
      }
    }
    return best;
  }

  /** Estimate the return on the first mouthful, not the entire carcass.
   * Account for the sinking target, time until feeding, and ongoing decay. */
  private worthPursuing(f: Fish, c: Corpse, d2: number): boolean {
    if (!c.body || c.energy <= 0) return false;
    const reach = f.size * 0.8 + 4;
    if (d2 <= reach * reach && f.cooldown === 0) return true;
    const cfg = this.config;
    // Cruise estimate from full thrust vs quadratic drag, plus the seek surge.
    const cruise = Math.sqrt(1200 * f.mass / ((4 + f.size) * Math.max(0.01, cfg.drag)));
    const speed = SEEK_SURGE_SPEED + cruise;
    const direct = Math.max(0, Math.sqrt(d2) - reach) / speed;
    const floor = this.groundY(c.x) - 1 - c.body.size * 0.2;
    const y = Math.min(floor, c.y + CORPSE_SINK_SPEED * direct);
    const travel = Math.max(0, Math.hypot(c.x - f.x, y - f.y) - reach) / speed;
    const time = Math.max(travel, f.cooldown * DT);
    if (c.age + time >= c.ttl) return false;
    const meal = Math.min(c.energy - c.body.initialEnergy * time / c.ttl, 0.1 * cfg.storagePerMass * f.mass);
    const cost = fishBasalCost(f, time, cfg) * basalMultiplier(f.toxicity, f.resistance, cfg)
      + cfg.moveCostK * 0.5 * f.mass * speed * speed * travel / f.brain.efficiency;
    return meal > cost && f.energy > cost;
  }

  private nearestBody(f: Fish, range: number, pursuing = false): Corpse | undefined {
    let best: Corpse | undefined;
    let limit = range * range;
    for (const c of this.corpses) {
      if (!c.body || c.energy <= 0) continue;
      const d2 = (c.x - f.x) ** 2 + (c.y - f.y) ** 2;
      if (d2 < limit || (d2 === limit && (!best || c.id < best.id))) {
        if (pursuing && !this.worthPursuing(f, c, d2)) continue;
        best = c;
        limit = d2;
      }
    }
    return best;
  }

  /** Soft remains require no attack. Both diets assimilate the entire
   * mouthful, up to 10% of the scavenger's current-size capacity. */
  private scavenge(f: Fish, c: Corpse): void {
    const meal = Math.min(c.energy, 0.1 * this.config.storagePerMass * f.mass);
    if (meal <= 0) return;
    c.energy -= meal;
    f.cooldown = feedingTicks(f, f.size);
    // Scavenged energy goes directly to stores; it cannot rebuild tissue.
    this.gainEnergy(f, meal);
    f.foodEnergy += meal;
    f.scavengedEnergy += meal;
  }

  private applySeekBodies(f: Fish, dt: number): boolean {
    const body = this.nearestBody(f, this.config.seekRange, true);
    if (!body) return false;
    const dx = body.x - f.x;
    const dy = body.y - f.y;
    const diff = wrapAngle(Math.atan2(dy, dx) - f.heading);
    f.heading = wrapAngle(f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt);
    if (dx * dx + dy * dy <= (f.size * 0.8 + 4) ** 2 && f.cooldown === 0 && f.energy > 0 && f.wounds < healthThreshold(f)) {
      this.scavenge(f, body);
    }
    return true;
  }

  private readonly creditPrey = (hunter: Fish, gain: number, paidCost = 0): void => {
    this.feed(hunter, gain, paidCost);
    hunter.preyEnergy += gain;
  };

  /** Manual and pursuit bites share wound credit, meal transfer and focus. */
  private applyFishBite(attacker: Fish, prey: Fish): void {
    const attempt = this.config.cBite * attacker.mass * (1 + 2 * attacker.genome.traits.biteForce);
    attacker.cooldown = feedingTicks(attacker, prey.size);
    attacker.energy -= attempt;
    wound(attacker, prey, this.tick);
    const meal = biteMeal(attacker, prey, attempt);
    if (meal > 0) {
      prey.energy -= meal;
      this.creditPrey(attacker, meal, attempt);
    }
    if (this.validFocus(attacker, prey)) {
      attacker.preyFocus = { id: prey.id, ticks: PREY_FOCUS_TICKS };
    } else attacker.preyFocus = undefined;
  }

  /** Shared, allocation-free slots for plant, prey, fly, body and small food. */
  private senseFood(kind: number, d2: number, bearing: number, id: number): boolean {
    if (d2 > this.foodDistances[kind] || (d2 === this.foodDistances[kind] && id >= this.foodIds[kind])) return false;
    this.foodDistances[kind] = d2;
    this.foodIds[kind] = id;
    this.fishInputs[26 + 2 * kind] = bearing;
    return true;
  }

  private thinkFish(f: Fish): void {
    // doubled with the 2x tank (was 24 + vision*116) so relative vision is preserved
    const range = 48 + f.genome.traits.vision * 232;
    const range2 = range * range;
    const minCos2 = Math.cos(this.config.theta) ** 2;
    const cosH = Math.cos(f.heading);
    const sinH = Math.sin(f.heading);
    const inp = this.fishInputs;
    const diet = f.genome.traits.diet;
    const eatsPlants = diet < DIET_PLANT_MAX;
    const eatsFish = diet > DIET_PREY_MIN;
    inp.fill(0, 25);
    this.foodDistances.fill(Infinity);
    let kin = 0, kinX = 0, kinY = 0, headingX = 0, headingY = 0, kinD2 = Infinity, threats = 0;
    let threatD2 = Infinity, threatId = Infinity;
    const biteRange2 = (f.size * 0.8 + 4) ** 2;
    const mouthful = this.config.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce) * 2 * PLANT_GRAZE_SCALE;

    let preyD2 = Infinity; let preyB = 0; let preyId = 0;
    let predD2 = Infinity; let predB = 0; let predId = 0;
    let mateD2 = Infinity; let mateB = 0; let mateId = 0;
    let coverD2 = Infinity; let coverB = 0; let coverId = 0;
    let coralD2 = Infinity; let coralB = 0; let coralId = 0;
    // directional slots: closest plant foliage center / coral center in range
    // (index tie-breaks keep the old first-in-array-order winner)
    let plantDirD2 = Infinity; let plantDx = 0; let plantDy = 0;
    let coralDirD2 = Infinity; let coralDx = 0; let coralDy = 0; let coralDirIdx = -1;
    let seedDirD2 = Infinity; let seedDx = 0; let seedDy = 0; let seedDirIdx = -1;
    let neighbors = 0;
    let localTox = 0;

    // foods: prey slot (spatial query; swallowed-this-tick dragonflies are
    // hidden via the eaten list, matching the old splice-immediately path)
    const fn = this.foodHash.queryCount(f.x, f.y, range, this.foodQ);
    const foods = this.foods;
    for (let i = 0; i < fn; i++) {
      const idx = this.foodQ[i];
      if (this.isEatenFood(idx)) continue;
      const t = foods[idx];
      const dx = t.x - f.x;
      const dy = t.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > range2) continue;
      const dot = dx * cosH + dy * sinH;
      if (d2 > 0 && (dot <= 0 || dot * dot < minCos2 * d2)) continue;
      if (eatsFish && t.energy > 0) this.senseFood(t.foodKind === 'dragonfly' ? 2 : 4, d2,
        d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0, t.id);
      if (d2 < preyD2 || (d2 === preyD2 && t.id < preyId)) {
        preyD2 = d2;
        preyId = t.id;
        preyB = d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0;
      }
    }

    if (eatsFish) {
      for (const c of this.corpses) {
        if (!c.body || c.energy <= 0) continue;
        const dx = c.x - f.x;
        const dy = c.y - f.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > range2) continue;
        const dot = dx * cosH + dy * sinH;
        if (d2 > 0 && (dot <= 0 || dot * dot < minCos2 * d2)) continue;
        this.senseFood(3, d2, d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0, c.id);
        if (d2 > preyD2 || (d2 === preyD2 && c.id >= preyId) || !this.worthPursuing(f, c, d2)) continue;
        preyD2 = d2;
        preyId = c.id;
        preyB = d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0;
      }
    }

    // one grid query for everything fish-related (vision + bite radius)
    const qRadius = Math.min(Math.max(range, f.size * 0.8 + 4), WORLD_DIAGONAL);
    const qn = this.fishHash.queryCount(f.x, f.y, qRadius, this.fishQ);
    const fish = this.fish;
    this.simCount = 0;
    for (let i = 0; i < qn; i++) {
      const idx = this.fishQ[i];
      const e = fish[idx];
      if (e === f) continue; // the grid holds fish only
      const dx = e.x - f.x;
      const dy = e.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > range2 || !canSpot(this.config.seed, this.tick, f, e)) continue;
      neighbors++;
      // kin/shoal recognition: keep the 5 nearest fish in range regardless of
      // heading, weighted by closeness after the scan
      this.trackKin(f, e, d2);
      const family = relatedWithin(f, e);
      if (family) {
        kin++; kinX += dx; kinY += dy;
        headingX += Math.cos(e.heading); headingY += Math.sin(e.heading);
        kinD2 = Math.min(kinD2, d2);
      }
      const dot = dx * cosH + dy * sinH;
      const visible = d2 === 0 || (dot > 0 && dot * dot >= minCos2 * d2);
      const inPred = threatens(f, e);
      // Nearby motion and a recent attacker can also be felt behind the fish.
      if (inPred && (visible || d2 <= biteRange2 || (e.id === f.lastBiterId && this.tick - f.lastBiteTick < 3 * TICK_HZ))) {
        threats++;
        if (d2 < threatD2 || (d2 === threatD2 && e.id < threatId)) {
          threatD2 = d2; threatId = e.id;
          inp[43] = d2 > 0 ? clamp(((f.vx - e.vx) * dx + (f.vy - e.vy) * dy) / (60 * Math.sqrt(d2)), -1, 1) : 0;
          inp[49] = 1 - Math.sqrt(d2) / range;
          inp[50] = d2 > 0 ? wrapAngle(Math.atan2(dy, dx) - f.heading) / Math.PI : 0;
        }
      }
      if (!visible) continue;
      const inPrey = eatsFish && e.parentId !== f.id;
      const isMate = e.energy / e.maxEnergy > MATE_ENERGY_FRACTION;
      if (!inPrey && !inPred && !isMate) continue;
      const bearing = d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0;
      if (inPrey && !family && e.energy > 0 && e.wounds < healthThreshold(e) && this.senseFood(1, d2, bearing, e.id)) {
        inp[41] = e.size / Math.max(1, f.size + e.size); // equal lengths = 0.5
        inp[42] = Math.min(1, e.wounds / healthThreshold(e));
      }
      if (inPrey && (d2 < preyD2 || (d2 === preyD2 && e.id < preyId))) {
        preyD2 = d2;
        preyId = e.id;
        preyB = bearing;
      }
      if (inPred && (d2 < predD2 || (d2 === predD2 && e.id < predId))) {
        predD2 = d2;
        predId = e.id;
        predB = bearing;
      }
      if (isMate && (d2 < mateD2 || (d2 === mateD2 && e.id < mateId))) {
        mateD2 = d2;
        mateId = e.id;
        mateB = bearing;
      }
    }

    // plants: cover slot (foliage center), local toxicity (root distance), seekHide target;
    // for herbivore-leaning fish the nearest plant is also a prey (food-slot)
    // candidate — always when the fish sits inside the foliage, else by FOV.
    // Round-20 plant-foraging aid: plant-eating fish sense the directional
    // plant offsets out to plantSeekRange (scent gradient), so a grazer can
    // point at a distant stand; the cover/prey slots stay vision-gated, and a
    // plant inside vision range wins the directional slot exactly as before,
    // so existing brains see identical inputs whenever a plant is near.
    // Candidates arrive in ascending array-index order (bitset compaction), so
    // the strict "<" here keeps the old first-in-array-order winner
    const plants = this.plants;
    const plantSenseR = eatsPlants ? Math.max(range, this.config.plantSeekRange, Math.sqrt(biteRange2)) : range;
    const plantSenseR2 = plantSenseR * plantSenseR;
    const pn = this.queryPlantsSorted(f.x, f.y, plantSenseR);
    for (let i = 0; i < pn; i++) {
      const t = plants[this.plantCand[i]];
      const rdx = t.x - f.x;
      const rdy = t.y - f.y;
      if (t.toxicity > localTox && rdx * rdx + rdy * rdy <= range2) localTox = t.toxicity;
      const dy = t.y - t.height - f.y;
      const d2 = rdx * rdx + dy * dy;
      if (eatsPlants && !inp[37] && t.energy > 0 && rdx * rdx <= biteRange2
        && distToSegmentSq(f.x, f.y, t.x, t.y, t.x, t.y - t.height) <= biteRange2) inp[37] = 1;
      if (d2 > plantSenseR2) continue;
      // closest plant in the (extended) sensing range feeds the plantDx/plantDy
      // directional inputs
      if (d2 < plantDirD2) {
        plantDirD2 = d2;
        plantDx = rdx;
        plantDy = dy;
        if (eatsPlants) {
          inp[35] = mouthful > 0 ? plantBiteEnergy(t, mouthful) / mouthful : 0;
          inp[36] = t.toxicity;
        }
      }
      if (d2 > range2) continue;
      // sitting inside the foliage means the plant is felt, not seen: it stays
      // a food candidate even when its crown center is outside the FOV
      const insideFoliage = d2 <= t.foliageRadius * t.foliageRadius;
      if (!insideFoliage) {
        const dot = rdx * cosH + dy * sinH;
        if (d2 > 0 && (dot <= 0 || dot * dot < minCos2 * d2)) continue;
      }
      const bearing = d2 > 0 ? (dy * cosH - rdx * sinH) / Math.sqrt(d2) : 0;
      // Occupied plants remain visible as food, but not as available cover.
      if (eatsPlants && t.energy > 0) this.senseFood(0, d2, bearing, t.id);
      if ((d2 < coverD2 || (d2 === coverD2 && t.id < coverId)) && !this.shelterFull(this.plantCand[i])) {
        coverD2 = d2;
        coverId = t.id;
        coverB = bearing;
      }
      if (eatsPlants && (d2 < preyD2 || (d2 === preyD2 && t.id < preyId))) {
        preyD2 = d2;
        preyId = t.id;
        preyB = bearing;
      }
    }

    // corals: coral slot + local toxicity
    const corals = this.corals;
    const cn = this.coralHash.queryCount(f.x, f.y, range, this.coralQ);
    for (let i = 0; i < cn; i++) {
      const idx = this.coralQ[i];
      const t = corals[idx];
      const dx = t.x - f.x;
      const dy = t.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (t.toxicity > localTox && d2 <= range2) localTox = t.toxicity;
      if (d2 > range2) continue;
      // closest coral in range feeds the coralDx/coralDy directional inputs
      if (d2 < coralDirD2 || (d2 === coralDirD2 && idx < coralDirIdx)) {
        coralDirD2 = d2;
        coralDirIdx = idx;
        coralDx = dx;
        coralDy = dy;
        inp[54] = t.toxicity;
      }
      const dot = dx * cosH + dy * sinH;
      if (d2 > 0 && (dot <= 0 || dot * dot < minCos2 * d2)) continue;
      if (d2 < coralD2 || (d2 === coralD2 && t.id < coralId)) {
        coralD2 = d2;
        coralId = t.id;
        coralB = d2 > 0 ? (dy * cosH - dx * sinH) / Math.sqrt(d2) : 0;
      }
    }

    // seeds: closest floating seed in range feeds the seedDx/seedDy inputs
    const sn = this.seeds.length === 0 ? 0 : this.seedHash.queryCount(f.x, f.y, range, this.seedQ);
    const seeds = this.seeds;
    for (let i = 0; i < sn; i++) {
      const idx = this.seedQ[i];
      const s = seeds[idx];
      const dx = s.x - f.x;
      const dy = s.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > range2) continue;
      if (d2 < seedDirD2 || (d2 === seedDirD2 && idx < seedDirIdx)) {
        seedDirD2 = d2;
        seedDirIdx = idx;
        seedDx = dx;
        seedDy = dy;
      }
    }

    inp[0] = preyD2 === Infinity ? 0 : 1 - Math.sqrt(preyD2) / range;
    inp[1] = predD2 === Infinity ? 0 : 1 - Math.sqrt(predD2) / range;
    inp[2] = coverD2 === Infinity ? 0 : 1 - Math.sqrt(coverD2) / range;
    inp[3] = coralD2 === Infinity ? 0 : 1 - Math.sqrt(coralD2) / range;
    inp[4] = mateD2 === Infinity ? 0 : 1 - Math.sqrt(mateD2) / range;
    inp[5] = preyB;
    inp[6] = predB;
    inp[7] = coverB;
    inp[8] = coralB;
    inp[9] = mateB;
    inp[10] = f.energy / f.maxEnergy;
    inp[11] = f.age / f.lifespan;
    inp[12] = Math.min(1, ambientAt(this.ambient, f.x, f.y) / 2);
    inp[13] = localTox;
    inp[14] = Math.min(1, neighbors / NEIGHBOR_DENSITY_NORM);
    inp[15] = f.hiding ? 1 : 0;
    // kin similarity: closeness-weighted appearance similarity of the 5
    // nearest fish in vision range, 0 when no fish is nearby
    let simSum = 0;
    let simW = 0;
    for (let i = 0; i < this.simCount; i++) {
      const w = 1 - Math.sqrt(this.simD2[i]) / range;
      simSum += this.simVal[i] * w;
      simW += w;
    }
    inp[16] = simW > 0 ? simSum / simW : 0;
    // edgeProximity: one signed neuron, -1 at the left wall, 0 at center,
    // +1 at the right wall
    inp[17] = clamp(f.x / (WORLD_W / 2) - 1, -1, 1);
    // directional plant/coral offsets (foliage/coral center relative to the
    // fish, normalized by vision range; +x right, +y down), 0 when none in range
    inp[18] = plantDirD2 === Infinity ? 0 : clamp(plantDx / range, -1, 1);
    inp[19] = plantDirD2 === Infinity ? 0 : clamp(plantDy / range, -1, 1);
    inp[20] = coralDirD2 === Infinity ? 0 : clamp(coralDx / range, -1, 1);
    inp[21] = coralDirD2 === Infinity ? 0 : clamp(coralDy / range, -1, 1);
    // depth: 0 at the surface, 1 at the bottom
    inp[22] = f.y / WORLD_H;
    // directional offset to the closest floating seed (normalized by vision
    // range; +x right, +y down), 0 when no seed is in range
    inp[23] = seedDirD2 === Infinity ? 0 : clamp(seedDx / range, -1, 1);
    inp[24] = seedDirD2 === Infinity ? 0 : clamp(seedDy / range, -1, 1);

    for (let i = 0; i < 5; i++) {
      const d2 = this.foodDistances[i];
      inp[25 + 2 * i] = d2 === Infinity ? 0 : 1 - Math.sqrt(d2) / range;
    }
    inp[38] = Math.min(1, f.wounds / healthThreshold(f));
    inp[39] = f.lastBiterId > 0 ? clamp(1 - (this.tick - f.lastBiteTick) / (3 * TICK_HZ), 0, 1) : 0;
    const history = f.energyHistory;
    inp[40] = history.length > 1 ? clamp(history[history.length - 1] - history[0], -1, 1) : 0;
    inp[44] = Math.min(1, f.lastSpeed / 60);
    inp[45] = Math.min(1, f.cooldown / TICK_HZ);
    inp[46] = Math.min(1, kin / NEIGHBOR_DENSITY_NORM);
    if (kin) {
      inp[47] = kinX || kinY ? wrapAngle(Math.atan2(kinY, kinX) - f.heading) / Math.PI : 0;
      inp[51] = headingX || headingY ? wrapAngle(Math.atan2(headingY, headingX) - f.heading) / Math.PI : 0;
      inp[52] = 1 - Math.sqrt(kinD2) / range;
    }
    inp[48] = clamp((this.groundY(f.x) - f.y - f.size / 2 - 1) / range, 0, 1);
    inp[53] = Math.min(1, threats / NEIGHBOR_DENSITY_NORM);

    if (f.out.length === IO.fish.outputs) this.positionInputs(f, inp, range, cosH, sinH);
    f.brain.think(inp, f.out);
    if (f.out.length === IO.fish.outputs) {
      // Discounts are awarded for actual aligned effort, never for a gate firing.
      const x = f.out[MOTOR.x], y = f.out[MOTOR.y];
      const chasing = (slot: number): boolean => {
        const p = POSITION_START + slot * 3, dx = inp[p], dy = inp[p + 1];
        return f.out[MOTOR.thrust] > 0 && x * dx + y * dy > 0.9 * Math.sqrt((x * x + y * y) * (dx * dx + dy * dy));
      };
      f.surfaceChase = f.y <= DRAGONFLY_BAND_BOTTOM && chasing(1);
      f.herbivoreChase = !f.surfaceChase && diet > DIET_PLANT_MAX && this.grazerTarget && chasing(2);
    }
    f.lastActivationTick = this.tick;
  }

  private grazerTarget = false;

  /** Signed world-space displacement plus availability (including at exact
   * contact). This pass only observes; it never turns, accelerates or feeds. */
  private positionInputs(f: Fish, inp: Float32Array, vision: number, cos: number, sin: number): void {
    const r = this.config.seekRange, r2 = r * r, v2 = vision * vision;
    const diet = f.genome.traits.diet;
    const put = (slot: number, dx: number, dy: number, scale = r): void => {
      const k = POSITION_START + slot * 3;
      inp[k] = dx / Math.max(1, scale); inp[k + 1] = dy / Math.max(1, scale); inp[k + 2] = 1;
    };
    inp[HEADING_START] = cos; inp[HEADING_START + 1] = sin;
    let shelter = Infinity, plant = Infinity, seed = Infinity, small = Infinity, fly = Infinity;
    const pr = Math.max(r, this.config.plantSeekRange);
    const pn = this.queryPlantsSorted(f.x, f.y, pr);
    for (let i = 0; i < pn; i++) {
      const idx = this.plantCand[i], p = this.plants[idx];
      const dx = p.x - f.x, dy = p.y - p.height - f.y, d = dx * dx + dy * dy;
      if (canEatPlant(diet) && p.energy > 0 && d <= pr * pr && d < plant) {
        plant = d; put(3, dx, dy, pr);
      }
      if (d <= r2 && d < shelter && !this.shelterFull(idx)) { shelter = d; put(0, dx, dy); }
    }
    for (let i = 0; i < this.corals.length; i++) {
      const c = this.corals[i], dx = c.x - f.x, dy = c.y - f.y, d = dx * dx + dy * dy;
      if (d <= r2 && d < shelter && !this.shelterFull(this.plants.length + i)) { shelter = d; put(0, dx, dy); }
    }
    if (canEatSeed(diet)) for (const s of this.seeds) {
      const dx = s.x - f.x, dy = s.y - f.y, d = dx * dx + dy * dy;
      if (d <= r2 && d < seed) { seed = d; put(4, dx, dy); }
    }
    if (canEatFood(diet)) {
      for (const t of this.foods) {
        const dx = t.x - f.x, dy = t.y - f.y, d = dx * dx + dy * dy;
        if (d > r2 || t.energy <= 0) continue;
        if (t.foodKind === 'dragonfly') {
          if (d < fly) { fly = d; put(1, dx, dy); }
        } else if (d < small) { small = d; put(11, dx, dy); }
      }
      const body = this.nearestBody(f, r, true);
      if (body) put(5, body.x - f.x, body.y - f.y);
    }
    const n = this.fishHash.queryCount(f.x, f.y, Math.max(r, vision), this.fishQ);
    let mate = Infinity, threat = Infinity, best = Infinity, bestId = Infinity;
    let kx = 0, ky = 0, hx = 0, hy = 0, cx = 0, cy = 0, kin = 0;
    const bias = (f.genome.traits.preyPreference ?? 0.5) - 0.5;
    const preferred = (1 - 0.4 * Math.abs(bias)) ** 2;
    const cone = Math.cos(this.config.theta) ** 2;
    this.grazerTarget = false;
    for (let i = 0; i < n; i++) {
      const e = this.fish[this.fishQ[i]];
      if (e === f || e.energy <= 0 || e.wounds >= healthThreshold(e)) continue;
      const dx = e.x - f.x, dy = e.y - f.y, d = dx * dx + dy * dy;
      if (d > r2 && d > v2) continue;
      if (!canSpot(this.config.seed, this.tick, f, e)) continue;
      const family = relatedWithin(f, e);
      if (d <= v2) {
        if (family) { kin++; kx += dx; ky += dy; hx += Math.cos(e.heading); hy += Math.sin(e.heading); }
        cx += dx / Math.max(1, d); cy += dy / Math.max(1, d);
        if (d < mate && e.energy / e.maxEnergy > MATE_ENERGY_FRACTION) { mate = d; put(10, dx, dy, vision); }
        const dot = dx * cos + dy * sin;
        if (d < threat && threatens(f, e) && ((dot > 0 && dot * dot >= cone * d) || d <= (f.size * .8 + 4) ** 2
          || (f.lastBiterId === e.id && this.tick - f.lastBiteTick < 3 * TICK_HZ))) {
          threat = d; put(6, dx, dy, vision);
        }
      }
      if (d > r2 || !canEatFish(diet) || family || e.parentId === f.id) continue;
      const favor = bias > 0 ? e.genome.traits.diet <= DIET_PREY_MIN : bias < 0 && e.genome.traits.diet > DIET_PLANT_MAX;
      const rank = f.preyFocus?.id === e.id ? -1 : favor ? d * preferred : d;
      if (rank < best || (rank === best && e.id < bestId)) {
        best = rank; bestId = e.id; put(2, dx, dy); this.grazerTarget = e.genome.traits.diet <= DIET_PREY_MIN;
      }
    }
    if (kin) { put(7, kx, ky, kin * vision); put(8, hx, hy, kin); }
    if (cx || cy) put(9, cx, cy, Math.sqrt(cx * cx + cy * cy));
  }

  /**
   * Insert `e` into the top-5 kin scratch (nearest first) if it qualifies.
   * Kept byte-for-byte compatible with the pre-index version: candidates
   * arrive in grid traversal order (identical to the old id-keyed grid's
   * traversal of the same insertion sequence), and the stable insertion
   * preserves that order on exact distance ties.
   */
  private trackKin(f: Fish, e: Fish, d2: number): void {
    const d2s = this.simD2;
    const vals = this.simVal;
    const n = this.simCount;
    if (n === 5 && d2 >= d2s[4]) return;
    const sim = 1 - appearanceDistance(f.genome.appearance, e.genome.appearance);
    let pos = n < 5 ? n : 4;
    while (pos > 0 && d2s[pos - 1] > d2) {
      d2s[pos] = d2s[pos - 1];
      vals[pos] = vals[pos - 1];
      pos--;
    }
    d2s[pos] = d2;
    vals[pos] = sim;
    if (n < 5) this.simCount = n + 1;
  }

  private thinkPlant(p: Plant, selfIdx: number): void {
    const inp = this.plantInputs;
    let crowding = 0;
    let ambientTox = p.toxicity;
    const plants = this.plants;
    const r2 = PLANT_SENSE_R * PLANT_SENSE_R;
    const pn = this.queryPlantsSorted(p.x, p.y, PLANT_SENSE_R);
    for (let i = 0; i < pn; i++) {
      const idx = this.plantCand[i];
      if (idx === selfIdx) continue;
      const t = plants[idx];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      if (dx * dx + dy * dy > r2) continue;
      crowding++;
      if (t.toxicity > ambientTox) ambientTox = t.toxicity;
    }
    // round-19 faunal sensors: nearest fish closeness over the wide range,
    // closeness-weighted fish count in the tighter traffic range, and nearest
    // coral closeness (plants share the ground with stinging corals). All
    // allocation-free grid queries, same pattern as thinkCoral.
    let fishProximity = 0;
    let fishDensity = 0;
    const fish = this.fish;
    const fn = this.fishHash.queryCount(p.x, p.y, PLANT_FISH_SENSE_R, this.fishQ);
    for (let i = 0; i < fn; i++) {
      const e = fish[this.fishQ[i]];
      const dx = e.x - p.x;
      const dy = e.y - p.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > PLANT_FISH_SENSE_R * PLANT_FISH_SENSE_R) continue;
      const d = Math.sqrt(d2);
      fishProximity = Math.max(fishProximity, 1 - d / PLANT_FISH_SENSE_R);
      if (d2 <= PLANT_FISH_DENSITY_R * PLANT_FISH_DENSITY_R) {
        fishDensity += 1 - d / PLANT_FISH_DENSITY_R;
      }
    }
    let coralProximity = 0;
    const cn = this.coralHash.queryCount(p.x, p.y, PLANT_CORAL_SENSE_R, this.coralQ);
    const corals = this.corals;
    for (let i = 0; i < cn; i++) {
      const t = corals[this.coralQ[i]];
      const dx = t.x - p.x;
      const dy = t.y - p.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > PLANT_CORAL_SENSE_R * PLANT_CORAL_SENSE_R) continue;
      coralProximity = Math.max(coralProximity, 1 - Math.sqrt(d2) / PLANT_CORAL_SENSE_R);
    }
    inp[0] = lightAt(p.y - p.height, this.config);
    inp[1] = p.energy / p.maxEnergy;
    inp[2] = p.height / p.maxHeight;
    inp[3] = Math.min(1, crowding / CROWDING_NORM);
    inp[4] = ambientTox;
    inp[5] = fishProximity;
    inp[6] = Math.min(1, fishDensity / PLANT_FISH_DENSITY_NORM);
    inp[7] = coralProximity;
    p.brain.think(inp, p.out);
  }

  private thinkCoral(c: Coral, selfIdx: number): void {
    const inp = this.coralInputs;
    let crowding = 0;
    let nearbyFish = 0;
    const corals = this.corals;
    const r2 = CORAL_SENSE_R * CORAL_SENSE_R;
    const cn = this.coralHash.queryCount(c.x, c.y, CORAL_SENSE_R, this.coralQ);
    for (let i = 0; i < cn; i++) {
      const idx = this.coralQ[i];
      if (idx === selfIdx) continue;
      const t = corals[idx];
      const dx = t.x - c.x;
      const dy = t.y - c.y;
      if (dx * dx + dy * dy <= r2) crowding++;
    }
    const fish = this.fish;
    const fn = this.fishHash.queryCount(c.x, c.y, CORAL_SENSE_R, this.fishQ);
    for (let i = 0; i < fn; i++) {
      const e = fish[this.fishQ[i]];
      const dx = e.x - c.x;
      const dy = e.y - c.y;
      if (dx * dx + dy * dy <= r2) nearbyFish++;
    }
    inp[0] = ambientAt(this.ambient, c.x, c.y);
    inp[1] = c.energy / c.maxEnergy;
    inp[2] = c.size / MAX_CORAL_SIZE;
    inp[3] = Math.min(1, crowding / CROWDING_NORM);
    inp[4] = Math.min(1, nearbyFish / CROWDING_NORM);
    c.brain.think(inp, c.out);
  }

  /** Highest activation above threshold wins. If no target is available,
   * try the next signal. Equal values favor the lower output index. */
  private moveIntent(f: Fish, dt: number): number {
    const out = f.out, diet = f.genome.traits.diet, r = this.config.seekRange;
    let tried = 0;
    for (;;) {
      let action = -1, best = 0.5;
      for (let i = OUT_FISH_SEEK; i < out.length; i++) {
        if (out[i] > best && !(tried & (1 << i))) { action = i; best = out[i]; }
      }
      if (action < 0) return -1;
      tried |= 1 << action;
      let valid = false;
      switch (action) {
        case OUT_FISH_SEEK:
          if (!f.hiding) valid = this.applySeekHide(f, dt, this.queryPlantsSorted(f.x, f.y, MAX_FOLIAGE_RADIUS),
            this.coralHash.queryCount(f.x, f.y, MAX_CORAL_SIZE * 2, this.coralQ));
          break;
        case OUT_FISH_DRAGON:
        case SEEK_SMALL:
          if (canEatFood(diet) && this.foods.length) {
            const count = this.foodHash.queryCount(f.x, f.y, r, this.foodQ);
            valid = action === SEEK_SMALL ? this.seekSmallFood(f, dt, count) : this.applySeekDragonfly(f, dt, count);
          }
          break;
        case OUT_FISH_PREY:
          valid = this.applySeekPrey(f, dt, this.fishHash.queryCount(f.x, f.y, r, this.fishQ));
          break;
        case OUT_FISH_PLANT:
          if (canEatPlant(diet) && this.plants.length) valid = this.applySeekPlant(f, dt,
            this.queryPlantsSorted(f.x, f.y, Math.max(r, this.config.plantSeekRange)));
          break;
        case OUT_FISH_SEED:
          if (canEatSeed(diet) && this.seeds.length) valid = this.applySeekSeed(f, dt,
            this.seedHash.queryCount(f.x, f.y, r, this.seedQ));
          break;
        case OUT_FISH_BODIES:
          valid = canEatFish(diet) && this.applySeekBodies(f, dt);
          break;
        case BRAKE: {
          const factor = Math.max(0, 1 - 8 * best * dt);
          f.vx *= factor; f.vy *= factor; out[0] = 0;
          return action;
        }
        default: valid = this.socialSteering(f, action, dt);
      }
      if (!valid) continue;
      if (action !== OUT_FISH_SEEK) { out[0] = best; out[1] = 0; }
      return action;
    }
  }

  private steer(f: Fish, dx: number, dy: number, dt: number): boolean {
    if (dx === 0 && dy === 0) return false;
    const diff = wrapAngle(Math.atan2(dy, dx) - f.heading);
    f.heading = wrapAngle(f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt);
    return true;
  }

  private seekSmallFood(f: Fish, dt: number, count: number): boolean {
    let best: Food | undefined, nearest = this.config.seekRange ** 2;
    for (let i = 0; i < count; i++) {
      const food = this.foods[this.foodQ[i]];
      if (food.foodKind === 'dragonfly' || food.energy <= 0) continue;
      const d2 = (food.x - f.x) ** 2 + (food.y - f.y) ** 2;
      if (d2 < nearest || (d2 === nearest && (!best || food.id < best.id))) { best = food; nearest = d2; }
    }
    // Same bite gate as ordinary food. Steering never consumes a second meal.
    return !!best && this.steer(f, best.x - f.x, best.y - f.y, dt);
  }

  private socialSteering(f: Fish, action: number, dt: number): boolean {
    const range = 48 + f.genome.traits.vision * 232;
    const count = this.fishHash.queryCount(f.x, f.y, range, this.fishQ);
    let x = 0, y = 0, nearest = Infinity, id = Infinity;
    const cos = Math.cos(f.heading), sin = Math.sin(f.heading), cone = Math.cos(this.config.theta) ** 2;
    for (let i = 0; i < count; i++) {
      const other = this.fish[this.fishQ[i]];
      if (other === f || other.energy <= 0 || other.wounds >= healthThreshold(other)) continue;
      const dx = other.x - f.x, dy = other.y - f.y, d2 = dx * dx + dy * dy;
      if (d2 > range * range || !canSpot(this.config.seed, this.tick, f, other)) continue;
      if (action === FLEE || action === SEEK_MATE) {
        if (action === FLEE) {
          const dot = dx * cos + dy * sin;
          if (!threatens(f, other)) continue;
          if ((dot <= 0 || dot * dot < cone * d2) && d2 > (f.size * .8 + 4) ** 2
            && !(other.id === f.lastBiterId && this.tick - f.lastBiteTick < 3 * TICK_HZ)) continue;
        } else if (other.energy / other.maxEnergy <= MATE_ENERGY_FRACTION) continue;
        if (d2 < nearest || (d2 === nearest && other.id < id)) {
          nearest = d2; id = other.id;
          x = action === FLEE ? -dx : dx; y = action === FLEE ? -dy : dy;
        }
      } else if (action === AVOID_CROWD) {
        const weight = 1 / Math.max(1, d2);
        x -= dx * weight; y -= dy * weight;
      } else if ((action === SEEK_KIN || action === ALIGN_KIN) && relatedWithin(f, other)) {
        if (action === ALIGN_KIN) { x += Math.cos(other.heading); y += Math.sin(other.heading); }
        else { x += dx; y += dy; }
      }
    }
    return this.steer(f, x, y, dt);
  }

  /**
   * seekHide: steer toward the strongest available plant or coral. Ignore
   * occupied shelters before ranking so a weaker free one can still win.
   */
  private applySeekHide(f: Fish, dt: number, plantPn: number, coralCn: number): boolean {
    if (f.out[OUT_FISH_SEEK] <= 0.5 || f.hiding) return false;
    let bestContrib = 0;
    let bestId = 0;
    let bx = 0;
    let by = 0;
    const plants = this.plants;
    for (let i = 0; i < plantPn; i++) {
      if (this.shelterFull(this.plantCand[i])) continue;
      const p = plants[this.plantCand[i]];
      const dx = p.x - f.x;
      const dy = p.y - p.height - f.y;
      const d2 = dx * dx + dy * dy;
      // squared pre-filter: contrib is 0 at or beyond the foliage radius, and
      // a 0 contribution can never win, so these candidates are skippable
      if (d2 >= p.foliageRadius * p.foliageRadius) continue;
      const d = Math.sqrt(d2);
      const contrib = (p.height / 30) * Math.max(0, 1 - d / p.foliageRadius);
      if (contrib > bestContrib || (contrib === bestContrib && contrib > 0 && p.id < bestId)) {
        bestContrib = contrib;
        bestId = p.id;
        bx = p.x;
        by = p.y - p.height;
      }
    }
    const corals = this.corals;
    for (let i = 0; i < coralCn; i++) {
      if (this.shelterFull(plants.length + this.coralQ[i])) continue;
      const c = corals[this.coralQ[i]];
      const dx = c.x - f.x;
      const dy = c.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= c.size * c.size * 4) continue;
      const d = Math.sqrt(d2);
      const contrib = (c.size / 12) * Math.max(0, 1 - d / (c.size * 2));
      if (contrib > bestContrib || (contrib === bestContrib && contrib > 0 && c.id < bestId)) {
        bestContrib = contrib;
        bestId = c.id;
        bx = c.x;
        by = c.y;
      }
    }
    if (bestContrib <= 0) return false;
    const desired = Math.atan2(by - f.y, bx - f.x) - f.heading;
    f.heading = wrapAngle(f.heading + clamp(desired, -0.8 * dt, 0.8 * dt));
    return true;
  }

  /**
   * seekDragonfly: when the output fires, the fish locks onto the nearest
   * dragonfly — strong proportional turn at a boosted rate, scaled thrust (the
   * movement speed boost is applied by the caller after integration). Once the
   * target is inside consumption range the fish swallows it directly: no bite
   * output check or bite cost, but normal meal recovery. With seek off,
   * dragonflies still require the normal bite path.
   */
  private applySeekDragonfly(f: Fish, dt: number, foodCn: number): boolean {
    if (this.lastOut(f, OUT_FISH_DRAGON) <= 0.5) return false;
    if (!canEatFood(f.genome.traits.diet)) return false;
    const seekR2 = this.config.seekRange * this.config.seekRange;
    let bestIdx = -1;
    let bestD2 = Infinity;
    let bx = 0;
    let by = 0;
    const foods = this.foods;
    for (let i = 0; i < foodCn; i++) {
      const idx = this.foodQ[i];
      // a dragonfly swallowed earlier this tick is gone (old code spliced it)
      if (this.isEatenFood(idx)) continue;
      const fd = foods[idx];
      if (fd.foodKind !== 'dragonfly') continue;
      const dx = fd.x - f.x;
      const dy = fd.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > seekR2) continue; // out of seek range: no lock, no surge
      // first-in-array-order ties (the old scan kept the first occurrence)
      if (d2 < bestD2 || (d2 === bestD2 && idx < bestIdx)) {
        bestD2 = d2;
        bestIdx = idx;
        bx = fd.x;
        by = fd.y;
      }
    }
    if (bestIdx < 0) return false;
    const diff = wrapAngle(Math.atan2(by - f.y, bx - f.x) - f.heading);
    // swallow gain: omnivores take only half from the dragonfly
    // chase turn applied directly (out[1] is capped at +-1); suppressed while
    // chasing so the brain's steering does not fight the lock
    f.heading = wrapAngle(
      f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt,
    );
    const range = f.size * 0.8 + 4;
    if (bestD2 <= range * range && f.cooldown === 0 && f.energy > 0 && f.wounds < healthThreshold(f)) {
      const fd = foods[bestIdx];
      f.cooldown = feedingTicks(f, 14);
      const gained = fd.energy * dietGainScale(f.genome.traits.diet);
      this.feed(f, gained);
      // no splice here: later fish this tick query the food index by array
      // slot. Zero the energy and stamp the slot; step 8 removes it like any
      // energy<=0 food (before the step-12 spawn cap checks, so counts match)
      fd.energy = 0;
      if (bestIdx < this.foodEatenStamp.length) {
        this.foodEatenStamp[bestIdx] = this.foodEpoch;
      }
    }
    return true;
  }

  /**
   * Prefer recently bitten prey, then rank available targets normally. Filtering
   * before ranking prevents a hidden neighbor from steering a hunter or
   * blocking pursuit of a farther visible target. Only fish eaters auto-bite.
   */
  private applySeekPrey(f: Fish, dt: number, preyCn: number): boolean {
    if (this.lastOut(f, OUT_FISH_PREY) <= 0.5) return false;
    const seekR2 = this.config.seekRange * this.config.seekRange;
    const diet = f.genome.traits.diet;
    // At either extreme the preferred prey counts as 20% closer. Keep
    // physical distance for both range gates; neutral preserves nearest-first.
    const bias = canEatFish(diet) ? (f.genome.traits.preyPreference ?? 0.5) - 0.5 : 0;
    const preferred = (1 - 0.4 * Math.abs(bias)) ** 2;
    let bestRank = Infinity;
    let best: Fish | undefined;
    let bestD2 = Infinity;
    let bestIdx = -1;
    // step-start fish index: the query square reaches ceil(seekRange/96)*96 px
    // on every side, far beyond the <=~2px a fish can move within the tick, so
    // every live-position candidate is found and the exact predicate below
    // matches the old live-array result up to within-tick displacement (a fish
    // that crossed the seek boundary earlier in the same movement loop can be
    // seen one tick later than the old live-array scan would have seen it);
    // index tie-break keeps first-in-array order on exact distance ties
    const fish = this.fish;
    for (let i = 0; i < preyCn; i++) {
      const idx = this.fishQ[i];
      const e = fish[idx];
      if (e === f || e.energy <= 0 || e.wounds >= healthThreshold(e)) continue;
      if (e.parentId === f.id) continue;
      const dx = e.x - f.x;
      const dy = e.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > seekR2) continue; // out of seek range: no lock, no surge
      if (!canSpot(this.config.seed, this.tick, f, e)) continue;
      // Automatic pursuit should not trap a family chasing its own litter.
      if (canEatFish(diet) && relatedWithin(f, e)) continue;
      if (e.id === f.preyFocus?.id && canEatFish(diet)) {
        best = e;
        bestD2 = d2;
        break;
      }
      const favor = bias > 0 ? e.genome.traits.diet <= DIET_PREY_MIN : bias < 0 && e.genome.traits.diet > DIET_PLANT_MAX;
      const rank = favor ? d2 * preferred : d2;
      if (rank < bestRank || (rank === bestRank && idx < bestIdx)) {
        bestRank = rank;
        bestD2 = d2;
        bestIdx = idx;
        best = e;
      }
    }
    if (f.preyFocus && best?.id !== f.preyFocus.id) f.preyFocus = undefined;
    if (best === undefined) return false;
    const diff = wrapAngle(Math.atan2(best.y - f.y, best.x - f.x) - f.heading);
    f.heading = wrapAngle(
      f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt,
    );
    f.herbivoreChase = diet > DIET_PLANT_MAX && best.genome.traits.diet <= DIET_PREY_MIN;
    const biteRange = fishReach(f.size, best.size);
    if (!canEatFish(diet) || bestD2 > biteRange * biteRange || f.cooldown > 0
      || f.energy <= 0 || f.wounds >= healthThreshold(f)) return true;
    this.applyFishBite(f, best);
    // A visible fish may still be inside sparse foliage. An omnivore can
    // graze some of it in the same strike, with the usual toxicity cost.
    if (diet > DIET_PLANT_MAX) return true;
    let plant: Plant | undefined;
    let plantD2 = Infinity;
    for (const p of this.plants) {
      const d2 = (best.x - p.x) ** 2 + (best.y - (p.y - p.height)) ** 2;
      if (d2 <= p.foliageRadius ** 2 && d2 < plantD2) {
        plantD2 = d2;
        plant = p;
      }
    }
    if (plant && plant.energy > 0) {
      const base = this.config.cBite * f.mass * (1 + 2 * f.genome.traits.biteForce) * 2;
      const amount = grazePlant(plant, base * PLANT_COLLATERAL, this.ground);
      const toxin = plant.toxicity * (1 - f.resistance) * amount;
      f.energy -= toxin;
      this.feed(f, amount, toxin);
    }
    return true;
  }

  /**
   * seekPlant: when the output fires and the fish is herbivore-leaning, it
   * locks onto the nearest plant foliage center within seek range with the
   * same strong steering as the other seeks. It never auto-bites: plant
   * eating still requires the bite output (see findEdible). Carnivores have
   * no valid target, so the output is inert for them.
   */
  private applySeekPlant(f: Fish, dt: number, plantCn: number): boolean {
    if (this.lastOut(f, OUT_FISH_PLANT) <= 0.5) return false;
    if (f.genome.traits.diet >= DIET_PLANT_MAX) return false;
    // round-20 herbivore aid: plant locks reach past the shared seekRange
    const seekR2 = Math.max(this.config.seekRange, this.config.plantSeekRange) ** 2;
    let best: Plant | undefined;
    let bestD2 = Infinity;
    let bestIdx = -1;
    const plants = this.plants;
    for (let i = 0; i < plantCn; i++) {
      const idx = this.plantCand[i];
      const p = plants[idx];
      const fx = p.x;
      const fy = p.y - p.height; // foliage center
      const dx = fx - f.x;
      const dy = fy - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > seekR2) continue; // out of seek range: no lock, no surge
      if (d2 < bestD2 || (d2 === bestD2 && idx < bestIdx)) {
        bestD2 = d2;
        bestIdx = idx;
        best = p;
      }
    }
    if (best === undefined) return false;
    const diff = wrapAngle(Math.atan2(best.y - best.height - f.y, best.x - f.x) - f.heading);
    f.heading = wrapAngle(
      f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt,
    );
    return true;
  }

  /**
   * seekSeed: when the output fires and the fish is not a carnivore, it locks
   * onto the nearest drifting seed within seek range with the same strong
   * steering as the other seeks. Seeds are eaten passively on overlap (the
   * existing seed-eating path) — this output only closes the distance.
   */
  private applySeekSeed(f: Fish, dt: number, seedCn: number): boolean {
    if (this.lastOut(f, OUT_FISH_SEED) <= 0.5) return false;
    if (f.genome.traits.diet > DIET_PLANT_MAX) return false;
    const seekR2 = this.config.seekRange * this.config.seekRange;
    let best: Seed | undefined;
    let bestD2 = Infinity;
    let bestIdx = -1;
    const seeds = this.seeds;
    for (let i = 0; i < seedCn; i++) {
      const idx = this.seedQ[i];
      const s = seeds[idx];
      const dx = s.x - f.x;
      const dy = s.y - f.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > seekR2) continue; // out of seek range: no lock, no surge
      if (d2 < bestD2 || (d2 === bestD2 && idx < bestIdx)) {
        bestD2 = d2;
        bestIdx = idx;
        best = s;
      }
    }
    if (best === undefined) return false;
    const diff = wrapAngle(Math.atan2(best.y - f.y, best.x - f.x) - f.heading);
    f.heading = wrapAngle(
      f.heading + clamp(SEEK_TURN_GAIN * diff, -1, 1) * SEEK_TURN_BOOST * (12 / (6 + f.size)) * dt,
    );
    return true;
  }
}
