/**
 * Round-14 plant floor: config.minPlants is a live-editable maintenance floor
 * like minFish, but the top-up is a bounded seedling stream — at most
 * FLOOR_TOPUP_PER_PASS (8) per 600-tick pass, each seedling at 10% of its
 * max height and 1% of its energy pool. This is what stops a high plant floor
 * from becoming a free-energy faucet for herbivores.
 */
import { describe, expect, it } from 'vitest';
import { PUBLIC_CONFIG } from '../src/core/config';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';

const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

function floorWorld(minPlants: number, maxPlants: number): World {
  return new World(123, {
    ...PUBLIC_CONFIG,
    ...QUIET,
    maxFish: 0,
    minPlants,
    maxPlants,
    maxCorals: 0,
  });
}

describe('round14 plant floor: live-editable, rate-capped seedlings', () => {
  it('stops at the applied minimum and follows edits on the next maintenance pass', () => {
    const w = floorWorld(3, 40);
    for (let t = 0; t < 600; t++) w.step();
    expect(w.plants).toHaveLength(3);
    w.config.minPlants = 7;
    for (let t = 0; t < 600; t++) w.step();
    expect(w.plants).toHaveLength(7);
    w.config.minPlants = 0;
    w.plants.length = 0;
    for (let t = 0; t < 600; t++) w.step();
    expect(w.plants).toHaveLength(0);
  });

  it('tops up at most 8 seedlings per 600-tick pass, even when minPlants is far higher', () => {
    const w = floorWorld(200, 220);
    w.step();
    expect(w.plants).toHaveLength(0); // maintenance runs on the 600-tick pass
    for (let t = 2; t <= 600; t++) w.step();
    expect(w.plants.length, 'one pass seeds at most 8').toBeLessThanOrEqual(8);
    expect(w.plants.length).toBeGreaterThan(0);
    for (let t = 601; t <= 3600; t++) w.step();
    // six passes at 8/pass = 48, nowhere near the 200 floor: a high floor
    // refills slowly instead of injecting a full adult stand in one pass
    expect(w.plants.length).toBeLessThanOrEqual(48);
    expect(w.plants.length).toBeGreaterThanOrEqual(32);
  }, 60_000);

  it('floor plants are seedlings: ~10% max height and ~1% max energy', () => {
    const w = floorWorld(20, 40);
    for (let t = 1; t <= 600; t++) w.step();
    expect(w.plants.length).toBeGreaterThan(0);
    for (const p of w.plants) {
      expect(p.height, `plant ${p.id} height`).toBeLessThanOrEqual(p.maxHeight * 0.15);
      expect(p.height, `plant ${p.id} height`).toBeGreaterThanOrEqual(p.maxHeight * 0.09);
      expect(p.energy, `plant ${p.id} energy`).toBeLessThanOrEqual(p.maxEnergy * 0.02);
    }
  }, 60_000);

  it('persistence clamps minPlants to maxPlants like the fish floor', () => {
    const w = new World(7, {
      ...PUBLIC_CONFIG,
      maxFish: 0,
      maxPlants: 50,
      minPlants: 100,
    });
    const restored = deserializeWorld(serializeWorld(w));
    expect(restored.config.maxPlants).toBe(50);
    expect(restored.config.minPlants).toBe(50);
  });
});
