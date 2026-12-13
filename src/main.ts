/**
 * App entry: owns the fixed-step accumulator loop (speed 0/1/2/4/8/16/32), canvas
 * rendering, click selection/spawning, and mounting of the overlay UI panels.
 * The simulation itself lives in src/sim and stays deterministic; all wall
 * clock handling happens here.
 */
import { PUBLIC_CONFIG, TICK_HZ, WORLD_H, WORLD_W } from './core/config';
import { World } from './sim/world';
import type { Genome } from './sim/genome';
import { render } from './render/renderer';
import { mountPanels } from './ui/panels';
import type { PanelHandle } from './ui/panels';
import { mountTools, pickCreatureAt } from './ui/tools';
import type { ToolHandle } from './ui/tools';
import { findCreature, mountInspector } from './ui/inspector';
import type { InspectorHandle } from './ui/inspector';
import { mountCharts } from './ui/charts';
import type { ChartHandle } from './ui/charts';
import {
  deserializeWorld, downloadJson, loadWorld, readJsonFile,
  saveWorld, serializeWorld, startAutosave,
} from './ui/persistence';

const MAX_STEPS_PER_FRAME = 32;
/** Max wall-clock ms a single frame may spend stepping; a slower machine
 *  degrades to a lower effective speed instead of a multi-hundred-ms freeze. */
const SIM_BUDGET_MS = 25;
// 4x the old 30/12/6 starter, matching the 4x tank area of the 2560x1440 world.
const INITIAL_FISH = 120;
const INITIAL_PLANTS = 48;
const INITIAL_CORALS = 24;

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

let world = createWorld(randomSeed());
let selectionId = -1;
let speed = 1;
let showNutrients = false;

function randomSeed(): number {
  return Math.floor(Math.random() * 0x7fffffff);
}

/** Fresh world at the public (GitHub/live) limits, with a starter population. */
function createWorld(seed: number): World {
  const w = new World(seed, PUBLIC_CONFIG);
  populateInitial(w);
  return w;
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
    replaceWorld(createWorld(seed));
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
    selectionId = pickCreatureAt(world, x, y);
  } else {
    tools.spawnAt(x, y);
  }
});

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
    const frameStart = performance.now();
    while (accumulator >= STEP && steps < MAX_STEPS_PER_FRAME) {
      world.step();
      accumulator -= STEP;
      steps++;
      // 32x at full caps can't finish 32 steps in one frame (~12 ms/step);
      // stop within the budget so the UI never freezes on the backlog.
      if (performance.now() - frameStart >= SIM_BUDGET_MS) break;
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
  setSpeed(mult: 0 | 1 | 2 | 4 | 8 | 16 | 32): void {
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
