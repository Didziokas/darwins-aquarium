import type { Fish } from '../core/types';
import { TICK_HZ } from '../core/config';
import { relatedWithin } from './genetics';

export const CREDIT_TICKS = 5 * TICK_HZ;
export const PREY_FOCUS_TICKS = 3 * TICK_HZ;
export const OMNIVORE_FISH_EFFICIENCY = 0.65;
/** Fractions of adult capacity. Only a live kill can recover the full reserve. */
export const TISSUE_CAP = 1.5;
export const CORPSE_TISSUE_CAP = 0.75;
const TISSUE_SHARE = 0.2;

/** Only positive, non-scavenged meal proceeds can build tissue. Costs have
 * already been charged; return the part of the transfer still spendable. */
export function fundTissue(f: Fish, transfer: number, paidCost: number): number {
  const capacity = TISSUE_CAP * f.maxEnergy;
  const room = capacity - f.tissueEnergy;
  if (room <= 0 || transfer <= paidCost) return transfer;
  const deposit = Math.min(room, TISSUE_SHARE * (transfer - paidCost));
  // Avoid rounding the final addition above the limit checked on save/load.
  f.tissueEnergy = Math.min(capacity, f.tissueEnergy + deposit);
  return transfer - deposit;
}

/** Omnivores pay 10% more than herbivores for the same plant mouthful. */
export function grazingCost(f: Fish, attempt: number): number {
  return f.genome.traits.diet > 0.33 ? attempt * 1.1 : attempt;
}

/** Ordinary bite reach, extended to the flank of larger targets. */
export function fishReach(size: number, preySize: number): number {
  return size * 0.8 + 4 + Math.max(0, preySize - size) * 0.5;
}

/** Time to process a mouthful. Small jaws cycle faster; a powerful bite
 * needs more recovery. A quarter-length snack can be followed next tick. */
export function feedingTicks(f: Fish, mealSize: number): number {
  const ratio = mealSize / Math.max(1, f.size);
  if (ratio <= 0.25) return 1;
  const cycle = (14 + 8 * f.genome.traits.biteForce) * Math.sqrt(f.size / 30);
  return Math.max(2, Math.round(cycle * Math.min(1.5, ratio * ratio)));
}

/** Preserve the half-fed threshold. Empty to full now spans 37.5–87.5% of
 * size-based tolerance, so one large meal gives less protection. */
export function healthThreshold(f: Fish): number {
  const frac = Math.min(1, Math.max(0, f.energy / f.maxEnergy));
  return (8 + 1.5 * f.size) * (0.375 + 0.5 * frac);
}

/** Credit actual damage, so overkill cannot steal a disproportionate share. */
export function wound(attacker: Fish, prey: Fish, tick: number): void {
  const damage = (2 + 8 * attacker.genome.traits.biteForce) * (1 + attacker.size / 32);
  const remaining = healthThreshold(prey) - prey.wounds;
  if (remaining <= 0) return;
  prey.wounds += damage;
  prey.lastBiterId = attacker.id;
  prey.lastBiteTick = tick;
  const bites = prey.bites ??= [];
  // Keep the five-second window per hit, even if the same fish bites again.
  let expired = 0;
  while (expired < bites.length && tick - bites[expired].tick > CREDIT_TICKS) expired++;
  if (expired) bites.splice(0, expired);
  bites.push({ id: attacker.id, tick, damage: Math.min(damage, remaining) });
}

/** A nonlethal bite takes a small meal out of the victim's actual reserves.
 * It cannot drain the entire fish or pay twice for a fatal bite. */
export function biteMeal(attacker: Fish, prey: Fish, cost: number): number {
  if (attacker.genome.traits.diet <= 0.33 || relatedWithin(attacker, prey)
    || prey.wounds >= healthThreshold(prey)) return 0;
  const efficiency = attacker.genome.traits.diet <= 0.67 ? OMNIVORE_FISH_EFFICIENCY : 1;
  return Math.min(prey.energy * 0.045, cost * 1.35) * efficiency;
}

/** The complementary share goes to the water once, regardless of how many
 * hunters share the kill. Never pay out unfunded body capacity. */
export function killStoreShare(prey: Fish): number {
  return prey.genome.traits.diet <= 0.33 ? 0.75 : 0.5;
}

/** Share funded tissue and the edible stores among recent living non-kin fish eaters. */
export function shareKill(
  prey: Fish, tick: number, living: ReadonlyMap<number, Fish>,
  award: (f: Fish, amount: number) => void,
): boolean {
  if (!prey.bites?.length) return false;
  const credits = new Map<Fish, number>();
  let total = 0;
  for (const hit of prey.bites) {
    if (tick - hit.tick > CREDIT_TICKS || hit.tick > tick) continue;
    const f = living.get(hit.id);
    if (!f || f === prey || f.genome.traits.diet <= 0.33 || relatedWithin(f, prey)) continue;
    credits.set(f, (credits.get(f) ?? 0) + hit.damage);
    total += hit.damage;
  }
  if (!total) return false;
  // Carnivore prey yield less stomach energy, but their earned tissue is
  // just as valuable as that of any other fish. Split a single funded pool.
  const stores = killStoreShare(prey) * Math.max(0, prey.energy);
  const pool = prey.tissueEnergy + (prey.genome.traits.diet > 0.67 ? stores * 0.5 : stores);
  for (const [f, damage] of credits) {
    const efficiency = f.genome.traits.diet <= 0.67 ? OMNIVORE_FISH_EFFICIENCY : 1;
    award(f, pool * (damage / total) * efficiency);
  }
  return true;
}
