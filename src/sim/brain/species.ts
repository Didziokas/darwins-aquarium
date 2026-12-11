import type { CreatureKind } from '../../core/types';
import type { Genome } from '../genome';

/** One row of the species roster for the UI. */
export interface SpeciesRosterEntry {
  id: number; count: number; avgHue: number;
  type: CreatureKind; // species are type-specific: taken from the representative genome
}

export const COMPATIBILITY_THRESHOLD = 3.0;
const WEIGHT_DIFF_FACTOR = 0.4;

/**
 * NEAT compatibility distance: excess + disjoint + 0.4 * average weight
 * difference over matching innovations, normalized by the larger connection-gene
 * count (at least 1). Genomes of different kinds are infinitely far apart.
 */
export function compatibilityDistance(a: Genome, b: Genome): number {
  if (a.type !== b.type) return Infinity;
  const ma = new Map<number, number>();
  const mb = new Map<number, number>();
  let maxA = -Infinity;
  let maxB = -Infinity;
  for (const c of a.connections) {
    if (!ma.has(c.innovation)) ma.set(c.innovation, c.weight);
    if (c.innovation > maxA) maxA = c.innovation;
  }
  for (const c of b.connections) {
    if (!mb.has(c.innovation)) mb.set(c.innovation, c.weight);
    if (c.innovation > maxB) maxB = c.innovation;
  }
  const maxCommon = Math.min(maxA, maxB);
  let disjoint = 0;
  let excess = 0;
  for (const [inn] of ma) {
    if (!mb.has(inn)) {
      if (inn > maxCommon) excess++;
      else disjoint++;
    }
  }
  for (const [inn] of mb) {
    if (!ma.has(inn)) {
      if (inn > maxCommon) excess++;
      else disjoint++;
    }
  }
  let diffSum = 0;
  let matched = 0;
  for (const [inn, wa] of ma) {
    const wb = mb.get(inn);
    if (wb !== undefined) {
      diffSum += Math.abs(wa - wb);
      matched++;
    }
  }
  const avgDiff = matched > 0 ? diffSum / matched : 0;
  const genes = Math.max(1, Math.max(a.connections.length, b.connections.length));
  return (disjoint + excess + WEIGHT_DIFF_FACTOR * avgDiff) / genes;
}

/**
 * Species registry: assigns each genome a speciesId by compatibility against
 * per-species representative genomes. Deterministic — species ids are handed
 * out in discovery order and compared in ascending id order. `assign` is
 * idempotent: a genome with speciesId > 0 is never re-clustered.
 */
export class SpeciesRegistry {
  private nextId = 1;
  private reps = new Map<number, Genome>();
  private members = new Map<number, Genome[]>();

  /** Assign a species id to `genome` (mutates genome.speciesId) and return it. */
  assign(genome: Genome): number {
    if (genome.speciesId > 0) return genome.speciesId;
    let bestId = 0;
    let bestDist = Infinity;
    for (const [id, rep] of this.reps) {
      if (rep.type !== genome.type) continue;
      const d = compatibilityDistance(rep, genome);
      if (d < bestDist) {
        bestDist = d;
        bestId = id;
      }
    }
    if (bestId !== 0 && bestDist < COMPATIBILITY_THRESHOLD) {
      genome.speciesId = bestId;
      this.members.get(bestId)!.push(genome);
      return bestId;
    }
    const id = this.nextId++;
    this.reps.set(id, genome);
    this.members.set(id, [genome]);
    genome.speciesId = id;
    return id;
  }

  /**
   * Roster rows in ascending species id. If `alive` is given, member references
   * no longer alive are dropped first and species left without members are
   * retired (their ids are never reused).
   */
  roster(alive?: readonly Genome[]): SpeciesRosterEntry[] {
    if (alive) {
      const keep = new Set<Genome>(alive);
      for (const [id, mems] of this.members) {
        const kept = mems.filter((m) => keep.has(m));
        if (kept.length === 0) {
          this.members.delete(id);
          this.reps.delete(id);
        } else if (kept.length !== mems.length) {
          this.members.set(id, kept);
        }
      }
    }
    const entries: SpeciesRosterEntry[] = [];
    const ids = [...this.members.keys()].sort((x, y) => x - y);
    for (const id of ids) {
      const mems = this.members.get(id)!;
      let hueSum = 0;
      for (const m of mems) hueSum += m.appearance.hue;
      entries.push({
        id,
        count: mems.length,
        avgHue: mems.length > 0 ? hueSum / mems.length : 0,
        type: this.reps.get(id)!.type,
      });
    }
    return entries;
  }
}
