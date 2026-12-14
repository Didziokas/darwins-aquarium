/**
 * Spawn-mode tools: a button grid (select, creatures, food,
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
  { mode: 'remove-vent', label: 'remove vent' },
];

export interface ToolEnv {
  getWorld(): World;
  /** Genome of the currently selected creature, or null when nothing fits. */
  getSelectedGenome(): Genome | null;
  notify(message: string): void;
}

export interface ToolHandle {
  getMode(): ToolMode;
  /** Apply the active tool at tank coordinates (x, y). */
  spawnAt(x: number, y: number, tolerance?: number): void;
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
export function pickCreatureAt(world: World, x: number, y: number, tolerance = 0): number {
  let bestId = -1;
  let bestD = Infinity;
  const consider = (id: number, distSq: number, radius: number): void => {
    if (distSq <= Math.max(radius, tolerance) ** 2 && distSq < bestD) {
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
  panel.innerHTML = '<div class="panel-title">Tank tools</div><p>Choose a tool, then tap the tank. Plants, corals and vents settle on the floor.</p>';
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
  panel.insertAdjacentHTML('beforeend', '<p>To clone, select a creature first and choose its type above.</p>');
  root.appendChild(panel);

  function refreshActive(): void {
    for (const { mode, button } of buttons) {
      button.classList.toggle('active', mode === active);
      button.setAttribute('aria-pressed', String(mode === active));
    }
  }

  function refreshToggle(): void {
    randomBtn.classList.toggle('active', !cloneMode);
    cloneBtn.classList.toggle('active', cloneMode);
    randomBtn.setAttribute('aria-pressed', String(!cloneMode));
    cloneBtn.setAttribute('aria-pressed', String(cloneMode));
  }
  refreshActive();
  refreshToggle();

  return {
    getMode: () => active,
    spawnAt(x: number, y: number, tolerance = 0): void {
      const world = env.getWorld();
      const { config } = world;
      if ((active === 'plant' || active === 'coral') && world.ventAtAnchor(x)) {
        return env.notify('Choose a spot clear of the vent.');
      }
      if ((active === 'fish' && world.fish.length >= config.maxFish)
        || (active === 'plant' && world.plants.length >= config.maxPlants)
        || (active === 'coral' && world.corals.length >= config.maxCorals)
        || ((active === 'dragonfly' || active === 'worm') && world.foods.length >= config.maxFoods)) {
        return env.notify('Population limit reached. Adjust it under World.');
      }
      let genome: Genome | undefined;
      if (cloneMode && (active === 'fish' || active === 'plant' || active === 'coral')) {
        const selected = env.getSelectedGenome();
        if (selected?.type !== active) return env.notify(`Select a ${active} to clone first.`);
        genome = cloneGenome(selected);
      }
      switch (active) {
        case 'select':
          return; // selection is handled by the click dispatcher in main.ts
        case 'fish':
          world.spawnFish(x, y, genome);
          return;
        case 'plant':
          world.spawnPlant(x, WORLD_H, genome);
          return;
        case 'coral':
          world.spawnCoral(x, WORLD_H, genome);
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
          let bestD = Math.max(17, tolerance);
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
