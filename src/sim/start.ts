import { PUBLIC_CONFIG, WORLD_H, WORLD_W } from '../core/config';
import { randomGenome } from './genome';
import { World } from './world';

/** The browser and broadcaster share this deterministic, unranked first generation. */
export function createWorld(seed: number): World {
  const w = new World(seed, PUBLIC_CONFIG);
  for (let i = 0; i < 120; i++) {
    const x = w.rng.float(40, WORLD_W - 40);
    const y = w.rng.float(40, WORLD_H - 60);
    const genome = randomGenome('fish', w.rng, w.innovation);
    genome.traits.toxicity = 0;
    w.spawnFish(x, y, genome);
  }
  for (let i = 0; i < 48; i++) {
    w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H, randomGenome('plant', w.rng, w.innovation));
  }
  for (let i = 0; i < 24; i++) {
    w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H, randomGenome('coral', w.rng, w.innovation));
  }
  return w;
}
