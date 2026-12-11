/**
 * Frame pickers mapping wall-clock time plus a per-entity phase to a sprite
 * frame index. Pure and deterministic.
 */

/** Fish: 4-frame swim cycle. swimPhase offsets entities (e.g. id-derived) and may include accumulated swim distance so faster fish flap faster. */
export function fishFrame(t: number, swimPhase: number): number {
  return mod(Math.floor(t * 8 + swimPhase), 4);
}

/** Plants: 3-frame sway cycle (slower than the swim cycle). */
export function plantFrame(t: number, phase: number): number {
  return mod(Math.floor(t * 2 + phase), 3);
}

/** Corals: 3-frame pulse cycle. */
export function coralFrame(t: number, phase: number): number {
  return mod(Math.floor(t * 3 + phase), 3);
}

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}
