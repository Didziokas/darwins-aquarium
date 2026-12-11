import type { Genome, InnovationTracker } from '../genome';
import type { Rng } from '../../core/rng';
import { cloneGenome } from '../genome';

/**
 * Matching-innovation crossover. `a` is the fitter parent: child nodes, traits
 * and appearance come from it. Connections with matching innovation numbers are
 * taken from either parent (enabled only if both are enabled, otherwise an
 * rng-chosen parent's enabled state); disjoint/excess connections come from the
 * fitter parent alone. The result never contains dangling edges (endpoints are
 * filtered against the copied node set) and starts unassigned (speciesId 0).
 */
export function crossoverGenomes(a: Genome, b: Genome, rng: Rng, tracker: InnovationTracker): Genome {
  void tracker;
  if (a.type !== b.type) return cloneGenome(a); // defensive: never mix kinds
  const bByInnovation = new Map<number, (typeof b.connections)[number]>();
  for (const c of b.connections) {
    if (!bByInnovation.has(c.innovation)) bByInnovation.set(c.innovation, c);
  }
  const nodes = a.nodes.map((n) => ({ ...n }));
  const nodeIds = new Set(nodes.map((n) => n.id));
  const connections = [];
  for (const ca of a.connections) {
    if (!nodeIds.has(ca.from) || !nodeIds.has(ca.to)) continue; // never dangling
    const cb = bByInnovation.get(ca.innovation);
    if (!cb) {
      connections.push({ ...ca }); // disjoint/excess: fitter parent only
      continue;
    }
    const src = rng.next() < 0.5 ? ca : cb;
    const enabled = ca.enabled && cb.enabled ? true : rng.next() < 0.5 ? ca.enabled : cb.enabled;
    connections.push({
      innovation: ca.innovation,
      from: ca.from,
      to: ca.to,
      weight: src.weight,
      enabled,
    });
  }
  return {
    type: a.type,
    nodes,
    connections,
    traits: { ...a.traits },
    appearance: { ...a.appearance },
    speciesId: 0,
  };
}
