import { describe, expect, it, vi } from 'vitest';
import { World } from '../src/sim/world';
import { AUTOSAVE_KEY, deserializeWorld, loadWorld, saveWorld, serializeWorld } from '../src/ui/persistence';
import { pickCreatureAt } from '../src/ui/tools';

describe('aquarium sessions', () => {
  it('keeps a manual checkpoint independent of the next autosave', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { setItem: data.set.bind(data), getItem: data.get.bind(data) });
    try {
      const world = new World(123);
      saveWorld(world);
      world.step();
      saveWorld(world, AUTOSAVE_KEY);
      expect(loadWorld()?.tick).toBe(0);
      expect(loadWorld(AUTOSAVE_KEY)?.tick).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps evolved archives and still accepts older files without them', () => {
    const world = new World(8);
    world.elites[0].push({ genome: world.spawnImmigrantFish(0).genome, score: 123456 });
    world.plantElites.push({ genome: world.spawnPlant(100, 0).genome, score: 77 });
    const doc = JSON.parse(serializeWorld(world));
    const restored = deserializeWorld(JSON.stringify(doc));
    expect(restored.elites[0][0].score).toBe(123456);
    expect(restored.plantElites.map(e => e.score)).toEqual(world.plantElites.map(e => e.score));
    delete doc.archives;
    expect(deserializeWorld(JSON.stringify(doc)).plantElites).toHaveLength(0);
  });

  it('persists new fish metrics and loads v2 saves without inventing reproductive energy', () => {
    const w = new World(11);
    const f = w.spawnFish(125, 225);
    f.offspring = 10; f.offspringEnergy = 83.5; f.distance = 300; f.weightedDistance = 498.25;
    const json = serializeWorld(w);
    expect(deserializeWorld(json).fish[0]).toMatchObject({ offspringEnergy: 83.5, weightedDistance: 498.25 });
    const old = JSON.parse(json);
    old.fishScoreVersion = 2;
    delete old.fish[0].offspringEnergy;
    delete old.fish[0].weightedDistance;
    const restored = deserializeWorld(JSON.stringify(old)).fish[0];
    expect(restored.offspring).toBe(10);
    expect(restored.offspringEnergy).toBe(0);
    expect(restored.weightedDistance).toBeCloseTo(10 * f.size);
  });

  it('allows a paused world to be reloaded immediately after shrinking caps', () => {
    const world = new World(19);
    world.spawnFish(60, 120);
    world.spawnFish(160, 120);
    world.config.maxFish = 1;
    world.enforcePopulationCaps();
    const restored = deserializeWorld(serializeWorld(world));
    expect(restored.tick).toBe(0);
    expect(restored.fish).toHaveLength(1);
  });

  it('rejects duplicate IDs, stale counters, incompatible grids and wrong genome types', () => {
    const world = new World(9);
    world.spawnFish(60, 120);
    const raw = serializeWorld(world);
    for (const edit of [
      (doc: World) => { doc.fish[0].id = doc.vents[0].id; },
      (doc: { nextId: number }) => { doc.nextId = 1; },
      (doc: World) => { doc.config.ambientCell = 0; },
      (doc: World) => { doc.fish[0].genome.type = 'plant'; },
    ]) {
      const doc = JSON.parse(raw);
      edit(doc);
      expect(() => deserializeWorld(JSON.stringify(doc))).toThrow(/save corrupt/);
    }
  });

  it('selects the nearest creature within the touch radius', () => {
    const world = new World(42);
    world.spawnFish(100, 100);
    const nearer = world.spawnFish(250, 100);
    expect(pickCreatureAt(world, 185, 100)).toBe(-1);
    expect(pickCreatureAt(world, 185, 100, 100)).toBe(nearer.id);
  });
});
