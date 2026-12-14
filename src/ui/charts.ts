/**
 * Sparkline charts: population by type and total fish energy.
 * Samples are taken every 60 ticks into ring buffers (~300 samples) and drawn
 * as small polylines on tiny canvases.
 */
import type { World } from '../sim/world';

const SAMPLE_EVERY = 60; // ticks between samples
const MAX_SAMPLES = 300; // ring buffer length

const CHART_W = 480;
const CHART_H = 64;

const COLORS = {
  fish: '#2ce8f5',
  plants: '#63c74d',
  corals: '#f6757a',
  energy: '#feae34',
  grid: '#3a4466',
} as const;

interface Ring {
  buf: Float32Array;
  len: number;
  head: number;
}

function makeRing(): Ring {
  return { buf: new Float32Array(MAX_SAMPLES), len: 0, head: 0 };
}

function push(r: Ring, v: number): void {
  r.buf[r.head] = v;
  r.head = (r.head + 1) % MAX_SAMPLES;
  if (r.len < MAX_SAMPLES) r.len++;
}

function at(r: Ring, i: number): number {
  // i = 0 is the oldest retained sample.
  const start = (r.head - r.len + MAX_SAMPLES) % MAX_SAMPLES;
  return r.buf[(start + i) % MAX_SAMPLES];
}

export interface ChartHandle {
  /** Sample (when due) and redraw; safe to call every animation frame. */
  update(world: World): void;
  /** Drop history (used on reseed/load). */
  reset(): void;
}

export function mountCharts(root: HTMLElement): ChartHandle {
  const panel = document.createElement('div');
  panel.className = 'panel charts';
  panel.innerHTML = ['Population history', 'Fish energy'].map(title => `
    <div><div class="panel-title">${title}</div>
    <canvas class="sparkline" width="${CHART_W}" height="${CHART_H}" aria-label="${title}"></canvas></div>`).join('');
  root.appendChild(panel);

  // Use spare space under the tank on taller desktops. Keep one set of
  // canvases so rotating a tablet preserves the graphs and their samples.
  const dock = document.getElementById('history-dock')!;
  const inline = document.getElementById('history-inline')!;
  const wide = matchMedia('(min-width: 1025px) and (max-aspect-ratio: 5/3) and (min-height: 740px)');
  function placeCharts(): void {
    (wide.matches ? dock : inline).append(root);
  }
  wide.addEventListener('change', placeCharts);
  placeCharts();

  const canvases = panel.querySelectorAll<HTMLCanvasElement>('canvas.sparkline');
  const popCtx = requireCtx(canvases[0]);
  const energyCtx = requireCtx(canvases[1]);

  const fishRing = makeRing();
  const plantRing = makeRing();
  const coralRing = makeRing();
  const energyRing = makeRing();
  let lastSampleTick = -1;

  function requireCtx(c: HTMLCanvasElement): CanvasRenderingContext2D {
    const g = c.getContext('2d');
    if (!g) throw new Error('2d context unavailable');
    g.imageSmoothingEnabled = false;
    return g;
  }

  function line(g: CanvasRenderingContext2D, r: Ring, color: string, max: number): void {
    if (r.len < 2 || max <= 0) return;
    // Span the full width with the samples we actually have (1 px lines).
    g.strokeStyle = color;
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i < r.len; i++) {
      const x = (i / (r.len - 1)) * (CHART_W - 2) + 1;
      const y = CHART_H - 2 - (at(r, i) / max) * (CHART_H - 4);
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }

  function drawPopulation(): void {
    popCtx.clearRect(0, 0, CHART_W, CHART_H);
    popCtx.strokeStyle = COLORS.grid;
    popCtx.strokeRect(0.5, 0.5, CHART_W - 1, CHART_H - 1);
    let max = 1;
    for (let i = 0; i < fishRing.len; i++) {
      max = Math.max(max, at(fishRing, i), at(plantRing, i), at(coralRing, i));
    }
    line(popCtx, fishRing, COLORS.fish, max);
    line(popCtx, plantRing, COLORS.plants, max);
    line(popCtx, coralRing, COLORS.corals, max);
  }

  function drawEnergy(): void {
    energyCtx.clearRect(0, 0, CHART_W, CHART_H);
    energyCtx.strokeStyle = COLORS.grid;
    energyCtx.strokeRect(0.5, 0.5, CHART_W - 1, CHART_H - 1);
    let max = 1;
    for (let i = 0; i < energyRing.len; i++) max = Math.max(max, at(energyRing, i));
    line(energyCtx, energyRing, COLORS.energy, max);
  }

  // Draw the empty bordered frames so the panels look intentional pre-sample.
  drawPopulation();
  drawEnergy();

  return {
    update(world: World): void {
      // Seed the buffer with the current values on the very first call so the
      // charts are never empty at boot (and immediately after a reset).
      if (fishRing.len === 0 || world.tick - lastSampleTick >= SAMPLE_EVERY) {
        const s = world.stats();
        push(fishRing, s.fish);
        push(plantRing, s.plants);
        push(coralRing, s.corals);
        push(energyRing, s.totalFishEnergy);
        lastSampleTick = world.tick;
        drawPopulation();
        drawEnergy();
      }
    },
    reset(): void {
      fishRing.len = 0; fishRing.head = 0;
      plantRing.len = 0; plantRing.head = 0;
      coralRing.len = 0; coralRing.head = 0;
      energyRing.len = 0; energyRing.head = 0;
      lastSampleTick = -1;
      drawPopulation();
      drawEnergy();
    },
  };
}
