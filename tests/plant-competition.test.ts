import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { grazePlant, plantBiteEnergy } from '../src/sim/entities/plant';
import { groundAt } from '../src/sim/energy';
import { makeGenome } from './stage2.helpers';

/** Prolific, mature plants with small anchor gaps and ample stored resources.
 * No grazers, maintenance seedlings or mutation to disguise a runaway. */
function stand(count: number, mixed = false): World {
  const w = new World(20261, { ...PUBLIC_CONFIG, minPlants: 0, maxFish: 0, maxCorals: 0 });
  for (let i = 0; i < count; i++) {
    const genome = makeGenome('plant', {
      inputs: 8, outputs: 4, conns: [], biases: { 9: mixed ? 5 : -5, 10: 5 },
      appearance: { anchor: 0, bushiness: mixed ? (i % 3) * 0.5 : 0, surface: 1 },
      traits: { mutation: 0 },
    });
    const p = w.spawnPlant((i + 0.5) * WORLD_W / count, 0, genome);
    p.age = 61;
    p.energy = p.maxEnergy;
    p.nutrient = p.nutrientMax * (0.3 + 0.7 * ((i * 47) % 101) / 100);
    if (mixed) p.height = p.maxHeight;
  }
  return w;
}

describe('plant root competition', () => {
  it('lets a dwarf bloom overshoot 180, then slows it well before the hard cap', () => {
    const w = stand(120);
    let peak = 0;
    for (let i = 0; i < 36_000; i++) {
      w.step();
      peak = Math.max(peak, w.plants.length);
    }
    expect(w.config.maxPlants).toBe(320);
    expect(peak).toBeGreaterThan(180);
    expect(peak).toBeLessThan(200);
    expect(w.plants.length).toBeGreaterThanOrEqual(165);
    expect(w.plants.length).toBeLessThan(peak);
  }, 120_000);

  it('thins an existing full tank gradually and retains all three height classes', () => {
    const w = stand(320, true);
    w.step();
    expect(w.plants.length).toBe(320);
    for (let i = 1; i < 60_000; i++) w.step();
    expect(w.plants.length).toBeGreaterThanOrEqual(160);
    expect(w.plants.length).toBeLessThanOrEqual(195);
    const heights = w.plants.map(p => p.height);
    expect(heights.filter(h => h < 120).length).toBeGreaterThan(25);
    expect(heights.filter(h => h >= 120 && h <= 240).length).toBeGreaterThan(25);
    expect(heights.filter(h => h > 240).length).toBeGreaterThan(25);
  }, 120_000);

  it('charges a seed in transit for the density at landing and waits when it cannot afford to root', () => {
    const w = stand(205);
    for (const p of w.plants) p.cooldown = 600;
    w.config.maxFish = 1;
    w.config.light = 0;
    w.config.plantBasal = 0;
    const parent = w.plants[0];
    const f = w.spawnFish(640, 360);
    f.carriedSeed = { genome: parent.genome, energy: 60, nutrient: 50, parentId: parent.id };
    f.excreta = 100;
    w.step();
    expect(f.carriedSeed?.energy).toBe(60);
    expect(w.plants).toHaveLength(205);
    w.plants.length = 180;
    f.excreta = 100;
    w.step();
    expect(f.carriedSeed).toBeNull();
    expect(w.plants).toHaveLength(181);
    expect(w.plants[180].energy).toBeCloseTo(24);
    expect(parent.offspring).toBe(1);
  });

  it('prevents mass seed dropping from bypassing the cost of spores', () => {
    const w = stand(180);
    for (const p of w.plants) p.cooldown = 600;
    const parent = w.plants[0];
    parent.out[3] = 1;
    parent.nutrient = 100; // plenty for a solitary dwarf to provision a seed
    w.step();
    expect(w.seeds).toHaveLength(0);
    expect(parent.seedCooldown).toBe(0);
    parent.nutrient = parent.nutrientMax;
    w.step();
    expect(w.seeds).toHaveLength(1);
    // The extra cost is spent on establishment, not added to the seed.
    expect(parent.nutrientMax - parent.nutrient).toBeGreaterThan(w.seeds[0].nutrient * 2);
  });

  it.each([
    // exposed energy relative to the reserve, meal, plant loss, soil return
    [15, 10, 10, 0], [4, 4.6, 5.8, 1.2], [0, 1, 3, 2],
  ])('accounts for a 10-energy bite with %s exposed energy', (above, food, loss, soil) => {
    const w = stand(1), p = w.plants[0];
    p.height = 240;
    const start = p.energy = 0.04 * p.maxEnergy + above;
    w.ground.values.fill(0);
    expect(plantBiteEnergy(p, 10)).toBeCloseTo(food, 10);
    expect(p.energy).toBe(start);
    expect(grazePlant(p, 10, w.ground)).toBeCloseTo(food, 10);
    expect(start - p.energy).toBeCloseTo(loss, 10);
    expect(groundAt(w.ground, p.x)).toBeCloseTo(soil, 6);
    expect(w.ground.values.reduce((a, b) => a + b, 0)).toBeCloseTo(soil, 6);
  });

  it('limits food and debris to the last roots even when grazed repeatedly', () => {
    const w = stand(1), p = w.plants[0];
    p.height = 240;
    for (const [energy, meal, debris] of [[1.5, 1, 0.5], [0.25, 0.25, 0]]) {
      p.energy = energy;
      w.ground.values.fill(0);
      expect(grazePlant(p, 10, w.ground)).toBe(meal);
      expect(p.energy).toBe(0);
      expect(grazePlant(p, 10, w.ground)).toBe(0);
      expect(groundAt(w.ground, p.x)).toBe(debris);
    }
  });

  it('damages roots at 30% while feeding at 10% in the live bite path', () => {
    const w = new World(7, { minFish: 0, light: 0, plantBasal: 0 });
    const plant = w.spawnPlant(640, 0, makeGenome('plant', {
      inputs: 8, outputs: 4, conns: [], appearance: { bushiness: 1 },
    }));
    plant.height = 260;
    const reserve = plant.maxEnergy * 0.04;
    plant.energy = reserve + 0.1;
    const fish = w.spawnFish(plant.x, plant.y - plant.height, makeGenome('fish', {
      inputs: 25, outputs: 9, conns: [], biases: { 28: 5 }, traits: { diet: 0 },
    }));
    fish.out[2] = 1;
    w.config.cBite = 10 / (fish.mass * (1 + 2 * fish.genome.traits.biteForce));
    w.step();
    expect(plant.energy).toBeCloseTo(reserve - 3.57);
    expect(fish.foodEnergy).toBeCloseTo(1.29);
    plant.energy = 1.5;
    fish.cooldown = 0;
    w.step();
    expect(plant.energy).toBe(0);
    expect(w.plants).not.toContain(plant);
    expect(fish.foodEnergy).toBeCloseTo(2.49);
  });
});
