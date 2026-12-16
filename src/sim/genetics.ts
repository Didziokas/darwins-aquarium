import type { CreatureKind } from '../core/types';
import type { Genome, InnovationTracker } from './genome';
import { IO, innovationFor, outputStart, randomGenome } from './genome';
import { cloneGenome } from './genome';
import type { Rng } from '../core/rng';
import { mutateGenome } from './brain/mutation';
import { crossoverGenomes } from './brain/crossover';
import { compatibilityDistance } from './brain/species';

export { cloneGenome };
export { mutateGenome };
export { crossoverGenomes };
export { compatibilityDistance };

/** Parent mutation gene -> mutation-pass scale: 0 -> 0, 0.5 -> 1 (historical), 1 -> 2. */
export function mutationScale(mutation: number): number {
  return Math.min(2, Math.max(0, 2 * mutation));
}

/**
 * Build a newborn genome: sexual crossover against `mate` (parent is the fitter
 * argument) or an asexual clone, then mutate. The child starts with speciesId 0
 * so the species registry re-clusters it at spawn.
 *
 * The spawning parent's `mutation` gene scales the whole mutation pass:
 * 0.5 is the historical 1x rate, 1 is 2x, and 0 returns an exact parent clone
 * (no crossover, no mutation) — the "all children clones" setting.
 */
export function offspringGenome(
  parent: Genome,
  mate: Genome | null,
  rng: Rng,
  tracker: InnovationTracker,
): Genome {
  const mutation = Math.min(1, Math.max(0, parent.traits.mutation ?? 0.5));
  if (mutation <= 0) return cloneGenome(parent);
  const g = mate !== null ? crossoverGenomes(parent, mate, rng, tracker) : cloneGenome(parent);
  g.speciesId = 0;
  mutateGenome(g, rng, tracker, mutationScale(mutation));
  return g;
}

// ---- bootstrap priors ------------------------------------------------------
//
// Hand-built "instinct" edges so freshly spawned creatures behave sensibly
// before evolution shapes them. Node ids follow IO: fish inputs 1..25
// (visFood, visPredator, visCover, visCoral, visMate, bearFood, bearPredator,
// bearCover, bearCoral, bearMate, energyFrac, ageFrac, ambientDensity,
// localToxicity, neighborDensity, hiding, visSimilar, edgeProximity,
// plantDx, plantDy, coralDx, coralDy, depth, seedDx, seedDy), outputs 26..35;
// plant inputs 1..8 (lightCrown, energyFrac, sizeFrac, crowding,
// ambientToxicity, fishProximity, fishDensity, coralProximity), outputs 9..12;
// coral inputs 1..5, outputs 6..8 in IO order.

interface PriorEdge { from: number; to: number; weight: number }

const FISH_PRIORS: PriorEdge[] = [
  { from: 1, to: 26, weight: 2.5 },   // visFood -> thrust
  { from: 6, to: 27, weight: 2.5 },   // bearFood -> turn
  { from: 1, to: 28, weight: 3.0 },   // visFood -> bite
  { from: 2, to: 26, weight: -1.5 },  // visPredator -> thrust
  { from: 7, to: 27, weight: -1.0 },  // bearPredator -> turn
  { from: 11, to: 29, weight: 1.5 },  // energyFrac -> reproduce
  { from: 3, to: 30, weight: 1.0 },   // visCover -> seekHide
  { from: 16, to: 26, weight: -0.8 }, // hiding -> thrust
  { from: 13, to: 26, weight: 0.15 }, // ambientDensity -> thrust (tuned down: was 0.5, pure idle burn)
  { from: 24, to: 26, weight: 1.0 },  // seedDx -> thrust (seeds are food: steer toward them)
  { from: 1, to: 31, weight: 0.4 },   // visFood -> seekDragonfly (weak: chasing
  // burns quadratic movement energy, so seeking stays opt-in — prepopulation
  // injects one strong surface-feeder candidate per archive)
  { from: 1, to: 32, weight: 0.4 },   // visFood -> seekPrey (weak, same reason:
  // seeking burns movement energy and competes with the other outputs; the
  // kill itself auto-bites inside bite range once the seek locks on)
  { from: 3, to: 33, weight: 0.15 },  // visCover -> seekPlant (trace only:
  // default-on grazing collapsed the plant stands; evolution/elites discover
  // plant seeking from here — plant eating still needs the bite output)
  { from: 24, to: 34, weight: 0.15 }, // seedDx -> seekSeed (trace only, same
  // reason; seeds are still eaten passively on overlap without the output)
  { from: 11, to: 35, weight: -1.5 }, // energyFrac -> seekBodies
];
const PLANT_PRIORS: PriorEdge[] = [
  { from: 1, to: 9, weight: 2.0 },   // lightCrown -> grow (strong: floor light is
  // ~0.125 after depth attenuation, so sprouts must push hard to escape the canopy)
  { from: 2, to: 10, weight: 1.5 },  // energyFrac -> reproduce
  { from: 4, to: 10, weight: -0.8 }, // crowding -> reproduce
  { from: 5, to: 11, weight: 1.0 },  // ambientToxicity -> toxin
  // Round-19 symbiosis sensors (weak instincts; 0 input = no faunal stimulus):
  { from: 6, to: 11, weight: 0.6 },  // fishProximity -> toxin (a fish at the
  // stem is usually a grazer: defend when touched)
  { from: 7, to: 12, weight: 1.2 },  // fishDensity -> dropSeed (many fish
  // nearby means eager dispersers: release a seed into the traffic; weight
  // raised from 0.6 after the round-19 seed-vs-spore probe measured spores
  // outnumbering planted seeds ~10:1 with the weaker prior — the spore path
  // has the strong reproduce prior and bias, so the seed instinct needs the
  // louder voice to make fish-carried dispersal the default fish-on strategy)
  { from: 8, to: 9, weight: -0.3 },  // coralProximity -> grow (stinging
  // neighbor on the shared ground: do not grow into it)
];
const CORAL_PRIORS: PriorEdge[] = [
  { from: 1, to: 6, weight: 1.2 },   // ambientDensity -> grow
  { from: 2, to: 7, weight: 1.5 },   // energyFrac -> spawnLarvae
  { from: 5, to: 8, weight: 1.0 },   // nearbyFish -> stingPulse
  { from: 4, to: 6, weight: -0.5 },  // crowding -> grow
];

const BOOTSTRAP_RANDOM_SHARE = 0.3; // fraction of purely random genomes for diversity
const PRIOR_NOISE_SD = 0.15;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Genome for user/manual spawns and maintenance reseeding: a random genome,
 * but 70% of the time overlaid with the species priors (each prior weight plus
 * gauss(0, 0.4) noise, added onto an existing same-key edge or inserted as a
 * new enabled one). Every output node is guaranteed at least one connection.
 */
export function bootstrapGenome(
  type: CreatureKind,
  rng: Rng,
  tracker: InnovationTracker,
): Genome {
  const g = randomGenome(type, rng, tracker);
  if (rng.next() < BOOTSTRAP_RANDOM_SHARE) return g;
  // survivable trait priors for spawned genomes (the 30% random share stays
  // uniform for diversity/selection); diet near neutral (see TraitGenes.diet)
  if (type === 'fish') {
    g.traits.diet = clamp(0.5 + rng.gauss(0, 0.1), 0, 1);
    // fish carry no toxin (the trait is inert for fish; plants/corals keep it)
    g.traits.toxicity = 0;
    g.traits.resistance = clamp(0.12 + rng.gauss(0, 0.05), 0, 1);
    g.traits.biteForce = clamp(0.3 + rng.gauss(0, 0.1), 0, 1);
  } else if (type === 'plant') {
    g.traits.toxicity = clamp(0.05 + rng.gauss(0, 0.03), 0, 1);
  } else {
    g.traits.toxicity = clamp(0.1 + rng.gauss(0, 0.05), 0, 1);
  }
  const priors = type === 'fish' ? FISH_PRIORS : type === 'plant' ? PLANT_PRIORS : CORAL_PRIORS;
  for (const p of priors) {
    const w = clamp(p.weight + rng.gauss(0, PRIOR_NOISE_SD), -4, 4);
    let conn: typeof g.connections[number] | undefined;
    for (const c of g.connections) {
      if (c.from === p.from && c.to === p.to) {
        conn = c;
        break;
      }
    }
    if (conn) {
      conn.weight = clamp(conn.weight + w, -4, 4);
    } else {
      g.connections.push({
        innovation: innovationFor(tracker, p.from, p.to),
        from: p.from, to: p.to, weight: w, enabled: true,
      });
    }
  }
  const io = IO[type];
  if (type === 'fish') {
    // baseline forward motion: the thrust output node gets a positive bias so
    // bootstrapped fish swim even with no food stimulus; other outputs untouched
    for (const node of g.nodes) {
      if (node.id === outputStart(type)) {
        node.bias = 0.6;
      }
      if (node.id === 35) node.bias = 0.8;
    }
  }
  if (type === 'coral') {
    // baseline larvae drive: without a positive bias most descendants never
    // cross the output threshold (the energyFrac prior alone needs ~0.37), so
    // the reef cannot recover from founder age-deaths and oscillates at the
    // maintenance floor (no-fish boom-bust robustness pass)
    for (const node of g.nodes) {
      if (node.id === io.inputs + 1 + 1) {
        node.bias = 0.35;
        break;
      }
    }
  }
  if (type === 'plant') {
    // baseline grow + spore drive: floor light attenuates to ~0.125, so the
    // lightCrown prior alone rarely fires grow for sprouts (they starve under
    // the canopy), and the energyFrac prior needs ~0.37 energy at zero
    // crowding to fire spores — stands then cannot replace age-deaths
    // (no-fish boom-bust robustness pass)
    for (const node of g.nodes) {
      if (node.id === io.inputs + 1 + 0) {
        node.bias = 0.35;
        break;
      }
    }
    for (const node of g.nodes) {
      if (node.id === io.inputs + 1 + 1) {
        node.bias = 0.35;
        break;
      }
    }
  }
  const reachable = new Set<number>();
  for (const c of g.connections) {
    if (c.enabled) reachable.add(c.to);
  }
  for (let i = 0; i < io.outputs; i++) {
    const outId = outputStart(type) + i;
    if (!reachable.has(outId)) {
      g.connections.push({
        innovation: innovationFor(tracker, 1, outId),
        from: 1, to: outId, weight: clamp(rng.gauss(0, 1), -4, 4), enabled: true,
      });
    }
  }
  return g;
}

/**
 * Kin test over the fish lineage lists (own id at index 0, then parent,
 * grandparent, ... capped at 10 ancestors): two fish are related when any
 * shared ancestor sits within `maxGen` generations of both — i.e. depth
 * i in a's lineage + depth j in b's lineage <= maxGen (direct parent/child = 1,
 * siblings = 2, first cousins = 4). Allocation-free; lineage length <= 11.
 */
export function relatedWithin(
  a: { lineage: number[] },
  b: { lineage: number[] },
  maxGen = 10,
): boolean {
  for (let i = 0; i < a.lineage.length; i++) {
    const id = a.lineage[i];
    for (let j = 0; j < b.lineage.length; j++) {
      if (b.lineage[j] === id && i + j <= maxGen) return true;
    }
  }
  return false;
}
