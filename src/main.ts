/**
 * App entry: owns the fixed-step accumulator loop (speed 0/1/2/4/8), canvas
 * rendering, click selection/spawning, and mounting of the overlay UI panels.
 * The simulation itself lives in src/sim and stays deterministic; all wall
 * clock handling happens here.
 */
import { TICK_HZ, WORLD_H, WORLD_W } from './core/config';
import { World } from './sim/world';
import type { Genome } from './sim/genome';
import { render } from './render/renderer';
import { mountPanels } from './ui/panels';
import type { PanelHandle } from './ui/panels';
import { mountTools } from './ui/tools';
import type { ToolHandle } from './ui/tools';
import { findCreature, mountInspector } from './ui/inspector';
import type { InspectorHandle } from './ui/inspector';
import { mountCharts } from './ui/charts';
import type { ChartHandle } from './ui/charts';
import {
  deserializeWorld, downloadJson, loadWorld, readJsonFile,
  saveWorld, serializeWorld, startAutosave,
} from './ui/persistence';

const MAX_STEPS_PER_FRAME = 16;
const INITIAL_FISH = 30;
const INITIAL_PLANTS = 12;
const INITIAL_CORALS = 6;

const canvas = document.querySelector<HTMLCanvasElement>('#tank');
if (!canvas) throw new Error('missing #tank canvas');
// the 640x360 index.html attribute would clip the doubled tank; size the
// backing store from the world constants
canvas.width = WORLD_W;
canvas.height = WORLD_H;
const ctx = canvas.getContext('2d');
if (!ctx) throw new Error('2d context unavailable');
// Narrowed alias: hoisted function declarations below do not retain the
// null-guard narrowing above.
const g: CanvasRenderingContext2D = ctx;
ctx.imageSmoothingEnabled = false;

const uiRoot = document.querySelector<HTMLElement>('#ui');
if (!uiRoot) throw new Error('missing #ui overlay');

let world = new World(randomSeed());
let selectionId = -1;
let speed = 1;
let showNutrients = false;

populateInitial(world);

function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

/** Seed a fresh world with a starter population (the sim spawns none itself). */
function populateInitial(w: World): void {
  for (let i = 0; i < INITIAL_FISH; i++) {
    w.spawnFish(w.rng.float(40, WORLD_W - 40), w.rng.float(40, WORLD_H - 60));
  }
  for (let i = 0; i < INITIAL_PLANTS; i++) {
    w.spawnPlant(w.rng.float(20, WORLD_W - 20), WORLD_H);
  }
  for (let i = 0; i < INITIAL_CORALS; i++) {
    w.spawnCoral(w.rng.float(20, WORLD_W - 20), WORLD_H);
  }
}

function replaceWorld(next: World): void {
  world = next;
  selectionId = -1;
  charts.reset();
  panels.refresh();
}

// ---- overlay UI ------------------------------------------------------------

const panels: PanelHandle = mountPanels(uiRoot, () => world, {
  reseed(seed: number): void {
    replaceWorld(new World(seed));
    populateInitial(world);
    panels.refresh();
  },
  setSpeed(s: number): void {
    speed = s;
    panels.setSpeed(s);
  },
  save(): void {
    saveWorld(world);
  },
  load(): void {
    const loaded = loadWorld();
    if (loaded) {
      replaceWorld(loaded);
      panels.setSpeed(speed);
    }
  },
  exportFile(): void {
    downloadJson(serializeWorld(world), 'darwins-aquarium-' + world.tick + '.json');
  },
  importFile(file: File): void {
    void readJsonFile(file).then((text) => {
      try {
        replaceWorld(deserializeWorld(text));
        panels.setSpeed(speed);
      } catch (err) {
        console.warn('darwins-aquarium: import failed', err);
      }
    });
  },
  setNutrients(on: boolean): void {
    showNutrients = on;
  },
});
panels.setSpeed(speed);

const tools: ToolHandle = mountTools(uiRoot, {
  getWorld: () => world,
  getSelectedGenome(): Genome | null {
    return selectionId >= 0 ? findCreature(world, selectionId)?.genome ?? null : null;
  },
});

const inspector: InspectorHandle = mountInspector(uiRoot);
const charts: ChartHandle = mountCharts(uiRoot);

startAutosave(() => world);

// ---- canvas input ----------------------------------------------------------

canvas.addEventListener('pointerdown', (ev: PointerEvent) => {
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / WORLD_W;
  if (scale <= 0) return;
  const x = (ev.clientX - rect.left) / scale;
  const y = (ev.clientY - rect.top) / scale;
  if (tools.getMode() === 'select') {
    selectionId = pickEntity(x, y);
  } else {
    tools.spawnAt(x, y);
  }
});

/** Nearest fish/plant/coral within its own radius, or -1 to clear. */
function pickEntity(x: number, y: number): number {
  let bestId = -1;
  let bestD = Infinity;
  const consider = (id: number, cx: number, cy: number, radius: number): void => {
    const d = Math.hypot(x - cx, y - cy);
    if (d <= radius && d < bestD) {
      bestD = d;
      bestId = id;
    }
  };
  for (const f of world.fish) consider(f.id, f.x, f.y, f.size);
  // Plants are rooted at the floor with foliage up top: test both anchor points.
  for (const p of world.plants) {
    const r = Math.max(10, p.foliageRadius + 4);
    consider(p.id, p.x, p.y, r);
    consider(p.id, p.x, p.y - p.height, r);
  }
  for (const c of world.corals) consider(c.id, c.x, c.y, c.size);
  return bestId;
}

// ---- main loop -------------------------------------------------------------

const STEP = 1 / TICK_HZ;
let accumulator = 0;
let last = performance.now();

// DOM panels are throttled (they were the lag bottleneck at 200 fish); only
// the tank canvas keeps updating every animation frame. Wall-clock keyed so
// paused worlds (frozen tick) still refresh after load/reseed/selection.
const PANELS_MS = 1000 / 5;    // stats + roster: ~5 Hz
const INSPECTOR_MS = 1000 / 10; // inspector stats + brain graph: ~10 Hz
const CHARTS_MS = 1000;        // sparklines: ~1 Hz
let nextPanelsAt = 0;
let nextInspectorAt = 0;
let nextChartsAt = 0;

function frame(now: number): void {
  const dt = Math.min((now - last) / 1000, 0.25);
  last = now;

  if (speed > 0) {
    accumulator += dt * speed;
    let steps = 0;
    while (accumulator >= STEP && steps < MAX_STEPS_PER_FRAME) {
      world.step();
      accumulator -= STEP;
      steps++;
    }
    // Drop any backlog beyond the catch-up cap so we never spiral.
    if (accumulator > STEP) accumulator = 0;
  } else {
    accumulator = 0;
  }

  // Simulation time, so pause freezes every animation (fish frames included).
  const t = world.tick / TICK_HZ;
  render(world, g, t, selectionId, showNutrients);
  if (now >= nextInspectorAt) {
    inspector.update(world, selectionId, t);
    nextInspectorAt = now + INSPECTOR_MS;
  }
  if (now >= nextChartsAt) {
    charts.update(world);
    nextChartsAt = now + CHARTS_MS;
  }
  if (now >= nextPanelsAt) {
    panels.refresh();
    nextPanelsAt = now + PANELS_MS;
  }

  requestAnimationFrame(frame);
}

requestAnimationFrame((n) => {
  last = n;
  requestAnimationFrame(frame);
});

// Debug hook for Stage-5 browser QA: drive speed/stepping and inspect world
// state without pixel-guessing. Read-only surface except the QA toggles;
// changes no normal behavior.
(window as unknown as { __darwins: unknown }).__darwins = {
  get world(): World { return world; },
  setSpeed(mult: 0 | 1 | 2 | 4 | 8 | 16): void {
    speed = mult;
    panels.setSpeed(mult);
  },
  step(n: number): void {
    for (let i = 0; i < n; i++) world.step();
  },
  get selection(): number { return selectionId; },
  setNutrients(on: boolean): void {
    showNutrients = on;
    panels.setNutrients(on);
  },
};
