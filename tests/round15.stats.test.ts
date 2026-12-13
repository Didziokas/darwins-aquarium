/**
 * Round-15 stats: world.stats() must expose the three diet classes the
 * fast-forward graph draws, using the same 0.33/0.67 bands as the sim.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG } from '../src/core/config';
import { World } from '../src/sim/world';

describe('round15 stats: fish diet counts', () => {
  it('counts herbivore/omnivore/carnivore fish with the sim band edges', () => {
    const w = new World(991, {
      ...PUBLIC_CONFIG,
      minFish: 0,
      maxFish: 4,
      maxPlants: 0,
      maxCorals: 0,
      wormInterval: 1_000_000_000,
      dragonflyInterval: 1_000_000_000,
    });
    // behaviour bands: 0.33 is still a herbivore (canEatFish is > 0.33),
    // 0.34 and 0.67 are omnivores, 0.68 is a carnivore
    const diets = [0.33, 0.34, 0.67, 0.68];
    for (let i = 0; i < diets.length; i++) {
      const f = w.spawnFish(100 + i * 50, 100);
      f.genome.traits.diet = diets[i];
    }
    const s = w.stats();
    expect(s.tick).toBe(w.tick);
    expect(s.fish).toBe(4);
    expect(s.fishHerbivore).toBe(1);
    expect(s.fishOmnivore).toBe(2);
    expect(s.fishCarnivore).toBe(1);
    expect(s.fishHerbivore + s.fishOmnivore + s.fishCarnivore).toBe(s.fish);
  });
});
