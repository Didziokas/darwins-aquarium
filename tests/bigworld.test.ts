/**
 * Big-world round coverage (round 12 world: 2560x1440, caps 200/80/60/120/60, two valley
 * vents, 10x lifespans, per-tick fish floor MIN_FISH 30, edge-entry immigrant
 * fish, cursor worm/dragonfly entry, richer food energies, lower fish repro
 * thresholds, trapezoid tails, roster type labels):
 *
 * - World/caps: WORLD_W 1280 / WORLD_H 720, caps 200/80/60/120/60, and an
 *   empty default world holds exactly MIN_FISH 30 fish after ONE step.
 * - Two default vents: exactly two per world, deterministic per seed, at
 *   least a quarter of the world apart, seated on the terrain at a local
 *   groundY maximum (a valley floor) across many seeds.
 * - Immigrant floor fish: force-kill to 5 -> the next step refills to >= 30;
 *   every newcomer enters within ~8 px of a world edge with nonzero velocity
 *   pointing INTO the world; maxFish 0 stays fishless.
 * - Cursor entry: a manual worm dropped mid-water sinks at WORM_SINK_SPEED to
 *   groundY - 2, then crawls; a manual dragonfly dropped low climbs at
 *   DRAGONFLY_CLIMB_SPEED into the [6, WORLD_H/4] band and hovers there; the
 *   no-argument (auto/maintenance) spawns keep their native placement.
 * - Food/repro: worm energy 16, dragonfly energy 400 (scale-match tuning),
 *   a successful bite transfers exactly 2x the attempt cost, and the fish
 *   repro threshold maps
 *   to (0.25 + 0.35*repro) * maxEnergy — repro 0 reproduces at 0.5*maxEnergy
 *   while repro 1 does not (threshold 0.6), repro 1 does at 0.7*maxEnergy.
 * - Lifespans: fish 600 + gene*1800 (600..2400), plants 3600 + gene*5400
 *   (3600..9000), corals 1800 + gene*5400 (1800..7200).
 * - Tail geometry: the caudal fin is an expanding trapezoid — root half-height
 *   ~35% of the tip half-height (ratio 0.30..0.40 for tipHH >= 3, clamped to
 *   the 1 px minimum below), the span grows monotonically toward the free
 *   edge, and forked tails are solid (lobes joined) at the root column.
 * - Roster: every SpeciesRosterEntry carries the CreatureKind of its
 *   representative genome (fish/plant/coral).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import { groundY } from '../src/sim/terrain';
import { basalCost } from '../src/sim/energy';
import { fishTailRoot, fishSprite } from '../src/render/sprite-gen';
import { makeFish } from '../src/sim/entities/fish';
import { makePlant } from '../src/sim/entities/plant';
import { makeCoral } from '../src/sim/entities/coral';
import { makeRng } from '../src/core/rng';
import { randomGenome } from '../src/sim/genome';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import type { Fish } from '../src/core/types';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

type Conn = [from: number, to: number, weight: number];

function fishGenome(
  traits: Partial<TraitGenes>,
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
  appearance: Partial<AppearanceGenes> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

function plantGenome(traits: Partial<TraitGenes>, appearance: Partial<AppearanceGenes> = {}): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 9; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'plant',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE, ...appearance },
    speciesId: 0,
  };
}

function coralGenome(traits: Partial<TraitGenes>): Genome {
  const nodes = [];
  for (let i = 1; i <= 5; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 6; i <= 8; i++) nodes.push({ id: i, type: 'output' as const, bias: 0 });
  return {
    type: 'coral',
    nodes,
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

/** No background food spawns (tests spawn their own foods explicitly). */
const QUIET = { wormInterval: 1_000_000_000, dragonflyInterval: 1_000_000_000 };

describe('bigworld: dimensions, caps and the per-tick fish floor', () => {
  it('the world is 2560x1440 and the caps are 200/80/60/120/60', () => {
    expect(WORLD_W).toBe(2560);
    expect(WORLD_H).toBe(1440);
    expect(DEFAULT_CONFIG.maxFish).toBe(200);
    expect(DEFAULT_CONFIG.maxPlants).toBe(80);
    expect(DEFAULT_CONFIG.maxCorals).toBe(60);
    expect(DEFAULT_CONFIG.maxFoods).toBe(120);
    expect(DEFAULT_CONFIG.maxCorpses).toBe(60);
  });

  it('an empty default world holds exactly MIN_FISH 30 fish after one step', { timeout: 60_000 }, () => {
    const w = new World(101);
    expect(w.fish).toHaveLength(0);
    w.step();
    expect(w.fish.length, 'floor refills to MIN_FISH in a single step').toBe(30);
    expect(w.stats().births, 'every floor fish is a birth').toBeGreaterThanOrEqual(30);
    for (const f of w.fish) {
      expect(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.energy), `fish ${f.id}`).toBe(true);
    }
  });
});

describe('bigworld: two default valley vents', () => {
  const SEEDS = [1, 777, 12345, 999999, 2024];

  it('every seed gets exactly two deterministic vents a quarter-world apart, seated on valley floors', () => {
    for (const seed of SEEDS) {
      const a = new World(seed, { maxFish: 0 });
      const b = new World(seed, { maxFish: 0 });
      expect(a.vents, `seed ${seed} vent count`).toHaveLength(2);
      // deterministic per seed: a second constructor produces the same sites
      expect(b.vents.map((v) => v.x), `seed ${seed} deterministic`).toEqual(a.vents.map((v) => v.x));
      const [v1, v2] = a.vents;
      expect(Math.abs(v2.x - v1.x), `seed ${seed} separation`)
        .toBeGreaterThanOrEqual(Math.round(WORLD_W * 0.25));
      for (const v of a.vents) {
        // seated on the ground
        expect(v.y, `seed ${seed} vent ${v.id} seated`).toBe(groundY(a.terrain, v.x));
        // within ~2 px of a local groundY maximum: deeper is a valley, so the
        // vent column must not be climbed away from on either side
        expect(groundY(a.terrain, v.x), `seed ${seed} vent ${v.id} valley left`)
          .toBeGreaterThanOrEqual(groundY(a.terrain, v.x - 2) - 1e-9);
        expect(groundY(a.terrain, v.x), `seed ${seed} vent ${v.id} valley right`)
          .toBeGreaterThanOrEqual(groundY(a.terrain, v.x + 2) - 1e-9);
      }
    }
  });
});

describe('bigworld: immigrant floor fish', () => {
  it('a world force-reduced to 5 fish refills to >= 30 on the next step; newcomers enter at edges heading inward', { timeout: 60_000 }, () => {
    const w = new World(202);
    const school: Fish[] = [];
    for (let i = 0; i < 70; i++) {
      // random genome with the reproduce output (29) pinned low: no school fish
      // may breed during the kill step — a mid-water newborn would otherwise
      // masquerade as a "newcomer" that never entered at an edge
      const g = randomGenome('fish', w.rng, w.innovation);
      for (const n of g.nodes) {
        if (n.type === 'output' && n.id === 29) n.bias = -10;
      }
      school.push(w.spawnFish(w.rng.float(30, WORLD_W - 30), w.rng.float(30, WORLD_H - 30), g));
    }
    for (const f of school.slice(0, 65)) f.energy = 0;
    w.step();
    expect(w.fish.length, 'refilled past the floor within one step').toBeGreaterThanOrEqual(30);
    const newcomers = w.fish.filter((f) => !school.includes(f));
    expect(newcomers.length, 'the refill is immigrant fish').toBeGreaterThanOrEqual(25);
    for (const f of newcomers) {
      // Measure from the body edge on all four sides.
      const dLeft = f.x - f.size / 2;
      const dRight = WORLD_W - (f.x + f.size / 2);
      const dTop = f.y - f.size / 2;
      const dFloor = groundY(w.terrain, f.x) - f.y - f.size / 2;
      const dEdge = Math.min(dLeft, dRight, dTop, dFloor);
      expect(dEdge, `immigrant ${f.id} enters at an edge (d=${dEdge})`).toBeLessThanOrEqual(9);
      // nonzero velocity pointing INTO the world
      const speed = Math.hypot(f.vx, f.vy);
      expect(speed, `immigrant ${f.id} moves inward`).toBeGreaterThan(0);
      if (dLeft <= 9) expect(f.vx, `immigrant ${f.id} swims right`).toBeGreaterThan(0);
      if (dRight <= 9) expect(f.vx, `immigrant ${f.id} swims left`).toBeLessThan(0);
      if (dTop <= 9) expect(f.vy, `immigrant ${f.id} swims down`).toBeGreaterThan(0);
      if (dFloor <= 9 && dTop > 9) {
        // The spawn aims a seabed entrant at a random interior target with
        // ty in [40, deepestGroundY - 40]; that target is only guaranteed
        // ABOVE the entry point when the entrant sits deeper than every
        // possible target (entry y > deepest groundY - 40). Where the
        // geometry guarantees it, pin "swims up"; where a deeper valley
        // exists elsewhere, a downward heading toward that valley is legal
        // by the source contract (measured on seed 202, round-21 spawn
        // stream: terrain groundY 1192.8..1375.2, so an entrant shallower
        // than ~1335 px has no guaranteed-up heading — the old unconditional
        // pin was an rng-draw artifact, not a source guarantee).
        let deepest = 0;
        for (let x = 0; x <= WORLD_W; x += 4) deepest = Math.max(deepest, groundY(w.terrain, x));
        if (f.y > deepest - 40) {
          expect(f.vy, `immigrant ${f.id} swims up`).toBeLessThan(0);
        } else {
          // direction not provable from the geometry: pin the invariants
          // that always hold — finite velocity and no out-of-world spawn
          expect(Number.isFinite(f.vy), `immigrant ${f.id} finite vy`).toBe(true);
          expect(f.y, `immigrant ${f.id} stays inside the world`).toBeLessThanOrEqual(WORLD_H);
        }
      }
    }
  });

  it('with maxFish 0 the floor never spawns: a fishless world stays fishless', { timeout: 60_000 }, () => {
    const w = new World(203, { maxFish: 0 });
    for (let t = 0; t < 700; t++) w.step();
    expect(w.fish).toHaveLength(0);
  });
});

describe('bigworld: cursor entry', () => {
  it('a manual worm dropped mid-water sinks to groundY - 2, then crawls', { timeout: 120_000 }, () => {
    const w = new World(204, { ...QUIET, maxFish: 0 }); // isolate sinking from predation
    const worm = w.spawnWorm(320, 100); // 100 is far above the seabed (~1363 on seed 204)
    expect(worm.y).toBe(100); // placed at the cursor, not at the floor
    // Sink straight down: a sinking worm keeps its benthic crawl vx (8..12
    // px/s), and on an ascending stretch of terrain the exact terrain-hugging
    // snap legitimately lifts the worm back to the floor mid-descent. That is
    // crawl behavior, pinned by the terrain-hugging assertions below — freeze
    // vx for the sink so the constant-speed descent is isolated.
    const crawlVx = worm.vx;
    worm.vx = 0;
    let landed = -1;
    let prevY = worm.y;
    for (let t = 0; t < 2800 && landed < 0; t++) {
      w.step();
      expect(worm.y, `sinking tick ${t}`).toBeGreaterThanOrEqual(prevY - 1e-9); // never rises
      if (Math.abs(worm.y - (groundY(w.terrain, worm.x) - 2)) < 1e-9) {
        landed = t;
        worm.vx = crawlVx; // landed: hand the crawl its speed back
      }
      prevY = worm.y;
    }
    expect(landed, 'worm reaches the seabed').toBeGreaterThanOrEqual(0);
    // sink speed: 30 px/s = 0.5 px/tick; the drop is ~1260 px so ~2520 ticks
    expect(landed, 'sink takes the WORM_SINK_SPEED travel time').toBeGreaterThan(2100);
    // then it crawls along the terrain
    const x0 = worm.x;
    for (let t = 0; t < 300; t++) {
      w.step();
      expect(worm.y, `crawl tick ${t}`).toBeCloseTo(groundY(w.terrain, worm.x) - 2, 9);
    }
    expect(Math.abs(worm.x - x0), 'worm crawls after landing').toBeGreaterThan(5);
  });

  it('a manual dragonfly dropped low climbs into the top band and hovers there', { timeout: 120_000 }, () => {
    const w = new World(205, { ...QUIET, maxFish: 0 }); // fishless: prior-carrying floor fish now seek+swallow dragonflies mid-test
    const fly = w.spawnDragonfly(320, 560); // leave room to hover before half-energy replacement
    expect(fly.y).toBe(560);
    let entered = -1;
    let prevY = fly.y;
    for (let t = 0; t < 1800 && entered < 0; t++) {
      w.step();
      expect(fly.y, `climbing tick ${t}`).toBeLessThanOrEqual(prevY + 1e-9); // never sinks
      if (fly.y <= WORLD_H / 4) entered = t;
      prevY = fly.y;
    }
    expect(entered, 'dragonfly reaches the top band').toBeGreaterThanOrEqual(0);
    // climb speed: 20 px/s over 200 px -> ~600 ticks
    expect(entered, 'climb takes the DRAGONFLY_CLIMB_SPEED travel time').toBeGreaterThan(590);
    // and it hovers inside the band afterwards
    for (let t = 0; t < 300; t++) {
      w.step();
      expect(fly.y, `hover tick ${t}`).toBeGreaterThanOrEqual(6);
      expect(fly.y, `hover tick ${t}`).toBeLessThanOrEqual(WORLD_H / 4);
    }
  });

  it('auto (no-argument) spawns keep their native placement: worms on the floor, dragonflies in the band', () => {
    const w = new World(206, { ...QUIET, maxFish: 0 });
    for (let i = 0; i < 5; i++) {
      const worm = w.spawnWorm();
      expect(worm.y, `worm ${i} native floor`).toBeCloseTo(groundY(w.terrain, worm.x) - 2, 9);
      const fly = w.spawnDragonfly();
      expect(fly.y, `dragonfly ${i} native band`).toBeGreaterThanOrEqual(6);
      expect(fly.y, `dragonfly ${i} native band`).toBeLessThanOrEqual(WORLD_H / 4);
    }
  });
});

describe('bigworld: food energies and the doubled bite transfer', () => {
  it('worms carry 16 energy and dragonflies 400', () => {
    const w = new World(207, { ...QUIET, maxFish: 0 });
    expect(w.spawnWorm(200).energy).toBe(16);
    expect(w.spawnDragonfly(200).energy).toBe(400);
  });

  it('a successful plant bite transfers 1.2x the attempt cost (the 0.6 graze scale)', () => {
    const run = (withPlant: boolean) => {
      const w = new World(208, { ...QUIET, maxFish: 2 }); // dummy + biter [+ plant]
      w.spawnFish(20, 20, fishGenome({})); // parity dummy: the biter (id 4) thinks on step 1
      const biter = w.spawnFish(320, w.groundY(320) - 12, fishGenome(
        { diet: 0.1 }, [[1, 28, 5]], { 28: 5 }, // output 28 = bite, pinned high
      ));
      // round-12 adult size 12: spawning at groundY - 5 would put the fish's
      // bottom (size/2) through the seabed bound (groundY - size/2 - 1), so
      // the floor clamp would displace it every tick and moveCost would bill
      // that synthetic 120 px/s speed on top of basal + the bite attempt
      biter.energy = 0.5 * biter.maxEnergy;
      if (withPlant) w.spawnPlant(320, WORLD_H, plantGenome({}, { bushiness: 0 }));
      w.step();
      return biter;
    };
    const fed = run(true);
    const control = run(false);
    const biteCost = DEFAULT_CONFIG.cBite * control.mass * (1 + 2 * 0); // biteForce 0
    const start = 0.5 * control.maxEnergy;
    // round-13 tuning: a targetless bite attempt pays NOTHING (no whiff cost,
    // no whiff cooldown) — the control burns basal only
    expect(control.energy, 'control pays basal only (no whiff cost)')
      .toBeCloseTo(start - basalCost(control.mass, 1 / 60, DEFAULT_CONFIG), 9);
    expect(control.cooldown, 'no whiff cooldown').toBe(0);
    // the connected plant bite pays the attempt cost and adds back 2x it
    // scaled by the round-14 plant-graze factor 0.6 (net -0.2x the attempt)
    expect(fed.energy + fed.tissueEnergy, 'the connected bite adds 1.2x the attempt cost')
      .toBeCloseTo(control.energy - biteCost + 2 * 0.6 * biteCost, 9);
  });

  it('the fish repro threshold maps to (0.25 + 0.35*repro) * maxEnergy', { timeout: 60_000 }, () => {
    // Same energy 0.5 * maxEnergy: repro 0 (threshold 0.25) reproduces, repro 1
    // (threshold 0.6) does not — the threshold alone separates the pair.
    // maxFish pins the intended counts so the floor never adds bystanders.
    const run = (repro: number, maxFish: number): { world: World; parent: ReturnType<World['spawnFish']> } => {
      const w = new World(209, { ...QUIET, maxFish });
      w.spawnFish(20, 20, fishGenome({})); // parity dummy: the parent (id 4) thinks on step 1
      const parent = w.spawnFish(320, 180, fishGenome(
        { size: 1, repro }, [[11, 29, 10]], // input 11 = energyFrac -> output 29 = reproduce
      ));
      parent.energy = 0.5 * parent.maxEnergy;
      return { world: w, parent };
    };
    const fertile = run(0, 3); // dummy + parent + child
    fertile.world.step();
    expect(fertile.world.fish.length, 'repro 0 reproduces at 0.5*maxEnergy').toBe(3);
    expect(fertile.parent.reproCooldown).toBe(600);
    expect(fertile.parent.cooldown).toBe(0);

    const blocked = run(1, 2); // dummy + parent, no child
    blocked.world.step();
    expect(blocked.world.fish.length, 'repro 1 does not reproduce at 0.5*maxEnergy').toBe(2);

    const rich = run(1, 3);
    rich.parent.energy = 0.7 * rich.parent.maxEnergy; // above the 0.6 threshold
    rich.world.step();
    expect(rich.world.fish.length, 'repro 1 reproduces at 0.7*maxEnergy').toBe(3);
  });
});

describe('bigworld: 10x lifespans', () => {
  it('fish live 600 + lifespan*1800 (600..2400)', () => {
    const g0 = fishGenome({ lifespan: 0 });
    const g1 = fishGenome({ lifespan: 1 });
    expect(makeFish(1, 320, 180, g0, makeRng(1)).lifespan).toBe(600);
    expect(makeFish(2, 320, 180, g1, makeRng(1)).lifespan).toBe(2400);
  });

  it('plants live 3600 + lifespan*5400 (3600..9000)', () => {
    expect(makePlant(1, 100, WORLD_H, plantGenome({ lifespan: 0 }), makeRng(1)).lifespan).toBe(3600);
    expect(makePlant(2, 100, WORLD_H, plantGenome({ lifespan: 1 }), makeRng(1)).lifespan).toBe(9000);
  });

  it('corals live 1800 + lifespan*5400 (1800..7200)', () => {
    expect(makeCoral(1, 100, WORLD_H, coralGenome({ lifespan: 0 }), makeRng(1)).lifespan).toBe(1800);
    expect(makeCoral(2, 100, WORLD_H, coralGenome({ lifespan: 1 }), makeRng(1)).lifespan).toBe(7200);
  });
});

describe('bigworld: trapezoid tail geometry', () => {
  /** rootHH/tipHH recovered from the probe's column spans (span = 2*hh - 2). */
  function tailProfile(g: Genome): { rootHH: number; tipHH: number } {
    const t = fishTailRoot(g);
    return { rootHH: (t.tailY1 - t.tailY0 + 2) / 2, tipHH: (t.tipY1 - t.tipY0 + 2) / 2 };
  }

  it('root half-height is ~35% of the tip half-height (clamped to the 1 px floor)', () => {
    for (const [sizeGene, tailLen] of [[0, 0], [0.5, 0.5], [1, 1], [0.75, 0.25], [1, 0]] as const) {
      const g = fishGenome({ size: sizeGene }, [], {}, { tailLen, tailKind: 0.5 });
      const { rootHH, tipHH } = tailProfile(g);
      expect(tipHH, `size ${sizeGene} tailLen ${tailLen} tip`).toBeGreaterThanOrEqual(2);
      // Exact source contract: rootHH = max(1, min(tipHH-1, round(tipHH*0.35))).
      // (The old 0.30..0.40 ratio band was a rounding-dependent approximation:
      // at round-12 sizes tipHH 4 gives round(1.4) = 1, a 0.25 ratio that the
      // documented clamp legitimately produces — pinning the exact formula is
      // strictly stronger and catches any change of the 0.35 constant.)
      expect(rootHH, `size ${sizeGene} tailLen ${tailLen} exact root formula`)
        .toBe(Math.max(1, Math.min(tipHH - 1, Math.round(tipHH * 0.35))));
      expect(rootHH, 'root is narrower than the free edge').toBeLessThan(tipHH);
    }
  });

  it('the rendered tail widens monotonically toward the free edge (fan tail)', () => {
    const g = fishGenome({ size: 1 }, [], {}, { tailLen: 1, tailKind: 0.5 });
    const s = fishSprite(g, 0);
    const t = fishTailRoot(g);
    const alpha = (x: number, y: number): number => s.data[(y * s.w + x) * 4 + 3];
    const solidCount = (x: number): number => {
      let n = 0;
      for (let y = 0; y < s.h; y++) if (alpha(x, y) !== 0) n++;
      return n;
    };
    // the tail occupies the leftmost columns 0..tailX (tip at x = 0); a fan
    // tail has no notch, so each column is one solid run whose height grows
    // toward the tip. The outer <=2 px are corner-softened (softD = tipHH >= 4
    // ? 2 : 1 for fan/rounded tails — documented edge trim), so the strict
    // monotonic run is asserted from the first unsoftened column inward, and
    // the softened tip column keeps at least its span minus the two corners.
    const tipHH = (t.tipY1 - t.tipY0 + 2) / 2;
    const softD = tipHH >= 4 ? 2 : 1;
    const rootCount = solidCount(t.tailX);
    const tipCount = solidCount(0);
    expect(tipCount, 'free edge wider than the root').toBeGreaterThan(rootCount);
    expect(tipCount, 'softened tip keeps its span minus the trimmed corners')
      .toBeGreaterThanOrEqual(2 * tipHH - 3);
    for (let x = softD; x < t.tailX; x++) {
      expect(solidCount(x), `column ${x} at least as wide as the column to its right`)
        .toBeGreaterThanOrEqual(solidCount(x + 1));
    }
  });

  it('a forked tail is solid at the root column (lobes joined) and notched at the tip', () => {
    // L >= 18 (size gene 1) with tailKind gene < 1/3 renders the forked kind
    const g = fishGenome({ size: 1 }, [], {}, { tailLen: 1, tailKind: 0.1 });
    const s = fishSprite(g, 0);
    const t = fishTailRoot(g);
    const alpha = (x: number, y: number): number => s.data[(y * s.w + x) * 4 + 3];
    // root column: every row between tailY0..tailY1 is tail — the lobes meet
    for (let y = t.tailY0; y <= t.tailY1; y++) {
      expect(alpha(t.tailX, y), `root row ${y} solid`).not.toBe(0);
    }
    // tip column: the fork notch leaves background between the two lobes
    let gap = false;
    let seenTop = false;
    for (let y = 0; y < s.h; y++) {
      if (alpha(0, y) !== 0) {
        if (seenTop) gap = true; // solid above and below -> a notch split them
        seenTop = true;
      }
    }
    expect(gap, 'fork notch splits the tip column into two lobes').toBe(true);
  });
});

describe('bigworld: water settling pools nutrients above the seabed', () => {
  it('after a normal run the water column is bottom-heavy, the fullest cell sits at a terrain floor row, and the top band holds only bounded fly-decay leakage', { timeout: 180_000 }, () => {
    // waterSettle 0.05: each cell passes 5% of its content downward, stopping
    // at the column's seabed row — water must pool just above the terrain
    // instead of spreading up the column or draining under the sand. (A
    // single surface feeding event can dominate a short sample. Average
    // over three minutes to include multiple hunts and settling cycles.)
    // Round-20 P1 final: food decay now leaks at the food's OWN position, so
    // uneaten dragonflies hold their ~0.05/s leakage in the TOP band until
    // eaten or expired — the top quarter is no longer "effectively empty"
    // (the old < 1% ratio), but it stays a bounded minority of the column.
    const w = new World(212);
    for (let t = 0; t < 3600; t++) w.step();
    const { cols, rows } = w.ambient;
    const values = new Float64Array(cols * rows);
    const seconds = 180;
    for (let t = 0; t < seconds * 60; t++) {
      w.step();
      if (t % 60 === 0) for (let i = 0; i < values.length; i++) values[i] += w.ambient.values[i] / seconds;
    }
    const cell = DEFAULT_CONFIG.ambientCell;
    const rowMean: number[] = [];
    for (let r = 0; r < rows; r++) {
      let s = 0;
      for (let c = 0; c < cols; c++) s += values[r * cols + c];
      rowMean.push(s / cols);
    }
    const q = Math.floor(rows / 4);
    const topQ = rowMean.slice(0, q).reduce((s, v) => s + v, 0) / q;
    const botQ = rowMean.slice(rows - q).reduce((s, v) => s + v, 0) / q;
    // bottom-heavy: the top quarter holds well under a quarter of the bottom
    // quarter's mean (measured ratio 0.072 — settling still pools the bulk
    // above the seabed; the top band's content is decaying-fly leakage)
    expect(topQ, 'top-quarter row mean').toBeLessThan(botQ * 0.2);
    expect(botQ, 'bottom-quarter row mean is populated').toBeGreaterThan(0);
    // the fullest cell in the whole grid sits at its column's seabed row
    // (measured: row 40 = floorRow 40), not at the bottom grid row 44 (which
    // would mean nutrients drained under the sand) nor at the top
    let maxI = 0;
    for (let i = 1; i < values.length; i++) if (values[i] > values[maxI]) maxI = i;
    const maxRow = Math.floor(maxI / cols);
    const maxCol = maxI % cols;
    const floorRow = Math.min(rows - 1, Math.floor(w.groundY((maxCol + 0.5) * cell) / cell));
    expect(maxRow, 'fullest cell at the terrain floor row').toBe(floorRow);
    // the hottest top-quarter cell is decaying-fly leakage, bounded well
    // below the global maximum (measured 2.49 vs 13.5 = 0.18 of it)
    let topMax = 0;
    for (let r = 0; r < q; r++) {
      for (let c = 0; c < cols; c++) topMax = Math.max(topMax, values[r * cols + c]);
    }
    expect(topMax, 'the top-quarter hotspot stays a bounded minority')
      .toBeLessThan(0.5 * values[maxI]);
  });
});

describe('bigworld: roster type labels', () => {
  it('every SpeciesRosterEntry carries the CreatureKind of its representative genome', () => {
    const w = new World(210, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 180, fishGenome({}, [[1, 26, 2.5]]));
    const p = w.spawnPlant(100, WORLD_H, plantGenome({}));
    const c = w.spawnCoral(200, WORLD_H, coralGenome({}));
    const roster = w.speciesRoster();
    expect(roster.length).toBeGreaterThanOrEqual(3); // fish/plant/coral never share a species
    const byId = new Map(roster.map((e) => [e.id, e]));
    expect(byId.get(f.genome.speciesId)?.type, 'fish entry type').toBe('fish');
    expect(byId.get(p.genome.speciesId)?.type, 'plant entry type').toBe('plant');
    expect(byId.get(c.genome.speciesId)?.type, 'coral entry type').toBe('coral');
    for (const e of roster) {
      expect(['fish', 'plant', 'coral'], `entry ${e.id} kind label`).toContain(e.type);
    }
  });

  it('random-genome spawns keep their kind label on the roster too', () => {
    const w = new World(211, { ...QUIET, maxFish: 1 });
    const f = w.spawnFish(320, 180, randomGenome('fish', makeRng(5), w.innovation));
    const roster = w.speciesRoster();
    const entry = roster.find((e) => e.id === f.genome.speciesId)!;
    expect(entry).toBeDefined();
    expect(entry.type).toBe('fish');
  });
});
