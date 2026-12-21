import { DEFAULT_CONFIG } from '../../core/config';
import type { Fish } from '../../core/types';
import type { Rng } from '../../core/rng';
import { IO, isMotorGenome, LEGACY_FISH_IO, type Genome } from '../genome';
import { createBrain } from '../brain/brain';

export function adultFishSize(genome: Genome): number {
  return 12 + genome.traits.size * 28 + genome.traits.biteForce * 8;
}

export function makeFish(
  id: number, x: number, y: number, genome: Genome, rng: Rng, parentId = -1, birthSize?: number,
): Fish {
  const adultSize = adultFishSize(genome);
  const size = birthSize ?? adultSize;
  // 2x-tank mass scale: mass = size^2 * 0.01 (corals keep the 0.02 scale),
  // halving what the doubled body sizes would otherwise imply for energy
  const mass = size * size * 0.01;
  // Factories pin the default storagePerMass constant; the child-provision
  // computation in World honors the configured value. maxEnergy is the ADULT
  // capacity from birth, so a newborn can hold its reproductive endowment.
  const maxEnergy = DEFAULT_CONFIG.storagePerMass * (adultSize * adultSize * 0.01);
  return {
    id,
    kind: 'fish',
    // who spawned this fish (-1 for immigrants and manual cursor spawns); a
    // parent can never bite its own child (see World.findEdible)
    parentId,
    // founder lineage: [own id]; World.spawnFish extends it from the parent
    lineage: [id],
    x, y,
    vx: 0, vy: 0,
    heading: rng.float(-Math.PI, Math.PI),
    size,
    birthSize: size,
    adultSize,
    mass,
    energy: maxEnergy * 0.5,
    energyHistory: [],
    maxEnergy,
    age: 0,
    // 10x the previous range (60-240 s -> 600-2400 s) per user request.
    lifespan: 600 + genome.traits.lifespan * 1800,
    genome,
    brain: createBrain(genome),
    out: new Float32Array(isMotorGenome(genome) ? IO.fish.outputs : LEGACY_FISH_IO.outputs),
    cooldown: 0,
    reproCooldown: 0,
    autoReproAt: 0,
    // fish carry no toxin: the trait stays in the genome for plants/corals
    // but is inert for fish (no basal upkeep, no bite poisoning)
    toxicity: 0,
    resistance: genome.traits.resistance,
    hiding: false,
    lastActivationTick: 0,
    excreta: 0,
    wounds: 0,
    lastBiterId: 0,
    lastBiteTick: 0,
    distance: 0,
    weightedDistance: 0,
    foodEnergy: 0,
    preyEnergy: 0,
    scavengedEnergy: 0,
    tissueEnergy: 0,
    offspring: 0,
    offspringEnergy: 0,
    carriedSeed: null,
    idleTime: 0,
    lastSpeed: 0,
    surfaceChase: false,
    herbivoreChase: false,
    ventLift: 0,
  };
}
