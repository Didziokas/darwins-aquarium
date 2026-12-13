/**
 * Fast-forward overlay: a fixed full-screen modal shown while the simulation
 * steps without rendering the tank. Hosts the large tick-sampled population
 * graph (total + the three diet classes), the target/effective speed line,
 * and the speed selector. Mounted on document.body — outside #ui — so the
 * panels' hide-UI toggle can never hide it. All drawing happens inside
 * `update` (~10 Hz from the main loop); the module keeps no timer of its own.
 */
import type { WorldStats } from '../core/types';
import type { PopulationHistory } from './population-history';

export const FF_SPEEDS = [100, 200, 500] as const;
export type FFSpeed = (typeof FF_SPEEDS)[number];

export interface FastForwardCallbacks {
  /** Escape, backdrop click, and the return button all land here. */
  onReturn(): void;
  /** One of the target-speed buttons was pressed. */
  onSpeed(speed: FFSpeed): void;
}

export interface FastForwardHandle {
  show(speed: FFSpeed): void;
  hide(): void;
  setSpeed(speed: FFSpeed): void;
  /** Refresh stat line, legend, and graph; call ~10 Hz from the main loop. */
  update(stats: WorldStats, history: PopulationHistory, effective: number): void;
  isOpen(): boolean;
}

const COLORS = {
  total: '#2ce8f5',
  herbivore: '#63c74d',
  omnivore: '#feae34',
  carnivore: '#e43b44',
  grid: '#3a4466',
  text: '#8b9bb4',
} as const;

// Plot margins (logical px): room for y labels left and the sample caption below.
const MARGIN = { left: 56, right: 14, top: 16, bottom: 26 } as const;

export function mountFastForward(
  _root: HTMLElement, // overlay lives on document.body so hide-UI can't hide it
  cb: FastForwardCallbacks,
): FastForwardHandle {
  const modal = document.createElement('div');
  modal.className = 'ff-modal';
  modal.hidden = true;
  modal.innerHTML
    = '<div class="panel ff-box">'
    + '<div class="ff-head">'
    + '<span class="ff-title">fast forward</span>'
    + '<div class="ff-speeds" id="ff-speeds"></div>'
    + '<button id="ff-return" type="button">return to tank</button>'
    + '</div>'
    + '<div class="ff-statline" id="ff-statline"></div>'
    + '<canvas id="ff-canvas"></canvas>'
    + '<div class="ff-legend" id="ff-legend"></div>'
    + '</div>';
  document.body.appendChild(modal);

  const speedsRow = modal.querySelector<HTMLElement>('#ff-speeds')!;
  const statLine = modal.querySelector<HTMLElement>('#ff-statline')!;
  const legendRow = modal.querySelector<HTMLElement>('#ff-legend')!;
  const returnBtn = modal.querySelector<HTMLButtonElement>('#ff-return')!;
  const canvas = modal.querySelector<HTMLCanvasElement>('#ff-canvas')!;
  if (!speedsRow || !statLine || !legendRow || !returnBtn || !canvas) {
    throw new Error('fast-forward overlay elements missing');
  }
  const g = canvas.getContext('2d');
  if (!g) throw new Error('2d context unavailable');
  const ctx: CanvasRenderingContext2D = g;

  // ---- speed buttons + legend (built once, values updated in place) ----
  const speedButtons = FF_SPEEDS.map((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s + '\u00d7';
    b.addEventListener('click', () => {
      setSpeed(s);
      cb.onSpeed(s);
    });
    speedsRow.appendChild(b);
    return b;
  });

  const LEGEND_ROWS = [
    { label: 'total', color: COLORS.total },
    { label: 'herbivore', color: COLORS.herbivore },
    { label: 'omnivore', color: COLORS.omnivore },
    { label: 'carnivore', color: COLORS.carnivore },
  ] as const;
  const legendCounts = new Map<string, HTMLElement>();
  for (const row of LEGEND_ROWS) {
    const key = document.createElement('span');
    key.className = 'ff-key';
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = row.color;
    const label = document.createElement('span');
    const count = document.createElement('span');
    count.className = 'ff-count';
    label.textContent = row.label + ' ';
    count.textContent = '0';
    key.appendChild(swatch);
    key.appendChild(label);
    key.appendChild(count);
    legendRow.appendChild(key);
    legendCounts.set(row.label, count);
  }

  let target: FFSpeed = 100;
  let open = false;
  let scale = 0;
  let cssW = 0;
  let cssH = 0;

  function setSpeed(speed: FFSpeed): void {
    target = speed;
    for (let i = 0; i < FF_SPEEDS.length; i++) {
      speedButtons[i].classList.toggle('active', FF_SPEEDS[i] === speed);
    }
  }

  /** Size the backing store from the live viewport, DPR-scaled for crisp text. */
  function prepareCanvas(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, Math.round(Math.min(1100, window.innerWidth * 0.92)));
    const h = Math.max(240, Math.round(Math.min(560, window.innerHeight * 0.68)));
    if (scale === dpr && cssW === w && cssH === h) return;
    scale = dpr;
    cssW = w;
    cssH = h;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  function niceMax(v: number): number {
    // Round the y ceiling up to 1/2/5 x 10^k so the grid labels stay readable.
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(1, v))));
    for (const m of [1, 2, 5, 10]) {
      if (v <= m * pow) return m * pow;
    }
    return 10 * pow;
  }

  function draw(history: PopulationHistory): void {
    const w = cssW;
    const h = cssH;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = false;

    const x0 = MARGIN.left;
    const y0 = MARGIN.top;
    const x1 = w - MARGIN.right;
    const y1 = h - MARGIN.bottom;
    const pw = x1 - x0;
    const ph = y1 - y0;

    const n = history.count();
    let max = 1;
    for (let i = 0; i < n; i++) {
      max = Math.max(max, history.totalAt(i), history.herbivoreAt(i),
        history.omnivoreAt(i), history.carnivoreAt(i));
    }
    max = niceMax(max);

    // Grid: four horizontal bands, six vertical bands.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= 4; i++) {
      const y = Math.round(y1 - (ph * i) / 4) + 0.5;
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
    }
    for (let i = 0; i <= 6; i++) {
      const x = Math.round(x0 + (pw * i) / 6) + 0.5;
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }
    ctx.stroke();
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, pw - 1, ph - 1);

    ctx.font = '10px "Cascadia Mono", "Consolas", monospace';
    ctx.fillStyle = COLORS.text;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = Math.round((max * i) / 4);
      ctx.fillText(String(v), x0 - 6, y1 - (ph * i) / 4);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('sample every 60 ticks \u00b7 ' + n + ' samples', x0, h - 8);

    if (n < 2) {
      ctx.textAlign = 'center';
      ctx.fillStyle = COLORS.text;
      ctx.fillText('collecting samples\u2026', x0 + pw / 2, y0 + ph / 2);
      return;
    }

    const series: [((i: number) => number), string][] = [
      [history.totalAt.bind(history), COLORS.total],
      [history.herbivoreAt.bind(history), COLORS.herbivore],
      [history.omnivoreAt.bind(history), COLORS.omnivore],
      [history.carnivoreAt.bind(history), COLORS.carnivore],
    ];
    for (const [get, color] of series) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = x0 + (i / (n - 1)) * pw;
        const y = y1 - (get(i) / max) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  returnBtn.addEventListener('click', () => cb.onReturn());
  modal.addEventListener('click', (ev: MouseEvent) => {
    if (ev.target === modal) cb.onReturn();
  });
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && open) cb.onReturn();
  });
  window.addEventListener('resize', () => {
    if (!open) return;
    prepareCanvas();
    if (lastHistory) draw(lastHistory);
  });

  // Cached for resize redraws between update calls.
  let lastHistory: PopulationHistory | null = null;

  function effectiveText(effective: number): string {
    // NaN until the first >=1 s measurement window closes; never fake it.
    return Number.isFinite(effective) ? effective.toFixed(1) + '\u00d7' : 'measuring\u2026';
  }

  return {
    show(speed: FFSpeed): void {
      open = true;
      setSpeed(speed);
      modal.hidden = false;
      prepareCanvas();
      if (lastHistory) draw(lastHistory);
      returnBtn.focus();
    },
    hide(): void {
      open = false;
      modal.hidden = true;
    },
    setSpeed,
    update(stats: WorldStats, history: PopulationHistory, effective: number): void {
      lastHistory = history;
      statLine.textContent = 'tick ' + stats.tick + ' \u00b7 target ' + target
        + '\u00d7 \u00b7 effective ' + effectiveText(effective);
      legendCounts.get('total')!.textContent = String(stats.fish);
      legendCounts.get('herbivore')!.textContent = String(stats.fishHerbivore);
      legendCounts.get('omnivore')!.textContent = String(stats.fishOmnivore);
      legendCounts.get('carnivore')!.textContent = String(stats.fishCarnivore);
      draw(history);
    },
    isOpen(): boolean {
      return open;
    },
  };
}
