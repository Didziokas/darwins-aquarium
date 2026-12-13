import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, DT, WORLD_H } from '../src/core/config';
import type { WorldConfig } from '../src/core/config';
import { basalCost, basalMultiplier, lightAt, moveCost, ventTrickle } from '../src/sim/energy';
import { makeFish } from '../src/sim/entities/fish';
import type { Fish, Vent } from '../src/core/types';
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

function fishWith(traits: Partial<TraitGenes>, vx = 0, vy = 0): Fish {
  const f = makeFish(1, 320, 180, genomeWith(traits), makeRng(1));
  f.vx = vx;
  // moveCost bills the ACTUAL last-tick displacement speed (f.lastSpeed),
  // not the velocity components: the (vx, vy) arguments set that speed
  f.lastSpeed = Math.sqrt(vx * vx + vy * vy);
  f.vy = vy;
  return f;
}

function ventAt(x: number, y: number, strength: number, radius: number): Vent {
  return { id: 1, kind: 'vent', x, y, strength, radius };
}

describe('stage1 energy: lightAt', () => {
  it('is strictly decreasing with depth', () => {
    let prev = Infinity;
    for (let y = 0; y <= WORLD_H; y += 20) {
      const v = lightAt(y, DEFAULT_CONFIG);
      expect(v).toBeLessThan(prev);
      prev = v;
    }
  });

  it('equals config.light at the surface and attenuates with kLight=2.2', () => {
    expect(lightAt(0, DEFAULT_CONFIG)).toBeCloseTo(DEFAULT_CONFIG.light, 12);
    // exp(-2.2 * 180 / 360) = exp(-1.1)
    expect(lightAt(WORLD_H / 2, DEFAULT_CONFIG)).toBeCloseTo(Math.exp(-1.1), 12);
    expect(lightAt(WORLD_H, DEFAULT_CONFIG)).toBeCloseTo(Math.exp(-2.2), 12);
  });

  it('scales linearly with config.light', () => {
    const half: WorldConfig = { ...DEFAULT_CONFIG, light: 0.5 };
    const quarter: WorldConfig = { ...DEFAULT_CONFIG, light: 0.25 };
    for (const y of [0, 47, 180, 300, 359]) {
      expect(lightAt(y, half)).toBe(0.5 * lightAt(y, DEFAULT_CONFIG));
      expect(lightAt(y, quarter)).toBe(0.25 * lightAt(y, DEFAULT_CONFIG));
    }
  });

  it('stays in (0, 1] (exactly 1 only at the surface) for light=1', () => {
    for (let y = 0; y < WORLD_H; y += 7) {
      const v = lightAt(y, DEFAULT_CONFIG);
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThanOrEqual(1);
      if (y > 0) expect(v).toBeLessThan(1);
    }
  });
});

describe('stage1 energy: moveCost', () => {
  it('matches k*(1/eta)*0.5*m*v^2*dt for hand-computed values', () => {
    // size gene 0.25 -> adult size 12 + 0.25*28 = 19, mass = 19^2 * 0.01 = 3.61 (scale-match tuning);
    // eta now comes from the compiled brain (brain.efficiency), not the
    // legacy efficiency trait
    const f = fishWith({ size: 0.25, efficiency: 0.5 }, 3, 4); // v^2 = 25
    const expected = DEFAULT_CONFIG.moveCostK * (1 / f.brain.efficiency) * 0.5 * 3.61 * 25 * DT;
    expect(moveCost(f, DT, DEFAULT_CONFIG)).toBeCloseTo(expected, 15);
  });

  it('scales by 1/eta with eta = brain.efficiency', () => {
    const low = fishWith({ size: 0.25, efficiency: 0.5 }, 3, 4);
    const high = fishWith({ size: 0.25, efficiency: 1 }, 3, 4); // legacy trait is inert
    const cLow = moveCost(low, DT, DEFAULT_CONFIG);
    const cHigh = moveCost(high, DT, DEFAULT_CONFIG);
    // both genomes compile to the same net here, so eta is shared
    expect(cHigh / cLow).toBeCloseTo(low.brain.efficiency / high.brain.efficiency, 12);
    expect(cLow).toBeGreaterThan(0);
  });

  it('is zero for a stationary fish', () => {
    const f = fishWith({ size: 0.25, efficiency: 0.5 });
    expect(moveCost(f, DT, DEFAULT_CONFIG)).toBe(0);
  });
});

describe('stage1 energy: basalCost', () => {
  it('matches b*m^0.75*dt for hand-computed values', () => {
    // 0.05 * 2^0.75 / 60 with b = 0.05, m = 2
    const expected = 0.001401494025422858; // 0.05 * 1.6817928305074298 / 60
    expect(basalCost(2, DT, DEFAULT_CONFIG)).toBeCloseTo(expected, 12);
  });

  it('grows sublinearly with mass (m^0.75)', () => {
    const c2 = basalCost(2, DT, DEFAULT_CONFIG);
    const c4 = basalCost(4, DT, DEFAULT_CONFIG);
    expect(c4 / c2).toBeCloseTo(Math.pow(2, 0.75), 12);
    expect(c4 / c2).toBeLessThan(2);
  });

  it('scales linearly with dt', () => {
    expect(basalCost(2, DT * 4, DEFAULT_CONFIG)).toBeCloseTo(4 * basalCost(2, DT, DEFAULT_CONFIG), 12);
  });
});

describe('stage1 energy: ventTrickle', () => {
  it('is zero with no vents and zero outside the radius (boundary inclusive)', () => {
    expect(ventTrickle([], 100, 300)).toBe(0);
    const v = [ventAt(100, 360, 0.4, 60)];
    expect(ventTrickle(v, 100, 300)).toBe(0); // d = radius
    expect(ventTrickle(v, 160, 360)).toBe(0); // d = radius
    expect(ventTrickle(v, 300, 100)).toBe(0); // far away
  });

  it('is full strength at the vent and decreases linearly with distance', () => {
    const v = [ventAt(100, 360, 0.4, 60)];
    expect(ventTrickle(v, 100, 360)).toBeCloseTo(0.4, 12);
    expect(ventTrickle(v, 100, 330)).toBeCloseTo(0.2, 12); // d = 30, half radius
    let prev = Infinity;
    for (let d = 0; d < 60; d += 10) {
      const val = ventTrickle(v, 100, 360 - d);
      expect(val).toBeLessThan(prev);
      prev = val;
    }
  });

  it('sums overlapping vents', () => {
    const vents = [ventAt(100, 360, 0.4, 60), ventAt(100, 300, 1, 60)];
    // point (100, 330): d=30 from both -> 0.4*0.5 + 1*0.5 = 0.7
    expect(ventTrickle(vents, 100, 330)).toBeCloseTo(0.7, 12);
  });
});

describe('stage1 energy: exponential basalMultiplier', () => {
  it('is exactly 1 at toxicity = resistance = 0', () => {
    expect(basalMultiplier(0, 0, DEFAULT_CONFIG)).toBe(1);
  });

  it('matches the exponential contract for hand-computed gene values', () => {
    // 1 + toxBasalScale*(exp(toxBasalK*tox) - 1) + resBasalScale*(exp(resBasalK*res) - 1)
    // DEFAULT: toxBasalK 3.0, toxBasalScale 1.0, resBasalK 2.5, resBasalScale 0.25
    expect(basalMultiplier(1, 0, DEFAULT_CONFIG))
      .toBeCloseTo(1 + 1.0 * (Math.exp(3.0) - 1), 13);
    expect(basalMultiplier(0, 1, DEFAULT_CONFIG))
      .toBeCloseTo(1 + 0.25 * (Math.exp(2.5) - 1), 13);
    expect(basalMultiplier(0.5, 0.5, DEFAULT_CONFIG))
      .toBeCloseTo(1 + 1.0 * (Math.exp(1.5) - 1) + 0.25 * (Math.exp(1.25) - 1), 13);
    // a custom config exercises the scales (and the separate exponents) independently
    const cfg: WorldConfig = {
      ...DEFAULT_CONFIG, toxBasalK: 1, toxBasalScale: 2, resBasalK: 0.5, resBasalScale: 0.5,
    };
    expect(basalMultiplier(1, 0, cfg)).toBeCloseTo(1 + 2 * (Math.E - 1), 13);
    expect(basalMultiplier(0, 1, cfg)).toBeCloseTo(1 + 0.5 * (Math.exp(0.5) - 1), 13);
    expect(basalMultiplier(0.25, 0.75, cfg))
      .toBeCloseTo(1 + 2 * (Math.exp(0.25) - 1) + 0.5 * (Math.exp(0.375) - 1), 13);
  });

  it('is strictly increasing (convex) in toxicity and in resistance', () => {
    for (const cfg of [DEFAULT_CONFIG, { ...DEFAULT_CONFIG, toxBasalK: 4 }] as WorldConfig[]) {
      let prevTox = basalMultiplier(0, 0, cfg);
      let prevRes = prevTox;
      for (let i = 1; i <= 10; i++) {
        const g = i / 10;
        const mTox = basalMultiplier(g, 0, cfg);
        const mRes = basalMultiplier(0, g, cfg);
        expect(mTox, `toxicity ${g}`).toBeGreaterThan(prevTox);
        expect(mRes, `resistance ${g}`).toBeGreaterThan(prevRes);
        prevTox = mTox;
        prevRes = mRes;
      }
    }
  });

  it('never drops below 1 and grows without bound beyond gene range inputs', () => {
    for (let g = 0; g <= 1; g += 0.05) {
      expect(basalMultiplier(g, g, DEFAULT_CONFIG)).toBeGreaterThanOrEqual(1);
    }
    // the curve is defined past the gene clamp (validation clamps saves, but
    // the multiplier itself is monotone for any non-negative input)
    expect(basalMultiplier(2, 2, DEFAULT_CONFIG))
      .toBeGreaterThan(basalMultiplier(1, 1, DEFAULT_CONFIG));
  });
});
