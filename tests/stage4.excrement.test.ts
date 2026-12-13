/**
 * Stage 4 excretion (round 3): there is no feces food entity any more. Each
 * fish tick accumulates excretionFrac (round-20 P1: 0.35) * basalCost into
 * Fish.excreta; once
 * the accumulated energy reaches excretaPerMass (0.15) * mass it dissolves
 * directly into the GROUND grid at the fish's x and the accumulator resets.
 * No food entity is created and the fish gains nothing from its excrement.
 */
import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_W } from '../src/core/config';
import { World } from '../src/sim/world';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import { ambientAt, basalCost, groundAdd, groundAt } from '../src/sim/energy';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

type Conn = [from: number, to: number, weight: number];

/** Fish genome: inputs 1..25, outputs 26..30 (thrust, turn, bite, reproduce, seekHide). */
function fishGenome(
  traits: Partial<TraitGenes>,
  conns: Conn[] = [],
  outputBias: Record<number, number> = {},
): Genome {
  const nodes = [];
  for (let i = 1; i <= 25; i++) nodes.push({ id: i, type: 'input' as const, bias: 0 });
  for (let i = 26; i <= 30; i++) nodes.push({ id: i, type: 'output' as const, bias: outputBias[i] ?? 0 });
  return {
    type: 'fish',
    nodes,
    connections: conns.map(([from, to, weight], i) => ({ innovation: i, from, to, weight, enabled: true })),
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

/** No background food spawns: their decay would pollute the grids. */
const QUIET_CONFIG = {
  wormInterval: 1_000_000_000,
  dragonflyInterval: 1_000_000_000,
  // maxFish 1 keeps exactly the test fish: with maxFish 0 enforceCap would
  // remove the fish itself (and the floor must not add maintenance fish)
  maxFish: 1,
};

/** Both default valley vents out: the ground grid stays untouched by pumps. */
function removeAllVents(w: World): void {
  for (const v of [...w.vents]) w.removeVent(v.id);
}

/**
 * Exact float32 result of one ground pass for an interior column with zero
 * neighbors: deposit d -> diffusion (v + diff*(left + right - 2v), replicated
 * literally) -> x groundDecay (0.9998, same convention as ambientDecay) store.
 */
function groundOnePassInterior(d: number): number {
  const v0 = Math.fround(d);
  const s = Math.fround(v0 + DEFAULT_CONFIG.groundDiffuse * (0 - 2 * v0));
  return Math.fround(s * DEFAULT_CONFIG.groundDecay);
}

describe('stage4 excrement: excreta accumulation', () => {
  it('a static fish accumulates excreta at excretionFrac * basalCost per tick, never negative', () => {
    const w = new World(23, QUIET_CONFIG);
    const f = w.spawnFish(320, 180, fishGenome({ size: 0.5 })); // no connections -> static
    f.energy = f.maxEnergy;
    const perTick = DEFAULT_CONFIG.excretionFrac * basalCost(f.mass, DT, DEFAULT_CONFIG);
    const N = 200;
    // sanity: N ticks of accumulation must stay below the evacuation threshold
    expect(N * perTick).toBeLessThan(DEFAULT_CONFIG.excretaPerMass * f.mass);
    for (let t = 0; t < N; t++) {
      w.step();
      expect(f.excreta, `tick ${t}`).toBeGreaterThanOrEqual(0);
    }
    expect(f.excreta).toBeCloseTo(N * perTick, 6);
  });
});

describe('stage4 excrement: evacuation into the ground grid', () => {
  it('excreta at excretaPerMass * mass dissolves into the GROUND grid at the fish x and resets', () => {
    const w = new World(29, QUIET_CONFIG);
    removeAllVents(w); // isolate the ground grid from both vent pumps
    const f = w.spawnFish(320, 180, fishGenome({ size: 0.5 }));
    f.energy = f.maxEnergy;
    f.excreta = DEFAULT_CONFIG.excretaPerMass * f.mass; // exactly at the threshold
    const groundSumBefore = w.ground.values.reduce((s, v) => s + v, 0);
    const perTick = DEFAULT_CONFIG.excretionFrac * basalCost(f.mass, DT, DEFAULT_CONFIG);
    w.step();
    // no food entity is created (there are no feces any more)
    expect(w.foods).toHaveLength(0);
    // the accumulated energy (threshold + this tick's accumulation) went to the
    // ground column at the fish's x, diffused/decayed exactly once (the grid
    // cells are float32: the exact rounding chain is pinned)
    const amount = DEFAULT_CONFIG.excretaPerMass * f.mass + perTick;
    expect(groundAt(w.ground, f.x)).toBe(groundOnePassInterior(amount));
    // diffusion conserves the grid sum, so the whole-grid delta carries only
    // the retention multiplier, not the single-column diffusion factor
    // (sum of ~3 float32 columns: precision 6 absorbs the f32 summation noise)
    expect(w.ground.values.reduce((s, v) => s + v, 0) - groundSumBefore)
      .toBeCloseTo(amount * DEFAULT_CONFIG.groundDecay, 6);
    // reset below the threshold (the sim zeroes it after evacuation)
    expect(f.excreta).toBe(0);
    expect(f.excreta).toBeLessThan(DEFAULT_CONFIG.excretaPerMass * f.mass);
  });

  it('the fish gains nothing from its own excrement (only basal was paid)', () => {
    const w = new World(31, QUIET_CONFIG);
    removeAllVents(w);
    const f = w.spawnFish(320, 180, fishGenome({ size: 0.5 }));
    const start = f.maxEnergy;
    f.energy = start;
    f.excreta = DEFAULT_CONFIG.excretaPerMass * f.mass;
    w.step();
    // static fish: the only energy change is its own basal metabolism
    expect(f.energy).toBeCloseTo(start - basalCost(f.mass, DT, DEFAULT_CONFIG), 9);
  });
});

describe('stage4 excrement: ground grid plumbing', () => {
  it('the ground grid covers the world width in 8 px columns', () => {
    const w = new World(37, QUIET_CONFIG);
    expect(w.ground.cell).toBe(DEFAULT_CONFIG.groundCell);
    expect(w.ground.cols).toBe(Math.ceil(WORLD_W / DEFAULT_CONFIG.groundCell));
    expect(w.ground.values.length).toBe(w.ground.cols);
  });

  it('groundAdd deposits into exactly the column containing x and groundAt reads it back', () => {
    const w = new World(37, QUIET_CONFIG);
    groundAdd(w.ground, 100, 4);
    expect(groundAt(w.ground, 100)).toBeCloseTo(4, 12);
    expect(groundAt(w.ground, 103.9)).toBeCloseTo(4, 12); // same 16 px column (96..112)
    expect(groundAt(w.ground, 112)).toBe(0);              // next column untouched
    expect(groundAt(w.ground, 88)).toBe(0);               // previous column untouched
  });

  it('ambient (water) energy is a separate grid from ground energy', () => {
    const w = new World(37, QUIET_CONFIG);
    groundAdd(w.ground, 320, 4);
    expect(ambientAt(w.ambient, 320, 180)).toBe(0);
    removeAllVents(w);
    w.step();
    // ground energy does not leak into the water grid and vice versa
    expect(ambientAt(w.ambient, 320, 180)).toBe(0);
    expect(groundAt(w.ground, 320)).toBeGreaterThan(0);
  });
});
