import { expect } from 'vitest';
import type { CreatureKind } from '../src/core/types';
import type { AppearanceGenes, Genome, NodeGene, TraitGenes } from '../src/sim/genome';

export const ZERO_TRAITS: TraitGenes = {
  size: 0, efficiency: 0, toxicity: 0, resistance: 0, vision: 0, repro: 0, lifespan: 0, diet: 0,
  biteForce: 0, reproEnergy: 0.5, young: 0, defense: 1, mutation: 0.5, preyPreference: 0.5,
  camouflage: 0.5, perception: 0.5,
};
export const ZERO_APPEARANCE: AppearanceGenes = {
  hue: 0, bodyDepth: 0, taper: 0, tailKind: 0, tailLen: 0, dorsal: 0, finSize: 0,
  patternKind: 0, patternHue: 0, eyeSize: 0, plantLeaf: 0, bushiness: 0, coralShape: 0, surface: 0,
  anchor: 0,
};

export interface ConnSpec {
  from: number;
  to: number;
  weight: number;
  enabled?: boolean;
  innovation?: number;
}

export interface GenomeSpec {
  inputs: number;
  outputs: number;
  /** Extra hidden node ids (bias 0 unless overridden via `biases`). */
  hidden?: number[];
  /** Per-node bias override by id. */
  biases?: Record<number, number>;
  conns: ConnSpec[];
  traits?: Partial<TraitGenes>;
  appearance?: Partial<AppearanceGenes>;
}

/** Hand-built genome: inputs 1..n, outputs n+1..n+m, hidden ids as given. */
export function makeGenome(type: CreatureKind, spec: GenomeSpec): Genome {
  const nodes: NodeGene[] = [];
  for (let i = 1; i <= spec.inputs; i++) {
    nodes.push({ id: i, type: 'input', bias: spec.biases?.[i] ?? 0 });
  }
  for (let o = 0; o < spec.outputs; o++) {
    const id = spec.inputs + 1 + o;
    nodes.push({ id, type: 'output', bias: spec.biases?.[id] ?? 0 });
  }
  for (const id of spec.hidden ?? []) {
    nodes.push({ id, type: 'hidden', bias: spec.biases?.[id] ?? 0 });
  }
  nodes.sort((a, b) => a.id - b.id);
  const connections = spec.conns.map((c, i) => ({
    innovation: c.innovation ?? i,
    from: c.from,
    to: c.to,
    weight: c.weight,
    enabled: c.enabled ?? true,
  }));
  return {
    type,
    nodes,
    connections,
    traits: { ...ZERO_TRAITS, ...spec.traits },
    appearance: { ...ZERO_APPEARANCE, ...spec.appearance },
    speciesId: 0,
  };
}

/**
 * Structural validity of a genome: unique node ids, no dangling connection
 * endpoints, no self-loops, no duplicate (from,to) pairs, and an acyclic
 * enabled subgraph (Kahn count covers every node).
 */
export function assertStructurallyValid(g: Genome, label = 'genome'): void {
  const ids = new Set<number>(g.nodes.map((n) => n.id));
  expect(ids.size, `${label}: duplicate node ids`).toBe(g.nodes.length);
  for (const c of g.connections) {
    expect(ids.has(c.from), `${label}: dangling from ${c.from} (innovation ${c.innovation})`).toBe(true);
    expect(ids.has(c.to), `${label}: dangling to ${c.to} (innovation ${c.innovation})`).toBe(true);
    expect(c.from, `${label}: self-loop on ${c.from}`).not.toBe(c.to);
  }
  const pairs = new Set(g.connections.map((c) => `${c.from}>${c.to}`));
  expect(pairs.size, `${label}: duplicate (from,to) edges`).toBe(g.connections.length);
  const indeg = new Map<number, number>();
  const adj = new Map<number, number[]>();
  for (const id of ids) {
    indeg.set(id, 0);
    adj.set(id, []);
  }
  for (const c of g.connections) {
    if (!c.enabled) continue;
    adj.get(c.from)!.push(c.to);
    indeg.set(c.to, (indeg.get(c.to) ?? 0) + 1);
  }
  const ready: number[] = [];
  for (const id of ids) if (indeg.get(id) === 0) ready.push(id);
  let seen = 0;
  while (ready.length > 0) {
    const id = ready.pop()!;
    seen++;
    for (const t of adj.get(id)!) {
      const d = indeg.get(t)! - 1;
      indeg.set(t, d);
      if (d === 0) ready.push(t);
    }
  }
  expect(seen, `${label}: enabled subgraph must be acyclic`).toBe(ids.size);
}

/** First seed (0..max-1) for which `pred` holds; deterministic brute force. */
export function firstSeedWhere(pred: (seed: number) => boolean, max = 20000): number {
  for (let s = 0; s < max; s++) {
    if (pred(s)) return s;
  }
  throw new Error(`no seed satisfied the predicate within ${max} tries`);
}
