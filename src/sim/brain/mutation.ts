import { innovationFor } from '../genome';
import { isMotorGenome, inputIndex, POSITION_START, LEGACY_FISH_IO } from '../genome';
import type { ConnGene, Genome, InnovationTracker, NodeGene } from '../genome';
import { APPEARANCE_KEYS, DELTA_INPUT_ID_START, FISH_CONNECTION_LIMIT, FISH_DELTA_LIMIT, FISH_HIDDEN_LIMIT, FLORA_TRAIT_KEYS, IO, TRAIT_KEYS } from '../genome';
import { RNG_INCREMENT as INC, skipNormal, uniformAt, type Rng } from '../../core/rng';

// Stage-2 mutation rates (contract).
export const WEIGHT_PERTURB_PROB = 0.8;  // per connection
export const WEIGHT_PERTURB_SD = 0.3;
export const ENABLE_TOGGLE_PROB = 0.02;  // per connection, flips the enabled bit
export const ADD_CONNECTION_PROB = 0.08; // per offspring
export const ADD_NODE_PROB = 0.03;       // per offspring
export const ADD_DELTA_INPUT_PROB = 0.025;    // per offspring: one evolvable delta input
export const REMOVE_CONNECTION_PROB = 0.03;   // per offspring
export const REMOVE_NODE_PROB = 0.015;        // per offspring: input/output node
export const GENE_MUTATE_PROB = 0.1;     // per trait/appearance gene
export const GENE_MUTATE_SD = 0.05;
export const BIAS_MUTATE_SD = 0.1;       // stage-1 carryover: non-input node bias jitter
// Flora keep a shared node budget. Fish cap hidden nodes, delta sensors
// and links separately, regardless of which base inputs have been pruned.
export const MAX_NODES = 40;
export const MAX_CONNECTIONS = 120;

function connectionLimit(g: Genome): number {
  return g.type === 'fish' ? FISH_CONNECTION_LIMIT : MAX_CONNECTIONS;
}
const HIDDEN_ID_START = 1000;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** A nutrient-starved plant can try to reproduce on every tick. When it
 * cannot fund even the smallest possible child, the genome is discarded.
 * Consume the same random draws without cloning or computing unused weights.
 * Structural mutations may update the shared innovation tracker: leave the
 * cursor untouched for those. Keep in sync with mutateGenome below. */
export function discardPlantMutation(parent: Genome, rng: Rng): boolean {
  if (!rng.restore || parent.type !== 'plant') return false;
  const s = Math.min(2, 2 * (parent.traits.mutation ?? 0.5));
  if (s <= 0) return true;
  let cursor = rng.state() | 0;
  for (let i = 0; i < parent.connections.length; i++) {
    cursor = (cursor + INC) | 0;
    if (uniformAt(cursor) < WEIGHT_PERTURB_PROB * s) cursor = skipNormal(cursor);
    cursor = (cursor + INC) | 0; // enable toggle
  }
  for (const n of parent.nodes) if (n.type !== 'input') cursor = skipNormal(cursor);
  if (uniformAt(cursor + INC) < ADD_CONNECTION_PROB * s || uniformAt(cursor + 2 * INC) < ADD_NODE_PROB * s
    || uniformAt(cursor + 3 * INC) < ADD_DELTA_INPUT_PROB * s) return false;
  cursor = (cursor + 3 * INC) | 0;
  // Removals have no side effects on the tracker, but picking a victim
  // consumes a uniform draw when an eligible connection/node exists.
  if (uniformAt(cursor = (cursor + INC) | 0) < REMOVE_CONNECTION_PROB * s && parent.connections.length)
    cursor = (cursor + INC) | 0;
  if (uniformAt(cursor = (cursor + INC) | 0) < REMOVE_NODE_PROB * s && parent.nodes.some(n => n.type !== 'hidden'))
    cursor = (cursor + INC) | 0;
  const genes = FLORA_TRAIT_KEYS.length + 1 + APPEARANCE_KEYS.length; // includes reserved draw after biteForce
  for (let i = 0; i < genes; i++) {
    cursor = (cursor + INC) | 0;
    if (uniformAt(cursor) < GENE_MUTATE_PROB * s) cursor = skipNormal(cursor);
  }
  rng.restore(cursor);
  return true;
}

/** Refreshed slots can be mutated repeatedly without surviving a single tick.
 * Keep their size in the founder range: 12 + 28 × size + 8 × biteForce ≤ 48 px. */
export function limitRefreshSize(g: Genome): void {
  if (g.type === 'fish') g.traits.size = Math.min(1, g.traits.size);
}

/** Structural mutation: perturb weights/toggles, add connection, add node, add/remove delta input, remove connection/node, genes.
 *  `scale` is the parent's evolvable mutation level: 1 = the historical rates,
 *  0 = no mutation at all (the caller returns a clone), 2 = double rates/SDs.
 *  The archive refresh alone requests 4x; probabilities saturate at 100%. */
export function mutateGenome(g: Genome, rng: Rng, tracker: InnovationTracker, scale = 1): void {
  if (scale <= 0) return;
  const s = Math.min(4, scale);
  const prob = (p: number): number => Math.min(1, p * s);
  for (const c of g.connections) {
    if (rng.next() < prob(WEIGHT_PERTURB_PROB)) {
      c.weight = clamp(c.weight + rng.gauss(0, WEIGHT_PERTURB_SD * s), -4, 4);
    }
    if (rng.next() < prob(ENABLE_TOGGLE_PROB)) c.enabled = !c.enabled;
  }
  for (const n of g.nodes) {
    if (n.type !== 'input') n.bias += rng.gauss(0, BIAS_MUTATE_SD * s);
  }
  if (rng.next() < prob(ADD_CONNECTION_PROB)) addConnection(g, rng, tracker);
  if (rng.next() < prob(ADD_NODE_PROB)) addNode(g, rng, tracker);
  if (rng.next() < prob(ADD_DELTA_INPUT_PROB)) addDeltaInput(g, rng, tracker);
  if (rng.next() < prob(REMOVE_CONNECTION_PROB)) removeConnection(g, rng);
  if (rng.next() < prob(REMOVE_NODE_PROB)) removeInputOrOutput(g, rng);
  if (g.type === 'fish') tracker.onFishMutation?.(g, rng, s);
  for (const k of g.type === 'fish' ? TRAIT_KEYS : FLORA_TRAIT_KEYS) {
    if (k === 'camouflage' || k === 'perception') continue;
    if (rng.next() < prob(GENE_MUTATE_PROB)) {
      const delta = rng.gauss(0, GENE_MUTATE_SD * s);
      if (k === 'size' && g.type === 'fish') {
        // Keep mutations meaningful even after a lineage outgrows the founders.
        g.traits.size = Math.max(0, g.traits.size + delta * Math.max(1, g.traits.size));
      } else {
        g.traits[k] = clamp((g.traits[k] ?? 0.5) + delta, 0, 1);
      }
    }
    // Keep the historical random stream for later genes without storing a trait.
    if (k === 'biteForce' && rng.next() < prob(GENE_MUTATE_PROB)) rng.gauss(0, GENE_MUTATE_SD * s);
  }
  // Also catch oversized sources when this pass did not roll a size change.
  if (s === 4) limitRefreshSize(g);
  for (const k of APPEARANCE_KEYS) {
    if (rng.next() < prob(GENE_MUTATE_PROB)) {
      // the optional anchor gene (pre-round-19 hand-built genomes) mutates
      // from its default midpoint
      g.appearance[k] = clamp((g.appearance[k] ?? 0.5) + rng.gauss(0, GENE_MUTATE_SD * s), 0, 1);
    }
  }
  if (g.type === 'fish') for (const k of ['camouflage', 'perception'] as const) {
    if (rng.next() < prob(GENE_MUTATE_PROB)) {
      g.traits[k] = clamp((g.traits[k] ?? 0.5) + rng.gauss(0, GENE_MUTATE_SD * s), 0, 1);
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
  if (g.connections.length >= connectionLimit(g) || !g.nodes.length) return;
  const from = rng.pick(g.nodes);
  const to = rng.pick(g.nodes);
  if (from.id === to.id) return;
  if (to.type === 'input') return; // inputs are pure sources: no incoming edges
  if (from.type === 'output' && (to.type === 'output' || isMotorGenome(g))) return;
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
  if (g.connections.length + 2 > connectionLimit(g)) return;
  if (g.type === 'fish' ? g.nodes.filter(n => n.type === 'hidden' && n.id >= HIDDEN_ID_START).length >= FISH_HIDDEN_LIMIT : g.nodes.length >= MAX_NODES) return;
  const enabled = g.connections.filter((c) => c.enabled);
  if (enabled.length === 0) return;
  const old = rng.pick(enabled);
  // First free id from 1000 upward: never derive from maxId, which delta
  // input ids (10000+) would push past the hidden-id range.
  const used = new Set<number>(g.nodes.map((n) => n.id));
  let newId = HIDDEN_ID_START;
  while (used.has(newId)) newId++;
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

/**
 * Add one evolvable delta input: node {id: 10000+i, type: 'input'} for a
 * sensor index i not yet represented, wired with one enabled connection to a
 * random non-input node. The fresh node has no outgoing edges, so the new
 * edge cannot close a cycle; aborts when a cap, the free-sensor list, or the
 * non-input target list is empty.
 */
function addDeltaInput(g: Genome, rng: Rng, tracker: InnovationTracker): void {
  if (g.connections.length >= connectionLimit(g)) return;
  if (g.type === 'fish' ? g.nodes.filter(n => n.id >= DELTA_INPUT_ID_START).length >= FISH_DELTA_LIMIT : g.nodes.length >= MAX_NODES) return;
  const io = g.type === 'fish' && !isMotorGenome(g) ? LEGACY_FISH_IO : IO[g.type];
  const existing = new Set<number>(g.nodes.map((n) => n.id));
  const free: number[] = [];
  for (let i = 0; i < io.inputs; i++) {
    if (!existing.has(DELTA_INPUT_ID_START + i)) free.push(i);
  }
  if (free.length === 0) return;
  const targets = g.nodes.filter((n) => n.type !== 'input');
  if (targets.length === 0) return;
  const id = DELTA_INPUT_ID_START + rng.pick(free);
  const node: NodeGene = { id, type: 'input', bias: rng.gauss(0, 0.3) };
  let at = 0;
  while (at < g.nodes.length && g.nodes[at].id < id) at++;
  g.nodes.splice(at, 0, node); // keep the node list sorted by id
  const to = rng.pick(targets);
  g.connections.push({
    innovation: innovationFor(tracker, id, to.id),
    from: id,
    to: to.id,
    weight: clamp(rng.gauss(0, 1), -4, 4),
    enabled: true,
  });
}

/** Remove one random connection gene; no-op when there are none. */
function removeConnection(g: Genome, rng: Rng): void {
  if (g.connections.length === 0) return;
  g.connections.splice(rng.int(0, g.connections.length - 1), 1);
}

/**
 * Remove one random input or output node (delta inputs included; hidden nodes
 * are not touched here) plus every incident connection; no-op when none exist.
 */
function removeInputOrOutput(g: Genome, rng: Rng): void {
  // Keep the six outputs and all gate triplets intact. Their connections
  // and biases remain mutable, including the ability to silence a channel.
  const motors = isMotorGenome(g);
  const removable = g.nodes.filter(n => motors
    ? n.type === 'input' && (n.id >= DELTA_INPUT_ID_START || inputIndex('fish', n.id) < POSITION_START)
    : n.type === 'input' || n.type === 'output');
  if (removable.length === 0) return;
  const victim = rng.pick(removable);
  g.nodes.splice(g.nodes.indexOf(victim), 1);
  g.connections = g.connections.filter((c) => c.from !== victim.id && c.to !== victim.id);
}
