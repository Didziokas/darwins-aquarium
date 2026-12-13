import type { Plant } from '../../core/types';
import type { Rng } from '../../core/rng';
import type { Genome } from '../genome';
import { createBrain } from '../brain/brain';

export function makePlant(id: number, x: number, y: number, genome: Genome, rng: Rng): Plant {
  // tall plants: 40..180 px (doubled from 20..90) so crowns reach brighter water
  const maxHeight = 40 + genome.appearance.bushiness * 140;
  const height = maxHeight * 0.4;
  // 2x the old 8*maxHeight: flora pools scale-match the 2x tank
  const maxEnergy = 16 * maxHeight;
  return {
    id,
    kind: 'plant',
    x, y,
    height,
    maxHeight,
    energy: maxEnergy * 0.5,
    maxEnergy,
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
