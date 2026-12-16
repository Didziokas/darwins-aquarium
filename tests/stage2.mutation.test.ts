import { describe, expect, it } from 'vitest';
import { cloneGenome, innovationFor, makeInnovationTracker, IO, DELTA_INPUT_ID_START } from '../src/sim/genome';
import type { Genome, InnovationTracker } from '../src/sim/genome';
import { mutateGenome, MAX_NODES, MAX_CONNECTIONS } from '../src/sim/brain/mutation';
import { APPEARANCE_KEYS, TRAIT_KEYS } from '../src/sim/genome';
import { makeRng } from '../src/core/rng';
import { assertStructurallyValid, firstSeedWhere, makeGenome, ZERO_APPEARANCE, ZERO_TRAITS } from './stage2.helpers';

/** Plant base: inputs 1..5, outputs 6..9, one enabled connection 1->6. */
function oneConnGenome(): Genome {
  return makeGenome('plant', {
    inputs: 5,
    outputs: 4,
    conns: [{ from: 1, to: 6, weight: 1.0 }],
  });
}

function mutated(base: Genome, seed: number): { g: Genome; tracker: InnovationTracker } {
  const g = cloneGenome(base);
  const tracker = makeInnovationTracker();
  mutateGenome(g, makeRng(seed), tracker);
  return { g, tracker };
}

describe('stage2 mutation: add-node splits a connection', () => {
  const base = oneConnGenome();
  const seed = firstSeedWhere((s) => {
    const { g } = mutated(base, s);
    return g.nodes.length === base.nodes.length + 1 && g.connections.length === 3;
  });
  const { g, tracker } = mutated(base, seed);
  const original = base.connections[0];

  it('creates one new hidden node with id >= 1000', () => {
    const baseIds = new Set(base.nodes.map((n) => n.id));
    const fresh = g.nodes.filter((n) => !baseIds.has(n.id));
    expect(fresh.length).toBe(1);
    expect(fresh[0].type).toBe('hidden');
    expect(fresh[0].id).toBeGreaterThanOrEqual(1000);
  });

  it('disables the original connection and adds two enabled split connections', () => {
    const disabled = g.connections.find((c) => c.from === original.from && c.to === original.to)!;
    expect(disabled.enabled).toBe(false);
    const hiddenId = g.nodes.map((n) => n.id).filter((id) => !baseNodeIds(base).has(id))[0];
    const into = g.connections.find((c) => c.from === original.from && c.to === hiddenId)!;
    const outOf = g.connections.find((c) => c.from === hiddenId && c.to === original.to)!;
    expect(into).toBeDefined();
    expect(outOf).toBeDefined();
    expect(into.enabled).toBe(true);
    expect(outOf.enabled).toBe(true);
    expect(into.weight).toBe(disabled.weight); // split carries the original weight
    expect(outOf.weight).toBe(1);
    expect(into.innovation).toBe(innovationFor(tracker, original.from, hiddenId));
    expect(outOf.innovation).toBe(innovationFor(tracker, hiddenId, original.to));
  });

  it('the split genome stays structurally valid', () => {
    assertStructurallyValid(g);
  });
});

function baseNodeIds(g: Genome): Set<number> {
  return new Set(g.nodes.map((n) => n.id));
}

describe('stage2 mutation: add-connection validity', () => {
  // Fish base with several nodes so a legal new edge exists.
  const base = makeGenome('fish', {
    inputs: 16,
    outputs: 5,
    hidden: [1000],
    conns: [
      { from: 1, to: 17, weight: 0.5 },
      { from: 1000, to: 18, weight: -0.5 },
    ],
  });
  const seed = firstSeedWhere((s) => {
    const { g } = mutated(base, s);
    return g.connections.length === base.connections.length + 1 && g.nodes.length === base.nodes.length;
  });
  const { g, tracker } = mutated(base, seed);
  const known = new Set(base.connections.map((c) => `${c.from}>${c.to}`));
  const added = g.connections.filter((c) => !known.has(`${c.from}>${c.to}`));

  it('exactly one connection is added and it is brand new (no duplicate (from,to))', () => {
    expect(g.connections.length).toBe(base.connections.length + 1);
    expect(added.length).toBe(1);
    const c = added[0];
    for (const k of base.connections) {
      expect(`${c.from}>${c.to}`).not.toBe(`${k.from}>${k.to}`);
    }
  });

  it('the added connection is not a self-loop, not input->input, not output->output, and acyclic', () => {
    const c = added[0];
    expect(c.from).not.toBe(c.to);
    const typeOf = (id: number): string => {
      const n = g.nodes.find((x) => x.id === id)!;
      return n.type;
    };
    expect(typeOf(c.from) === 'input' && typeOf(c.to) === 'input').toBe(false);
    expect(typeOf(c.from) === 'output' && typeOf(c.to) === 'output').toBe(false);
    assertStructurallyValid(g); // includes the enabled-subgraph acyclicity check
    expect(c.innovation).toBe(innovationFor(tracker, c.from, c.to));
  });
});

describe('stage2 mutation: caps', () => {
  function maxedGenome(): Genome {
    // 40 nodes (16 inputs, 5 outputs, 19 hidden) and 120 enabled DAG edges.
    const hidden = Array.from({ length: 19 }, (_, i) => 1000 + i);
    const conns = [];
    let inn = 0;
    for (let from = 1; from <= 16; from++) {
      for (let to = 17; to <= 21; to++) {
        conns.push({ from, to, weight: 0.1, innovation: inn++ });
      }
    }
    for (let from = 1; from <= 16 && conns.length < 120; from++) {
      for (const to of hidden) {
        if (conns.length >= 120) break;
        conns.push({ from, to, weight: -0.1, innovation: inn++ });
      }
    }
    return makeGenome('plant', {
      inputs: 16,
      outputs: 5,
      hidden,
      conns,
    });
  }

  // Round 11: remove-connection / remove-input-or-output mutations
  // legitimately REDUCE counts below the caps, so a cap-at ceiling is the
  // contract now (the old exact-equality pin contradicted the removal ops).
  it(`never exceeds ${MAX_NODES} nodes or ${MAX_CONNECTIONS} connections under repeated mutation`, () => {
    expect(maxedGenome().nodes.length).toBe(40);
    expect(maxedGenome().connections.length).toBe(120);
    for (let seed = 0; seed < 60; seed++) {
      const { g } = mutated(maxedGenome(), seed);
      expect(g.nodes.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_NODES);
      expect(g.connections.length, `seed ${seed}`).toBeLessThanOrEqual(MAX_CONNECTIONS);
      assertStructurallyValid(g, `seed ${seed}`);
    }
  });

  it(`a genome below the caps can still reach exactly ${MAX_NODES} nodes via add-node`, () => {
    const nearCap = makeGenome('plant', {
      inputs: 16,
      outputs: 5,
      hidden: [1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010,
        1011, 1012, 1013, 1014, 1015, 1016, 1017], // 18 hidden -> 39 nodes
      conns: [{ from: 1, to: 17, weight: 1 }],
    });
    expect(nearCap.nodes.length).toBe(39);
    const seed = firstSeedWhere((s) => {
      const { g } = mutated(nearCap, s);
      return g.nodes.length === 40;
    });
    const { g } = mutated(nearCap, seed);
    expect(g.nodes.length).toBe(MAX_NODES);
  });
});

// Round 11: three new structural ops ride along in mutateGenome —
// addDeltaInput, removeConnection and removeInputOrOutput (floors/schedule
// unchanged here). These pins cover each op's contract in isolation.
describe('stage2 mutation: add-delta-input (round 11)', () => {
  const base = oneConnGenome(); // plant: 5 base inputs, none of them delta ids
  const seed = firstSeedWhere((s) => {
    const { g } = mutated(base, s);
    return g.nodes.length === base.nodes.length + 1
      && g.nodes.some((n) => n.id >= DELTA_INPUT_ID_START && n.type === 'input');
  });
  const { g } = mutated(base, seed);
  const delta = g.nodes.find((n) => n.id >= DELTA_INPUT_ID_START)!;

  it('adds exactly one input node with a delta id 10000+i (i < IO inputs), list kept sorted by id', () => {
    expect(g.nodes.length).toBe(base.nodes.length + 1);
    expect(delta.type).toBe('input');
    const di = delta.id - DELTA_INPUT_ID_START;
    expect(di).toBeGreaterThanOrEqual(0);
    expect(di).toBeLessThan(IO.plant.inputs);
    for (let i = 1; i < g.nodes.length; i++) {
      expect(g.nodes[i].id, `node ${i} after node ${i - 1}`).toBeGreaterThan(g.nodes[i - 1].id);
    }
  });

  it('wires exactly one enabled outgoing edge to a non-input node (no edge may enter an input)', () => {
    const out = g.connections.filter((c) => c.from === delta.id);
    expect(out.length).toBe(1);
    expect(out[0].enabled).toBe(true);
    const target = g.nodes.find((n) => n.id === out[0].to)!;
    expect(target.type).not.toBe('input');
    expect(g.connections.some((c) => c.to === delta.id), 'no edge may target an input').toBe(false);
  });

  it('the delta-carrying genome stays structurally valid', () => {
    assertStructurallyValid(g);
  });
});

describe('stage2 mutation: remove-connection (round 11)', () => {
  const base = makeGenome('fish', {
    inputs: 16,
    outputs: 5,
    hidden: [1000],
    conns: [
      { from: 1, to: 17, weight: 0.5 },
      { from: 1000, to: 18, weight: -0.5 },
      { from: 2, to: 19, weight: 0.25 },
    ],
  });
  const seed = firstSeedWhere((s) => {
    const { g } = mutated(base, s);
    return g.connections.length === base.connections.length - 1
      && g.nodes.length === base.nodes.length;
  });
  const { g } = mutated(base, seed);

  it('removes exactly one connection gene (the count can drop below the caps)', () => {
    expect(g.connections.length).toBe(base.connections.length - 1);
    expect(g.nodes.length).toBe(base.nodes.length); // no structural op besides the removal
  });

  it('every surviving connection was already present and the genome stays structurally valid', () => {
    const baseKeys = new Set(base.connections.map((c) => `${c.from}>${c.to}@${c.innovation}`));
    for (const c of g.connections) {
      expect(baseKeys.has(`${c.from}>${c.to}@${c.innovation}`)).toBe(true);
    }
    assertStructurallyValid(g);
  });
});

describe('stage2 mutation: remove-input-or-output (round 11)', () => {
  const base = makeGenome('fish', {
    inputs: 6,
    outputs: 3,
    hidden: [1000, 1001],
    conns: [
      { from: 1, to: 7, weight: 1 },
      { from: 2, to: 7, weight: 1 },
      { from: 3, to: 8, weight: 1 },
      { from: 1000, to: 9, weight: 1 },
    ],
  });
  const seed = firstSeedWhere((s) => {
    const { g } = mutated(base, s);
    return g.nodes.length === base.nodes.length - 1
      && g.nodes.every((n) => n.id < DELTA_INPUT_ID_START) // no delta added in the same seed
      && g.nodes.filter((n) => n.type === 'hidden').length === 2; // no add-node either
  });
  const { g } = mutated(base, seed);
  const baseIds = new Set(base.nodes.map((n) => n.id));
  const survivorIds = new Set(g.nodes.map((n) => n.id));
  const victims = [...baseIds].filter((id) => !survivorIds.has(id));
  const victim = victims[0];

  it('removes exactly one input or output node (never a hidden node)', () => {
    expect(victims.length).toBe(1);
    const type = base.nodes.find((n) => n.id === victim)!.type;
    expect(type === 'input' || type === 'output').toBe(true);
  });

  it('removes ALL incident edges: no dangling endpoint may survive the removal', () => {
    expect(g.connections.some((c) => c.from === victim || c.to === victim)).toBe(false);
    assertStructurallyValid(g);
  });
});

describe('stage2 mutation: addConnection never targets an input node (round 11)', () => {
  const base = makeGenome('fish', {
    inputs: 16,
    outputs: 5,
    hidden: [1000],
    conns: [
      { from: 1, to: 17, weight: 0.5 },
      { from: 1000, to: 18, weight: -0.5 },
    ],
  });

  it('over 300 seeds, every edge added by addConnection lands on a non-input node', () => {
    let addedSeen = 0;
    for (let seed = 0; seed < 300; seed++) {
      const { g } = mutated(base, seed);
      const known = new Set(base.connections.map((c) => `${c.from}>${c.to}`));
      for (const c of g.connections) {
        if (known.has(`${c.from}>${c.to}`)) continue;
        const target = g.nodes.find((n) => n.id === c.to)!;
        expect(target.type, `seed ${seed} edge ${c.from}->${c.to}`).not.toBe('input');
        addedSeen++;
      }
    }
    // the probe is not vacuous: across 300 seeds real additions do happen
    expect(addedSeen).toBeGreaterThan(0);
  });
});

describe('stage2 mutation: value ranges', () => {
  it('weights clamp to +/-4', () => {
    const base = makeGenome('fish', {
      inputs: 16,
      outputs: 5,
      conns: [
        { from: 1, to: 17, weight: 4 },
        { from: 2, to: 18, weight: -4 },
        { from: 3, to: 19, weight: 3.99 },
      ],
    });
    for (let seed = 0; seed < 100; seed++) {
      const { g } = mutated(base, seed);
      for (const c of g.connections) {
        expect(c.weight, `seed ${seed} conn ${c.from}->${c.to}`).toBeGreaterThanOrEqual(-4);
        expect(c.weight, `seed ${seed} conn ${c.from}->${c.to}`).toBeLessThanOrEqual(4);
      }
    }
  });

  it('trait and appearance genes stay in [0,1] from both boundary starts', () => {
    const traitsOne = { ...ZERO_TRAITS };
    for (const k of TRAIT_KEYS) traitsOne[k] = 1;
    const appearanceOne = { ...ZERO_APPEARANCE };
    for (const k of APPEARANCE_KEYS) appearanceOne[k] = 1;
    const atOne = makeGenome('plant', {
      inputs: 5,
      outputs: 4,
      conns: [{ from: 1, to: 6, weight: 0 }],
      traits: traitsOne,
      appearance: appearanceOne,
    });
    const atZero = makeGenome('plant', {
      inputs: 5,
      outputs: 4,
      conns: [{ from: 1, to: 6, weight: 0 }],
    });
    for (let seed = 0; seed < 50; seed++) {
      const a = mutated(atOne, seed).g;
      const z = mutated(atZero, seed).g;
      for (const g of [a, z]) {
        for (const k of TRAIT_KEYS) {
          expect(g.traits[k], `seed ${seed} trait ${k}`).toBeGreaterThanOrEqual(0);
          expect(g.traits[k], `seed ${seed} trait ${k}`).toBeLessThanOrEqual(1);
        }
        for (const k of APPEARANCE_KEYS) {
          expect(g.appearance[k], `seed ${seed} appearance ${k}`).toBeGreaterThanOrEqual(0);
          expect(g.appearance[k], `seed ${seed} appearance ${k}`).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

describe('stage2 mutation: repeated mutation keeps genomes structurally valid', () => {
  it('50 successive mutations never produce dangling edges, duplicates, self-loops, or cycles', () => {
    for (let seed = 0; seed < 8; seed++) {
      const g = oneConnGenome();
      const tracker = makeInnovationTracker();
      const rng = makeRng(seed);
      for (let i = 0; i < 50; i++) {
        mutateGenome(g, rng, tracker);
        assertStructurallyValid(g, `seed ${seed} iteration ${i}`);
      }
    }
  });

  it('mutation removes nothing but input/output nodes, and only with all incident edges gone', () => {
    // Round 11: removeInputOrOutput can legitimately drop an input/output
    // node (plus its incident edges), so "every original id survives" no
    // longer holds unconditionally. The contract instead: every original id
    // either survives with its type intact, or was removed as an input/output
    // node — leaving no dangling edge behind and a structurally valid genome.
    const base = oneConnGenome();
    for (let seed = 0; seed < 20; seed++) {
      const { g } = mutated(base, seed);
      const baseNodes = new Map(base.nodes.map((n) => [n.id, n]));
      for (const n of g.nodes) {
        const orig = baseNodes.get(n.id);
        if (!orig) continue; // add-node/add-delta-input may add fresh ids
        expect(n.type, `seed ${seed} node ${n.id} type changed`).toBe(orig.type);
      }
      const survivorIds = new Set(g.nodes.map((n) => n.id));
      for (const n of base.nodes) {
        if (survivorIds.has(n.id)) continue;
        expect(n.type === 'input' || n.type === 'output',
          `seed ${seed} removed node ${n.id} must be input/output (was ${n.type})`).toBe(true);
        for (const c of base.connections) {
          if (c.from === n.id || c.to === n.id) {
            expect(g.connections.some((x) => x.from === c.from && x.to === c.to),
              `seed ${seed} edge ${c.from}->${c.to} incident to removed node ${n.id} must be gone`).toBe(false);
          }
        }
      }
      assertStructurallyValid(g, `seed ${seed}`);
    }
  });
});

describe('stage2 mutation: determinism', () => {
  const base = oneConnGenome();

  it('same seed => byte-identical mutated genome (JSON)', () => {
    for (const seed of [0, 1, 7, 12345]) {
      const a = mutated(base, seed).g;
      const b = mutated(base, seed).g;
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  });

  it('different seeds actually diverge (the determinism check is not vacuous)', () => {
    const outs = new Set<string>();
    for (let seed = 0; seed < 6; seed++) outs.add(JSON.stringify(mutated(base, seed).g));
    expect(outs.size).toBeGreaterThan(1);
  });
});
