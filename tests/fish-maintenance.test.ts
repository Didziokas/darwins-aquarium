import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, DT } from '../src/core/config';
import { basalCost, basalMultiplier, fishBasalCost } from '../src/sim/energy';
import { World } from '../src/sim/world';
import { makeGenome } from './stage2.helpers';

describe('fish maintenance during growth', () => {
  it('keeps mass-based costs at birth and above the adult crossover, and ramps the minimum in between', () => {
    const fish = { mass: 1.44, age: 0 };
    expect(fishBasalCost(fish, 1, DEFAULT_CONFIG)).toBe(basalCost(fish.mass, 1, DEFAULT_CONFIG));
    fish.age = 5;
    expect(fishBasalCost(fish, 1, DEFAULT_CONFIG)).toBeCloseTo(0.08, 12);
    fish.age = 10;
    expect(fishBasalCost(fish, 1, DEFAULT_CONFIG)).toBeCloseTo(0.16, 12);
    fish.age = 120;
    expect(fishBasalCost(fish, 3, DEFAULT_CONFIG)).toBeCloseTo(0.48, 12);
    expect(fishBasalCost(fish, 1, { ...DEFAULT_CONFIG, basal: 0 })).toBe(0);
    fish.mass = 9;
    expect(fishBasalCost(fish, DT, DEFAULT_CONFIG)).toBe(basalCost(9, DT, DEFAULT_CONFIG));
  });

  it.each([0.1, 0.5, 0.9])('charges resistance on top of the floor for diet %s', diet => {
    const w = new World(57, { minFish: 0, minPlants: 0, maxCorals: 0, moveCostK: 0 });
    const f = w.spawnFish(320, 180, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [], traits: { diet, resistance: 1 },
    }));
    f.age = 20;
    const start = f.energy;
    w.step();
    expect(start - f.energy).toBeCloseTo(0.16 * DT * basalMultiplier(0, 1, w.config), 12);
    expect(f.excreta).toBeCloseTo(w.config.excretionFrac * 0.16 * DT, 12);
  });
});
