/**
 * Terrain contract (round 12 world): the sea floor is a pure deterministic
 * function of the world seed — groundY(t, x) stays inside [1168, 1392]
 * (center 1280 = ~88.9% of the 1440 px height, same relative dune band), is
 * continuous in x (small deltas between adjacent samples), and needs no
 * persisted state. All grounded entities spawn/rest relative to it:
 * plants/corals/vents at groundY(x), worms at groundY(x) - 2, corpses sinking
 * to groundY(x) - 1 (where they land and split 50/50 into the grids), and the
 * fish bottom bound at groundY(x) - size/2 - 1.
 */
import { describe, expect, it } from 'vitest';
import { WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { groundY, makeTerrain } from '../src/sim/terrain';
import { makeFish } from '../src/sim/entities/fish';
import { makeRng } from '../src/core/rng';
import { randomGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { DT, DEFAULT_CONFIG } from '../src/core/config';
import { basalCost, groundAdd, groundAt } from '../src/sim/energy';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';
import type { Corpse, Fish, Plant, Coral } from '../src/core/types';
import { plantAnchorGap } from '../src/sim/entities/plant';
import { makeGenome } from './stage2.helpers';

const SEEDS = [1, 11, 42, 777, 12345, 2024, 424242];

/** A fish genome with no connections and zero biases: a static, non-feeding fish. */
function staticFishGenome(): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return { type: 'fish', nodes, connections: [], traits: {
    size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0,
    diet: 0, biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
  }, appearance: {
    hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
    patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0,
    surface: 0,
  }, speciesId: 0 };
}

describe('terrain: groundY is a deterministic pure function of the seed', () => {
  it('same seed -> identical heights everywhere; independent of call order', () => {
    for (const seed of SEEDS) {
      const a = makeTerrain(seed);
      const b = makeTerrain(seed);
      for (let x = -640; x <= 1280; x += 7) {
        expect(groundY(a, x), `seed ${seed} x ${x}`).toBe(groundY(b, x));
      }
      // re-reading a sample after scanning elsewhere stays identical
      expect(groundY(a, 320)).toBe(groundY(b, 320));
    }
  });

  it('different seeds produce different floors', () => {
    let diverged = 0;
    for (const seed of SEEDS) {
      const a = makeTerrain(seed);
      const b = makeTerrain(seed + 1);
      for (let x = 0; x < WORLD_W; x++) {
        if (groundY(a, x) !== groundY(b, x)) { diverged++; break; }
      }
    }
    expect(diverged).toBe(SEEDS.length);
  });

  it('stays inside [1168, 1392] for many seeds across and beyond the world', () => {
    for (const seed of SEEDS) {
      const t = makeTerrain(seed);
      for (let x = -200; x <= WORLD_W + 200; x += 0.5) {
        const y = groundY(t, x);
        expect(y, `seed ${seed} x ${x}`).toBeGreaterThanOrEqual(1168);
        expect(y, `seed ${seed} x ${x}`).toBeLessThanOrEqual(1392);
      }
    }
  });

  it('is continuous: adjacent 1 px samples differ by well under the full range', () => {
    for (const seed of SEEDS) {
      const t = makeTerrain(seed);
      let prev = groundY(t, 0);
      for (let x = 0.5; x <= WORLD_W; x += 0.5) {
        const y = groundY(t, x);
        // a discontinuous floor could jump the whole 224 px band; the doubled
        // amplitudes double the old step bound: observed max step across
        // seeds is ~12.5 px (sines + interpolated noise)
        expect(Math.abs(y - prev), `seed ${seed} step at x=${x}`).toBeLessThan(13);
        prev = y;
      }
    }
  });
});

describe('terrain: grounded spawns and resting heights in the World', () => {
  const w = new World(12345, {
    wormInterval: 1_000_000_000,
    dragonflyInterval: 1_000_000_000,
    maxFish: 1, // keep the fish floor out of these spawn/height assertions
  });

  it('plants, corals and vents root exactly at groundY(x); flora anchors respect the 2 px cross-type gap', () => {
    const xs = [40, 160, 320, 500, 620];
    const plants: Plant[] = [];
    const corals: Coral[] = [];
    for (const x of xs) {
      plants.push(w.spawnPlant(x, WORLD_H));
      // the requested x is blocked by the just-planted plant (gap 2), so the
      // anchor walks +2 deterministically (plus tried before minus)
      corals.push(w.spawnCoral(x, WORLD_H));
    }
    const vent = w.addVent(300);
    for (let i = 0; i < xs.length; i++) {
      // plants find their requested anchor free (the next plant is 120+ away)
      expect(plants[i].x, `plant anchor at x=${xs[i]}`).toBe(xs[i]);
      expect(plants[i].y, `plant at x=${xs[i]}`).toBe(w.groundY(xs[i]));
      // corals walk +2 past the same-x plant and root at THEIR anchor
      expect(corals[i].x, `coral anchor walked +2 from x=${xs[i]}`).toBe(xs[i] + 2);
      expect(corals[i].y, `coral at x=${corals[i].x}`).toBe(w.groundY(corals[i].x));
    }
    expect(vent.y).toBe(w.groundY(300));
  });

  it('the flora anchor walk is deterministic +/-floraAnchorGap and keeps every pair >= 2 px apart (same and cross type)', () => {
    // Round-19: the plant anchor gap is EVOLVABLE — plantAnchorGap(anchor) =
    // 4 + 9*anchor (4..13 px) — and a plant candidate must clear, against
    // every resident plant, max(candidate gap, resident gap). Corals keep the
    // fixed floraAnchorGap (2 px) against everything. Explicit anchor genes
    // make the walk fully deterministic: gap 4 = anchor 0, gap 13 = anchor 1.
    const w2 = new World(77, { maxFish: 0, maxPlants: 80, maxCorals: 60 });
    const gap4 = makeGenome('plant', { inputs: 8, outputs: 4, conns: [], appearance: { anchor: 0 } });
    const gap13 = makeGenome('plant', { inputs: 8, outputs: 4, conns: [], appearance: { anchor: 1 } });
    const p1 = w2.spawnPlant(320, WORLD_H, gap4); // free anchor
    const p2 = w2.spawnPlant(321, WORLD_H, gap4); // blocked (1 < max(4,4)) -> +2=323,
    // -2=319 blocked (1 < 4), +4=325 free (5 >= 4 from p1)
    const p3 = w2.spawnPlant(321, WORLD_H, gap4); // walk: 323/325 blocked (2,0 < 4),
    // 319/317 blocked (1,3 < 4), +6=327 blocked (2 < 4 from p2), -6=315 free
    const pB = w2.spawnPlant(400, WORLD_H, gap13); // free -> 400
    const pN = w2.spawnPlant(405, WORLD_H, gap4); // candidate gap 4 vs resident gap
    // 13: every probe up to +6/-6 sits < 13 from 400, +8=413 clears (13 not < 13)
    const c1 = w2.spawnCoral(319, WORLD_H); // coral gap 2: 319 blocked (1 from p1),
    // +2=321 blocked (1 from p1), -2=317 free (3 from p1, 2 from p3 — not < 2)
    const anchors = [p1.x, p2.x, p3.x, pB.x, pN.x, c1.x];
    // every flora pair (plants and corals together) sits at least 2 px apart
    for (let i = 0; i < anchors.length; i++) {
      for (let j = i + 1; j < anchors.length; j++) {
        expect(Math.abs(anchors[i] - anchors[j]), `anchors ${anchors[i]} vs ${anchors[j]}`)
          .toBeGreaterThanOrEqual(2);
      }
    }
    // plant pairs additionally clear the larger of their two anchor gaps
    for (const [a, b] of [[p1, p2], [p1, p3], [p2, p3], [pB, pN]] as const) {
      expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(
        Math.max(plantAnchorGap(a.genome.appearance.anchor), plantAnchorGap(b.genome.appearance.anchor)));
    }
    // deterministic walk targets (plus tried before minus, 2 px steps)
    expect([p1.x, p2.x, p3.x, pB.x, pN.x, c1.x]).toEqual([320, 325, 315, 400, 413, 317]);
  });

  it('worms spawn 2 px above the floor and stay there', () => {
    const fd = w.spawnWorm(480);
    expect(fd.y).toBe(w.groundY(480) - 2);
    w.step();
    const still = w.foods.find((f) => f.id === fd.id)!;
    expect(still.y).toBe(w.groundY(still.x) - 2);
  });

  it('non-edible debris sinks to groundY(x) - 1 and splits 50/50 water/ground on landing', () => {
    const w2 = new World(4242, {
      wormInterval: 1_000_000_000,
      dragonflyInterval: 1_000_000_000,
      maxFish: 0, // no floor fish: only the corpse may touch the grids
      // big-world round: the corpse now sinks ~660 ticks (doubled depth), so
      // the tick-600 plant/coral maintenance would spawn flora whose basal
      // metabolism pollutes the grid sums mid-sink — disable it
      maxPlants: 0,
      maxCorals: 0,
    });
    for (const v of [...w2.vents]) w2.removeVent(v.id); // both default vents out
    // a static genome (no connections, zero biases): no thrust, so the fish's
    // only energy loss before death is its own basal cost (step 5)
    const fishGenome = staticFishGenome();
    const f = w2.spawnFish(400, 200, fishGenome);
    f.idleTime = w2.config.idleDeathSeconds; // idle cleanup leaves ordinary debris
    f.energy = 20;
    w2.step();
    expect(w2.corpses.length).toBeGreaterThan(0);
    const corpse: Corpse = w2.corpses[w2.corpses.length - 1];
    // the fish paid its own basal cost (step 5) before the death sweep (step 14)
    const stored = 20 - basalCost(f.mass, DT, DEFAULT_CONFIG);
    expect(corpse.energy).toBeCloseTo(stored, 9);
    // it sinks at 40 px/s toward groundY(x) - 1
    expect(corpse.y).toBeLessThanOrEqual(w2.groundY(corpse.x) - 1 + 1e-9);
    // the corpse holds its energy while sinking (nothing emits in this world:
    // no plants/corals/foods, the vent is removed), so the split source is
    // exactly the stored value
    let ambientSumBefore = 0;
    let groundSumBefore = 0;
    // round-12 world: the drop from mid-water (200) to the seabed
    // (groundY(400) ~ 1326 for seed 4242) is ~1125 px, ~1688 ticks at
    // 40 px/s — the old 1500-tick cap no longer suffices
    for (let t = 0; t < 2000 && w2.corpses.length > 0; t++) {
      ambientSumBefore = w2.ambient.values.reduce((s, v) => s + v, 0);
      groundSumBefore = w2.ground.values.reduce((s, v) => s + v, 0);
      w2.step();
    }
    // on landing the corpse is removed and its stored energy splits 50/50
    expect(w2.corpses.length).toBe(0);
    // the water half is added in step 9 and the whole grid decays x0.9995 in
    // step 10; the ground half is multiplied by the groundDecay retention
    // (0.9998) in step 10; diffusion conserves both grid sums away from the
    // world edges (sums of a few float32 cells: precision absorbs f32 noise)
    const half = corpse.energy / 2;
    expect(w2.ambient.values.reduce((s, v) => s + v, 0))
      .toBeCloseTo((ambientSumBefore + half) * DEFAULT_CONFIG.ambientDecay, 5);
    expect(w2.ground.values.reduce((s, v) => s + v, 0))
      .toBeCloseTo(groundSumBefore + half * DEFAULT_CONFIG.groundDecay, 5);
  });

  it('the ground grid covers the world in groundCell px columns', () => {
    expect(w.ground.cell).toBe(16);
    expect(w.ground.cols).toBe(Math.ceil(WORLD_W / 16));
    expect(w.ground.values.length).toBe(w.ground.cols);
    for (const v of w.ground.values) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('ground nutrient energy sits in the column at x and feeds nothing else', () => {
    // seeded ground energy stays in its column until diffusion spreads it in step()
    const w2 = new World(77, {
      wormInterval: 1_000_000_000,
      dragonflyInterval: 1_000_000_000,
      maxFish: 0,
    });
    for (const v of [...w2.vents]) w2.removeVent(v.id);
    groundAdd(w2.ground, 200, 6);
    expect(groundAt(w2.ground, 200)).toBeCloseTo(6, 12);
    expect(groundAt(w2.ground, 204)).toBeCloseTo(6, 12); // same column
    // groundCell 16: column of 200 is [192, 208), so the neighboring column
    // starts at 188 ([176, 192))
    expect(groundAt(w2.ground, 188)).toBe(0);            // neighboring column untouched
    w2.step();
    // after one step the energy spread to neighbors and decayed slightly
    expect(groundAt(w2.ground, 200)).toBeGreaterThan(0);
    expect(groundAt(w2.ground, 200)).toBeLessThan(6);
    expect(groundAt(w2.ground, 188)).toBeGreaterThan(0);
    expect(groundAt(w2.ground, 188)).toBeLessThan(groundAt(w2.ground, 200));
  });

  it('the fish bottom bound rests on the terrain (groundY - size/2 - 1)', () => {
    const g = randomGenome('fish', makeRng(9), w.innovation);
    // round-12 adult size formula (matches makeFish's adultSize)
    const size = 12 + g.traits.size * 28 + g.traits.biteForce * 8;
    const f: Fish = makeFish(w.fish.length + 5000, 550, WORLD_H, g, makeRng(3));
    f.vy = 50; // slam downward
    w.fish.push(f);
    for (let t = 0; t < 60; t++) w.step();
    const bound = w.groundY(f.x) - size / 2 - 1;
    expect(f.y).toBeLessThanOrEqual(bound + 1e-9);
    expect(f.y).toBeGreaterThanOrEqual(bound - 2); // resting on, not teleported far above
  });
});

describe('terrain: persistence derives the floor from the seed alone', () => {
  it('a save round trip keeps groundY identical and stores no terrain field', { timeout: 60_000 }, () => {
    const w = new World(4242);
    w.spawnFish(320, 180);
    w.spawnPlant(100, WORLD_H);
    for (let i = 0; i < 50; i++) w.step();

    const json = serializeWorld(w);
    expect(JSON.parse(json)).not.toHaveProperty('terrain');

    const b = deserializeWorld(json);
    for (let x = 0; x <= WORLD_W; x += 13) {
      expect(b.groundY(x), `x ${x}`).toBe(w.groundY(x));
      expect(b.groundY(x)).toBe(groundY(makeTerrain(4242), x));
    }
  });
});
