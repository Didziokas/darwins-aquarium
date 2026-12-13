import { DEFAULT_CONFIG } from '../../core/config';
import type { Coral } from '../../core/types';
import type { Rng } from '../../core/rng';
import type { Genome } from '../genome';
import { createBrain } from '../brain/brain';

export function makeCoral(id: number, x: number, y: number, genome: Genome, rng: Rng): Coral {
  // tall corals: 12..60 px (doubled from 6..30) so the reef scale-matches
  const size = 12 + genome.traits.size * 48;
  const mass = size * size * 0.02;
  // 2x the old storagePerMass*mass: flora pools scale-match the 2x tank
  const maxEnergy = 2 * DEFAULT_CONFIG.storagePerMass * mass;
  return {
    id,
    kind: 'coral',
    x, y,
    size,
    energy: maxEnergy * 0.5,
    maxEnergy,
    age: 0,
    // 10x the previous range (180-720 s -> 1800-7200 s) per user request.
    lifespan: 1800 + genome.traits.lifespan * 5400,
    genome,
    brain: createBrain(genome),
    out: new Float32Array(3),
    cooldown: 0,
    stingCooldown: 0,
    toxicity: genome.traits.toxicity,
    pulsePhase: rng.float(0, Math.PI * 2),
    offspring: 0,
    maxSize: size,
  };
}
