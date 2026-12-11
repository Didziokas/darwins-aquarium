import type { Plant } from '../../core/types';
import type { Rng } from '../../core/rng';
import type { Genome } from '../genome';
import { createBrain } from '../brain/brain';

export function makePlant(id: number, x: number, y: number, genome: Genome, rng: Rng): Plant {
  const maxHeight = 20 + genome.appearance.bushiness * 70;
  const height = maxHeight * 0.4;
  const maxEnergy = 8 * maxHeight;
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
    out: new Float32Array(3),
    cooldown: 0,
    toxicity: genome.traits.toxicity,
    swayPhase: rng.float(0, Math.PI * 2),
  };
}
