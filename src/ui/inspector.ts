/**
 * Right-side inspector for the selected creature: live sprite preview (4x,
 * animated), kind/age/energy, a compact gene list, and a live NEAT brain
 * graph (inputs left, hidden middle, outputs right; link color by weight
 * sign, node fill from the last activations).
 */
import type { Coral, Fish, Plant } from '../core/types';
import type { Genome, NodeGene } from '../sim/genome';
import { deltaInputIndex, IO, isDeltaInputId } from '../sim/genome';
import { plantAnchorGap } from '../sim/entities/plant';
import type { World } from '../sim/world';
import { coralFrame, fishFrame, plantFrame } from '../render/animation';
import { coralSprite, fishSprite, plantSprite, spriteKey } from '../render/sprite-gen';
import type { Sprite } from '../render/sprite-gen';

export type Creature = Fish | Plant | Coral;

/** Find a fish/plant/coral by id, or null when it is gone or not selectable. */
export function findCreature(world: World, id: number): Creature | null {
  const f = world.fish.find((e) => e.id === id);
  if (f) return f;
  const p = world.plants.find((e) => e.id === id);
  if (p) return p;
  const c = world.corals.find((e) => e.id === id);
  if (c) return c;
  return null;
}

export interface InspectorHandle {
  update(world: World, selectionId: number, timeSeconds: number): void;
}

const BRAIN_W = 236;
const BRAIN_H = 150;
const NODE_R = 4;

// Big popout graph: 900x520 logical units, DPR-scaled for crisp text.
const MODAL_W = 900;
const MODAL_H = 520;
const MODAL_NODE_R = 6;
const MODAL_TOP = 30;
const MODAL_BOTTOM = MODAL_H - 26;
const MODAL_INPUT_X = 180;
const MODAL_HIDDEN_X = 460;
const MODAL_OUTPUT_X = 720;

const TRAIT_ROWS: readonly Exclude<keyof Genome['traits'], 'efficiency'>[] = [
  'size', 'toxicity', 'resistance', 'vision', 'repro', 'lifespan',
];
const APPEARANCE_ROWS: readonly (keyof Genome['appearance'])[] = [
  'hue', 'bodyDepth', 'tailKind', 'patternKind',
];
// Plant-only appearance rows: shown with their px meaning, hidden elsewhere.
const PLANT_ONLY_ROWS: readonly string[] = ['anchor'];

const POS_COLOR = '44,232,245';   // cyan for positive weights / activations
const NEG_COLOR = '228,59,68';    // red for negative
const OFF_COLOR = '90,105,136';   // faint gray for disabled links

export const BRAIN_POS_RGB = POS_COLOR;
export const BRAIN_NEG_RGB = NEG_COLOR;
export const BRAIN_OFF_RGB = OFF_COLOR;

/**
 * Link stroke: cyan = positive (excitatory) weight, red = negative
 * (inhibitory), faint gray = disabled edge (drawn, never evaluated).
 * Alpha rises with |weight|; `base`/`span`/`offAlpha` let the small and modal
 * graphs keep their historical intensities.
 */
export function brainLinkColor(
  enabled: boolean,
  weight: number,
  base = 0.25,
  span = 0.75,
  offAlpha = 0.18,
): string {
  if (!enabled) return 'rgba(' + OFF_COLOR + ',' + offAlpha.toFixed(3) + ')';
  const alpha = Math.min(1, base + Math.min(span, Math.abs(weight) / 4));
  return 'rgba(' + (weight >= 0 ? POS_COLOR : NEG_COLOR) + ',' + alpha.toFixed(3) + ')';
}

/**
 * Node fill: cyan = positive activation, red = negative, alpha = |activation|.
 * Returns null below the 0.02 visibility floor (the node then stays neutral).
 */
export function brainActivationColor(activation: number): string | null {
  const intensity = Math.min(1, Math.abs(activation));
  if (intensity <= 0.02) return null;
  return 'rgba(' + (activation >= 0 ? POS_COLOR : NEG_COLOR) + ',' + intensity.toFixed(3) + ')';
}

/**
 * Input label for the enlarged graph. The plant IO has 8 inputs; the round-19
 * faunal sensors 6..8 are fishProximity / fishDensity / coralProximity (the
 * names come from IO, never a parallel hardcoded table).
 */
export function brainInputLabel(type: Genome['type'], nodeId: number): string {
  const names = IO[type].inputNames;
  if (isDeltaInputId(nodeId)) {
    const di = deltaInputIndex(nodeId);
    return di >= 0 && di < names.length ? '\u0394' + names[di] : '\u0394in' + nodeId;
  }
  const idx = nodeId - 1;
  return idx >= 0 && idx < names.length ? names[idx] : 'in' + nodeId;
}

/** Output label for the enlarged graph (IO order, ids inputs+1..). */
export function brainOutputLabel(type: Genome['type'], nodeId: number): string {
  const io = IO[type];
  const idx = nodeId - io.inputs - 1;
  return idx >= 0 && idx < io.outputNames.length ? io.outputNames[idx] : 'out' + nodeId;
}

/**
 * Tick of the last think whose activations the graph is showing. Fish record
 * `lastActivationTick` exactly; plants/corals are rooted and carry no such
 * field, so their schedule (every 20th tick, staggered by id) is reconstructed
 * from the world tick. 0 means no think has happened yet.
 */
export function brainActivationTick(e: Creature, worldTick: number): number {
  if (e.kind === 'fish') return e.lastActivationTick;
  const every = 20;
  const d = (((worldTick - 1 - (e.id % every)) % every) + every) % every;
  return Math.max(0, worldTick - d);
}

export interface EffectiveFishOutput {
  thrust: number;
  turn: number;
  /** True when a seek behavior rewrote out[0]/out[1] after the last think. */
  overridden: boolean;
}

/**
 * The last think writes the raw thrust/turn activations into `out`, but the
 * seek sub-steps overwrite out[0]=1 / out[1]=0 when a target locks. Comparing
 * the output-node activations with the current `out` shows whether what the
 * fish is actually doing differs from what the graph displays.
 */
export function effectiveFishOutput(e: Fish): EffectiveFishOutput {
  const acts = e.brain.activationMap();
  const rawThrust = acts.get(IO.fish.inputs + 1) ?? 0;
  const rawTurn = acts.get(IO.fish.inputs + 2) ?? 0;
  const thrust = e.out[0] ?? 0;
  const turn = e.out[1] ?? 0;
  return {
    thrust,
    turn,
    overridden: Math.abs(rawThrust - thrust) > 0.02 || Math.abs(rawTurn - turn) > 0.02,
  };
}

export function mountInspector(root: HTMLElement): InspectorHandle {
  const panel = document.createElement('div');
  panel.className = 'panel inspector-panel';
  panel.style.display = 'none';
  panel.innerHTML
    = '<div class="panel-title">inspector</div>'
    + '<canvas id="sprite-preview"></canvas>'
    + '<div id="ins-kind" class="ins-kind"></div>'
    + '<div id="ins-status" class="ins-status"></div>'
    + '<div id="ins-perf" class="ins-status ins-perf"></div>'
    + '<div class="energy-bar"><div id="energy-fill" class="energy-fill"></div></div>'
    + '<div id="gene-grid" class="gene-grid"></div>'
    + '<label>brain</label>'
    + '<canvas id="brain-canvas" width="' + BRAIN_W + '" height="' + BRAIN_H + '"></canvas>'
    + '<div id="ins-brain-tick" class="ins-brain-note"></div>'
    + '<div id="ins-brain-eff" class="ins-brain-note"></div>'
    + '<div class="brain-legend">'
    + '<span><i class="lg-link lg-link-pos"></i>excitatory weight</span>'
    + '<span><i class="lg-link lg-link-neg"></i>inhibitory weight</span>'
    + '<span><i class="lg-link lg-link-off"></i>disabled link</span>'
    + '<span><i class="lg-node lg-node-pos"></i>+ activation</span>'
    + '<span><i class="lg-node lg-node-neg"></i>\u2212 activation</span>'
    + '<span class="brain-legend-note">intensity = magnitude</span>'
    + '</div>';
  root.appendChild(panel);

  // ---- large brain popout (click the small graph to open) ----
  const modal = document.createElement('div');
  modal.className = 'brain-modal';
  modal.hidden = true;
  modal.innerHTML
    = '<div class="panel brain-modal-box">'
    + '<div class="brain-modal-head">'
    + '<span id="brain-modal-title" class="brain-modal-title"></span>'
    + '<button id="brain-modal-close" type="button">close</button>'
    + '</div>'
    + '<canvas id="brain-modal-canvas"></canvas>'
    + '</div>';
  document.body.appendChild(modal);
  const modalTitle = modal.querySelector<HTMLElement>('#brain-modal-title');
  const modalCanvas = modal.querySelector<HTMLCanvasElement>('#brain-modal-canvas');
  const modalClose = modal.querySelector<HTMLButtonElement>('#brain-modal-close');
  if (!modalTitle || !modalCanvas || !modalClose) throw new Error('brain modal elements missing');
  // Narrowed aliases: function declarations below do not retain the guard.
  const modalTitleEl: HTMLElement = modalTitle;
  const modalCanvasEl: HTMLCanvasElement = modalCanvas;
  const modalCloseEl: HTMLButtonElement = modalClose;
  const mctx = ctxOf(modalCanvasEl);
  let modalScale = 0;
  let lastCreature: Creature | null = null;
  let modalOpen = false;
  let modalCreatureId = -1;

  const preview = panel.querySelector<HTMLCanvasElement>('#sprite-preview');
  const brainCanvas = panel.querySelector<HTMLCanvasElement>('#brain-canvas');
  if (!preview || !brainCanvas) throw new Error('inspector canvases missing');
  const previewEl: HTMLCanvasElement = preview;
  const brainEl: HTMLCanvasElement = brainCanvas;
  const pctx = ctxOf(previewEl);
  const bctx = ctxOf(brainEl);
  pctx.imageSmoothingEnabled = false;

  const kindEl = panel.querySelector<HTMLElement>('#ins-kind');
  const statusEl = panel.querySelector<HTMLElement>('#ins-status');
  const perfEl = panel.querySelector<HTMLElement>('#ins-perf');
  const energyFill = panel.querySelector<HTMLElement>('#energy-fill');
  const geneGrid = panel.querySelector<HTMLElement>('#gene-grid');
  const brainTickEl = panel.querySelector<HTMLElement>('#ins-brain-tick');
  const brainEffEl = panel.querySelector<HTMLElement>('#ins-brain-eff');
  if (!kindEl || !energyFill || !geneGrid || !statusEl || !perfEl || !brainTickEl || !brainEffEl) {
    throw new Error('inspector elements missing');
  }

  // Build the gene rows once; values update in place each frame. The fish-only
  // rows (diet, biteForce) are hidden for plants/corals, which have no diet or
  // bite semantics.
  const geneValues = new Map<string, HTMLElement>();
  const geneNameEls = new Map<string, HTMLElement>();
  const FISH_ONLY_ROWS: readonly (keyof Genome['traits'])[] = ['biteForce', 'diet', 'reproEnergy', 'young', 'defense', 'mutation'];
  const FISH_HIDDEN_ROWS: readonly (keyof Genome['traits'])[] = ['toxicity'];
  const FISH_ROW_LABELS: Readonly<Record<string, string>> = {
    biteForce: 'bite force',
    reproEnergy: 'repro energy',
    anchor: 'anchor gap',
  };
  for (const key of [...TRAIT_ROWS, ...FISH_ONLY_ROWS, ...APPEARANCE_ROWS, ...PLANT_ONLY_ROWS]) {
    const name = document.createElement('span');
    name.textContent = FISH_ROW_LABELS[key] ?? key;
    const value = document.createElement('span');
    geneGrid.appendChild(name);
    geneGrid.appendChild(value);
    geneValues.set(key, value);
    geneNameEls.set(key, name);
  }

  const spriteCache = new Map<string, HTMLCanvasElement>();

  function ctxOf(c: HTMLCanvasElement): CanvasRenderingContext2D {
    const g = c.getContext('2d');
    if (!g) throw new Error('2d context unavailable');
    return g;
  }

  function spriteToCanvas(key: string, make: () => Sprite): HTMLCanvasElement {
    const hit = spriteCache.get(key);
    if (hit) return hit;
    const s = make();
    const c = document.createElement('canvas');
    c.width = s.w;
    c.height = s.h;
    const g = ctxOf(c);
    const im = g.createImageData(s.w, s.h);
    im.data.set(s.data);
    g.putImageData(im, 0, 0);
    // Bound the cache: the same genome cycles a handful of frames.
    if (spriteCache.size > 64) spriteCache.clear();
    spriteCache.set(key, c);
    return c;
  }

  function drawPreview(e: Creature, t: number): void {
    let key: string;
    let make: () => Sprite;
    if (e.kind === 'fish') {
      const frame = fishFrame(t, 0);
      // Same quantized bucket in key and factory (mirrors the renderer), so a
      // growing fish previews at its current size, not the adult sprite.
      const bucket = Math.round(e.size / 2) * 2;
      key = spriteKey('fish', e.genome, frame, bucket);
      make = () => fishSprite(e.genome, frame, bucket);
    } else if (e.kind === 'plant') {
      const frame = plantFrame(t, e.swayPhase);
      // Same quantized bucket in key and factory, so the cached canvas always
      // matches its key exactly (mirrors the renderer's bucketing).
      const bucket = Math.round(e.height / 6) * 6;
      key = spriteKey('plant', e.genome, frame, bucket);
      make = () => plantSprite(e.genome, frame, bucket);
    } else {
      const frame = coralFrame(t, e.pulsePhase);
      const bucket = Math.round(e.size / 6) * 6;
      key = spriteKey('coral', e.genome, frame, bucket);
      make = () => coralSprite(e.genome, frame, bucket);
    }
    const c = spriteToCanvas(key, make);
    const scale = 4; // integer upscale only; CSS clamps the display size
    const w = c.width * scale;
    const h = c.height * scale;
    // Only the backing store is sized here. The displayed size comes from the
    // canvas's intrinsic size plus the #sprite-preview max-width/max-height
    // clamp (pixelated nearest-neighbor keeps the downscale crisp), so tall
    // previews shrink instead of scrolling the panel.
    if (previewEl.width !== w || previewEl.height !== h) {
      previewEl.width = w;
      previewEl.height = h;
    }
    // Resizing a canvas resets its context state, so re-assert nearest-neighbor
    // scaling every frame; w/h are exact integer multiples of the sprite.
    pctx.imageSmoothingEnabled = false;
    pctx.clearRect(0, 0, w, h);
    pctx.drawImage(c, 0, 0, w, h);
  }

  function drawGenes(genome: Genome, isFish: boolean, isPlant: boolean): void {
    for (const key of TRAIT_ROWS) {
      geneValues.get(key)!.textContent = genome.traits[key].toFixed(2);
    }
    // Diet and bite force only mean something for fish; hide the rows for
    // plants/corals instead of showing a value with no semantics.
    for (const key of FISH_ONLY_ROWS) {
      const show = isFish ? '' : 'none';
      geneNameEls.get(key)!.style.display = show;
      geneValues.get(key)!.style.display = show;
    }
    // Fish toxicity is no longer surfaced in the inspector (resistance stays);
    // plants and corals still show their toxicity row.
    for (const key of FISH_HIDDEN_ROWS) {
      const show = isFish ? 'none' : '';
      geneNameEls.get(key)!.style.display = show;
      geneValues.get(key)!.style.display = show;
    }
    if (isFish) {
      const diet = genome.traits.diet;
      geneValues.get('diet')!.textContent = diet.toFixed(2) + ' ('
        + (diet <= 0.33 ? 'herbivore' : diet <= 0.67 ? 'omnivore' : 'carnivore') + ')';
      geneValues.get('biteForce')!.textContent = genome.traits.biteForce.toFixed(2);
      geneValues.get('defense')!.textContent = genome.traits.defense.toFixed(2);
      geneValues.get('mutation')!.textContent = genome.traits.mutation.toFixed(2);
      geneValues.get('reproEnergy')!.textContent = genome.traits.reproEnergy.toFixed(2);
      // the young gene reads as its litter-size meaning: 2..4 children
      const young = genome.traits.young;
      geneValues.get('young')!.textContent = (2 + Math.round(young * 2)) + ' (' + young.toFixed(2) + ')';
    }
    for (const key of APPEARANCE_ROWS) {
      geneValues.get(key)!.textContent = (genome.appearance[key] ?? 0).toFixed(2);
    }
    // The plant anchor gene reads as its px meaning (4..13 px); fish/corals
    // have no anchor semantics, so the row is hidden for them.
    for (const key of PLANT_ONLY_ROWS) {
      const show = isPlant ? '' : 'none';
      geneNameEls.get(key)!.style.display = show;
      geneValues.get(key)!.style.display = show;
    }
    if (isPlant) {
      geneValues.get('anchor')!.textContent = plantAnchorGap(genome.appearance.anchor).toFixed(1) + ' px';
    }
  }

  /** Fish lifetime performance, shown only for fields the sim actually adds. */
  function fishPerfText(e: Fish): string {
    const perf = e as unknown as { distance?: unknown; foodEnergy?: unknown; offspring?: unknown };
    const num = (v: unknown): number | null =>
      typeof v === 'number' && Number.isFinite(v) ? v : null;
    const parts: string[] = [];
    const distance = num(perf.distance);
    const food = num(perf.foodEnergy);
    const offspring = num(perf.offspring);
    if (distance !== null) parts.push('dist ' + Math.round(distance) + ' px');
    if (food !== null) parts.push('food ' + Math.round(food) + ' E');
    if (offspring !== null) parts.push('offspring ' + Math.round(offspring));
    return parts.join(' \u00b7 ');
  }

  // ---- brain graph ---------------------------------------------------------

  interface NodePos { x: number; y: number }

  function nodePositions(genome: Genome): Map<number, NodePos> {
    const inputs = genome.nodes.filter((n) => n.type === 'input');
    const hidden = genome.nodes.filter((n) => n.type === 'hidden');
    const outputs = genome.nodes.filter((n) => n.type === 'output');
    const pos = new Map<number, NodePos>();
    place(pos, inputs, 16);
    place(pos, hidden, BRAIN_W / 2);
    place(pos, outputs, BRAIN_W - 16);
    return pos;
  }

  function place(pos: Map<number, NodePos>, nodes: NodeGene[], x: number): void {
    const n = nodes.length;
    for (let i = 0; i < n; i++) {
      pos.set(nodes[i].id, { x, y: 10 + ((i + 0.5) * (BRAIN_H - 20)) / n });
    }
  }

  function drawBrain(genome: Genome, e: Creature): void {
    bctx.clearRect(0, 0, BRAIN_W, BRAIN_H);
    const pos = nodePositions(genome);
    // Newborns have not thought yet (activations empty): draw the structure
    // with neutral nodes instead of reading a same-tick empty map.
    const acts = e.brain.activationMap();
    const live = acts.size > 0;

    for (const c of genome.connections) {
      const a = pos.get(c.from);
      const b = pos.get(c.to);
      if (!a || !b) continue;
      bctx.strokeStyle = brainLinkColor(c.enabled, c.weight);
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(a.x + NODE_R, a.y);
      bctx.lineTo(b.x - NODE_R, b.y);
      bctx.stroke();
    }

    for (const n of genome.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      bctx.fillStyle = '#181425';
      bctx.beginPath();
      bctx.arc(p.x, p.y, NODE_R, 0, Math.PI * 2);
      bctx.fill();
      if (live) {
        const fill = brainActivationColor(acts.get(n.id) ?? 0);
        if (fill) {
          bctx.fillStyle = fill;
          bctx.beginPath();
          bctx.arc(p.x, p.y, NODE_R, 0, Math.PI * 2);
          bctx.fill();
        }
      }
      bctx.strokeStyle = '#3a4466';
      bctx.stroke();
    }
  }

  // ---- large brain popout ---------------------------------------------------

  function prepareModalCanvas(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (modalScale === dpr) return;
    modalScale = dpr;
    modalCanvasEl.width = Math.round(MODAL_W * dpr);
    modalCanvasEl.height = Math.round(MODAL_H * dpr);
    modalCanvasEl.style.width = 'min(90vw, ' + MODAL_W + 'px)';
    modalCanvasEl.style.height = 'auto';
  }

  function openBrainModal(e: Creature): void {
    modalOpen = true;
    modalCreatureId = e.id;
    modalTitleEl.textContent = 'brain \u2014 ' + e.kind + ' \u00b7 sp ' + e.genome.speciesId
      + ' \u00b7 ' + e.genome.nodes.length + ' nodes / ' + e.genome.connections.length + ' links';
    modal.hidden = false;
    prepareModalCanvas();
    drawModalBrain(e);
  }

  function closeBrainModal(): void {
    if (!modalOpen) return;
    modalOpen = false;
    modalCreatureId = -1;
    modal.hidden = true;
  }

  function modalPositions(genome: Genome): Map<number, NodePos> {
    const pos = new Map<number, NodePos>();
    placeModal(pos, genome.nodes.filter((n) => n.type === 'input'), MODAL_INPUT_X);
    placeModal(pos, genome.nodes.filter((n) => n.type === 'hidden'), MODAL_HIDDEN_X);
    placeModal(pos, genome.nodes.filter((n) => n.type === 'output'), MODAL_OUTPUT_X);
    return pos;
  }

  /** Spread one column evenly between the top and bottom margins. */
  function placeModal(pos: Map<number, NodePos>, nodes: NodeGene[], x: number): void {
    const n = nodes.length;
    for (let i = 0; i < n; i++) {
      const y = n === 1
        ? (MODAL_TOP + MODAL_BOTTOM) / 2
        : MODAL_TOP + ((MODAL_BOTTOM - MODAL_TOP) * i) / (n - 1);
      pos.set(nodes[i].id, { x, y });
    }
  }

  function drawModalBrain(e: Creature): void {
    const genome = e.genome;
    const scale = modalScale || 1;
    mctx.setTransform(scale, 0, 0, scale, 0, 0);
    mctx.clearRect(0, 0, MODAL_W, MODAL_H);
    const pos = modalPositions(genome);
    const acts = e.brain.activationMap();
    const live = acts.size > 0;

    for (const c of genome.connections) {
      const a = pos.get(c.from);
      const b = pos.get(c.to);
      if (!a || !b) continue;
      mctx.strokeStyle = brainLinkColor(c.enabled, c.weight, 0.22, 0.7, 0.15);
      mctx.lineWidth = c.enabled ? 1.2 : 1;
      mctx.beginPath();
      mctx.moveTo(a.x, a.y);
      mctx.lineTo(b.x, b.y);
      mctx.stroke();
    }

    for (const n of genome.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      mctx.fillStyle = '#181425';
      mctx.beginPath();
      mctx.arc(p.x, p.y, MODAL_NODE_R, 0, Math.PI * 2);
      mctx.fill();
      if (live) {
        const fill = brainActivationColor(acts.get(n.id) ?? 0);
        if (fill) {
          mctx.fillStyle = fill;
          mctx.beginPath();
          mctx.arc(p.x, p.y, MODAL_NODE_R, 0, Math.PI * 2);
          mctx.fill();
        }
      }
      mctx.strokeStyle = '#3a4466';
      mctx.lineWidth = 1;
      mctx.beginPath();
      mctx.arc(p.x, p.y, MODAL_NODE_R, 0, Math.PI * 2);
      mctx.stroke();
    }

    mctx.font = '11px "Cascadia Mono", "Consolas", monospace';
    mctx.textBaseline = 'middle';
    for (const n of genome.nodes) {
      const p = pos.get(n.id);
      if (!p) continue;
      if (n.type === 'input') {
        mctx.textAlign = 'right';
        mctx.fillStyle = '#8b9bb4';
        mctx.fillText(brainInputLabel(genome.type, n.id), p.x - MODAL_NODE_R - 8, p.y);
      } else if (n.type === 'output') {
        mctx.textAlign = 'left';
        mctx.fillStyle = '#c0cbdc';
        mctx.fillText(brainOutputLabel(genome.type, n.id), p.x + MODAL_NODE_R + 8, p.y);
      } else {
        mctx.textAlign = 'center';
        mctx.fillStyle = '#8b9bb4';
        mctx.fillText('h' + n.id, p.x, p.y - MODAL_NODE_R - 9);
      }
    }
  }

  brainEl.style.cursor = 'pointer';
  brainEl.title = 'click to enlarge';
  brainEl.addEventListener('click', () => {
    if (lastCreature) openBrainModal(lastCreature);
  });
  modalCloseEl.addEventListener('click', () => closeBrainModal());
  modal.addEventListener('click', (ev: MouseEvent) => {
    if (ev.target === modal) closeBrainModal();
  });
  window.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && modalOpen) closeBrainModal();
  });

  // ---- panel fit (no internal scrolling) ------------------------------------

  // Mirrors the .inspector-panel CSS budget: 170px top (130px under the
  // <=900px media query) + ~140px reserve for the ~100px bottom toolbar plus
  // gap/margin — the same arithmetic as max-height: calc(100vh - 310px).
  const PANEL_TOP = 170;
  const PANEL_TOP_NARROW = 130;
  const PANEL_NARROW_MAX = 900;
  const PANEL_RESERVE = 140;
  // Preferred floor keeps the 150px brain graph and legend legible; past it
  // the sprite preview is clamped further (never below 64px), and only when
  // the preview is at its floor and content STILL does not fit may the zoom
  // go down to the hard floor — a smaller-but-complete panel beats a clipped
  // one (hiding the legend or a note line is never acceptable).
  const PANEL_MIN_ZOOM = 0.55;
  const PANEL_HARD_MIN_ZOOM = 0.4;
  const PREVIEW_MIN_PX = 64;
  // Chrome/Edge are the target for the zoom-to-fit; Firefox <126 has no CSS
  // zoom, so there the panel keeps overflow-y: auto and skips the fit path
  // (content stays reachable by scrolling instead of being clipped).
  const supportsZoom = 'zoom' in document.body.style;
  let panelShown = false;
  let lastFitId = -1;
  let updatesSinceFit = 0;

  /**
   * Scale the panel down so its content fits the available viewport height
   * with no internal scrolling. Measures the natural content height at zoom 1
   * (resetting zoom first avoids measurement feedback loops) and zooms by
   * available/needed, clamped to [0.55, 1].
   */
  function fitPanel(): void {
    if (!supportsZoom) {
      panel.style.overflowY = 'auto';
      return;
    }
    panel.style.zoom = '';
    panel.style.maxHeight = '';
    panel.style.top = '';
    panel.style.overflowY = '';
    previewEl.style.maxHeight = '';
    const top = window.innerWidth <= PANEL_NARROW_MAX ? PANEL_TOP_NARROW : PANEL_TOP;
    // Both panel tops (170px, or 130px under the <=900px media query) sit
    // inside the same 310px CSS anchor (top + 140px reserve), so the anchor
    // always binds and `top` only matters for the zoom compensation below.
    const available = window.innerHeight - PANEL_TOP - PANEL_RESERVE;
    let needed = panel.scrollHeight + 2; // + top/bottom border
    let zoom = Math.max(PANEL_MIN_ZOOM, Math.min(1, available / needed));
    if (zoom >= 1) return;
    // Chrome's zoom scales the panel's own `top` but not its CSS max-height,
    // so restate both inline in unzoomed px: top/zoom keeps the panel anchored
    // where the CSS puts it, and maxHeight = available/zoom keeps the visual
    // height budget at `available`.
    const applyZoomStyles = (z: number): void => {
      panel.style.zoom = z.toFixed(3);
      // +16 px grace absorbs zoomed-text reflow rounding and the animated
      // preview's frame-to-frame height variation (a few px each), so the box
      // rarely binds and content is never clipped by a rounding hair; it
      // stays far inside the toolbar reserve.
      panel.style.maxHeight = Math.ceil(available / z) + 16 + 'px';
      panel.style.top = (top / z).toFixed(2) + 'px';
    };
    let appliedZoom = -1;
    for (let pass = 0; pass < 2; pass++) {
      applyZoomStyles(zoom);
      appliedZoom = zoom;
      // Zoomed text reflows slightly differently; re-measure once so the
      // final zoom is computed from the height the panel actually has.
      needed = panel.scrollHeight + 2;
      const zoom2 = Math.max(PANEL_MIN_ZOOM, Math.min(1, available / needed));
      if (zoom2 >= zoom) break;
      zoom = zoom2;
    }
    // The loop can exit with `zoom` newer than the styles on the panel (the
    // re-measure fired after the last apply); restate them so the styles and
    // the budget below are both computed from the final zoom.
    if (appliedZoom !== zoom) applyZoomStyles(zoom);
    // Stage A — the sprite preview yields first: clamp it further (never
    // below 64px) so the brain graph and legend stay visible.
    const shrinkPreview = (budget: number): void => {
      for (let pass = 0; pass < 3; pass++) {
        const overflow = panel.scrollHeight + 2 - budget;
        if (overflow <= 0) break;
        const previewH = previewEl.offsetHeight;
        // Shrink partially: take what the floor allows this pass and let the
        // next pass take more if content still does not fit.
        const next = Math.max(PREVIEW_MIN_PX, previewH - overflow);
        if (next >= previewH) break;
        previewEl.style.maxHeight = next + 'px';
      }
    };
    shrinkPreview(Math.floor(available / zoom));
    // Stage B — the preview is at its floor and content still overflows at
    // the 0.55 floor: zoom deeper (hard floor 0.4) instead of hiding any of
    // the brain graph, note lines or legend.
    for (let pass = 0; pass < 2; pass++) {
      const overflow = panel.scrollHeight + 2 - Math.floor(available / zoom);
      if (overflow <= 0) break;
      needed = panel.scrollHeight + 2;
      const deeper = Math.max(PANEL_HARD_MIN_ZOOM, Math.min(PANEL_MIN_ZOOM, available / needed));
      if (deeper >= PANEL_MIN_ZOOM) break; // fits at 0.55 after all
      zoom = deeper;
      applyZoomStyles(zoom);
      appliedZoom = zoom;
      shrinkPreview(Math.floor(available / zoom));
    }
    // True last resort (never reached at the supported viewports): content
    // exceeds even the hard floor's budget — let the panel scroll rather
    // than hide anything.
    if (panel.scrollHeight + 2 > Math.ceil(available / zoom) + 16) {
      panel.style.overflowY = 'auto';
    }
  }

  window.addEventListener('resize', () => {
    if (panelShown) fitPanel();
  });

  // ---- per-frame update -----------------------------------------------------

  return {
    update(world: World, selectionId: number, timeSeconds: number): void {
      const e = selectionId >= 0 ? findCreature(world, selectionId) : null;
      if (modalOpen && (!e || e.id !== modalCreatureId)) closeBrainModal();
      lastCreature = e;
      if (!e) {
        panelShown = false;
        panel.style.display = 'none';
        return;
      }
      const becameVisible = !panelShown;
      panelShown = true;
      panel.style.display = '';
      drawPreview(e, timeSeconds);
      kindEl.textContent = e.kind + ' \u00b7 sp ' + e.genome.speciesId
        + ' \u00b7 age ' + e.age.toFixed(1) + 's'
        + ' \u00b7 brain ' + e.brain.nodeCount + 'n/' + e.brain.enabledEdgeCount + 'e'
        + ' \u00b7 \u03b7 ' + e.brain.efficiency.toFixed(2);
      // Fish-only status; plants/corals have neither flag, excreta nor wounds.
      if (e.kind === 'fish') {
        statusEl.style.display = '';
        // Compact rows so no line overflows the panel width.
        const carried = (e as unknown as { carriedSeed?: unknown }).carriedSeed;
        const seedLine = carried === undefined ? '' : '\ncarrying seed: ' + (carried ? 'yes' : 'no');
        statusEl.textContent = 'hiding: ' + (e.hiding ? 'yes' : 'no')
          + ' \u00b7 excreta: ' + e.excreta.toFixed(2) + ' E'
          + '\nwounds: ' + e.wounds.toFixed(2)
          + seedLine;
        const perf = fishPerfText(e);
        perfEl.textContent = perf;
        perfEl.style.display = perf ? '' : 'none';
      } else if (e.kind === 'plant') {
        // round-19 two-resource model: show the ground-nutrient pool next to
        // the energy bar (photosynthesis fills energy, ground uptake nutrient)
        statusEl.style.display = '';
        statusEl.textContent = 'nutrient: ' + e.nutrient.toFixed(0) + ' / ' + e.nutrientMax.toFixed(0);
        perfEl.style.display = 'none';
        perfEl.textContent = '';
      } else {
        statusEl.style.display = 'none';
        statusEl.textContent = '';
        perfEl.style.display = 'none';
        perfEl.textContent = '';
      }
      energyFill.style.width = (Math.max(0, Math.min(1, e.energy / e.maxEnergy)) * 100).toFixed(1) + '%';
      // Brain age: the graph always shows the LAST think, not the current
      // tick — fish think every 2nd tick, plants/corals every 20th, while the
      // inspector repaints at 10 Hz.
      const actTick = brainActivationTick(e, world.tick);
      const stale = Math.max(0, world.tick - actTick);
      brainTickEl.textContent = actTick > 0
        ? 'activations tick ' + actTick + ' (' + stale + 't old) \u00b7 fish think every 2, flora every 20'
        : 'activations: none yet \u00b7 fish think every 2, flora every 20';
      // Seek sub-steps overwrite out[0]/out[1] after the think: show the
      // effective thrust/turn and flag when they differ from the graph.
      if (e.kind === 'fish') {
        const eff = effectiveFishOutput(e);
        brainEffEl.style.display = '';
        brainEffEl.textContent = 'effective thrust ' + eff.thrust.toFixed(2)
          + ' \u00b7 turn ' + eff.turn.toFixed(2)
          + (eff.overridden ? ' \u00b7 seek override' : '');
        brainEffEl.classList.toggle('ins-brain-override', eff.overridden);
      } else {
        brainEffEl.style.display = 'none';
        brainEffEl.classList.remove('ins-brain-override');
        brainEffEl.textContent = '';
      }
      drawGenes(e.genome, e.kind === 'fish', e.kind === 'plant');
      drawBrain(e.genome, e);
      if (modalOpen) drawModalBrain(e);
      updatesSinceFit++;
      // Fit after the content is drawn: on the hidden->visible transition for
      // a new selection, whenever the selected creature changes (the preview
      // size and visible gene rows change with it), and periodically (a
      // growing creature reshapes its preview under an ongoing selection).
      if (becameVisible || e.id !== lastFitId || updatesSinceFit >= 30) {
        updatesSinceFit = 0;
        lastFitId = e.id;
        fitPanel();
      }
    },
  };
}
