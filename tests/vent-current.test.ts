import { describe, expect, it } from 'vitest';
import { WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import { makeGenome } from './stage2.helpers';

function fixture() {
  const world = new World(20261, { minFish: 0, minPlants: 0 });
  const vent = world.vents[0];
  const fish = world.spawnFish(vent.x, vent.y - 100, makeGenome('fish', { inputs: 25, outputs: 9, conns: [] }));
  return { world, vent, fish };
}

describe('vent currents', () => {
  it('accelerates a drifting fish upward without charging for the current or its momentum', () => {
    const { world, vent, fish } = fixture();
    const control = fixture();
    control.world.removeVent(vent.id);
    const start = fish.y;
    world.step();
    control.world.step();
    const first = start - fish.y;
    expect(first).toBeGreaterThan(0);
    for (let i = 1; i < 60; i++) {
      world.step();
      control.world.step();
    }
    expect(start - fish.y).toBeGreaterThan(first * 60);
    expect(start - fish.y).toBeLessThan(7);
    expect(fish.lastSpeed).toBe(0);
    expect(fish.energy).toBe(control.fish.energy);
    const speed = fish.ventLift;
    world.removeVent(vent.id);
    for (let i = 0; i < 60; i++) {
      world.step();
      control.world.step();
    }
    expect(fish.ventLift).toBeLessThan(speed);
    expect(fish.energy).toBe(control.fish.energy);
  });

  it('charges only swimming effort when crossing a plume', () => {
    const current = fixture();
    const control = fixture();
    control.world.removeVent(control.vent.id);
    current.fish.vx = control.fish.vx = 10;
    for (let i = 0; i < 45; i++) {
      current.world.step();
      control.world.step();
    }
    expect(current.fish.y).toBeLessThan(control.fish.y);
    expect(current.fish.x).toBe(control.fish.x);
    expect(current.fish.energy).toBe(control.fish.energy);
    expect(current.fish.lastSpeed).toBeGreaterThan(0);
  });

  it('does not lift fish beside, above or below the plume', () => {
    for (const [dx, up] of [[75, 120], [0, 550], [0, 32]]) {
      const { world, vent, fish } = fixture();
      fish.x = vent.x + dx;
      fish.y = vent.y - up;
      world.step();
      expect(fish.ventLift).toBe(0);
    }
  });

  it('continues a lift after reload and accepts saves from before currents', () => {
    const { world, fish } = fixture();
    for (let i = 0; i < 25; i++) world.step();
    const saved = serializeWorld(world);
    const loaded = deserializeWorld(saved);
    expect(loaded.fish[0].ventLift).toBeGreaterThan(0);
    for (let i = 0; i < 60; i++) { world.step(); loaded.step(); }
    expect(loaded.fish[0].y).toBe(fish.y);
    const old = JSON.parse(saved);
    delete old.fish[0].ventLift;
    expect(deserializeWorld(JSON.stringify(old)).fish[0].ventLift).toBe(0);
  });
});

describe('vent settlement', () => {
  it('keeps seedlings and adult flora clear of the entire chimney, including at the tank wall', () => {
    const { world } = fixture();
    world.addVent(0);
    for (const v of world.vents) {
      for (const e of [world.spawnPlant(v.x, 0), world.spawnPlant(v.x, 0, undefined, true), world.spawnCoral(v.x, 0)]) {
        expect(Math.abs(e.x - v.x)).toBeGreaterThanOrEqual(39);
        expect(e.y).toBe(world.groundY(e.x));
      }
    }
    const vent = world.vents[0];
    world.removeVent(vent.id);
    expect(world.spawnCoral(vent.x, 0).x).toBe(vent.x);
  });

  it('pauses floor recruitment if vents cover all available sand', () => {
    const world = new World(1, { minPlants: 8, maxFish: 0, coralWaterMin: 0 });
    for (let x = 0; x <= WORLD_W; x += 32) world.addVent(x);
    world.tick = 599;
    world.step();
    expect(world.plants).toHaveLength(0);
    expect(world.corals).toHaveLength(0);
  });
});
