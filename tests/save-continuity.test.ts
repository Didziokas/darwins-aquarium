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
    world.elites[0][0].score = 123456;
    world.plantElites.reverse();
    const doc = JSON.parse(serializeWorld(world));
    const restored = deserializeWorld(JSON.stringify(doc));
    expect(restored.elites[0][0].score).toBe(123456);
    expect(restored.plantElites.map(e => e.score)).toEqual(world.plantElites.map(e => e.score));
    delete doc.archives;
    expect(deserializeWorld(JSON.stringify(doc)).plantElites.length).toBeGreaterThan(0);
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
