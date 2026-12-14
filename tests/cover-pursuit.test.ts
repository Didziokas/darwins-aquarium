import { describe, expect, it } from 'vitest';
import { World } from '../src/sim/world';
import { makeGenome } from './stage2.helpers';

function fixture(bite = false) {
  const world = new World(87, { minFish: 0, minPlants: 0, maxCorals: 0, light: 0, plantBasal: 0 });
  const plant = world.spawnPlant(800, 0, makeGenome('plant', {
    inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
  }));
  const x = plant.x;
  const y = plant.y - plant.height;
  const hunter = world.spawnFish(x - 70, y, makeGenome('fish', {
    inputs: 25, outputs: 9, conns: [], traits: { size: 1, diet: 0.9 },
    biases: { 32: 5, 28: bite ? 5 : 0 },
  }));
  hunter.heading = 0;
  const prey = () => world.spawnFish(x, y, makeGenome('fish', {
    inputs: 25, outputs: 9, conns: [], traits: { defense: 0 },
  }));
  return { world, plant, hunter, prey, x, y };
}

describe('cover and pursuit', () => {
  it('loses an active lock immediately on entering cover and reacquires on exit', () => {
    const { world, hunter, prey, x } = fixture();
    const target = prey();
    target.x = x + 60;
    world.step();
    expect(hunter.lastSpeed).toBeGreaterThan(30);
    target.x = x;
    world.step();
    expect(target.hiding).toBe(true);
    expect(hunter.lastSpeed).toBeLessThan(5);
    target.x = x + 60;
    world.step();
    expect(target.hiding).toBe(false);
    expect(hunter.lastSpeed).toBeGreaterThan(30);
  });

  it('pursues a farther exposed target instead of a closer hidden one', () => {
    const { world, hunter, prey, x, y } = fixture();
    hunter.x = x - 20;
    const hidden = prey();
    const visible = prey();
    visible.x = hunter.x;
    visible.y = y - 100;
    world.step();
    expect(hidden.hiding).toBe(true);
    expect(hidden.wounds).toBe(0);
    expect(hunter.heading).toBeLessThan(0);
    expect(hunter.lastSpeed).toBeGreaterThan(30);
  });

  it('lets a hunter destroy cover at a cost, then bite the newly exposed fish after recovery', () => {
    const { world, hunter, prey, x, plant } = fixture(true);
    hunter.x = x - 12;
    plant.energy = 1;
    const target = prey();
    const before = hunter.energy;
    world.step();
    expect(world.plants).toHaveLength(0);
    expect(hunter.energy).toBeLessThan(before);
    expect(hunter.cooldown).toBeGreaterThan(0);
    expect(hunter.foodEnergy).toBe(0);
    expect(target.wounds).toBe(0);
    for (let i = hunter.cooldown; i > 0; i--) world.step();
    expect(target.hiding).toBe(false);
    expect(target.wounds).toBeGreaterThan(0);
    expect(hunter.preyEnergy).toBeGreaterThan(0);
  });
});
