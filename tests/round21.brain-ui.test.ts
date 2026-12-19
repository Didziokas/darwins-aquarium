/**
 * Round-21 brain-UI helper pins: the pure inspector exports that draw the
 * brain graph and its labels — link/activation coloring (sign + alpha ramp),
 * input/output label resolution through the IO tables (never a parallel
 * hardcoded list), the flora think-schedule reconstruction, and the seek
 * override detector. All are pure functions: no DOM, no canvas — the fish
 * stubs are minimal casts exercising exactly the fields the helpers read.
 */
import { describe, expect, it } from 'vitest';
import {
  brainActivationColor, brainActivationTick, brainInputLabel, brainLinkColor,
  brainOutputLabel, effectiveFishOutput,
} from '../src/ui/inspector';
import type { Creature } from '../src/ui/inspector';
import type { Fish } from '../src/core/types';

const POS = '44,232,245'; // cyan (positive weights / activations)
const NEG = '228,59,68';  // red (negative)
const OFF = '90,105,136'; // faint gray (disabled)

describe('round21 brainLinkColor', () => {
  it('disabled edges render as faint gray at the off alpha, regardless of weight', () => {
    expect(brainLinkColor(false, 0)).toBe(`rgba(${OFF},0.180)`);
    expect(brainLinkColor(false, 100)).toBe(`rgba(${OFF},0.180)`);
    expect(brainLinkColor(false, -3)).toBe(`rgba(${OFF},0.180)`);
    // the default off alpha is 0.18; the modal graph uses 0.15
    expect(brainLinkColor(false, 0, 0.22, 0.7, 0.15)).toBe(`rgba(${OFF},0.150)`);
  });

  it('positive weights are cyan, negative weights are red, with the alpha ramp |w|/4', () => {
    // alpha = base + min(span, |w|/4) = 0.25 + |w|/4 for |w| <= 3
    expect(brainLinkColor(true, 1)).toBe(`rgba(${POS},0.500)`);
    expect(brainLinkColor(true, -1)).toBe(`rgba(${NEG},0.500)`);
    expect(brainLinkColor(true, 0.5)).toBe(`rgba(${POS},0.375)`);
    expect(brainLinkColor(true, 2)).toBe(`rgba(${POS},0.750)`);
  });

  it('the alpha is monotone in |weight| and clamps at 1', () => {
    const alpha = (w: number): number => Number(brainLinkColor(true, w).split(',')[3].slice(0, -1));
    const prev = 0;
    for (const w of [0.25, 0.5, 1, 2, 3, 4, 8, 100]) {
      const a = alpha(w);
      expect(a, `weight ${w}`).toBeGreaterThanOrEqual(prev);
      expect(a, `weight ${w} clamped`).toBeLessThanOrEqual(1);
    }
    // at |w| = 4 the ramp saturates (base 0.25 + span 0.75) and stays there
    expect(brainLinkColor(true, 4)).toBe(`rgba(${POS},1.000)`);
    expect(brainLinkColor(true, 100)).toBe(`rgba(${POS},1.000)`);
    expect(brainLinkColor(true, -100)).toBe(`rgba(${NEG},1.000)`);
  });
});

describe('round21 brainActivationColor', () => {
  it('positive activations are cyan, negative red, at alpha |activation|', () => {
    expect(brainActivationColor(0.5)).toBe(`rgba(${POS},0.500)`);
    expect(brainActivationColor(-0.5)).toBe(`rgba(${NEG},0.500)`);
    expect(brainActivationColor(0.25)).toBe(`rgba(${POS},0.250)`);
  });

  it('returns null at or below the 0.02 visibility floor', () => {
    expect(brainActivationColor(0)).toBeNull();
    expect(brainActivationColor(0.02)).toBeNull();
    expect(brainActivationColor(-0.02)).toBeNull();
    expect(brainActivationColor(0.021)).toBe(`rgba(${POS},0.021)`);
    expect(brainActivationColor(-0.021)).toBe(`rgba(${NEG},0.021)`);
  });

  it('clamps the intensity at |activation| >= 1', () => {
    expect(brainActivationColor(1)).toBe(`rgba(${POS},1.000)`);
    expect(brainActivationColor(12)).toBe(`rgba(${POS},1.000)`);
    expect(brainActivationColor(-12)).toBe(`rgba(${NEG},1.000)`);
  });
});

describe('round21 brain labels resolve through the IO tables', () => {
  it('plant faunal sensors: nodes 6/7/8 are fishProximity / fishDensity / coralProximity', () => {
    expect(brainInputLabel('plant', 6)).toBe('fishProximity');
    expect(brainInputLabel('plant', 7)).toBe('fishDensity');
    expect(brainInputLabel('plant', 8)).toBe('coralProximity');
  });

  it('fish input 17 is visSimilar; a delta input id labels as \u0394 + its base input', () => {
    expect(brainInputLabel('fish', 17)).toBe('visSimilar');
    // DELTA_INPUT_ID_START 10000 + base index 0 -> the delta of visFood
    expect(brainInputLabel('fish', 10_000)).toBe('\u0394visFood');
  });

  it('outputs label in IO order: fish 202 is thrust, plant 9 is grow', () => {
    expect(brainOutputLabel('fish', 202)).toBe('thrust');
    expect(brainOutputLabel('plant', 9)).toBe('grow');
    // unknown ids fall back to the positional outN label
    expect(brainOutputLabel('fish', 999)).toBe('out999');
  });
});

describe('round21 brainActivationTick', () => {
  it('fish use their own lastActivationTick', () => {
    const f = { kind: 'fish', lastActivationTick: 1234 } as unknown as Creature;
    expect(brainActivationTick(f, 99_999)).toBe(1234);
  });

  it('flora reconstruct the every-20 schedule staggered by id; 0 before the first think', () => {
    // plant id 7 thinks when (tick - 1 - (7 % 20)) % 20 === 0, i.e. tick 8, 28,
    // 48, ... — at worldTick 48 the last think was tick 48 itself
    const p = { kind: 'plant', id: 7 } as unknown as Creature;
    expect(brainActivationTick(p, 48)).toBe(48);
    // between thinks the shown tick is the most recent think of THAT plant
    expect(brainActivationTick(p, 50)).toBe(48);
    // a different id is staggered: plant id 8 thinks at 9, 29, 49 — so at
    // worldTick 48 its last think was tick 29
    const q = { kind: 'plant', id: 8 } as unknown as Creature;
    expect(brainActivationTick(q, 48)).toBe(29);
    // a coral follows the same schedule: id 3 thinks at 4, 24, 44
    const c = { kind: 'coral', id: 3 } as unknown as Creature;
    expect(brainActivationTick(c, 44)).toBe(44);
    // before any think (worldTick 0) there is no activation tick: 0
    expect(brainActivationTick(p, 0)).toBe(0);
  });
});

describe('round21 effectiveFishOutput', () => {
  /** A minimal fish stub: out[0]/out[1] plus an activation map for the two
   *  output nodes (26 thrust, 27 turn) — exactly what the helper reads. */
  function fishStub(rawThrust: number, rawTurn: number, outThrust: number, outTurn: number): Fish {
    return {
      kind: 'fish',
      out: Float32Array.of(outThrust, outTurn),
      brain: { activationMap: () => new Map([[26, rawThrust], [27, rawTurn]]) },
    } as unknown as Fish;
  }

  it('reports overridden when a seek sub-step moved out[0]/out[1] more than 0.02 off the node activations', () => {
    // seek locks write out[0]=1 / out[1]=0 regardless of the raw think
    const locked = effectiveFishOutput(fishStub(0.3, -0.2, 1, 0));
    expect(locked.thrust).toBe(1);
    expect(locked.turn).toBe(0);
    expect(locked.overridden).toBe(true);
    // a small float drift within the 0.02 deadband is NOT an override
    expect(effectiveFishOutput(fishStub(0.5, 0, 0.51, 0.01)).overridden).toBe(false);
    // thrust alone crossing the threshold flags the override
    expect(effectiveFishOutput(fishStub(0.5, 0, 0.53, 0)).overridden).toBe(true);
    // turn alone crossing the threshold flags the override
    expect(effectiveFishOutput(fishStub(0.5, 0, 0.5, -0.03)).overridden).toBe(true);
  });

  it('reports not-overridden when out[0]/out[1] equal the node activations', () => {
    const plain = effectiveFishOutput(fishStub(0.6, -0.4, 0.6, -0.4));
    // out is a Float32Array: the values round to f32 precision
    expect(plain.thrust).toBeCloseTo(0.6, 6);
    expect(plain.turn).toBeCloseTo(-0.4, 6);
    expect(plain.overridden).toBe(false);
  });
});
