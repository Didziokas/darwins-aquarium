import { describe, expect, it } from 'vitest';
import { TICK_HZ } from '../src/core/config';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

const quiet = { maxFish: 0, minPlants: 0, maxCorals: 0, plantUptake: 0 };

function grower() {
  return makeGenome('plant', {
    inputs: 8, outputs: 4, conns: [], biases: { 10: 5, 12: 5 }, traits: { mutation: 0 },
  });
}

describe('plant establishment and nutrient starvation', () => {
  it('blocks both reproduction paths at birth and staggers the first generation', () => {
    const w = new World(123, { ...quiet, maxPlants: 100, maxSeeds: 100 });
    const founders = Array.from({ length: 10 }, (_, i) => w.spawnPlant(100 + i * 180, 0, grower()));
    for (let i = 0; i < 30 * TICK_HZ - 1; i++) w.step();
    expect(w.plants).toHaveLength(founders.length);
    expect(w.seeds).toHaveLength(0);
    const firstBirths = new Set<number>();
    const seen = new Set<number>();
    while (w.tick < 60 * TICK_HZ) {
      w.step();
      for (const p of founders) {
        if (p.offspring && !seen.has(p.id)) {
          firstBirths.add(w.tick);
          seen.add(p.id);
        }
      }
    }
    expect(seen.size).toBe(founders.length);
    expect(firstBirths.size).toBeGreaterThan(1);
    expect(founders.every(p => p.seedsDropped > 0)).toBe(true);
    expect(w.plants.slice(founders.length).every(p => !p.offspring && !p.seedsDropped)).toBe(true);
  });

  it('cannot live on sunlight indefinitely or reset starvation by reloading', () => {
    const w = new World(20261, { ...quiet, photo: 100, plantBasal: 0 });
    const p = w.spawnPlant(400, 0, grower());
    p.age = 120;
    p.nutrient = 0;
    const initial = p.energy;
    for (let i = 0; i < 5 * TICK_HZ; i++) w.step();
    expect(p.energy).toBe(initial);
    expect(p.seedsDropped).toBe(0);
    expect(p.offspring).toBe(0);
    const saved = serializeWorld(w);
    const loaded = deserializeWorld(saved);
    for (let i = 0; i < 5 * TICK_HZ - 1; i++) loaded.step();
    expect(loaded.plants).toHaveLength(1);
    loaded.step();
    expect(loaded.plants).toHaveLength(0);
    expect(loaded.stats().deaths).toBe(1);
    const old = JSON.parse(saved);
    delete old.plants[0].starvationTicks;
    expect(deserializeWorld(JSON.stringify(old)).plants[0].starvationTicks).toBe(0);
  });

  it('requires a meaningful reserve to recover and resumes photosynthesis after uptake', () => {
    const w = new World(42, { ...quiet, plantBasal: 0 });
    const p = w.spawnPlant(400, 0, grower());
    p.nutrient = 0;
    w.step();
    p.nutrient = 0.1;
    w.step();
    expect(p.starvationTicks).toBe(2);
    w.config.plantUptake = 100;
    w.ground.values.fill(50);
    const energy = p.energy;
    for (let i = 0; i < 10; i++) w.step();
    expect(p.nutrient).toBeGreaterThan(1);
    expect(p.starvationTicks).toBe(0);
    expect(p.energy).toBeGreaterThan(energy);
  });
});
