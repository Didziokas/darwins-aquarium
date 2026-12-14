import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, PUBLIC_CONFIG } from '../src/core/config';
import { World } from '../src/sim/world';

describe('round10 public config', () => {
  it('PUBLIC_CONFIG holds the public population limits', () => {
    expect(PUBLIC_CONFIG).toEqual({
      maxFish: 800,
      maxPlants: 320,
      maxCorals: 30, // round-20 P1a: 240 -> 30
      maxFoods: 480,
      maxCorpses: 240,
      maxSeeds: 320,
      minHerbivores: 10,
      minOmnivores: 10,
      minCarnivores: 10,
      minPlants: 18,
    });
  });

  it('DEFAULT_CONFIG has lower caps and the same diet floors', () => {
    expect(DEFAULT_CONFIG.maxFish).toBe(200);
    expect(DEFAULT_CONFIG.maxPlants).toBe(80);
    expect(DEFAULT_CONFIG.maxCorals).toBe(60);
    expect(DEFAULT_CONFIG.maxFoods).toBe(120);
    expect(DEFAULT_CONFIG.maxCorpses).toBe(60);
    expect(DEFAULT_CONFIG.maxSeeds).toBe(80);
    expect([DEFAULT_CONFIG.minHerbivores, DEFAULT_CONFIG.minOmnivores, DEFAULT_CONFIG.minCarnivores]).toEqual([10, 10, 10]);
    expect(DEFAULT_CONFIG.minPlants).toBe(18);
  });

  it('new World(123, PUBLIC_CONFIG) merges public limits onto DEFAULT_CONFIG values', () => {
    const w = new World(123, PUBLIC_CONFIG);
    expect(w.config.maxFish).toBe(800);
    expect(w.config.maxPlants).toBe(320);
    // round-20 P1a: the public coral cap drops 240 -> 30 (DEFAULT stays 60)
    expect(w.config.maxCorals).toBe(30);
    expect(w.config.maxFoods).toBe(480);
    expect(w.config.maxCorpses).toBe(240);
    expect(w.config.maxSeeds).toBe(320);
    expect([w.config.minHerbivores, w.config.minOmnivores, w.config.minCarnivores]).toEqual([10, 10, 10]);
    expect(w.config.minPlants).toBe(18);
    // non-public fields still come from DEFAULT_CONFIG
    expect(w.config.ambientCell).toBe(DEFAULT_CONFIG.ambientCell);
    expect(w.config.ambientCell).toBe(32);
    expect(w.config.basal).toBe(DEFAULT_CONFIG.basal);
    expect(w.config.basal).toBe(0.05);
  });

  it('the public floors never exceed their caps', () => {
    expect(PUBLIC_CONFIG.minHerbivores! + PUBLIC_CONFIG.minOmnivores! + PUBLIC_CONFIG.minCarnivores!).toBeLessThanOrEqual(PUBLIC_CONFIG.maxFish!);
    expect(PUBLIC_CONFIG.minPlants!).toBeLessThanOrEqual(PUBLIC_CONFIG.maxPlants!);
  });
});
