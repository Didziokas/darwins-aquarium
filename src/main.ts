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
import { SAMPLE_EVERY, createPopulationHistory } from './ui/population-history';
import type { PopulationHistory } from './ui/population-history';
import { FF_SPEEDS, mountFastForward } from './ui/fastforward';
import type { FastForwardHandle, FFSpeed } from './ui/fastforward';
import {
  AUTOSAVE_KEY, deserializeWorld, downloadJson, loadWorld, readJsonFile,
  saveWorld, serializeWorld, startAutosave,
} from './ui/persistence';

const MAX_STEPS_PER_FRAME = 32;
/** Max wall-clock ms a single frame may spend stepping; a slower machine
 *  degrades to a lower effective speed instead of a multi-hundred-ms freeze. */
const SIM_BUDGET_MS = 25;
// Fast-forward: the sim keeps stepping but nothing is rendered, so nearly the
// whole frame budget goes to simulation. The target speeds are ceilings — a
// slower machine simply achieves a lower measured effective multiplier, which
// the overlay reports honestly instead of the target.
const FF_BUDGET_MS = 40;            // yield frequently for touch input and Return/Escape
const FF_MAX_STEPS_PER_FRAME = 512; // hard per-frame cap; the budget usually binds first
const FF_UPDATE_MS = 100;           // overlay refresh ~10 Hz
const FF_WINDOW_MS = 1000;          // effective-speed measurement window
// 4x the old 30/12/6 starter, matching the 4x tank area of the 2560x1440 world.
const INITIAL_FISH = 120;
const INITIAL_PLANTS = 48;
const INITIAL_CORALS = 24;

const canvas = document.querySelector<HTMLCanvasElement>('#tank');
if (!canvas) throw new Error('missing #tank canvas');
canvas.width = WORLD_W / 2;
canvas.height = WORLD_H / 2;
const ctx = canvas.getContext('2d', { alpha: false });
if (!ctx) throw new Error('2d context unavailable');
// Narrowed alias: hoisted function declarations below do not retain the
// null-guard narrowing above.
const g: CanvasRenderingContext2D = ctx;
ctx.scale(0.5, 0.5);
ctx.imageSmoothingEnabled = false;

const uiRoot = document.querySelector<HTMLElement>('#ui');
if (!uiRoot) throw new Error('missing #ui overlay');

const status = document.createElement('div');
status.className = 'notice';
status.setAttribute('role', 'status');
document.body.appendChild(status);
let noticeTimer = 0;
function notify(message: string): void {
  status.textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { status.textContent = ''; }, 4000);
}

function initialWorld(): World {
  const resumed = loadWorld(AUTOSAVE_KEY);
  if (resumed) notify('Resumed your last autosave.');
  return resumed ?? createWorld(randomSeed());
}
let world = initialWorld();
let selectionId = -1;
let speed = 1;
let showNutrients = false;

// ---- fast-forward state -----------------------------------------------------
// While ffSpeed is set the loop steps without rendering and skips every normal
// DOM/chart throttle; the FF overlay shows the tick-sampled population graph.
let ffSpeed: FFSpeed | null = null;
let priorSpeed = 1;      // speed restored on return (pause included)
let ffAcc = 0;           // simulated seconds owed to the accumulator
let ffWindowTick = 0;    // rolling >=1 s measurement window anchors
let ffWindowTime = 0;
let ffEffective = NaN;   // NaN = no full window yet; never report the target
let nextFfUpdateAt = 0;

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
  if (ffSpeed !== null) returnToTank();
  world = next;
  accumulator = 0;
  last = performance.now();
  selectionId = -1;
  charts.reset();
  history.reset();
  invalidate();
  panels.refresh();
}

// ---- fast-forward -----------------------------------------------------------

const history: PopulationHistory = createPopulationHistory();

/** Sample the tick-keyed history at exact 60-tick multiples (one stats() pass
 *  per simulated second, in both normal play and fast-forward). */
function recordHistory(): void {
  if (world.tick % SAMPLE_EVERY !== 0) return;
  history.record(world.stats());
}

function isFfSpeed(v: number | undefined): v is FFSpeed {
  return v === FF_SPEEDS[0] || v === FF_SPEEDS[1] || v === FF_SPEEDS[2];
}

function enterFastForward(requested?: number): void {
  if (ffSpeed !== null) {
    // Already fast-forwarding: a repeat entry just retargets the speed.
    if (isFfSpeed(requested)) {
      ffSpeed = requested;
      ff.setSpeed(requested);
    }
    return;
  }
  priorSpeed = speed;
  ffSpeed = isFfSpeed(requested) ? requested : 100;
  ffAcc = 0;
  ffWindowTick = world.tick;
  ffWindowTime = performance.now();
  ffEffective = NaN;
  nextFfUpdateAt = 0;
  ff.show(ffSpeed);
}

function returnToTank(): void {
  if (ffSpeed === null) return;
  ffSpeed = null;
  ffAcc = 0;
  accumulator = 0;
  last = performance.now();
  ff.hide();
  invalidate();
  speed = priorSpeed;
  panels.setSpeed(speed);
  // One immediate sparkline refresh so the small charts are not a
  // fast-forward-era snapshot; the next frame repaints the tank.
  charts.update(world);
}

// ---- overlay UI ------------------------------------------------------------

const panels: PanelHandle = mountPanels(uiRoot, () => world, {
  notify,
  reseed(seed = randomSeed()): void {
    replaceWorld(createWorld(seed));
    notify(`Started seed ${seed}.`);
  },
  setSpeed(s: number): void {
    speed = s;
    panels.setSpeed(s);
  },
  save(): void {
    notify(saveWorld(world) ? 'Saved on this device.' : 'Save failed. Try exporting a file.');
  },
  load(): void {
    const loaded = loadWorld();
    if (loaded) {
      replaceWorld(loaded);
      notify('Loaded your manual save.');
    } else notify('No readable manual save on this device.');
  },
  exportFile(): void {
    downloadJson(serializeWorld(world), 'darwins-aquarium-' + world.tick + '.json');
  },
  async importFile(file: File): Promise<void> {
    try {
      replaceWorld(deserializeWorld(await readJsonFile(file)));
      notify('Imported aquarium.');
    } catch (err) {
      console.warn('darwins-aquarium: import failed', err);
      notify('Import failed. Choose a valid aquarium JSON save.');
    }
  },
  setNutrients(on: boolean): void {
    showNutrients = on;
  },
  onFastForward(): void {
    enterFastForward();
  },
});
panels.setSpeed(speed);

const tools: ToolHandle = mountTools(document.getElementById('tools')!, {
  notify,
  getWorld: () => world,
  getSelectedGenome(): Genome | null {
    return selectionId >= 0 ? findCreature(world, selectionId)?.genome ?? null : null;
  },
});

const inspector: InspectorHandle = mountInspector(document.getElementById('selection')!, () => { selectionId = -1; });
const charts: ChartHandle = mountCharts(document.getElementById('history')!);
const ff: FastForwardHandle = mountFastForward(uiRoot, {
  onReturn(): void {
    returnToTank();
  },
  onSpeed(s: FFSpeed): void {
    // Retarget mid-run; the effective multiplier keeps measuring honestly.
    ffSpeed = s;
  },
});

startAutosave(() => world, () => notify('Autosave failed. Export a file to keep your progress.'));

// ---- canvas input ----------------------------------------------------------

const viewport = document.getElementById('viewport')!;
const zoomIn = document.querySelector<HTMLButtonElement>('#zoom-in')!;
const zoomOut = document.querySelector<HTMLButtonElement>('#zoom-out')!;
let zoom = 1;
function setZoom(next: number): void {
  const x = (viewport.scrollLeft + viewport.clientWidth / 2) / viewport.scrollWidth;
  const y = (viewport.scrollTop + viewport.clientHeight / 2) / viewport.scrollHeight;
  zoom = next;
  viewport.style.setProperty('--zoom', String(zoom));
  zoomIn.disabled = zoom >= 4;
  zoomOut.disabled = zoom <= 1;
  viewport.scrollTo(x * viewport.scrollWidth - viewport.clientWidth / 2,
    y * viewport.scrollHeight - viewport.clientHeight / 2);
}
zoomIn.onclick = () => setZoom(zoom * 2);
zoomOut.onclick = () => setZoom(zoom / 2);
document.getElementById('zoom-fit')!.onclick = () => setZoom(1);
setZoom(1);

// Let native scrolling cancel taps while panning a magnified tank.
canvas.addEventListener('click', ev => {
  const rect = canvas.getBoundingClientRect();
  const scale = rect.width / WORLD_W;
  if (scale <= 0) return;
  const x = (ev.clientX - rect.left) / scale;
  const y = (ev.clientY - rect.top) * WORLD_H / rect.height;
  const touch = 'pointerType' in ev ? ev.pointerType === 'touch' : matchMedia('(pointer: coarse)').matches;
  const tolerance = (touch ? 16 : 4) / scale;
  if (tools.getMode() === 'select') {
    selectionId = pickCreatureAt(world, x, y, tolerance);
    if (selectionId >= 0) panels.showOverview();
  } else {
    tools.spawnAt(x, y, tolerance);
  }
  invalidate();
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
let lastPaintedTick = -1;

/** Editing a paused tank still needs an immediate repaint. */
function invalidate(): void {
  lastPaintedTick = -1;
  nextInspectorAt = nextPanelsAt = nextChartsAt = 0;
}
// Match the backing store to the display, with a half-resolution floor for
// small sprites. Zooming in restores detail; the world stays in sim pixels.
new ResizeObserver(([entry]) => {
  const pixels = entry.contentRect.width * window.devicePixelRatio;
  const width = Math.min(WORLD_W, Math.max(WORLD_W / 2, Math.ceil(pixels / 16) * 16));
  if (canvas.width === width) return;
  canvas.width = width;
  canvas.height = width * WORLD_H / WORLD_W;
  g.setTransform(width / WORLD_W, 0, 0, width / WORLD_W, 0, 0);
  g.imageSmoothingEnabled = false;
  // Resize clears the canvas. Paint before the browser composites this frame.
  if (ffSpeed === null) render(world, g, world.tick / TICK_HZ, selectionId, showNutrients);
}).observe(canvas);
uiRoot.addEventListener('input', invalidate);
uiRoot.addEventListener('click', invalidate);
document.querySelector('.ui-restore')!.addEventListener('click', invalidate);
window.addEventListener('keydown', invalidate);

function frame(now: number): void {
  const dt = Math.max(0, Math.min((now - last) / 1000, 0.25));
  last = now;

  if (ffSpeed !== null) {
    // Fast-forward: keep stepping, render nothing, skip every normal
    // panel/inspector/chart throttle. The tank keeps its last painted frame
    // behind the overlay; the next frame after Return repaints it fresh.
    ffAcc += dt * ffSpeed;
    let steps = 0;
    const frameStart = performance.now();
    while (ffAcc >= STEP && steps < FF_MAX_STEPS_PER_FRAME) {
      world.step();
      ffAcc -= STEP;
      steps++;
      recordHistory();
      // 500x cannot keep up (~3.5 ms/step at ~200 fish); stop within the
      // budget so Escape/Return stay responsive, then drop the unmet backlog.
      if (performance.now() - frameStart >= FF_BUDGET_MS) break;
    }
    // Drop any backlog beyond the catch-up cap so we never spiral.
    if (ffAcc > STEP) ffAcc = 0;
    // Honest effective multiplier over a rolling >=1 s window; the window
    // resets each second so a long run never averages in startup skew.
    const measuredAt = performance.now();
    if (measuredAt - ffWindowTime >= FF_WINDOW_MS) {
      const seconds = (measuredAt - ffWindowTime) / 1000;
      ffEffective = (world.tick - ffWindowTick) / TICK_HZ / seconds;
      ffWindowTick = world.tick;
      ffWindowTime = measuredAt;
    }
    if (now >= nextFfUpdateAt) {
      ff.update(world.stats(), history, ffEffective);
      nextFfUpdateAt = now + FF_UPDATE_MS;
    }
    requestAnimationFrame(frame);
    return;
  }

  if (speed > 0) {
    accumulator += dt * speed;
    let steps = 0;
    const frameStart = performance.now();
    while (accumulator >= STEP && steps < MAX_STEPS_PER_FRAME) {
      world.step();
      accumulator -= STEP;
      steps++;
      recordHistory();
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
  if (world.tick !== lastPaintedTick) {
    render(world, g, t, selectionId, showNutrients);
    lastPaintedTick = world.tick;
  } else if (speed === 0) {
    requestAnimationFrame(frame);
    return;
  }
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
    invalidate();
  },
  step(n: number): void {
    for (let i = 0; i < n; i++) {
      world.step();
      recordHistory();
    }
    invalidate();
  },
  get selection(): number { return selectionId; },
  setNutrients(on: boolean): void {
    panels.setNutrients(on);
    invalidate();
  },
  fastForward(speed?: 100 | 200 | 500): void {
    enterFastForward(speed);
  },
  returnToTank(): void {
    returnToTank();
  },
  get fastForwardState(): {
    active: boolean; speed: FFSpeed | null; effective: number; tick: number;
  } {
    return {
      active: ffSpeed !== null,
      speed: ffSpeed,
      // NaN (nothing measured yet) serializes as null over CDP.
      effective: ffEffective,
      tick: world.tick,
    };
  },
};
