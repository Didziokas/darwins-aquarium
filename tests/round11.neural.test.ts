/**
 * Round 11 neural contract: brain-size efficiency (the legacy efficiency
 * trait gene is gone — eta is now computed from the compiled net size),
 * evolvable delta inputs (node ids 10000+i mirror base sensor i and read
 * current - previous with 0 on the first thought), and the delta-memory
 * persistence round trip.
 *
 * Facts pinned here (verified against src, 2026-12-12):
 * - brainEfficiency = clamp(1 - 0.35 * log2((nodes+edges)/BRAIN_REF_SIZE),
 *   0.5, 1.5) with BRAIN_REF_SIZE fish 100 / plant 16 / coral 13: doubling
 *   the net size lowers eta by exactly 0.35 (logarithmic, NOT a halving).
 * - TRAIT_KEYS no longer contains 'efficiency'; randomGenome emits no
 *   efficiency value at all.
 * - Delta evaluation: the first thought reads delta 0, later thoughts read
 *   current - previous; a removed output node reads 0; a removed input node
 *   still evaluates (compileNet skips dangling edges, out stays finite).
 * - compileNet's inputSource table: base input id i -> sensor i-1, delta id
 *   10000+i -> baseInputs + i (only while i < baseInputs), every non-input
 *   slot -1; malformed input ids (not a base id, not a delta id in range)
 *   stay -1 so evaluateNet fills 0/tanh instead of reading out of bounds.
 * - The delta brain memory (prevInputs + hasPrevThought) is serialized for
 *   delta carriers and restored by deserializeWorld, so the post-load
 *   delta computation continues from the pre-save inputs (stateHash and
 *   outputs match a world that never round-tripped).
 */
import { describe, expect, it } from 'vitest';
import { createBrain } from '../src/sim/brain/brain';
import { compileNet } from '../src/sim/brain/neat';
import { makeRng } from '../src/core/rng';
import { World } from '../src/sim/world';
import {
  BRAIN_REF_SIZE, DELTA_INPUT_ID_START, IO, TRAIT_KEYS, brainEfficiency,
  deltaInputNodeId, makeInnovationTracker, randomGenome,
} from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { deserializeWorld, serializeWorld } from '../src/ui/persistence';

// ---- brainEfficiency ---------------------------------------------------------

describe('round11: brainEfficiency (logarithmic brain-size efficiency)', () => {
  it('a fish at the reference size (100 nodes, 0 edges) scores exactly 1.0', () => {
    expect(brainEfficiency('fish', BRAIN_REF_SIZE.fish, 0)).toBe(1.0);
  });

  it('doubling the net size lowers eta by 0.35 (logarithmic, not a halving)', () => {
    expect(brainEfficiency('fish', 200, 0)).toBeCloseTo(1.0 - 0.35, 12);
    // the explicit non-halving pin: eta(2x) is NOT eta(x)/2
    expect(brainEfficiency('fish', 200, 0)).not.toBeCloseTo(0.5, 3);
  });

  it('edges count toward the size the same way nodes do', () => {
    // (100 nodes, 0 edges) and (50 nodes, 50 edges) are the same size
    expect(brainEfficiency('fish', 50, 50)).toBe(brainEfficiency('fish', 100, 0));
  });

  it('tiny nets clamp to 1.5 and huge nets clamp to 0.5', () => {
    expect(brainEfficiency('fish', 1, 0)).toBe(1.5); // log2(1/100) would give ~3.32
    expect(brainEfficiency('fish', 10_000, 0)).toBe(0.5); // log2(100) would give ~-2.33
  });

  it('plant and coral reference sizes score 1.0 at (24,0) and (13,0)', () => {
    // round-19: BRAIN_REF_SIZE.plant moved 16 -> 24 — the three added faunal
    // sensors raise a fresh 8-input plant to ~24 nodes+edges, so the reference
    // re-anchors there to keep fresh-genome eta ~1.0; coral unchanged
    expect(brainEfficiency('plant', BRAIN_REF_SIZE.plant, 0)).toBe(1.0);
    expect(BRAIN_REF_SIZE.plant).toBe(24);
    expect(brainEfficiency('coral', BRAIN_REF_SIZE.coral, 0)).toBe(1.0);
    // the refs themselves follow the same logarithm
    expect(brainEfficiency('plant', 48, 0)).toBeCloseTo(0.65, 12);
    expect(brainEfficiency('coral', 26, 0)).toBeCloseTo(0.65, 12);
  });

  it('does not charge metabolism for dormant expansion sensors', () => {
    const g = randomGenome('fish', makeRng(5), makeInnovationTracker());
    const b = createBrain(g);
    const idle = g.nodes.filter(n => n.id >= 43 && n.type === 'input' && !g.connections.some(c => c.from === n.id && c.enabled));
    expect(b.efficiency).toBe(brainEfficiency('fish', b.nodeCount - idle.length, b.enabledEdgeCount));
    expect(b.efficiency).toBeGreaterThanOrEqual(0.5);
    expect(b.efficiency).toBeLessThanOrEqual(1.5);
  });
});

// ---- trait keys --------------------------------------------------------------

describe('round11: the legacy efficiency trait is gone', () => {
  it('TRAIT_KEYS no longer contains efficiency', () => {
    expect((TRAIT_KEYS as readonly string[]).includes('efficiency')).toBe(false);
    expect(TRAIT_KEYS).toContain('defense');
    expect(TRAIT_KEYS).toContain('mutation');
    expect(TRAIT_KEYS).toContain('preyPreference');
    expect(TRAIT_KEYS).toContain('camouflage');
    expect(TRAIT_KEYS).toContain('perception');
    expect(TRAIT_KEYS).toHaveLength(15);
  });

  it('randomGenome emits no efficiency value at all (the key is absent)', () => {
    for (const kind of ['fish', 'plant', 'coral'] as const) {
      const g = randomGenome(kind, makeRng(7 + TRAIT_KEYS.length), makeInnovationTracker());
      expect(g.traits, `kind ${kind}`).not.toHaveProperty('efficiency');
      for (const k of TRAIT_KEYS) {
        expect(g.traits[k], `kind ${kind} trait ${k}`).toBeGreaterThanOrEqual(0);
        expect(g.traits[k], `kind ${kind} trait ${k}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

// ---- delta input evaluation ----------------------------------------------------

/** Fish brain: base input 1 -> output 26 (w 0.5), delta 10000 -> output 26 (w 0.8). */
function deltaFishGenome(withOutput27 = true): Genome {
  const nodes = [
    { id: 1, type: 'input' as const, bias: 0 },
    { id: DELTA_INPUT_ID_START, type: 'input' as const, bias: 0 },
    { id: 26, type: 'output' as const, bias: 0 },
  ];
  if (withOutput27) nodes.push({ id: 27, type: 'output' as const, bias: 0 });
  return {
    type: 'fish',
    nodes,
    connections: [
      { innovation: 0, from: 1, to: 26, weight: 0.5, enabled: true },
      { innovation: 1, from: DELTA_INPUT_ID_START, to: 26, weight: 0.8, enabled: true },
    ],
    traits: {
      size: 0.5, toxicity: 0, resistance: 0, vision: 0.5, repro: 0.5,
      reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5, lifespan: 0.5, diet: 0.2, biteForce: 0.5,
    },
    appearance: {
      hue: 0.5, bodyDepth: 0.5, taper: 0.5, tailKind: 0.5, tailLen: 0.5,
      dorsal: 0.5, finSize: 0.5, patternKind: 0, patternHue: 0.5, eyeSize: 0.5,
      plantLeaf: 0.5, bushiness: 0.5, coralShape: 0.5, surface: 0.5,
    },
    speciesId: 0,
  };
}

describe('round11: delta input evaluation', () => {
  it('the first thought reads delta 0; the second reads current - previous', () => {
    const brain = createBrain(deltaFishGenome());
    expect(brain.hasDelta).toBe(true);
    const inputs = new Float32Array(IO.fish.inputs);
    inputs[0] = 0.7;
    const out = new Float32Array(IO.fish.outputs);

    brain.think(inputs, out);
    // first thought: prevInputs null/empty -> delta 0. The out buffer is
    // Float32, so the exact pin frounds the f64 tanh result.
    const in1 = Math.fround(0.7);
    expect(out[0]).toBe(Math.fround(Math.tanh(0.5 * in1)));
    expect(brain.hasPrevThought).toBe(true);
    expect(brain.prevInputs![0]).toBe(in1);

    // second thought: delta = 0.2 - 0.7
    inputs[0] = 0.2;
    brain.think(inputs, out);
    const in2 = Math.fround(0.2);
    expect(out[0]).toBe(Math.fround(Math.tanh(0.5 * in2 + 0.8 * (in2 - in1))));
  });

  it('a removed output node reads 0 (out is zero-filled before evaluation)', () => {
    const brain = createBrain(deltaFishGenome(false)); // output 27 removed
    const inputs = new Float32Array(IO.fish.inputs);
    inputs[0] = 0.7;
    const out = new Float32Array(IO.fish.outputs);
    brain.think(inputs, out);
    expect(out[0]).toBe(Math.fround(Math.tanh(0.5 * Math.fround(0.7))));
    expect(out[1], 'removed output 27 reads 0').toBe(0);
    for (let i = 2; i < out.length; i++) expect(out[i]).toBe(0);
  });

  it('an input node removed from the genome still evaluates without NaN', () => {
    const g = deltaFishGenome();
    g.nodes = g.nodes.filter((n) => n.id !== DELTA_INPUT_ID_START); // drop the delta input node
    // its edge becomes dangling; compileNet skips it, evaluation stays finite
    const brain = createBrain(g);
    expect(brain.hasDelta).toBe(false);
    const inputs = new Float32Array(IO.fish.inputs);
    inputs[0] = 0.9;
    const out = new Float32Array(IO.fish.outputs);
    brain.think(inputs, out);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i]), `out[${i}]`).toBe(true);
    }
    expect(out[0]).toBe(Math.fround(Math.tanh(0.5 * Math.fround(0.9))));
  });
});

// ---- compileNet inputSource table ---------------------------------------------

describe('round11: compileNet inputSource mapping and malformed id guards', () => {
  it('base inputs map to sensor index id-1, delta inputs to baseInputs+i, others to -1', () => {
    const net = compileNet(deltaFishGenome());
    // Both sensors precede the disconnected output and the weighted output.
    expect(net.order).toEqual([1, DELTA_INPUT_ID_START, 27, 26]);
    expect(net.baseInputs).toBe(55); // low-level legacy fixture
    const srcOf = (id: number): number => net.inputSource[net.slotOf.get(id)!];
    expect(srcOf(1)).toBe(0); // base input 1 -> sensor 0
    expect(srcOf(DELTA_INPUT_ID_START)).toBe(net.baseInputs); // delta i=0 -> baseInputs
    expect(srcOf(26)).toBe(-1); // output slot is not an input source
    expect(srcOf(27)).toBe(-1);
    expect(net.hasDelta).toBe(true);
  });

  it('a delta id at or beyond the sensor count stays -1 (guarded, never out of bounds)', () => {
    const g = deltaFishGenome();
    // di == baseInputs -> out of range
    g.nodes.push({ id: deltaInputNodeId(IO.fish.inputs), type: 'input', bias: 0 });
    // a malformed input id entirely outside both ranges
    g.nodes.push({ id: 9999, type: 'input', bias: 0 });
    const net = compileNet(g);
    const srcOf = (id: number): number => net.inputSource[net.slotOf.get(id)!];
    expect(srcOf(deltaInputNodeId(IO.fish.inputs))).toBe(-1);
    expect(srcOf(9999)).toBe(-1);
    expect(net.hasDelta).toBe(true); // the in-range delta still drives the flag
    // and evaluating the guarded net is finite everywhere
    const brain = createBrain(g);
    const out = new Float32Array(IO.fish.outputs);
    brain.think(new Float32Array(IO.fish.inputs), out);
    for (let i = 0; i < out.length; i++) expect(Number.isFinite(out[i])).toBe(true);
  });
});

// ---- delta memory persistence ---------------------------------------------------

describe('round11: delta brain memory survives serializeWorld/deserializeWorld', () => {
  it('a delta carrier round-trips its prevInputs and keeps thinking identically', { timeout: 60_000 }, () => {
    const w = new World(4242, {
      maxFish: 1,
      wormInterval: 1_000_000_000,
      dragonflyInterval: 1_000_000_000,
    });
    w.spawnFish(320, 100, deltaFishGenome());
    // step until the carrier has thought (fish sense on their cadence); a few
    // ticks guarantee hasPrevThought and non-trivial prevInputs
    for (let t = 0; t < 8; t++) w.step();
    const before = w.fish[0];
    expect(before.brain.hasDelta).toBe(true);
    expect(before.brain.hasPrevThought).toBe(true);
    expect(Array.from(before.brain.prevInputs!).some((v) => v !== 0),
      'prevInputs are non-trivial (the memory test is not vacuous)').toBe(true);

    const json = serializeWorld(w);
    const restored = deserializeWorld(json);
    const after = restored.fish[0];
    expect(after.brain.hasDelta).toBe(true);
    expect(after.brain.hasPrevThought).toBe(true);
    expect(after.brain.prevInputs).toEqual(before.brain.prevInputs);

    // the restored world continues exactly where the original left off
    expect(restored.tick).toBe(w.tick);
    w.step();
    restored.step();
    expect(restored.stateHash()).toBe(w.stateHash());
    expect(Array.from(after.brain.prevInputs!)).toEqual(Array.from(before.brain.prevInputs!));
    expect(Array.from(after.out)).toEqual(Array.from(before.out));
  });
});
