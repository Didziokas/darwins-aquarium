import { describe, expect, it } from 'vitest';
import { DT, DEFAULT_CONFIG, WORLD_H, WORLD_W } from '../src/core/config';
import { integrateFish, SpatialHash } from '../src/sim/physics';
import { makeFish } from '../src/sim/entities/fish';
import type { Fish } from '../src/core/types';
import type { AppearanceGenes, Genome, TraitGenes } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';

const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5,
};
const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
};

function genomeWith(traits: Partial<TraitGenes>): Genome {
  return {
    type: 'fish',
    nodes: [],
    connections: [],
    traits: { ...ZERO_TRAITS, ...traits },
    appearance: { ...ZERO_APPEARANCE },
    speciesId: 0,
  };
}

function fishAt(x: number, y: number, sizeGene: number, heading = 0): Fish {
  const f = makeFish(1, x, y, genomeWith({ size: sizeGene }), makeRng(1));
  f.heading = heading;
  f.out = new Float32Array(5);
  return f;
}

describe('stage1 physics: SpatialHash', () => {
  it('returns ids in nearby cells, excludes far ones, and resets the out buffer', () => {
    const h = new SpatialHash(10);
    h.insert(1, 5, 5); // cell (0,0)
    h.insert(2, 15, 5); // cell (1,0)
    h.insert(3, 105, 105); // cell (10,10)
    const out: number[] = [];
    h.query(5, 5, 20, out);
    expect(out).toContain(1);
    expect(out).toContain(2);
    expect(out).not.toContain(3);
    h.query(105, 105, 5, out);
    expect(out).toEqual([3]); // also proves the buffer was reset, not appended to
    h.query(300, 300, 5, out);
    expect(out).toEqual([]);
  });

  it('returns each id exactly once when many ids share one cell', () => {
    const h = new SpatialHash(10);
    for (let i = 0; i < 5; i++) h.insert(i, 5, 5);
    const out: number[] = [];
    h.query(5, 5, 25, out);
    expect(out.length).toBe(5);
    expect(new Set(out).size).toBe(5);
  });

  it('clear() drops previously inserted ids', () => {
    const h = new SpatialHash(10);
    h.insert(9, 5, 5);
    const out: number[] = [];
    h.query(5, 5, 5, out);
    expect(out).toEqual([9]);
    h.clear();
    h.query(5, 5, 5, out);
    expect(out).toEqual([]);
  });
});

describe('stage1 physics: integrateFish', () => {
  it('accelerates along the heading under thrust (out[0]=1)', () => {
    for (const heading of [0, Math.PI / 2, Math.PI]) {
      const f = fishAt(320, 180, 0.25, heading);
      f.out[0] = 1;
      integrateFish(f, DT, DEFAULT_CONFIG);
      const dirX = Math.cos(heading);
      const dirY = Math.sin(heading);
      const speed = Math.hypot(f.vx, f.vy);
      expect(speed).toBeGreaterThan(0);
      // velocity is parallel to the heading direction
      expect(f.vx / speed).toBeCloseTo(dirX, 6);
      expect(f.vy / speed).toBeCloseTo(dirY, 6);
    }
  });

  it('thrust magnitude matches the contract formula for a hand-computed fish', () => {
    // size gene 0.25 -> adult size 12 + 0.25*28 = 19, mass = 19^2 * 0.01 = 3.61 (scale-match tuning)
    const f = fishAt(320, 180, 0.25, 0);
    f.out[0] = 1;
    integrateFish(f, DT, DEFAULT_CONFIG);
    // Contract: a = 120 * thrust * (10 / (4 + size)); one tick of thrust, then
    // quadratic drag a -= drag * v * |v| / mass applied within the same tick.
    const size = 19;
    const mass = size * size * 0.01;
    const v1 = 120 * (10 / (4 + size)) * DT;
    const v2 = v1 * (1 - (DEFAULT_CONFIG.drag * v1 * DT) / mass);
    expect(f.vx).toBeCloseTo(v2, 9);
    expect(f.vy).toBe(0);
    expect(f.x).toBeCloseTo(320 + v2 * DT, 9);
  });

  it('drag slows a coasting fish without reversing it', () => {
    const f = fishAt(320, 180, 0.25, 0);
    f.vx = 2;
    integrateFish(f, DT, DEFAULT_CONFIG);
    expect(f.vx).toBeGreaterThan(0); // still moving forward
    expect(f.vx).toBeLessThan(2); // but slower
    expect(f.vy).toBe(0);
    expect(f.x).toBeGreaterThan(320);
  });

  it('a coasting fish with zero velocity stays put', () => {
    const f = fishAt(320, 180, 0.25, 0);
    integrateFish(f, DT, DEFAULT_CONFIG);
    expect(f.x).toBe(320);
    expect(f.y).toBe(180);
    expect(f.vx).toBe(0);
    expect(f.vy).toBe(0);
  });

  it('clamps position to [size/2, W-size/2] x [size/2, H-size/2]', () => {
    const left = fishAt(3, 360, 0.25, 0); // size 19 -> half 9.5
    left.vx = -5;
    integrateFish(left, DT, DEFAULT_CONFIG);
    expect(left.x).toBe(9.5);
    const top = fishAt(640, 3, 0.25, 0);
    top.vy = -5;
    integrateFish(top, DT, DEFAULT_CONFIG);
    expect(top.y).toBe(9.5);
    const right = fishAt(WORLD_W - 2, 360, 0.25, 0);
    right.vx = 5;
    integrateFish(right, DT, DEFAULT_CONFIG);
    expect(right.x).toBe(WORLD_W - 9.5);
    const bottom = fishAt(640, WORLD_H - 2, 0.25, 0);
    bottom.vy = 5;
    integrateFish(bottom, DT, DEFAULT_CONFIG);
    expect(bottom.y).toBe(WORLD_H - 9.5);
  });

  it('wraps heading into [-pi, pi] (hand-computed)', () => {
    // size 12 -> turn rate = 1.0 * (12 / 18) = 2/3 rad/s; dt = 1/60
    const f = fishAt(320, 180, 0, 3.14);
    f.out[1] = 1;
    integrateFish(f, DT, DEFAULT_CONFIG);
    const expected = 3.14 + (2 / 3) * DT - 2 * Math.PI; // 3.15111... wraps past pi
    expect(f.heading).toBeCloseTo(expected, 9);
    expect(f.heading).toBeGreaterThanOrEqual(-Math.PI);
    expect(f.heading).toBeLessThanOrEqual(Math.PI);
  });

  it('a larger fish turns slower than a smaller one for equal out[1]', () => {
    const small = fishAt(320, 180, 0, 0); // size 12
    const large = fishAt(320, 180, 1, 0); // size 40 (12 + 28)
    small.out[1] = 1;
    large.out[1] = 1;
    integrateFish(small, DT, DEFAULT_CONFIG);
    integrateFish(large, DT, DEFAULT_CONFIG);
    expect(small.heading).toBeGreaterThan(large.heading);
    // contract: rate = 1.0 * (12 / (6 + size)) * dt
    expect(small.heading / large.heading).toBeCloseTo((6 + 40) / (6 + 12), 6);
  });

  it('a larger fish gains less speed from the same thrust', () => {
    const small = fishAt(320, 180, 0, 0); // size 12, mass 2.88
    const large = fishAt(320, 180, 1, 0); // size 40, mass 32
    small.out[0] = 1;
    large.out[0] = 1;
    integrateFish(small, DT, DEFAULT_CONFIG);
    integrateFish(large, DT, DEFAULT_CONFIG);
    expect(Math.hypot(small.vx, small.vy)).toBeGreaterThan(Math.hypot(large.vx, large.vy));
  });
});
