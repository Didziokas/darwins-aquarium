/**
 * Spawn-mode tools: a bottom-center button strip (select, creatures, food,
 * vents) plus a random-genome vs clone-selected toggle. Click dispatch lives
 * in main.ts; this module only decides what a click at (x, y) does.
 */
import { WORLD_H } from '../core/config';
import type { Genome } from '../sim/genome';
import { cloneGenome } from '../sim/genetics';
import type { World } from '../sim/world';

export type ToolMode = 'select' | 'fish' | 'plant' | 'coral' | 'worm' | 'dragonfly' | 'vent' | 'remove-vent';

const MODES: readonly { mode: ToolMode; label: string }[] = [
  { mode: 'select', label: 'select' },
  { mode: 'fish', label: 'fish' },
  { mode: 'plant', label: 'plant' },
  { mode: 'coral', label: 'coral' },
  { mode: 'worm', label: 'worm' },
  { mode: 'dragonfly', label: 'dragonfly' },
  { mode: 'vent', label: 'vent' },
  { mode: 'remove-vent', label: 'del vent' },
];

export interface ToolEnv {
  getWorld(): World;
  /** Genome of the currently selected creature, or null when nothing fits. */
  getSelectedGenome(): Genome | null;
}

export interface ToolHandle {
  getMode(): ToolMode;
  /** Apply the active tool at tank coordinates (x, y). */
  spawnAt(x: number, y: number): void;
}

/** World-px tolerance around a plant's stem that still counts as a click on it. */
const PLANT_HIT_TOLERANCE = 8;

/** Squared distance from a point to the segment (x0,y0)-(x1,y1). */
function distSqToSegment(
  px: number, py: number, x0: number, y0: number, x1: number, y1: number,
): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq > 0 ? ((px - x0) * dx + (py - y0) * dy) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = x0 + t * dx;
  const cy = y0 + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/**
 * Creature under a tank click, or -1 for empty water. Fish and corals use a
 * point-radius test; a plant is its whole rooted stem, so its root, middle and
 * crown all select it.
 */
export function pickCreatureAt(world: World, x: number, y: number): number {
  let bestId = -1;
  let bestD = Infinity;
  const consider = (id: number, distSq: number, radius: number): void => {
    if (distSq <= radius * radius && distSq < bestD) {
      bestD = distSq;
      bestId = id;
    }
  };
  for (const f of world.fish) {
    consider(f.id, (x - f.x) ** 2 + (y - f.y) ** 2, f.size);
  }
  for (const p of world.plants) {
    consider(p.id, distSqToSegment(x, y, p.x, p.y, p.x, p.y - p.height), PLANT_HIT_TOLERANCE);
  }
  for (const c of world.corals) {
    consider(c.id, (x - c.x) ** 2 + (y - c.y) ** 2, c.size);
  }
  return bestId;
}

export function mountTools(root: HTMLElement, env: ToolEnv): ToolHandle {
  const panel = document.createElement('div');
  panel.className = 'panel tools-panel';
  const row = document.createElement('div');
  row.className = 'toolbar-row';
  panel.appendChild(row);

  let active: ToolMode = 'select';
  const buttons = MODES.map(({ mode, label }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', () => {
      active = mode;
      refreshActive();
    });
    row.appendChild(b);
    return { mode, button: b };
  });

  const toggleRow = document.createElement('div');
  toggleRow.className = 'toolbar-row';
  const randomBtn = document.createElement('button');
  randomBtn.type = 'button';
  randomBtn.textContent = 'random genome';
  const cloneBtn = document.createElement('button');
  cloneBtn.type = 'button';
  cloneBtn.textContent = 'clone selected';
  let cloneMode = false;
  randomBtn.addEventListener('click', () => {
    cloneMode = false;
    refreshToggle();
  });
  cloneBtn.addEventListener('click', () => {
    cloneMode = true;
    refreshToggle();
  });
  toggleRow.appendChild(randomBtn);
  toggleRow.appendChild(cloneBtn);
  panel.appendChild(toggleRow);
  root.appendChild(panel);

  function refreshActive(): void {
    for (const { mode, button } of buttons) {
      button.classList.toggle('active', mode === active);
    }
  }

  function refreshToggle(): void {
    randomBtn.classList.toggle('active', !cloneMode);
    cloneBtn.classList.toggle('active', cloneMode);
  }
  refreshActive();
  refreshToggle();

  /** Genome for a creature spawn: exact clone of the selection when clone
   *  mode matches the kind, otherwise undefined (world rolls a random genome). */
  function pickGenome(kind: 'fish' | 'plant' | 'coral'): Genome | undefined {
    if (!cloneMode) return undefined;
    const sel = env.getSelectedGenome();
    if (!sel || sel.type !== kind) return undefined;
    return cloneGenome(sel);
  }

  return {
    getMode: () => active,
    spawnAt(x: number, y: number): void {
      const world = env.getWorld();
      switch (active) {
        case 'select':
          return; // selection is handled by the click dispatcher in main.ts
        case 'fish':
          world.spawnFish(x, y, pickGenome('fish'));
          return;
        case 'plant':
          world.spawnPlant(x, WORLD_H, pickGenome('plant'));
          return;
        case 'coral':
          world.spawnCoral(x, WORLD_H, pickGenome('coral'));
          return;
        case 'worm':
          world.spawnWorm(x, y);
          return;
        case 'dragonfly':
          world.spawnDragonfly(x, y);
          return;
        case 'vent':
          world.addVent(x);
          return;
        case 'remove-vent': {
          let best: number | null = null;
          let bestD = 17; // generous grab radius around the vent mouth
          for (const v of world.vents) {
            const d = Math.abs(v.x - x);
            if (d < bestD) {
              bestD = d;
              best = v.id;
            }
          }
          if (best !== null) world.removeVent(best);
          return;
        }
      }
    },
  };
}
