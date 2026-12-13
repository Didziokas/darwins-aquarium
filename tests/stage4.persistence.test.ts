/**
 * Stage 4 persistence tests: pure serializeWorld / deserializeWorld round trip
 * (no DOM) plus the failure modes of the pure function and the loadWorld
 * DOM wrapper (localStorage is stubbed, Node environment).
 *
 * Pinning style: exact observed values (stats objects, hashes, JSON strings)
 * rather than re-deriving them from the code under test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import type { Coral, Fish, Plant } from '../src/core/types';
import type { Genome } from '../src/sim/genome';
import { IO } from '../src/sim/genome';
import { deserializeWorld, loadWorld, serializeWorld, SAVE_VERSION } from '../src/ui/persistence';

const SEED = 777;

/** Deterministic mixed world: 8 fish, 5 plants, 4 corals, 6 worms, 1 dragonfly, 1 vent. */
function buildWorld(): World {
  const w = new World(SEED);
  for (let i = 0; i < 8; i++) w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, WORLD_H - 40));
  for (let i = 0; i < 5; i++) w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
  for (let i = 0; i < 4; i++) w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);
  for (let i = 0; i < 6; i++) w.spawnWorm();
  w.spawnDragonfly();
  w.addVent(WORLD_W * 0.5);
  return w;
}

function nonzeroCells(world: World): number {
  let n = 0;
  for (let i = 0; i < world.ambient.values.length; i++) {
    if (world.ambient.values[i] > 0) n++;
  }
  return n;
}

function creatureGenomeJson(g: Genome): string {
  return JSON.stringify({
    nodes: g.nodes,
    connections: g.connections,
    traits: g.traits,
    appearance: g.appearance,
  });
}

describe('stage4: serializeWorld / deserializeWorld round trip', () => {
  it('restores tick, stats, stateHash, vents and ambient cell occupancy after 300 ticks', { timeout: 60_000 }, () => {
    const a = buildWorld();
    for (let i = 0; i < 300; i++) a.step();

    const json = serializeWorld(a);
    const b = deserializeWorld(json);

    expect(b.tick).toBe(a.tick);
    expect(b.tick).toBe(300);
    expect(b.stats()).toEqual(a.stats());
    expect(b.stateHash()).toBe(a.stateHash());

    // vents survive with identical fields
    expect(b.vents).toHaveLength(a.vents.length);
    expect(b.vents).toEqual(a.vents);

    // ambient grid: same occupancy count and identical values (bit-exact float32 round trip)
    expect(nonzeroCells(b)).toBe(nonzeroCells(a));
    expect(nonzeroCells(b)).toBeGreaterThan(0); // food decay must have fed the grid
    expect(b.ambient.cols).toBe(a.ambient.cols);
    expect(b.ambient.rows).toBe(a.ambient.rows);
    expect(b.ambient.cell).toBe(a.ambient.cell);
    expect(b.ambient.values).toEqual(a.ambient.values);

    // ground grid round trips bit-exactly too (round 3)
    expect(b.ground.cols).toBe(a.ground.cols);
    expect(b.ground.cell).toBe(a.ground.cell);
    expect(b.ground.values).toEqual(a.ground.values);
    const nonzeroGround = (world: World): number =>
      world.ground.values.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
    expect(nonzeroGround(b)).toBe(nonzeroGround(a));

    // entity arrays restored with identical ids and order
    expect(b.fish.map((f) => f.id)).toEqual(a.fish.map((f) => f.id));
    expect(b.plants.map((p) => p.id)).toEqual(a.plants.map((p) => p.id));
    expect(b.corals.map((c) => c.id)).toEqual(a.corals.map((c) => c.id));
    expect(b.foods.map((f) => f.id)).toEqual(a.foods.map((f) => f.id));
    expect(b.corpses.map((c) => c.id)).toEqual(a.corpses.map((c) => c.id));
  });

  // The round-19 two-resource fields ride in the save JSON (a source gap that
  // once omitted them entirely — plants reset to the fresh-spawn default pool
  // and any continued run diverged within one tick, seed counts 2 vs 11 — is
  // fixed), so a loaded world continues the rng stream bit-identically.
  it('continues the rng stream bit-identically: 200 more ticks keep the same stateHash', { timeout: 60_000 }, () => {
    const a = buildWorld();
    for (let i = 0; i < 300; i++) a.step();
    const b = deserializeWorld(serializeWorld(a));

    for (let i = 0; i < 200; i++) a.step();
    for (let i = 0; i < 200; i++) b.step();

    expect(b.tick).toBe(a.tick);
    expect(b.stateHash()).toBe(a.stateHash());
    expect(b.stats()).toEqual(a.stats());
  });

  it('round-trips the round-19 nutrient fields exactly: plant nutrient/nutrientMax, seed and carriedSeed nutrient', () => {
    const a = buildWorld();
    for (let i = 0; i < 30; i++) a.step();
    // force non-default pool values so a defaults-shaped silent pass is impossible
    a.plants[0].nutrient = a.plants[0].nutrientMax * 0.9;
    a.plants[1].nutrient = a.plants[1].nutrientMax * 0.1;
    const seed = a.spawnSeed(500, 300, a.plants[2].genome, 20, a.plants[2].id);
    seed.nutrient = 12.75;
    const carrier = a.spawnFish(320, 180);
    carrier.carriedSeed = {
      genome: a.plants[3].genome, energy: 3.5, parentId: a.plants[3].id, nutrient: 7.25,
    };

    // the save JSON carries the exact live values
    const doc = JSON.parse(serializeWorld(a)) as any;
    const savedPlant0 = doc.plants.find((p: any) => p.id === a.plants[0].id);
    expect(savedPlant0.nutrient).toBe(a.plants[0].nutrient);
    expect(savedPlant0.nutrientMax).toBe(a.plants[0].nutrientMax);
    expect(doc.plants.find((p: any) => p.id === a.plants[1].id).nutrient).toBe(a.plants[1].nutrient);
    expect(doc.seeds.find((s: any) => s.id === seed.id).nutrient).toBe(12.75);
    expect(doc.fish.find((x: any) => x.id === carrier.id).carriedSeed.nutrient).toBe(7.25);

    // ...and the loaded world restores them bit-exactly (JSON doubles round-trip
    // exactly, so toBe is the honest comparison)
    const b = deserializeWorld(serializeWorld(a));
    expect(b.plants.map((p) => p.nutrient)).toEqual(a.plants.map((p) => p.nutrient));
    expect(b.plants.map((p) => p.nutrientMax)).toEqual(a.plants.map((p) => p.nutrientMax));
    expect(b.seeds.find((s) => s.id === seed.id)!.nutrient).toBe(12.75);
    expect(b.fish.find((x) => x.id === carrier.id)!.carriedSeed!.nutrient).toBe(7.25);
  });

  it('round-trips every creature genome: nodes, connections, traits, appearance', () => {
    const a = buildWorld();
    for (let i = 0; i < 300; i++) a.step();
    const b = deserializeWorld(serializeWorld(a));

    const byId = new Map<number, Fish | Plant | Coral>();
    for (const e of [...a.fish, ...a.plants, ...a.corals]) byId.set(e.id, e);
    expect(byId.size).toBeGreaterThan(0);

    for (const r of [...b.fish, ...b.plants, ...b.corals]) {
      const original = byId.get(r.id);
      expect(original, `entity ${r.id} missing from source world`).toBeDefined();
      // speciesId is deliberately re-clustered on load (documented); the four
      // structural gene blocks must be identical JSON (including biteForce).
      expect(creatureGenomeJson(r.genome)).toBe(creatureGenomeJson(original!.genome));
    }
  });

  it('round-trips fish wounds/lastBiterId/lastBiteTick, excreta and the out vector', () => {
    const a = buildWorld();
    for (let i = 0; i < 10; i++) a.step();
    const f = a.fish[0];
    f.wounds = 3.25;
    f.lastBiterId = 42;
    f.lastBiteTick = 7;
    f.excreta = 0.5;
    const fishOut = Array.from({ length: IO.fish.outputs }, (_, i) => (i % 2 === 0 ? 1 : -1) * (i + 1) * 0.1);
    f.out = Float32Array.from(fishOut);

    const b = deserializeWorld(serializeWorld(a));
    const g = b.fish.find((x) => x.id === f.id)!;
    expect(g.wounds).toBe(3.25);
    expect(g.lastBiterId).toBe(42);
    expect(g.lastBiteTick).toBe(7);
    expect(g.excreta).toBeCloseTo(0.5, 12);
    // float32 values, compared against their float32-rounded expectations
    expect([...g.out]).toEqual([...Float32Array.from(fishOut)]);
    // the out vector is load-bearing between think ticks: 20 more ticks keep
    // the restored world's fish positions in lockstep with the original
    for (let i = 0; i < 20; i++) { a.step(); b.step(); }
    expect(b.fish.find((x) => x.id === f.id)!.x).toBeCloseTo(f.x, 9);
  });

  it('round-trips plant and coral out vectors bit-exactly', () => {
    const a = buildWorld();
    for (let i = 0; i < 10; i++) a.step();
    a.plants[0].out = Float32Array.from([0.25, -0.5, 1, 0.75]);
    a.corals[0].out = Float32Array.from([-1, 0.75, 0.125]);
    const b = deserializeWorld(serializeWorld(a));
    expect([...b.plants.find((p) => p.id === a.plants[0].id)!.out])
      .toEqual([...Float32Array.from([0.25, -0.5, 1, 0.75])]);
    expect([...b.corals.find((c) => c.id === a.corals[0].id)!.out])
      .toEqual([...Float32Array.from([-1, 0.75, 0.125])]);
  });

  it('round-trips fish parentId: a child keeps its parent link, immigrants stay -1', () => {
    const a = buildWorld();
    // an explicit parent/child pair (spawnFish(x, y, genome?, parentId))
    const parent = a.spawnFish(320, 180);
    const child = a.spawnFish(322, 180, undefined, parent.id);
    expect(child.parentId).toBe(parent.id);
    const b = deserializeWorld(serializeWorld(a));
    const loadedChild = b.fish.find((f) => f.id === child.id)!;
    const loadedParent = b.fish.find((f) => f.id === parent.id)!;
    expect(loadedChild.parentId).toBe(parent.id);
    expect(loadedParent.parentId).toBe(-1);
    // the parent-block invariant survives the round trip: the parent still
    // cannot bite its own child after a save/load
    expect(b.fish.filter((f) => f.parentId === parent.id).map((f) => f.id)).toContain(child.id);
  });
});

describe('stage4: v6 fields (lifetime stats, carried seed, drifting seeds)', () => {
  it('round-trips fish lifetime stats (distance, foodEnergy, offspring) and a carried seed', () => {
    const a = buildWorld();
    const f = a.spawnFish(320, 180);
    f.distance = 123.456;
    f.foodEnergy = 9.875;
    f.offspring = 3;
    f.carriedSeed = {
      genome: a.spawnPlant(320, WORLD_H).genome,
      energy: 2.5,
      parentId: 42,
    };
    const b = deserializeWorld(serializeWorld(a));
    const g = b.fish.find((x) => x.id === f.id)!;
    expect(g.distance).toBeCloseTo(123.456, 12);
    expect(g.foodEnergy).toBeCloseTo(9.875, 12);
    expect(g.offspring).toBe(3);
    expect(g.carriedSeed, 'the carried seed survives the round trip').not.toBeNull();
    expect(g.carriedSeed!.energy).toBeCloseTo(2.5, 12);
    expect(g.carriedSeed!.parentId).toBe(42);
    // the carried genome is the same structural genome (speciesId re-clusters)
    expect(creatureGenomeJson(g.carriedSeed!.genome))
      .toBe(creatureGenomeJson(f.carriedSeed!.genome));
    // a fish without a carried seed stays null
    const plain = b.fish.find((x) => x.id === a.fish[0].id)!;
    expect(plain.carriedSeed).toBeNull();
  });

  it('round-trips plant stats (offspring, maxHeightReached, seedsDropped, seedCooldown) and coral stats (offspring, maxSize)', () => {
    const a = buildWorld();
    const p = a.plants[0];
    p.offspring = 4;
    p.maxHeightReached = 77.5;
    p.seedsDropped = 6;
    p.seedCooldown = 123;
    const c = a.corals[0];
    c.offspring = 2;
    c.maxSize = 21.25;
    const b = deserializeWorld(serializeWorld(a));
    const lp = b.plants.find((x) => x.id === p.id)!;
    expect(lp.offspring).toBe(4);
    expect(lp.maxHeightReached).toBeCloseTo(77.5, 12);
    expect(lp.seedsDropped).toBe(6);
    expect(lp.seedCooldown).toBe(123);
    const lc = b.corals.find((x) => x.id === c.id)!;
    expect(lc.offspring).toBe(2);
    expect(lc.maxSize).toBeCloseTo(21.25, 12);
  });

  it('round-trips the seeds array (drifting seeds keep genome, parent and motion)', () => {
    const a = buildWorld();
    const parent = a.plants[0];
    const s1 = a.spawnSeed(100, 200, parent.genome, 12.5, parent.id);
    const s2 = a.spawnSeed(900, 400, parent.genome, 60, parent.id);
    s2.vx = -s2.vx; // both drift directions represented
    expect(a.seeds).toHaveLength(2);
    const b = deserializeWorld(serializeWorld(a));
    expect(b.seeds).toHaveLength(2);
    const l1 = b.seeds.find((x) => x.id === s1.id)!;
    expect(l1.kind).toBe('seed');
    expect(l1.x).toBeCloseTo(100, 12);
    expect(l1.y).toBeCloseTo(200, 12);
    expect(l1.energy).toBeCloseTo(12.5, 12);
    expect(l1.parentId).toBe(parent.id);
    expect(l1.ttl).toBe(s1.ttl);
    expect(creatureGenomeJson(l1.genome)).toBe(creatureGenomeJson(s1.genome));
    const l2 = b.seeds.find((x) => x.id === s2.id)!;
    expect(l2.vx).toBe(s2.vx);
    // seeds count against maxSeeds on load
    const doc = JSON.parse(serializeWorld(a));
    doc.config.maxSeeds = 1;
    expect(() => deserializeWorld(JSON.stringify(doc))).toThrow(/seeds exceeds maxSeeds 1/);
  });

  it('seeds participate in id continuity: a fresh spawn after load never reuses a seed id', () => {
    const a = buildWorld();
    a.spawnSeed(500, 300, a.plants[0].genome, 10, a.plants[0].id);
    for (let i = 0; i < 5; i++) a.step();
    const doc = JSON.parse(serializeWorld(a));
    const savedNextId = doc.nextId;
    const b = deserializeWorld(JSON.stringify(doc));
    const allIds = [...b.fish, ...b.plants, ...b.corals, ...b.foods, ...b.vents, ...b.corpses, ...b.seeds]
      .map((e) => e.id);
    expect(Math.max(...allIds)).toBeLessThan(savedNextId);
    b.spawnSeed(600, 300, b.plants[0].genome, 10, b.plants[0].id);
    const ids = [...b.fish, ...b.plants, ...b.corals, ...b.foods, ...b.vents, ...b.corpses, ...b.seeds]
      .map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.max(...b.seeds.map((s) => s.id))).toBe(savedNextId);
  });
});

describe('stage4: persistence failure modes', () => {
  it('deserializeWorld throws a controlled error on corrupt JSON', () => {
    expect(() => deserializeWorld('{not valid json')).toThrow();
    expect(() => deserializeWorld('')).toThrow();
  });

  it('deserializeWorld throws on an unsupported save version', () => {
    const doc = JSON.stringify({ version: SAVE_VERSION + 1, seed: 1, tick: 1, rngState: 1 });
    expect(() => deserializeWorld(doc)).toThrow(/unsupported save version/);
  });

  it(`saves carry SAVE_VERSION ${SAVE_VERSION} and older saves (v1..v${SAVE_VERSION - 1}, incl. the pre-surface v8) are rejected with a clear message`, () => {
    const a = buildWorld();
    for (let i = 0; i < 5; i++) a.step();
    expect(JSON.parse(serializeWorld(a)).version).toBe(SAVE_VERSION);
    for (let old = 1; old < SAVE_VERSION; old++) {
      const doc = JSON.stringify({ version: old, seed: 1, tick: 1, rngState: 1 });
      expect(() => deserializeWorld(doc), `version ${old}`)
        .toThrow(new RegExp('unsupported save version ' + old));
    }
  });

  it('deserializeWorld throws when scalar fields are missing', () => {
    expect(() => deserializeWorld(JSON.stringify({ version: SAVE_VERSION }))).toThrow(/missing scalar/);
  });

  it('loadWorld returns null (no unhandled exception) when localStorage holds corrupt JSON', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{corrupt',
      setItem: () => undefined,
      removeItem: () => undefined,
    });
    expect(loadWorld()).toBeNull();
  });

  it('loadWorld returns null when localStorage.getItem throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage unavailable');
      },
    });
    expect(loadWorld()).toBeNull();
  });

  it('loadWorld returns null when there is no save', () => {
    vi.stubGlobal('localStorage', { getItem: () => null });
    expect(loadWorld()).toBeNull();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });
});

describe('stage4: field-level corruption rejection (syntactically valid JSON)', () => {
  /** Build a valid save, then surgically corrupt one spot via raw JSON text. */
  function corrupt(transform: (doc: any) => unknown): string {
    const a = buildWorld();
    for (let i = 0; i < 10; i++) a.step();
    const doc = JSON.parse(serializeWorld(a));
    return JSON.stringify(transform(doc));
  }

  it('rejects a non-finite (Infinity) fish energy', () => {
    // raw-JSON surgery embeds the literal 1e999 (parses to Infinity) inside
    // fish[0] — valid JSON text, invalid energy
    const a = buildWorld();
    for (let i = 0; i < 10; i++) a.step();
    const json = serializeWorld(a);
    const fishIdx = json.indexOf('"fish":[');
    const energyIdx = json.indexOf('"energy":', fishIdx);
    const commaIdx = json.indexOf(',', energyIdx);
    const corrupted = json.slice(0, energyIdx) + '"energy":1e999' + json.slice(commaIdx);
    expect(() => deserializeWorld(corrupted)).toThrow(/save corrupt: fish\[0\]\.energy/);
  });

  it('rejects a NaN energy encoded as a string-typed number field', () => {
    const json = corrupt((d) => {
      d.fish[0].mass = 'not-a-number';
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: fish\[0\]\.mass/);
  });

  it('rejects a dangling genome connection endpoint', () => {
    const json = corrupt((d) => {
      d.fish[0].genome.connections.push({ innovation: 4242, from: 777, to: 17, weight: 1, enabled: true });
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/references missing node id 777/);
  });

  it('rejects a duplicate node id inside a genome', () => {
    const json = corrupt((d) => {
      const g = d.fish[0].genome;
      g.nodes.push({ ...g.nodes[0] });
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/duplicate node id/);
  });

  it('rejects a non-numeric trait value in a genome', () => {
    // in-range genes are clamped, but a non-number trait is rejected outright
    const json = corrupt((d) => {
      d.fish[0].genome.traits.size = '-0.5'; // string type -> rejected
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: fish\[0\]\.genome\.traits\.size/);
  });

  it('rejects entity counts above the saved config caps', () => {
    const json = corrupt((d) => {
      d.config.maxFoods = 2;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/foods exceeds maxFoods 2/);
  });

  it('rejects a corrupt innovation tracker (negative next)', () => {
    const json = corrupt((d) => {
      d.innovation.next = -1;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: innovation\.next/);
  });

  it('rejects a negative fish wounds value (round-3 field)', () => {
    const json = corrupt((d) => {
      d.fish[0].wounds = -1;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: fish\[0\]\.wounds/);
  });

  it('rejects a non-integer fish lastBiteTick (round-3 field)', () => {
    const json = corrupt((d) => {
      d.fish[0].lastBiteTick = 1.5;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: fish\[0\]\.lastBiteTick/);
  });

  it('rejects a fish out vector of the wrong length', () => {
    const json = corrupt((d) => {
      d.fish[0].out = [0, 0, 0];
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(
      new RegExp('fish\\[0\\]\\.out has length 3, expected ' + IO.fish.outputs),
    );
  });

  it('rejects a non-finite value inside a fish out vector', () => {
    const json = corrupt((d) => {
      d.fish[0].out = Array.from({ length: IO.fish.outputs }, (_, i) => (i === 2 ? '1e999' : 0));
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: fish\[0\]\.out\[2\]/);
  });

  it('rejects a ground grid whose values length contradicts its column count', () => {
    const json = corrupt((d) => {
      d.ground.values = d.ground.values.slice(1);
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/ground\.values has length/);
  });

  it('rejects a ground grid inconsistent with groundCell', () => {
    const json = corrupt((d) => {
      // groundCell 32 is genuinely inconsistent with the shipped 16 px grid:
      // the saved cols (ceil(WORLD_W / 16)) would not match ceil(WORLD_W / 32)
      d.ground.cell = 32;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/ground\.cols .* inconsistent with ground\.cell/);
  });

  it('rejects a negative ground grid value', () => {
    const json = corrupt((d) => {
      d.ground.values[3] = -0.5;
      return d;
    });
    expect(() => deserializeWorld(json)).toThrow(/save corrupt: ground\.values\[3\]/);
  });
});

describe('stage4: nextId continuation across save/load', () => {
  it('a fresh spawn after load reuses the serialized nextId, keeping ids unique', () => {
    const a = buildWorld();
    for (let i = 0; i < 100; i++) a.step();
    const doc = JSON.parse(serializeWorld(a));
    const savedNextId = doc.nextId;
    expect(savedNextId).toBeGreaterThan(0);

    const b = deserializeWorld(JSON.stringify(doc));
    const allIds = [...b.fish, ...b.plants, ...b.corals, ...b.foods, ...b.vents, ...b.corpses]
      .map((e) => e.id);
    expect(Math.max(...allIds)).toBeLessThan(savedNextId);

    b.spawnFish(320, 180);
    const fresh = Math.max(...b.fish.map((f) => f.id));
    expect(fresh).toBe(savedNextId);
    // no duplicate ids anywhere after the spawn
    const ids = [...b.fish, ...b.plants, ...b.corals, ...b.foods, ...b.vents, ...b.corpses]
      .map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('an old save without nextId falls back to max-id + 1', () => {
    const a = buildWorld();
    for (let i = 0; i < 10; i++) a.step();
    const doc = JSON.parse(serializeWorld(a));
    delete doc.nextId;
    const b = deserializeWorld(JSON.stringify(doc));
    const allIds = [...b.fish, ...b.plants, ...b.corals, ...b.foods, ...b.vents, ...b.corpses]
      .map((e) => e.id);
    b.spawnWorm();
    expect(Math.max(...b.foods.map((f) => f.id))).toBe(Math.max(...allIds) + 1);
  });
});

describe('stage4: old saves default the missing diet gene to 0.5', () => {
  it('a pre-diet fish genome loads with traits.diet = 0.5', () => {
    const a = buildWorld();
    a.spawnFish(320, 180);
    const doc = JSON.parse(serializeWorld(a));
    const fish = doc.fish[doc.fish.length - 1];
    delete fish.genome.traits.diet;
    const b = deserializeWorld(JSON.stringify(doc));
    const loaded = b.fish.find((f) => f.id === fish.id)!;
    expect(loaded.genome.traits.diet).toBe(0.5);
  });
});

describe('stage4: old saves default round-12 fish fields', () => {
  it('a pre-round-12 fish loads with birthSize/adultSize = size and the new trait defaults', () => {
    const a = buildWorld();
    a.spawnFish(320, 180);
    const doc = JSON.parse(serializeWorld(a));
    const fish = doc.fish[doc.fish.length - 1];
    // old saves predate birthSize/adultSize and the reproEnergy/young/mutation genes
    delete fish.birthSize;
    delete fish.adultSize;
    delete fish.genome.traits.reproEnergy;
    delete fish.genome.traits.young;
    delete fish.genome.traits.mutation;
    const b = deserializeWorld(JSON.stringify(doc));
    const loaded = b.fish.find((f) => f.id === fish.id)!;
    // birthSize/adultSize fall back to the saved size (no growth in progress)
    expect(loaded.birthSize).toBe(loaded.size);
    expect(loaded.adultSize).toBe(loaded.size);
    // reproEnergy invest midpoint, young 0 = two-child minimum, mutation 0.5 = 1x
    expect(loaded.genome.traits.reproEnergy).toBe(0.5);
    expect(loaded.genome.traits.young).toBe(0);
    expect(loaded.genome.traits.mutation).toBe(0.5);
  });
});

/**
 * Round-20 P2: the old-plant-IO migration fires only when the genome carries
 * BOTH old signatures — no 'input' node with id 6..8 AND no 'output' node with
 * id >= 10. A new-format genome that structurally lost outputs 10..12 (output
 * 9 survives, inputs 6..8 present) used to be misread as pre-round-19 and
 * remapped (its surviving grow output 9 became 12, its inputs 6..8 became
 * 9..11); the dual-signature test leaves it untouched.
 */
describe('stage4: plant IO migration needs BOTH old signatures', () => {
  /** Hand-build a plant genome JSON of the given node ids, keeping the
   *  traits/appearance of the reference plant so validation passes. */
  function plantGenomeJson(
    base: { traits: unknown; appearance: unknown },
    inputs: number[],
    outputs: number[],
    conns: Array<[number, number]>,
    biases: Record<number, number> = {},
  ) {
    return {
      type: 'plant',
      nodes: [
        ...inputs.map((id) => ({ id, type: 'input', bias: biases[id] ?? 0 })),
        ...outputs.map((id) => ({ id, type: 'output', bias: biases[id] ?? 0 })),
      ],
      connections: conns.map(([from, to], i) => ({ innovation: i, from, to, weight: 2, enabled: true })),
      traits: base.traits,
      appearance: base.appearance,
    };
  }

  function plantDoc(): { doc: any; plant: any } {
    const a = buildWorld();
    a.spawnPlant(320, 100);
    const doc = JSON.parse(serializeWorld(a)) as any;
    const plant = doc.plants[doc.plants.length - 1];
    return { doc, plant };
  }

  it('a true old-format genome (inputs 1..5, outputs 6..9) is still remapped +3 with inputs 6..8 inserted', () => {
    const { doc, plant } = plantDoc();
    plant.genome = plantGenomeJson(plant.genome, [1, 2, 3, 4, 5], [6, 7, 8, 9], [[1, 6]]);
    delete plant.brainPrev; // old saves predate the delta memory
    const b = deserializeWorld(JSON.stringify(doc));
    const g = b.plants.find((p) => p.id === plant.id)!.genome;
    expect(g.nodes.map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // the inserted sensors carry bias 0; the outputs sit at 9..12
    expect(g.nodes.filter((n) => n.type === 'input').map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(g.nodes.filter((n) => n.type === 'output').map((n) => n.id)).toEqual([9, 10, 11, 12]);
    expect(g.nodes.find((n) => n.id === 6 && n.type === 'input')!.bias).toBe(0);
    // the connection followed the remap: old grow output 6 -> new grow 9
    expect(g.connections.map((c) => [c.from, c.to])).toEqual([[1, 9]]);
  });

  it('a new-format genome that lost outputs 10..12 (inputs 6..8, output 9 only) is NOT remapped', () => {
    const { doc, plant } = plantDoc();
    plant.genome = plantGenomeJson(
      plant.genome, [1, 2, 3, 4, 5, 6, 7, 8], [9], [[2, 9]],
      { 6: 0.1, 7: 0.2, 8: 0.3, 9: 0.4 },
    );
    delete plant.brainPrev;
    const b = deserializeWorld(JSON.stringify(doc));
    const g = b.plants.find((p) => p.id === plant.id)!.genome;
    // the ids are untouched: no +3 shift, no inserted sensors, no duplicate ids
    expect(g.nodes.map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(g.nodes.filter((n) => n.type === 'input').map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(g.nodes.filter((n) => n.type === 'output').map((n) => n.id)).toEqual([9]);
    // the round-19 sensor biases and the surviving grow output survive verbatim
    expect(g.nodes.find((n) => n.id === 6)!.bias).toBe(0.1);
    expect(g.nodes.find((n) => n.id === 9)!.bias).toBe(0.4);
    expect(g.connections.map((c) => [c.from, c.to])).toEqual([[2, 9]]);
  });

  it('a genome with an output >= 10 but no inputs 6..8 is NOT remapped (either signature suffices)', () => {
    const { doc, plant } = plantDoc();
    plant.genome = plantGenomeJson(plant.genome, [1, 2, 3, 4, 5], [9, 10], [[1, 10]], { 10: 0.7 });
    delete plant.brainPrev;
    const b = deserializeWorld(JSON.stringify(doc));
    const g = b.plants.find((p) => p.id === plant.id)!.genome;
    expect(g.nodes.map((n) => n.id)).toEqual([1, 2, 3, 4, 5, 9, 10]);
    expect(g.nodes.filter((n) => n.type === 'output').map((n) => n.id)).toEqual([9, 10]);
    expect(g.nodes.find((n) => n.id === 10)!.bias).toBe(0.7);
    expect(g.connections.map((c) => [c.from, c.to])).toEqual([[1, 10]]);
  });
});
