import { innovationFor } from '../genome';
import type { ConnGene, Genome, InnovationTracker, NodeGene } from '../genome';
import { APPEARANCE_KEYS, TRAIT_KEYS } from '../genome';
import type { Rng } from '../../core/rng';

// Stage-2 mutation rates (contract).
export const WEIGHT_PERTURB_PROB = 0.8;  // per connection
export const WEIGHT_PERTURB_SD = 0.3;
export const ENABLE_TOGGLE_PROB = 0.02;  // per connection, flips the enabled bit
export const ADD_CONNECTION_PROB = 0.08; // per offspring
export const ADD_NODE_PROB = 0.03;       // per offspring
export const GENE_MUTATE_PROB = 0.1;     // per trait/appearance gene
export const GENE_MUTATE_SD = 0.05;
export const BIAS_MUTATE_SD = 0.1;       // stage-1 carryover: non-input node bias jitter
export const MAX_NODES = 40;             // total nodes per genome (incl. inputs/outputs)
export const MAX_CONNECTIONS = 120;      // total connection genes per genome
const HIDDEN_ID_START = 1000;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Structural mutation: perturb weights/toggles, add connection, add node, genes. */
export function mutateGenome(g: Genome, rng: Rng, tracker: InnovationTracker): void {
  for (const c of g.connections) {
    if (rng.next() < WEIGHT_PERTURB_PROB) {
      c.weight = clamp(c.weight + rng.gauss(0, WEIGHT_PERTURB_SD), -4, 4);
    }
    if (rng.next() < ENABLE_TOGGLE_PROB) c.enabled = !c.enabled;
  }
  for (const n of g.nodes) {
    if (n.type !== 'input') n.bias += rng.gauss(0, BIAS_MUTATE_SD);
  }
  if (rng.next() < ADD_CONNECTION_PROB) addConnection(g, rng, tracker);
  if (rng.next() < ADD_NODE_PROB) addNode(g, rng, tracker);
  for (const k of TRAIT_KEYS) {
    if (rng.next() < GENE_MUTATE_PROB) {
      g.traits[k] = clamp(g.traits[k] + rng.gauss(0, GENE_MUTATE_SD), 0, 1);
    }
  }
  for (const k of APPEARANCE_KEYS) {
    if (rng.next() < GENE_MUTATE_PROB) {
      g.appearance[k] = clamp(g.appearance[k] + rng.gauss(0, GENE_MUTATE_SD), 0, 1);
    }
  }
}

/** BFS over enabled edges: can `start` reach `target`? (cycle guard for add-connection) */
function reaches(g: Genome, start: number, target: number): boolean {
  const adj = new Map<number, number[]>();
  for (const c of g.connections) {
    if (!c.enabled) continue;
    let list = adj.get(c.from);
    if (!list) {
      list = [];
      adj.set(c.from, list);
    }
    list.push(c.to);
  }
  const stack = [start];
  const seen = new Set<number>([start]);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === target) return true;
    for (const nxt of adj.get(cur) ?? []) {
      if (!seen.has(nxt)) {
        seen.add(nxt);
        stack.push(nxt);
      }
    }
  }
  return false;
}

/** Random new edge between two existing nodes; skips invalid pairs, duplicates, cycles. */
function addConnection(g: Genome, rng: Rng, tracker: InnovationTracker): void {
  if (g.connections.length >= MAX_CONNECTIONS) return;
  const from = rng.pick(g.nodes);
  const to = rng.pick(g.nodes);
  if (from.id === to.id) return;
  if (from.type === 'input' && to.type === 'input') return;
  if (from.type === 'output' && to.type === 'output') return;
  for (const c of g.connections) {
    if (c.from === from.id && c.to === to.id) return;
  }
  if (reaches(g, to.id, from.id)) return; // from->to would close a cycle
  g.connections.push({
    innovation: innovationFor(tracker, from.id, to.id),
    from: from.id,
    to: to.id,
    weight: clamp(rng.gauss(0, 1), -4, 4),
    enabled: true,
  });
}

/** Split a random enabled connection around a fresh hidden node (id from 1000 up). */
function addNode(g: Genome, rng: Rng, tracker: InnovationTracker): void {
  if (g.nodes.length >= MAX_NODES) return;
  const enabled = g.connections.filter((c) => c.enabled);
  if (enabled.length === 0) return;
  const old = rng.pick(enabled);
  let maxId = 0;
  for (const n of g.nodes) {
    if (n.id > maxId) maxId = n.id;
  }
  const newId = maxId >= HIDDEN_ID_START ? maxId + 1 : HIDDEN_ID_START;
  old.enabled = false;
  const node: NodeGene = { id: newId, type: 'hidden', bias: rng.gauss(0, 0.3) };
  let at = 0;
  while (at < g.nodes.length && g.nodes[at].id < newId) at++;
  g.nodes.splice(at, 0, node); // keep the node list sorted by id
  const into: ConnGene = {
    innovation: innovationFor(tracker, old.from, newId),
    from: old.from,
    to: newId,
    weight: old.weight,
    enabled: true,
  };
  const outOf: ConnGene = {
    innovation: innovationFor(tracker, newId, old.to),
    from: newId,
    to: old.to,
    weight: 1,
    enabled: true,
  };
  g.connections.push(into, outOf);
}
