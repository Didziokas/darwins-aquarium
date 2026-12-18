import type { Brain } from '../sim/brain/brain';
import type { Genome } from '../sim/genome';

export interface Vec2 { x: number; y: number }
export type CreatureKind = 'fish' | 'plant' | 'coral';

export interface BiteCredit { id: number; tick: number; damage: number }

export interface Fish {
  id: number; kind: 'fish';
  /** Id of the fish this one was spawned from (-1 for immigrants/manual spawns). */
  parentId: number;
  /**
   * Ancestor ids for the kin rule: index 0 is this fish's own id, then parent,
   * grandparent, ... up to 10 ancestors (max length 11). Founders carry [id].
   */
  lineage: number[];
  x: number; y: number; vx: number; vy: number; heading: number;
  size: number;            // current body length in px
  /** Body length at birth (px); grows linearly to adultSize over the first 10 s. */
  birthSize: number;
  /** Adult body length (px) from the genome's size/biteForce traits. */
  adultSize: number;
  mass: number;            // = size * size * 0.01 (2x-tank scale; corals keep 0.02)
  energy: number; maxEnergy: number;
  /** Seven half-second samples cover the last three simulated seconds. */
  energyHistory: number[];
  age: number; lifespan: number;
  genome: Genome; brain: Brain;
  /** Last think outputs, IO order (thrust, turn, bite, reproduce, seekHide). */
  out: Float32Array;
  cooldown: number;        // ticks until the next bite or meal
  reproCooldown: number;   // independent litter recovery, in ticks
  /**
   * Earliest tick at which an overflow-eating birth is allowed again (round 20):
   * when a bite's gain would overflow maxEnergy and this cooldown has elapsed,
   * the overflow funds one mutated child instead of being wasted. Separate from
   * meal and litter recovery; 0 = eligible.
   */
  autoReproAt: number;
  toxicity: number; resistance: number;
  hiding: boolean;          // recomputed each tick from aggregate cover
  lastActivationTick: number;
  /** Accumulated excreta energy, dissolved into the ground grid past the threshold. */
  excreta: number;
  /** Accumulated bite damage; death when wounds >= the live health threshold. */
  wounds: number;
  /** Id and tick of the last fish that bit this fish (predation credit). */
  lastBiterId: number;
  lastBiteTick: number;
  /** Offensive target only; a defensive counter never initiates a pursuit. */
  preyFocus?: { id: number; ticks: number };
  /** Recent wounds, including defensive bites. Only allocated on contact. */
  bites?: BiteCredit[];
  // Lifetime performance stats (elite-archive selection); age stays the
  // survival clock, these track what the fish did with it.
  /** Px travelled (summed per-tick displacement). */
  distance: number;
  /** Distance credited at the body length on each movement tick. */
  weightedDistance: number;
  /** Energy gained from successful bites and predation kill rewards. */
  foodEnergy: number;
  /** Subset of foodEnergy from offensive fish bites and shared kills. */
  preyEnergy: number;
  /** Subset of foodEnergy obtained from dead fish. */
  scavengedEnergy: number;
  /** Funded body tissue, unavailable for metabolism or reproduction. */
  tissueEnergy: number;
  /** Number of children this fish spawned. */
  offspring: number;
  /** Energy actually delivered to newborns, including overflow births. */
  offspringEnergy: number;
  /** Seed currently carried in the gut (eaten whole, planted on excretion). */
  carriedSeed: CarriedSeed | null;
  /** Seconds spent below idleSpeedThreshold while not hiding; at idleDeathSeconds the fish dies. */
  idleTime: number;
  /** Swimming speed including seek surge, excluding passive currents (px/s). */
  lastSpeed: number;
  /** Derived for this tick before metabolism; true only for a focused surface chase. */
  surfaceChase: boolean;
  /** Recomputed before movement; only an active carnivore lock qualifies. */
  herbivoreChase: boolean;
  /** Upward speed supplied by vent water (px/s). */
  ventLift: number;
}
export interface Plant {
  id: number; kind: 'plant';
  x: number; y: number;            // y = root (sea floor)
  height: number;                   // px grown so far (8..90)
  maxHeight: number;
  energy: number; maxEnergy: number;
  /**
   * Ground-nutrient pool (round-19 two-resource model): photosynthesis fills
   * `energy` only; ground uptake fills `nutrient` only. Growth and both
   * reproduction paths spend nutrient, so the shared ground flux (fishless:
   * vents + coral cycling; with fish: excreta/corpses on top) sets the
   * flora's carrying capacity. On death the stored nutrient returns to the
   * ground cell at the plant's x (conservative).
   */
  nutrient: number; nutrientMax: number;
  /** Ticks since nutrient exhaustion, reset once a small reserve is restored. */
  starvationTicks: number;
  age: number; lifespan: number;
  foliageRadius: number;            // current hide zone radius
  genome: Genome; brain: Brain;
  /** Last think outputs, IO order (grow, reproduce, toxin, dropSeed). */
  out: Float32Array;
  cooldown: number;
  /** Ticks until the next seed drop is allowed (separate from repro cooldown). */
  seedCooldown: number;
  toxicity: number;
  swayPhase: number;                // for animation only
  // Lifetime stats for the plant elite archive.
  offspring: number;
  /** Tallest height ever reached (px). */
  maxHeightReached: number;
  /** Seeds released via the dropSeed output. */
  seedsDropped: number;
}
export interface Coral {
  id: number; kind: 'coral';
  x: number; y: number;
  size: number;                      // px (6..30)
  energy: number; maxEnergy: number;
  age: number; lifespan: number;
  genome: Genome; brain: Brain;
  /** Last think outputs, IO order (grow, spawnLarvae, stingPulse). */
  out: Float32Array;
  cooldown: number; stingCooldown: number;
  toxicity: number;
  pulsePhase: number;
  /** Lifetime stats for the coral elite archive. */
  offspring: number;
  /** Largest size ever reached (px). */
  maxSize: number;
}
export type FoodKind = 'worm' | 'dragonfly' | 'larva';
export interface Food {
  id: number; kind: 'food'; foodKind: FoodKind;
  x: number; y: number; vx: number; vy: number;
  energy: number; age: number; ttl: number;
}
/** A drifting plant seed: a small instant-food share for any fish that
 *  touches it (SEED_EATEN_SHARE), most of it a potential plant when a carrier
 *  excretes it over the sea floor (SEED_CARRIED_SHARE). Round-19: the seed
 *  also carries its seedling's ground-nutrient establishment endowment
 *  (`nutrient`), paid by the parent at drop time. */
export interface Seed {
  id: number; kind: 'seed';
  x: number; y: number; vx: number; vy: number;
  energy: number; age: number; ttl: number;
  /** Ground-nutrient establishment endowment for the planted seedling. */
  nutrient: number;
  genome: Genome;
  /** Id of the plant that dropped this seed (offspring credit on planting). */
  parentId: number;
}
/** The carried share of a seed a fish stores in its gut until its next excretion. */
export interface CarriedSeed {
  genome: Genome;
  energy: number;
  /**
   * Ground-nutrient establishment endowment (rides with the energy share).
   * Optional in the TYPE only so pre-round-19 hand-built CarriedSeed literals
   * (tests) still typecheck; world code treats absent as 0.
   */
  nutrient?: number;
  parentId: number;
}
export interface Vent { id: number; kind: 'vent'; x: number; y: number; strength: number; radius: number }
export interface Corpse {
  id: number; kind: 'corpse'; x: number; y: number; energy: number; age: number; ttl: number;
  /** Absent on flora detritus and legacy debris. Only fish bodies are edible. */
  body?: { size: number; left: boolean; initialEnergy: number; genome: Genome };
}
export type Entity = Fish | Plant | Coral | Food | Vent | Corpse | Seed;

export interface AmbientGrid { cols: number; rows: number; cell: number; values: Float32Array }

/** 1D nutrient grid along the sea floor, one value per ground column. */
export interface GroundGrid { cols: number; cell: number; values: Float32Array }

export interface WorldStats {
  tick: number; fish: number; plants: number; corals: number; foods: number;
  corpses: number; births: number; deaths: number; totalFishEnergy: number;
  /** Fish split by diet class (same bins as the elite archive). */
  fishHerbivore: number; fishOmnivore: number; fishCarnivore: number;
}
