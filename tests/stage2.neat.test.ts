import { describe, expect, it } from 'vitest';
import { compileNet, evaluateNet } from '../src/sim/brain/neat';
import { createBrain } from '../src/sim/brain/brain';
import { IO, makeInnovationTracker, randomGenome } from '../src/sim/genome';
import type { Genome } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';
import { makeGenome } from './stage2.helpers';

describe('stage2 neat: hand-built 2-input -> 1-output network', () => {
  // Custom io shape {inputs: 2, outputs: 1}: input ids 1,2; output id 3.
  const g = makeGenome('fish', {
    inputs: 2,
    outputs: 1,
    biases: { 3: 0.5 },
    conns: [
      { from: 1, to: 3, weight: 2 },
      { from: 2, to: 3, weight: -3 },
    ],
  });

  it('computes tanh(w1*x1 + w2*x2 + bias) within 1e-6', () => {
    const net = compileNet(g);
    const act = new Float32Array(net.order.length);
    const out = new Float32Array(1);
    const inputs = Float32Array.from([0.3, -0.7]);
    evaluateNet(net, { inputs: 2, outputs: 1 }, inputs, act, out);
    // mirror the evaluation's summation order (bias first, edges in genome order)
    const expected = Math.tanh(0.5 + 2 * inputs[0] + -3 * inputs[1]);
    expect(out[0]).toBeCloseTo(expected, 6);
    // the activation array is float32: it stores the rounded tanh value
    expect(act[net.slotOf.get(3)!]).toBe(Math.fround(expected));
    expect(out[0]).toBe(Math.fround(expected));
  });

  it('activations contain every node slot (inputs included) and match the values', () => {
    const net = compileNet(g);
    const act = new Float32Array(net.order.length);
    const out = new Float32Array(1);
    const inputs = Float32Array.from([0.3, -0.7]);
    evaluateNet(net, { inputs: 2, outputs: 1 }, inputs, act, out);
    expect(act.length).toBe(3);
    expect(act[net.slotOf.get(1)!]).toBe(inputs[0]); // exact echo of the (float32) input
    expect(act[net.slotOf.get(2)!]).toBe(inputs[1]);
    expect(act[net.slotOf.get(3)!]).toBe(Math.fround(Math.tanh(0.5 + 2 * inputs[0] + -3 * inputs[1])));
    expect(out[0]).toBe(Math.fround(act[net.slotOf.get(3)!])); // out stores float32
    expect(net.order).toEqual([1, 2, 3]);
  });
});

describe('stage2 neat: hidden-node chain evaluates topologically', () => {
  // x (id 1) -> h (id 1000) -> y (id 2), io {inputs: 1, outputs: 1}.
  const g = makeGenome('fish', {
    inputs: 1,
    outputs: 1,
    hidden: [1000],
    biases: { 1000: 0.25, 2: -0.1 },
    conns: [
      { from: 1, to: 1000, weight: 1.5 },
      { from: 1000, to: 2, weight: -2 },
    ],
  });

  it('orders nodes inputs-first and computes the composed tanh value', () => {
    const net = compileNet(g);
    expect(net.order).toEqual([1, 1000, 2]);
    const act = new Float32Array(net.order.length);
    const out = new Float32Array(1);
    const inputs = Float32Array.from([0.6]);
    evaluateNet(net, { inputs: 1, outputs: 1 }, inputs, act, out);
    // mirror the evaluation's summation order (bias first, edges in genome order)
    const hidden = Math.tanh(0.25 + 1.5 * inputs[0]);
    const expected = Math.tanh(-0.1 + -2 * hidden);
    expect(act[net.slotOf.get(1000)!]).toBe(Math.fround(hidden));
    expect(act[net.slotOf.get(2)!]).toBe(Math.fround(expected));
    expect(out[0]).toBe(Math.fround(expected)); // out stores float32
    expect(Math.abs(out[0] - expected)).toBeLessThan(1e-6);
  });

  it('an output reached only through a hidden node is NOT the direct weighted sum', () => {
    // Control: if evaluation skipped the hidden layer, out would be tanh(1.5*0.6 - 0.1).
    const net = compileNet(g);
    const out = new Float32Array(1);
    evaluateNet(
      net,
      { inputs: 1, outputs: 1 },
      Float32Array.from([0.6]),
      new Float32Array(net.order.length),
      out,
    );
    const wrong = Math.tanh(1.5 * 0.6 - 0.1);
    expect(Math.abs(out[0] - wrong)).toBeGreaterThan(1e-3);
  });
});

describe('stage2 neat: disabled connections are ignored', () => {
  const g = makeGenome('fish', {
    inputs: 1,
    outputs: 1,
    hidden: [1000],
    biases: { 2: 0.2 },
    conns: [
      { from: 1, to: 2, weight: 0.7, enabled: true },
      { from: 1, to: 1000, weight: 50, enabled: false },
      { from: 1000, to: 2, weight: 50, enabled: false },
    ],
  });

  it('output equals tanh(w*x + bias) over enabled edges only', () => {
    const net = compileNet(g);
    // disabled edges contribute no incoming edges and no indegree: the hidden
    // node (no enabled inputs) is emitted from the ready queue in id order.
    expect(net.order).toEqual([1, 1000, 2]);
    expect(net.incoming.get(2)).toEqual([{ from: 1, weight: 0.7 }]);
    const act = new Float32Array(net.order.length);
    const out = new Float32Array(1);
    evaluateNet(net, { inputs: 1, outputs: 1 }, Float32Array.from([1]), act, out);
    const expected = Math.tanh(0.2 + 0.7 * 1);
    expect(act[net.slotOf.get(2)!]).toBe(Math.fround(expected));
    expect(out[0]).toBe(Math.fround(expected));
  });
});

describe('stage2 brain: real IO shapes via createBrain', () => {
  it('a hand-built fish genome (input -> hidden -> thrust output) matches the exact chain value', () => {
    // fish: inputs 1..25, outputs 26..34 (thrust, turn, bite, reproduce, seekHide, seekDragonfly, seekPrey, seekPlant, seekSeed).
    const g = makeGenome('fish', {
      inputs: 25,
      outputs: 9,
      hidden: [1000],
      biases: { 1000: 0.3, 26: -0.2 },
      conns: [
        { from: 1, to: 1000, weight: 2 },
        { from: 1000, to: 26, weight: 1.5 },
      ],
    });
    const brain = createBrain(g);
    const inputs = new Float32Array(25);
    inputs[0] = 0.5;
    const out = new Float32Array(9);
    brain.think(inputs, out);
    const expected = Math.tanh(1.5 * Math.tanh(2 * 0.5 + 0.3) - 0.2);
    expect(out[0]).toBeCloseTo(expected, 6);
    // outputs without incoming edges still emit tanh(bias) = 0
    expect(out[1]).toBeCloseTo(0, 9);
    expect(out[4]).toBeCloseTo(0, 9);
  });

  it('activationArray + activationMap cover every node id with inputs echoing the input vector', () => {
    const rng = makeRng(5);
    const tracker = makeInnovationTracker();
    const g = randomGenome('fish', rng, tracker);
    const brain = createBrain(g);
    const inputs = new Float32Array(IO.fish.inputs);
    for (let i = 0; i < inputs.length; i++) inputs[i] = (i % 7) / 7;
    const out = new Float32Array(IO.fish.outputs);
    brain.think(inputs, out);
    const map = brain.activationMap();
    expect(map.size).toBe(g.nodes.length);
    for (const n of g.nodes) {
      expect(map.has(n.id), `node ${n.id}`).toBe(true);
    }
    for (let i = 0; i < IO.fish.inputs; i++) {
      const id = i < 25 ? i + 1 : i + 18;
      expect(map.get(id)).toBe(inputs[i]);
      // the flat array is aligned with nodeIds: inputs occupy the first slots
      expect(brain.activationArray[i]).toBe(inputs[i]);
      expect(brain.nodeIds[i]).toBe(id);
    }
  });

  it('outputs are bounded in [-1,1] even with saturated inputs', () => {
    const rng = makeRng(6);
    const tracker = makeInnovationTracker();
    for (const kind of ['fish', 'plant', 'coral'] as const) {
      const brain = createBrain(randomGenome(kind, rng, tracker));
      const inputs = new Float32Array(IO[kind].inputs).fill(3);
      const out = new Float32Array(IO[kind].outputs);
      brain.think(inputs, out);
      for (let i = 0; i < out.length; i++) {
        expect(out[i]).toBeGreaterThanOrEqual(-1);
        expect(out[i]).toBeLessThanOrEqual(1);
        expect(Number.isFinite(out[i])).toBe(true);
      }
    }
  });

  it('repeated think calls are deterministic (same and interleaved inputs)', () => {
    const rng = makeRng(7);
    const tracker = makeInnovationTracker();
    const brain = createBrain(randomGenome('fish', rng, tracker));
    const a = new Float32Array(IO.fish.inputs).fill(0.25);
    const b = new Float32Array(IO.fish.inputs).fill(-0.75);
    const out1 = new Float32Array(IO.fish.outputs);
    const out2 = new Float32Array(IO.fish.outputs);
    const out3 = new Float32Array(IO.fish.outputs);
    brain.think(a, out1);
    brain.think(a, out2);
    expect([...out2]).toEqual([...out1]);
    brain.think(b, out3);
    expect([...out3]).not.toEqual([...out1]);
    const out4 = new Float32Array(IO.fish.outputs);
    brain.think(a, out4);
    expect([...out4]).toEqual([...out1]); // stateless: interleaving does not drift
    expect([...brain.activationArray].every((v) => Number.isFinite(v))).toBe(true);
  });

  it('all three IO shapes (55/17, 8/4, 5/3) work end to end', () => {
    expect(IO.fish.inputs).toBe(55);
    expect(IO.fish.outputs).toBe(17);
    // round-19: the plant IO widened to 8 inputs (outputs unchanged at 4)
    expect(IO.plant.inputs).toBe(8);
    expect(IO.plant.outputs).toBe(4);
    expect(IO.coral.inputs).toBe(5);
    expect(IO.coral.outputs).toBe(3);
    const rng = makeRng(9);
    const tracker = makeInnovationTracker();
    for (const kind of ['fish', 'plant', 'coral'] as const) {
      const g: Genome = randomGenome(kind, rng, tracker);
      const brain = createBrain(g);
      const inputs = new Float32Array(IO[kind].inputs);
      for (let i = 0; i < inputs.length; i++) inputs[i] = rng.float(-1, 1);
      const out = new Float32Array(IO[kind].outputs);
      expect(() => brain.think(inputs, out)).not.toThrow();
      for (let i = 0; i < out.length; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
        expect(out[i]).toBeGreaterThanOrEqual(-1);
        expect(out[i]).toBeLessThanOrEqual(1);
      }
      expect(brain.activationMap().size).toBe(g.nodes.length);
    }
  });
});
