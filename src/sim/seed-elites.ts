import raw from './seed-elites.json';
import type { Genome } from './genome';

/** One baked elite: the evolved genome and the score it earned in the offline
 *  observation world (0 for a designed founder that never lived). */
export interface SeedEliteEntry {
  score: number;
  genome: Genome;
}

/**
 * Offline-evolved startup hall of fame (round 21). The JSON is produced by the
 * throwaway generator under `tmp/round21/` and bundled by Vite; the runtime
 * never evolves these — it only admits them into the elite archives, so the
 * first generation already knows how to graze, hide, hunt, seed and build reef.
 *
 * `fish` is indexed by diet bin (0 herbivore <0.33, 1 omnivore <=0.67,
 * 2 carnivore). Every baked genome has speciesId 0 and connection innovation
 * numbers >= 100000, which the runtime mutation tracker (starting at 0) can
 * never mint, so crossover cannot false-match a baked edge.
 */
export interface SeedEliteData {
  version: number;
  fish: [SeedEliteEntry[], SeedEliteEntry[], SeedEliteEntry[]];
  plants: SeedEliteEntry[];
  corals: SeedEliteEntry[];
}

const data = raw as unknown as SeedEliteData;

function entries(value: unknown): SeedEliteEntry[] {
  if (!Array.isArray(value)) return [];
  const out: SeedEliteEntry[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const e = item as { score?: unknown; genome?: unknown };
    if (!e.genome || typeof e.genome !== 'object') continue;
    out.push({
      score: typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : 0,
      genome: e.genome as Genome,
    });
  }
  return out;
}

export const SEED_ELITES: SeedEliteData = {
  version: typeof data.version === 'number' ? data.version : 1,
  fish: [
    entries(data.fish?.[0]),
    entries(data.fish?.[1]),
    entries(data.fish?.[2]),
  ],
  plants: entries(data.plants),
  corals: entries(data.corals),
};
