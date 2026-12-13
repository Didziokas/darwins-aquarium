/**
 * Procedural pixel-art sprite generation. Pure and DOM-free: output depends
 * only on the genome (and frame/size arguments), never on Math.random or time.
 * Style rules come from tmp/research/pixel-art-research.md:
 * 1 px hue-shifted outline enclosing everything, eye = black pupil + white
 * highlight, no 1-px-thin structural limbs, sprites face right.
 * Vision-pass v3: min fish length 10, fixed 3-px-wide eye block with sclera,
 * back shading never uses the pupil black (family shadow tone), fins overlap
 * their base by 1 px, tail root separated from the body by a real 1 px water
 * gap on both sides, min plant height 14 with >= 3 leaf clusters, coral
 * branches built from 3-5 curved arms with nubs + texture dots, non-white
 * coral tips, single-component + no-enclosed-pocket guarantees.
 */
import { hash32, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import type { CreatureKind } from '../core/types';
import type { Genome } from '../sim/genome';
import {
  EYE_HIGHLIGHT, EYE_PUPIL, EYE_SCLERA, coralFamily, fishFamily, plantFamily, patternAccent,
} from './palette';
import type { Rgba } from './palette';

export interface Sprite { w: number; h: number; data: Uint8ClampedArray }

// Scratch color ids (per-sprite-type rasterization map resolves id -> RGBA).
const C_NONE = 0;
const C_OUTLINE = 1;
const C_BASE = 2;
const C_LIGHT = 3;   // belly (fish) / leaf light / coral light rim
const C_ACCENT = 4;  // fins / tail / patterns / coral crest tips
const C_PUPIL = 5;
const C_WHITE = 6;
const C_STEM = 7;    // plants only
const C_SHADOW = 8;  // fish back shading (never the pupil black)
const C_SCLERA = 9;  // fish eye ring
const C_LEAF_HI = 8; // plants only: mid-leaf highlight tone
const C_PAT = 10;    // genome pattern pixels (patternHue-selected accent)

interface Buf {
  w: number; h: number;
  solid: Uint8Array;
  col: Uint8Array;
}

function makeBuf(w: number, h: number): Buf {
  return { w, h, solid: new Uint8Array(w * h), col: new Uint8Array(w * h) };
}

function put(b: Buf, x: number, y: number, c: number): void {
  if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
  const i = y * b.w + x;
  b.solid[i] = 1;
  b.col[i] = c;
}

function solidAt(b: Buf, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= b.w || y >= b.h) return false;
  return b.solid[y * b.w + x] === 1;
}

/** True when the cell and all four 4-neighbors are filled (strictly interior). */
function interior(b: Buf, x: number, y: number): boolean {
  return solidAt(b, x, y) && solidAt(b, x - 1, y) && solidAt(b, x + 1, y)
    && solidAt(b, x, y - 1) && solidAt(b, x, y + 1);
}

/**
 * Keeps only the largest 4-connected solid component so no detached specks
 * (stray fin pixels, off-body highlights) can ever ship.
 */
function keepLargestComponent(b: Buf): void {
  const n = b.w * b.h;
  const comp = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < n; start++) {
    if (b.solid[start] !== 1 || comp[start] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    comp[start] = id;
    stack.push(start);
    while (stack.length > 0) {
      const p = stack.pop() as number;
      size++;
      const x = p % b.w;
      const y = (p - x) / b.w;
      const tryPush = (nx: number, ny: number): void => {
        if (nx < 0 || ny < 0 || nx >= b.w || ny >= b.h) return;
        const q = ny * b.w + nx;
        if (b.solid[q] === 1 && comp[q] < 0) {
          comp[q] = id;
          stack.push(q);
        }
      };
      tryPush(x - 1, y);
      tryPush(x + 1, y);
      tryPush(x, y - 1);
      tryPush(x, y + 1);
    }
    sizes.push(size);
  }
  if (sizes.length <= 1) return;
  let best = 0;
  for (let k = 1; k < sizes.length; k++) if (sizes[k] > sizes[best]) best = k;
  for (let i = 0; i < n; i++) {
    if (b.solid[i] === 1 && comp[i] !== best) {
      b.solid[i] = 0;
      b.col[i] = C_NONE;
    }
  }
}

/**
 * Adds a 1 px outline in color id 1 around the whole solid silhouette
 * (computed against a snapshot, so the outline itself never grows).
 */
function outlinePass(b: Buf): void {
  const snapshot = b.solid.slice();
  for (let y = 0; y < b.h; y++) {
    for (let x = 0; x < b.w; x++) {
      const i = y * b.w + x;
      if (snapshot[i] === 1) continue;
      if (solidSnap(snapshot, b, x - 1, y) || solidSnap(snapshot, b, x + 1, y)
        || solidSnap(snapshot, b, x, y - 1) || solidSnap(snapshot, b, x, y + 1)) {
        b.solid[i] = 1;
        b.col[i] = C_OUTLINE;
      }
    }
  }
}

function solidSnap(snapshot: Uint8Array, b: Buf, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= b.w || y >= b.h) return false;
  return snapshot[y * b.w + x] === 1;
}

/**
 * Fills transparent pockets that cannot reach the sprite border with the
 * given color (junction crotches between fins/branches/leaves), so every
 * sprite is one solid component with no hollow cells.
 */
function fillEnclosed(b: Buf, c: number): void {
  const n = b.w * b.h;
  const reach = new Uint8Array(n);
  const stack: number[] = [];
  const push = (x: number, y: number): void => {
    if (x < 0 || y < 0 || x >= b.w || y >= b.h) return;
    const i = y * b.w + x;
    if (reach[i] || b.solid[i] === 1) return;
    reach[i] = 1;
    stack.push(i);
  };
  for (let x = 0; x < b.w; x++) { push(x, 0); push(x, b.h - 1); }
  for (let y = 0; y < b.h; y++) { push(0, y); push(b.w - 1, y); }
  while (stack.length > 0) {
    const p = stack.pop() as number;
    const x = p % b.w;
    const y = (p - x) / b.w;
    push(x - 1, y); push(x + 1, y); push(x, y - 1); push(x, y + 1);
  }
  for (let i = 0; i < n; i++) {
    if (b.solid[i] !== 1 && !reach[i]) {
      b.solid[i] = 1;
      b.col[i] = c;
    }
  }
}

function rasterize(b: Buf, map: readonly Rgba[], decorate?: (buf: Buf) => void, holeFill = C_BASE): Sprite {
  keepLargestComponent(b);
  outlinePass(b);
  // Decorations (fish eye, peduncle seam) run after the outline pass so the
  // outline can never overwrite them.
  if (decorate) decorate(b);
  // Pocket fill runs last: the 1 px outline itself can seal diagonal
  // channels, so only the final mask knows which cells are truly enclosed.
  fillEnclosed(b, holeFill);
  const data = new Uint8ClampedArray(b.w * b.h * 4);
  for (let i = 0; i < b.w * b.h; i++) {
    const c = map[b.col[i]];
    if (b.col[i] === C_NONE || !c) continue;
    data[i * 4] = c[0];
    data[i * 4 + 1] = c[1];
    data[i * 4 + 2] = c[2];
    data[i * 4 + 3] = c[3];
  }
  return { w: b.w, h: b.h, data };
}

const q = (v: number): number => Math.round(v * 255);

/** Stable seed from every gene value so equal genomes always draw identically. */
function geneSeed(g: Genome): number {
  const a = g.appearance;
  const t = g.traits;
  const kind = g.type === 'fish' ? 1 : g.type === 'plant' ? 2 : 3;
  return hash32(
    kind,
    q(a.hue), q(a.bodyDepth), q(a.taper), q(a.tailKind), q(a.tailLen),
    q(a.dorsal), q(a.finSize), q(a.patternKind), q(a.patternHue), q(a.eyeSize),
    q(a.plantLeaf), q(a.bushiness), q(a.coralShape), q(a.surface),
    q(t.size), q(t.efficiency ?? 0.5), q(t.toxicity), q(t.resistance),
    q(t.vision), q(t.repro), q(t.lifespan),
  );
}

const wrap = (frame: number, count: number): number => ((frame % count) + count) % count;
const clampInt = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(v)));

// ---------------------------------------------------------------------------
// Fish
// ---------------------------------------------------------------------------

interface FishGeo {
  L: number; depthH: number; maxHH: number;
  tailPx: number; tailTipHH: number; tailRootHH: number; notchHH: number; tailKind: number;
  dorsalH: number; dorsalW: number; pecH: number; pecW: number;
  pattern: number; patternColor: number; shear: number; bigEye: boolean;
  padTop: number; bodyTop: number; bodyBot: number;
  bodyX0: number; bodyX1: number; w: number; h: number; midY: number;
  topY: number[]; botY: number[];
  pivotX: number;
}

/**
 * Deterministic fish geometry shared by the renderer, the eye anchor and the
 * tail-root probe: params, mirrored rough-edged body profile (peduncle column
 * pinched so the tail root reads narrower than the body; the junction is
 * joined by an outline-color seam, never a background gap), a head-top dip
 * for snout asymmetry, plus the gene-seeded rng positioned right after the
 * rough-edge decisions.
 */
function fishGeometry(genome: Genome, sizePx?: number): { geo: FishGeo; rng: Rng } {
  const a = genome.appearance;
  const t = genome.traits;

  // Body length: an explicit sizePx (clamped 6..48, caller-quantized) or the
  // adult sim size formula.
  const L = sizePx !== undefined
    ? clampInt(sizePx, 6, 48)
    : Math.max(6, Math.round(12 + t.size * 28 + t.biteForce * 8)); // body length 12..48 px, matches sim size
  const depthH = Math.max(3, Math.round(L * (0.4 + 0.35 * a.bodyDepth))); // 0.4..0.75 x L
  const maxHH = Math.max(1, (depthH + 1) >> 1); // half-height in rows

  const tailPx = Math.max(3, Math.round(L * (0.15 + 0.2 * a.tailLen)));
  const tailTipHH = Math.max(2, Math.ceil(depthH * 0.225 + 0.5)); // free-edge span >= 0.45 x depth
  const notchHH = Math.max(1, Math.round(maxHH * 0.3));           // peduncle pinch
  // Trapezoid tail: the bottleneck sits at the body. The root half-height is
  // ~35% of the tip half-height (clamped to stay strictly narrower), and the
  // fin expands monotonically to the wider free edge.
  const tailRootHH = Math.max(1, Math.min(tailTipHH - 1, Math.round(tailTipHH * 0.35)));
  // Forked tails only on larger fish (small forks fragment); otherwise a
  // deterministic fan/rounded pick keeps every small tail one solid piece.
  const tailKind = L < 18
    ? (a.tailKind < 0.5 ? 1 : 2)
    : a.tailKind < 1 / 3 ? 0 : a.tailKind < 2 / 3 ? 1 : 2;
  const dorsalH = Math.max(2, Math.round(a.dorsal * depthH * 0.6)); // always present
  const dorsalW = Math.max(3, Math.round(L * (0.25 + 0.2 * a.dorsal)));
  const pecH = Math.max(1, Math.round(1 + a.finSize * depthH * 0.35)); // always present
  const pecW = Math.max(2, Math.round(2 + a.finSize * 3));
  const pattern = a.patternKind < 1 / 3 ? 0 : a.patternKind < 2 / 3 ? 1 : 2; // none/stripes/spots
  const patternColor = C_PAT; // patternHue picks the accent color in the sprite map
  const shear = L >= 20 ? 2 : 1; // tail tip vertical excursion
  const bigEye = (L >= 10 && L <= 16) || a.eyeSize > 0.7; // tiny/large get the compact block

  const rng = makeRng(geneSeed(genome));

  // Layout (head at the right, tail extends to the left).
  const padTop = shear + 2;
  const bodyTop = padTop + dorsalH;
  const bodyBot = bodyTop + depthH - 1;
  const bodyX0 = tailPx;
  const bodyX1 = bodyX0 + L - 1;
  const w = tailPx + L + 2;
  const h = bodyBot + 2 + shear + Math.max(pecH, 1) + 1;
  const midY = bodyTop + (depthH - 1) / 2;

  const pedHH = clampInt(maxHH * (0.5 - 0.25 * a.taper), 1, Math.max(1, maxHH - 1));
  const noseHH = Math.max(1, Math.round(maxHH * 0.45));
  const peakU = 0.35 + 0.3 * a.taper; // hump position shifts with the taper gene
  const halfH = (u: number): number => {
    let hh: number;
    if (u <= peakU) {
      const k = peakU > 0 ? u / peakU : 1;
      hh = pedHH + (maxHH - pedHH) * (1 - (1 - k) * (1 - k));
    } else {
      const k = (u - peakU) / (1 - peakU);
      hh = maxHH - (maxHH - noseHH) * Math.pow(k, 1.4);
    }
    return Math.max(1, Math.round(hh));
  };

  // Mirrored rough edge: one decision per column applied to top and bottom.
  const rough: boolean[] = [];
  for (let i = 0; i < L; i++) rough.push(rng.next() < 0.35 && i / L > 0.1 && i / L < 0.9);

  const topY: number[] = [];
  const botY: number[] = [];
  // Snout asymmetry: the head's top edge dips 1 px toward the nose while the
  // jaw line stays full, so the body never reads as a plain symmetric lump.
  const headStart = L - Math.max(2, Math.round(L * 0.28));
  for (let i = 0; i < L; i++) {
    let hh = halfH(L > 1 ? i / (L - 1) : 1);
    if (rough[i]) hh = Math.min(maxHH + 1, hh + 1);
    // Peduncle pinch: column 0 narrow, column 1 strictly taller, so the
    // tail root reads as its own shape against the body (joined by the seam).
    if (i === 0) hh = notchHH;
    if (i === 1) hh = Math.max(hh, notchHH + 1);
    const ty0 = Math.round(midY - hh + 0.5);
    const ty = i >= headStart && hh >= 2 ? ty0 + 1 : ty0;
    topY.push(ty);
    botY.push(ty0 + 2 * hh - 2);
  }

  const pivotX = bodyX0 + Math.round(L * 0.65);
  const geo: FishGeo = {
    L, depthH, maxHH, tailPx, tailTipHH, tailRootHH, notchHH, tailKind,
    dorsalH, dorsalW, pecH, pecW, pattern, patternColor, shear, bigEye,
    padTop, bodyTop, bodyBot, bodyX0, bodyX1, w, h, midY, topY, botY, pivotX,
  };
  return { geo, rng };
}

interface EyeLayout { ex: number; ey: number; big: boolean }

/** Eye block placement: 3 px wide, clamped fully inside the head silhouette. */
function eyeLayout(geo: FishGeo): EyeLayout {
  const big = geo.bigEye;
  const ex = geo.bodyX1 - (big ? 3 : 2);
  const i0 = ex - geo.bodyX0;
  let lo = geo.topY[i0];
  let hi = geo.botY[i0];
  for (let k = 1; k <= 2; k++) {
    const i = i0 + k;
    if (i >= geo.L) break;
    lo = Math.max(lo, geo.topY[i]);
    hi = Math.min(hi, geo.botY[i]);
  }
  let ey = Math.round(geo.midY - Math.max(1, geo.maxHH * 0.45));
  if (hi - 1 >= lo) ey = Math.max(lo, Math.min(ey, hi - 1));
  else ey = lo;
  return { ex, ey, big };
}

/** Expected eye anchor in sprite coordinates (for render probes/inspector). */
export function fishEyeAnchor(genome: Genome): { x: number; y: number } {
  const { geo } = fishGeometry(genome);
  const eye = eyeLayout(geo);
  return { x: eye.ex + 1, y: eye.ey };
}

/**
 * Tail-root probe geometry (frame-0 coords): the body junction column
 * (x/y0/y1, the pinched peduncle span), the tail-side root column just left
 * of the junction (tailX/tailY0/tailY1, the trapezoid bottleneck) and the
 * free-edge tip column (tipX/tipY0/tipY1, the widest span; fan/rounded
 * tails trim its corners, so the drawn edge is slightly softer). Root
 * half-height is ~35% of the tip half-height.
 */
export function fishTailRoot(genome: Genome): {
  x: number; y0: number; y1: number;
  tailX: number; tailY0: number; tailY1: number;
  tipX: number; tipY0: number; tipY1: number;
} {
  const { geo } = fishGeometry(genome);
  const rootHH = Math.max(1, Math.min(geo.tailTipHH - 1, Math.round(geo.tailTipHH * 0.35)));
  const ty = Math.round(geo.midY - rootHH + 0.5);
  const tipHH = geo.tailTipHH;
  const tipTy = Math.round(geo.midY - tipHH + 0.5);
  return {
    x: geo.bodyX0, y0: geo.topY[0], y1: geo.botY[0],
    tailX: geo.bodyX0 - 1, tailY0: ty, tailY1: ty + 2 * rootHH - 2,
    tipX: 0, tipY0: tipTy, tipY1: tipTy + 2 * tipHH - 2,
  };
}

/**
 * 4 swim frames (0..3). Frame 1/3 shift the tail tip (and progressively less
 * of the rear body) by +-1..2 px; the pectoral fin bobs; silhouette preserved.
 * The caudal fin is its own accent tone, an expanding trapezoid bottlenecked
 * at the body (root ~35% of the tip half-height, widening monotonically to
 * the free edge), joined to the body by a 1 px outline-color seam at the
 * peduncle (no background gap); forked tails split into two lobes with a
 * clean notch, fan/rounded tails soften the outer edge; dorsal/pectoral
 * fins overlap their base by 1 px.
 */
export function fishSprite(genome: Genome, frame: number, sizePx?: number): Sprite {
  const f = wrap(frame, 4);
  const fam = fishFamily(genome.appearance.hue);
  const { geo, rng } = fishGeometry(genome, sizePx);
  const {
    L, tailPx, tailTipHH, tailRootHH, tailKind,
    dorsalH, dorsalW, pecH, pecW, pattern, patternColor, shear,
    bodyX0, bodyX1, w, h, midY, topY, botY, pivotX,
  } = geo;
  const eye = eyeLayout(geo);

  // Frame shear: 0 at the pivot (front third), full excursion at the tail tip.
  const tailDy = [0, shear, 0, -shear][f];
  const colDy = (x: number): number => {
    if (tailDy === 0) return 0;
    const k = Math.max(0, Math.min(1, (pivotX - x) / pivotX));
    return Math.round(tailDy * k);
  };

  const b = makeBuf(w, h);

  // Body core: mirrored profile columns; belly band stays off the head so no
  // thin light streak crosses it; back line uses the family shadow tone.
  for (let i = 0; i < L; i++) {
    const x = bodyX0 + i;
    const dy = colDy(x);
    const span = Math.max(1, (botY[i] - topY[i]) / 2);
    for (let y = topY[i]; y <= botY[i]; y++) {
      let c = C_BASE;
      const rel = (y - midY) / span; // unsheared relative depth
      if ((i > L * 0.25 && rel > 0.35) || rel > 0.55) c = C_LIGHT;
      if (y === topY[i]) c = C_SHADOW;
      put(b, x, y + dy, c);
    }
  }

  // Dorsal fin: filled triangle overlapping the back by 1 px (no base gap).
  if (dorsalH > 0) {
    const dX0 = bodyX0 + Math.max(2, Math.round(L * 0.25));
    for (let j = 0; j < dorsalW; j++) {
      const x = dX0 + j;
      if (x > bodyX1 - 2) break;
      const i = x - bodyX0;
      const half = Math.max(1, Math.floor(dorsalW / 2));
      const hhD = Math.max(1, Math.round(dorsalH * (1 - Math.abs(j - half) / half)));
      const dy = colDy(x);
      for (let y = topY[i] - hhD; y <= topY[i]; y++) {
        // Base row reads as a dark seam where the fin meets the back.
        put(b, x, y + dy, y === topY[i] ? C_OUTLINE : C_ACCENT);
      }
    }
  }

  // Caudal fin: own tone, an expanding trapezoid — bottleneck at the body
  // (root ~35% of the tip half-height), flaring monotonically to the free
  // edge. Forks split into two lobes whose notch opens toward the tip and
  // closes at the root (one connected piece); fan/rounded tails share the
  // same silhouette with the outer-edge corners softened. Tiny fish (L <= 10)
  // get the high-contrast belly tone so the fin never reads as a
  // low-contrast blob against the body.
  const tailTone = L <= 10 ? C_LIGHT : C_ACCENT;
  // Outer-edge corner trim depth for fan/rounded tails (forks keep crisp
  // lobe tips); skipped only while the column is thick enough to spare them.
  const softD = tailKind === 0 ? 0 : tailTipHH >= 4 ? 2 : 1;
  // Columns are drawn root -> tip and each sheared span is extended until it
  // overlaps its root-side neighbor: narrow bottleneck columns shifted by
  // the swim shear must never lose row contact (the fin bends as one piece).
  let prevTyS = -1;
  let prevByS = -1;
  for (let x = tailPx - 1; x >= 0; x--) {
    const dy = colDy(x);
    const k = tailPx > 1 ? x / (tailPx - 1) : 1; // 0 at tip -> 1 at root
    const hhT = Math.max(1, Math.round(tailRootHH + (tailTipHH - tailRootHH) * (1 - k)));
    const ty = Math.round(midY - hhT + 0.5);
    const by = ty + 2 * hhT - 2;
    const center = (ty + by) / 2;
    // Fork opens at the trailing edge (tip, k=0) and closes at the root, at
    // most half the tail height deep, so the tail stays one connected piece.
    const notch = tailKind === 0 ? Math.round(hhT * 0.5 * (1 - k)) : 0;
    let sy0 = ty + dy;
    let sy1 = by + dy;
    if (prevByS >= 0) {
      if (sy0 > prevByS) sy0 = prevByS;
      else if (sy1 < prevTyS) sy1 = prevTyS;
    }
    for (let y = sy0; y <= sy1; y++) {
      const uy = y - dy; // unsheared row for the tone/notch/trim decisions
      if (uy < ty || uy > by) {
        put(b, x, y, tailTone); // shear-contact extension row
        continue;
      }
      if (tailKind === 0 && Math.abs(uy - center) < notch && hhT >= 3) continue;
      if (softD > 0 && x < softD && (uy === ty || uy === by) && hhT >= 3) continue;
      put(b, x, y, uy === ty ? C_SHADOW : tailTone);
    }
    prevTyS = sy0;
    prevByS = sy1;
  }

  // Pectoral fin: accent triangle hanging flush off the lower flank, drawn
  // per column from the body edge (1 px overlap) so no base gap can open.
  if (pecH > 0) {
    const iPec = Math.round(L * 0.5);
    const ax = bodyX0 + iPec;
    const bob = [0, 1, 1, 0][f];
    const anchorBase = botY[iPec] + colDy(ax) + 1 + bob;
    const span = Math.max(pecW, 2);
    for (let j = 0; j < span; j++) {
      const x = ax - j;
      const i = x - bodyX0;
      if (i < 0) break;
      const top = botY[i] + colDy(x); // 1 px overlap into the body
      const bottom = anchorBase + Math.max(1, Math.round((pecH * (j + 1)) / span)) - 1;
      for (let y = top; y <= bottom; y++) put(b, x, y, C_ACCENT);
    }
  }

  // Snout notch: a 1 px dark mouth pixel on the lower-front nose column so
  // the head does not read as a round lump (applies at every size; the
  // bottom-jaw position never collides with the eye block).
  {
    const ni = L - 1;
    const top = topY[ni];
    const bot = botY[ni];
    if (bot - top + 1 >= 2) put(b, bodyX0 + ni, bot, C_OUTLINE);
  }

  // Pattern layer, strictly interior to the body.
  if (pattern === 1) {
    const sw = L >= 16 ? 2 : 1;
    const gap = Math.max(3, Math.round(L / 5));
    for (let x = bodyX0 + Math.round(L * 0.3); x < bodyX1 - 1; x += gap) {
      for (let xx = x; xx < Math.min(x + sw, bodyX1 - 1); xx++) {
        const dy = colDy(xx);
        const i = xx - bodyX0;
        for (let y = topY[i]; y <= botY[i]; y++) {
          if (interior(b, xx, y + dy)) put(b, xx, y + dy, patternColor);
        }
      }
    }
  } else if (pattern === 2) {
    const spots = Math.max(2, Math.round(L / 6));
    for (let s = 0; s < spots; s++) {
      const i = 1 + Math.floor(rng.next() * (L - 2));
      const x = bodyX0 + i;
      const dy = colDy(x);
      const lo = topY[i] + 1;
      const hi = botY[i] - 1;
      if (hi < lo) continue;
      const y = lo + Math.floor(rng.next() * (hi - lo + 1));
      if (interior(b, x, y + dy)) {
        put(b, x, y + dy, patternColor);
        if (L >= 16 && interior(b, x + 1, y + dy)) put(b, x + 1, y + dy, patternColor);
      }
    }
  }

  // Post-outline decoration: first the tail-boundary seam — every cell of the
  // boundary column with solid neighbors on both sides becomes a 1 px
  // outline-color seam pixel (this both joins the pinch rows and closes the
  // notch pocket the snapshot-based outline pass cannot see), then the eye
  // block. Every put guarded to sensible bounds.
  const drawEye = (buf: Buf): void => {
    const safe = (x: number, y: number, c: number): void => {
      if (solidAt(buf, x, y)) put(buf, x, y, c);
    };
    for (let y = 0; y < buf.h; y++) {
      if (solidAt(buf, bodyX0 - 1, y) && solidAt(buf, bodyX0 + 1, y)) {
        put(buf, bodyX0, y, C_OUTLINE);
      }
    }
    if (eye.big) {
      safe(eye.ex, eye.ey, C_PUPIL);
      safe(eye.ex + 1, eye.ey, C_PUPIL);
      safe(eye.ex, eye.ey + 1, C_PUPIL);
      safe(eye.ex + 1, eye.ey + 1, C_PUPIL);
      safe(eye.ex + 2, eye.ey, C_WHITE);
      safe(eye.ex + 2, eye.ey + 1, C_SCLERA);
    } else {
      safe(eye.ex, eye.ey, C_PUPIL);
      safe(eye.ex + 1, eye.ey, C_PUPIL);
      safe(eye.ex, eye.ey + 1, C_PUPIL);
      safe(eye.ex + 1, eye.ey + 1, C_PUPIL);
      safe(eye.ex + 1, eye.ey, C_WHITE); // highlight inside the pupil
      safe(eye.ex + 2, eye.ey, C_SCLERA);
    }
  };

  return rasterize(b, [
    [0, 0, 0, 0], fam.outline, fam.base, fam.belly, fam.accent,
    EYE_PUPIL, EYE_HIGHLIGHT, [0, 0, 0, 0], fam.shadow, EYE_SCLERA,
    patternAccent(genome.appearance.patternHue), // id 10: genome pattern pixels
  ], drawEye, C_LIGHT);
}

// ---------------------------------------------------------------------------
// Plants
// ---------------------------------------------------------------------------

/**
 * 3 sway frames: the upper half of the stem shifts by -1..2 / 0 / +1..2 px
 * (tapered by height fraction, amplitude scaled by plant height) while the
 * base stays fixed. Rooted at the bottom row; caller quantizes heightPx.
 * Minimum rendered height 22 px; short plants pack leaf pairs along the whole
 * stem (>= 16 leaf px guaranteed); leaf clusters get a rim on their
 * sunlit (upper-left) edges so foliage separates from dark water.
 * patternKind draws a genome leaf pattern (veins / spots / tip accent) in
 * the patternHue-selected accent tone.
 */
export function plantSprite(genome: Genome, frame: number, heightPx: number): Sprite {
  const f = wrap(frame, 3);
  const a = genome.appearance;
  const fam = plantFamily(a.hue);
  // doubled clamp (was 22..180) with the doubled plant heights
  const H = clampInt(heightPx, 22, 360);
  const bush = a.bushiness;
  const amp = H >= 48 ? 4 : H >= 24 ? 2 : 1;
  const dx = [-amp, 0, amp][f];

  // doubled leaf length/spread (was 3..7) fills the wider canvas at the
  // doubled heights; the canvas width is height-independent, so the spread
  // itself carries the 2x width
  const leafLen = clampInt(6 + a.plantLeaf * 4 + bush * 4, 6, 14);
  // Genome leaf pattern: veins (midrib + edge) / spots (dots) / tip accent,
  // drawn in the patternHue-selected accent tone.
  const pattern = a.patternKind < 1 / 3 ? 0 : a.patternKind < 2 / 3 ? 1 : 2;
  const leafPixels: Array<[number, number]> = []; // base-tone leaf px (for spots)
  // Short plants cap the node spacing so leaves run the whole stem, not
  // just the top (H=22 -> spacing <= 6, i.e. 4+ nodes).
  const nodeGap = Math.max(3, Math.min(Math.round(9 - bush * 5), Math.max(3, Math.round(H / 4))));
  const pad = leafLen + amp + 4;
  const w = pad * 2 + 3;
  const h = H + 4;
  const cx = Math.floor(w / 2); // stem center; stem spans cx-1..cx+1 (3 px)
  const baseY = h - 3;
  const topY0 = baseY - H + 1;

  const rng = makeRng(geneSeed(genome));
  const b = makeBuf(w, h);

  // Sway offset: zero in the rooted lower half, full amplitude at the tip.
  const swayOff = (y: number): number => {
    const frac = Math.min(1, Math.max(0, (baseY - y - 2) / Math.max(1, H * 0.5)));
    return Math.round(dx * frac);
  };

  // Stem: solid 3 px wide from root to tip.
  for (let y = baseY; y >= topY0; y--) {
    const off = swayOff(y);
    for (let sx = cx - 1; sx <= cx + 1; sx++) put(b, sx + off, y, C_STEM);
  }

  // Leaf clusters: solid pointed ovals (3 px at the base, tapering to a
  // point, never fewer than 3x2 solid px) starting inside the stem so they
  // always connect; each column overlaps the previous one.
  const drawLeaf = (y: number, side: number, steep: boolean): void => {
    const off = swayOff(y);
    let prevTop = y + 1;
    let prevBot = y + 1;
    for (let i = 0; i < leafLen; i++) {
      const lx = cx + off + side * i;
      const rise = steep ? 0.8 : 0.4;
      const ly = y - Math.round(i * rise);
      const th = i >= leafLen - 1 ? 1 : i < leafLen / 2 ? 3 : 2;
      let top = ly;
      let bot = ly + th - 1;
      if (bot < prevTop) { bot = prevTop; top = prevTop; }
      else if (top > prevBot) { top = prevBot; bot = prevBot; }
      for (let k = top; k <= bot; k++) {
        put(b, lx, k, C_BASE); // leaf tone
        leafPixels.push([lx, k]);
      }
      if (i === Math.floor(leafLen / 2)) put(b, lx, top, C_LEAF_HI); // highlight pixel
      if (pattern === 0 && i > 0) {
        // Veins: 1 px accent midrib along the leaf length, reaching the edge.
        put(b, lx, Math.round((top + bot) / 2), C_PAT);
      }
      if (pattern === 2 && i === leafLen - 1) put(b, lx, top, C_PAT); // tip accent
      prevTop = top;
      prevBot = bot;
    }
  };

  // Node positions; at least 3 clusters at every bushiness (never a twig).
  const ys: number[] = [];
  for (let y = baseY - 2; y >= topY0 + 1; y -= nodeGap) ys.push(y);
  if (ys.length < 3) {
    const step = Math.max(2, Math.floor((baseY - 2 - topY0) / 3));
    for (let y = topY0 + 1; ys.length < 3 && y <= baseY - 2; y += step) {
      if (!ys.some((v) => Math.abs(v - y) < 2)) ys.push(y);
    }
    ys.sort((p, n) => n - p);
  }
  let side = rng.next() < 0.5 ? 1 : -1;
  const pairEveryNode = H < 32; // short plants leaf out along the whole stem
  ys.forEach((y, idx) => {
    drawLeaf(y, side, false);
    // The lowest node (and every node on short plants) carries a full leaf
    // pair so the plant never reads as a bare stick.
    if (idx === 0 || pairEveryNode || bush > 0.75) drawLeaf(y, -side, false);
    if (bush > 0.45) drawLeaf(Math.max(topY0 + 1, y - 1), side, true);
    side = -side;
  });

  // Spots: 2-3 px accent dots on random leaf pixels (gene-seeded rng).
  if (pattern === 1) {
    const dots = 2 + Math.round(bush * 2);
    for (let d = 0; d < dots && leafPixels.length > 0; d++) {
      const [sx, sy] = leafPixels[Math.floor(rng.next() * leafPixels.length)];
      put(b, sx, sy, C_PAT);
      if (rng.next() < 0.5) {
        const j = (sy + 1) * w + sx;
        if (b.solid[j] === 1 && b.col[j] === C_BASE) put(b, sx, sy + 1, C_PAT);
      } else {
        const j = sy * w + sx + 1;
        if (b.solid[j] === 1 && b.col[j] === C_BASE) put(b, sx + 1, sy, C_PAT);
      }
    }
  }

  // Accent bud at the growing tip (attached to the stem top).
  const tipOff = swayOff(topY0);
  put(b, cx + tipOff, topY0 - 1, C_ACCENT);
  put(b, cx + 1 + tipOff, topY0 - 1, C_ACCENT);

  // Sunlit rim: leaf pixels with an exposed upper or left neighbor read as
  // the light-catching edge (family rim tone); undersides keep the base tone.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (b.solid[i] !== 1 || b.col[i] !== C_BASE) continue;
      if (!solidAt(b, x, y - 1) || !solidAt(b, x - 1, y)) b.col[i] = C_LIGHT;
    }
  }

  return rasterize(b, [
    [0, 0, 0, 0], fam.outline, fam.leaf, fam.leafLight, fam.accent,
    EYE_PUPIL, EYE_HIGHLIGHT, fam.stem, fam.highlight,
    [0, 0, 0, 0], patternAccent(a.patternHue), // id 10: leaf pattern pixels
  ], undefined, C_BASE);
}

// ---------------------------------------------------------------------------
// Corals
// ---------------------------------------------------------------------------

/** Thickness-2 Bresenham segment (never a 1-px structural limb). */
function seg2(b: Buf, x0: number, y0: number, x1: number, y1: number, c: number): void {
  const ax0 = Math.round(x0);
  const ay0 = Math.round(y0);
  const ax1 = Math.round(x1);
  const ay1 = Math.round(y1);
  const dx = Math.abs(ax1 - ax0);
  const dy = Math.abs(ay1 - ay0);
  const sx = ax0 < ax1 ? 1 : -1;
  const sy = ay0 < ay1 ? 1 : -1;
  let err = dx - dy;
  let x = ax0;
  let y = ay0;
  // Integer Bresenham terminates on its own; the cap is pure paranoia.
  const maxSteps = 2 * (dx + dy) + 4;
  for (let step = 0; step <= maxSteps; step++) {
    put(b, x, y, c);
    if (dx >= dy) put(b, x, y + 1, c);
    else put(b, x + 1, y, c);
    if (x === ax1 && y === ay1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x += sx; }
    if (e2 < dx) { err += dx; y += sy; }
  }
}

function fillDisk(b: Buf, cx: number, cy: number, r: number, c: number): void {
  const icx = Math.round(cx);
  const icy = Math.round(cy);
  for (let y = -r; y <= r; y++) {
    for (let x = -r; x <= r; x++) {
      if (x * x + y * y <= r * r + r * 0.5) put(b, icx + x, icy + y, c);
    }
  }
}

/**
 * 3 pulse frames shifting the tips by -2/0/+2 px. branch/fan/knob grammar
 * from AppearanceGenes.coralShape, anchored by a foot (>= 5 px wide) at the
 * bottom. Crest/highlight shading runs over the finished geometry so bright
 * pixels always sit ON the coral in light family tones (never pure white).
 */
export function coralSprite(genome: Genome, frame: number, sizePx: number): Sprite {
  const f = wrap(frame, 3);
  const a = genome.appearance;
  const fam = coralFamily(a.hue);
  // doubled clamp (was 10..30) with the doubled coral sizes; the 2S+9 canvas
  // width and the S-proportional arm reach then give the doubled sprite width
  const S0 = clampInt(sizePx, 10, 60);
  const shape = a.coralShape < 1 / 3 ? 0 : a.coralShape < 2 / 3 ? 1 : 2; // branch/fan/knob
  const S = shape === 0 ? Math.max(14, S0) : S0; // branches need room for arms
  const tipDy = [-2, 0, 2][f];
  // Genome surface pattern: banding / spots / gradient tips, in the
  // patternHue-selected accent tone.
  const pattern = a.patternKind < 1 / 3 ? 0 : a.patternKind < 2 / 3 ? 1 : 2;

  const w = S * 2 + 9; // generous margins so the 1 px outline never clips
  const h = S + 8;
  const bx = Math.floor(w / 2);
  const floorY = h - 3;
  const rng = makeRng(geneSeed(genome));
  const b = makeBuf(w, h);

  // Foot: anchors the coral to the sea floor (>= 5 px wide).
  const footW = Math.max(5, Math.round(S * 0.5));
  for (let x = bx - Math.floor(footW / 2); x <= bx + Math.floor(footW / 2); x++) {
    put(b, x, floorY, C_BASE);
    put(b, x, floorY + 1, C_BASE);
  }

  // Wavy tip curl, attached to the segment end (crest pass adds the color).
  const tip = (x: number, y: number, dir: number): void => {
    const tx = Math.round(x);
    const ty = Math.round(y) + tipDy;
    put(b, tx, ty, C_BASE);
    put(b, tx + dir, ty, C_BASE);
  };

  if (shape === 0) {
    // Branch: 3-5 curved arms rising from the foot, each with 1-2 side nubs
    // and 2-3 interior texture dots — organic, not a bare "I"/"Y".
    const arms = 3 + Math.floor(rng.next() * 3); // 3..5
    const segs = 2 + (S >= 40 ? 1 : 0); // doubled with the doubled coral sizes
    for (let arm = 0; arm < arms; arm++) {
      const t = arms > 1 ? arm / (arms - 1) : 0.5;
      const armLen = S * (0.55 + 0.25 * (1 - Math.abs(t - 0.5) * 2));
      let angle = Math.PI / 2 + (t - 0.5) * 1.7 + (rng.next() - 0.5) * 0.2;
      let x = bx;
      let y = floorY;
      const joints: Array<[number, number]> = [[x, y]];
      const segLen = armLen / segs;
      for (let sgi = 0; sgi < segs; sgi++) {
        const nx = x + Math.cos(angle) * segLen;
        const ny = y - Math.sin(angle) * segLen;
        seg2(b, x, y, nx, ny + (sgi === segs - 1 ? tipDy : 0), C_BASE);
        if (sgi < segs - 1 && rng.next() < 0.8) {
          const nd = rng.next() < 0.5 ? 1 : -1;
          seg2(b, nx, ny, nx + nd * 2, ny - 1, C_BASE); // side nub
        }
        x = nx;
        y = ny;
        joints.push([x, y]);
        angle += (rng.next() - 0.5) * 0.6; // wavy curvature
      }
      const dots = 2 + (rng.next() < 0.5 ? 1 : 0);
      for (let d = 0; d < dots; d++) {
        const [jx, jy] = joints[1 + Math.floor(rng.next() * (joints.length - 1))];
        if (solidAt(b, Math.round(jx), Math.round(jy))) {
          put(b, Math.round(jx), Math.round(jy), C_LIGHT); // on-body texture
        }
      }
    }
  } else if (shape === 1) {
    // Fan: radiating 2 px rays from the foot, middle rays longest.
    const n = 5 + (S >= 36 ? 2 : 0); // doubled with the doubled coral sizes
    for (let k = 0; k < n; k++) {
      const t = n > 1 ? k / (n - 1) : 0.5;
      const angle = Math.PI / 2 + (t - 0.5) * 2.2;
      const centerFade = 1 - Math.abs(t - 0.5) * 1.6;
      const len = S * (0.5 + 0.45 * Math.max(0.15, centerFade));
      const x1 = bx + Math.cos(angle) * len;
      const y1 = floorY - Math.sin(angle) * len;
      seg2(b, bx, floorY, x1, y1 + tipDy, C_BASE);
      tip(x1, y1, t < 0.5 ? -1 : 1);
    }
  } else {
    // Knob: 2-3 overlapping lobes rising from the foot; the top lobe carries
    // the pulse so frames clearly differ.
    const lobes = 2 + (S >= 32 ? 1 : 0); // doubled with the doubled coral sizes
    const r0 = Math.max(3, Math.round(S * 0.28));
    fillDisk(b, bx, floorY - r0 + 1, r0, C_BASE);
    if (lobes >= 3) {
      fillDisk(b, bx - r0, floorY - Math.round(r0 * 0.4), Math.max(2, r0 - 1), C_BASE);
    }
    fillDisk(
      b,
      bx + Math.round(r0 * 0.4),
      floorY - Math.round(r0 * 0.9) + tipDy,
      Math.max(2, r0 - 1),
      C_BASE,
    );
  }

  // Pattern pass on the finished geometry, before shading (shading only
  // recolors remaining base pixels, so pattern pixels survive untouched).
  // Spots never go on thin branches (they read as floating specks there);
  // branches band instead. Knobs always carry texture (rings by default,
  // spots when chosen) so a knob never reads as a bare rock.
  const pat = pattern === 1 && shape === 0 ? 0 : pattern;
  const knobRings = shape === 2 && pat !== 1;
  if (pat === 0 || knobRings) {
    const bodyPixels: Array<[number, number]> = [];
    for (let y = 0; y < floorY; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (b.solid[i] === 1 && b.col[i] === C_BASE) bodyPixels.push([x, y]);
      }
    }
    // Banding: 1 px accent stripes running across the branches/lobes.
    const off = Math.floor(rng.next() * 3);
    for (const [x, y] of bodyPixels) {
      if (((y - off) % 3 + 3) % 3 === 0) put(b, x, y, C_PAT);
    }
  }
  if (pat === 1) {
    // Spots: 1-2 px accent dots, only on insulated body pixels (>= 3 solid
    // 4-neighbors) so no spot can end up adjacent to the outline and read
    // as a floating speck.
    const bodyPixels: Array<[number, number]> = [];
    for (let y = 1; y < floorY - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (b.solid[i] !== 1 || b.col[i] !== C_BASE) continue;
        let solidN = 0;
        if (solidAt(b, x - 1, y)) solidN++;
        if (solidAt(b, x + 1, y)) solidN++;
        if (solidAt(b, x, y - 1)) solidN++;
        if (solidAt(b, x, y + 1)) solidN++;
        if (solidN >= 3) bodyPixels.push([x, y]);
      }
    }
    const dots = Math.max(2, Math.round(S / 4));
    for (let d = 0; d < dots && bodyPixels.length > 0; d++) {
      const [sx, sy] = bodyPixels[Math.floor(rng.next() * bodyPixels.length)];
      put(b, sx, sy, C_PAT);
      const j = (sy + 1) * w + sx;
      if (b.solid[j] === 1 && b.col[j] === C_BASE) put(b, sx, sy + 1, C_PAT);
    }
  }

  // Shading pass over the finished geometry: exposed top pixels become bright
  // crest tips (light family tone, on-body); upper-left exposed flanks get
  // the light rim. Foot rows are excluded so the anchor stays base-toned.
  for (let y = 0; y < floorY; y++) {
    for (let x = 0; x < w; x++) {
      if (!solidAt(b, x, y) || b.col[y * b.w + x] !== C_BASE) continue;
      const openAbove = !solidAt(b, x - 1, y - 1) && !solidAt(b, x, y - 1) && !solidAt(b, x + 1, y - 1);
      if (openAbove) {
        put(b, x, y, C_ACCENT);
      } else if (!solidAt(b, x - 1, y) && !solidAt(b, x, y - 1)) {
        put(b, x, y, C_LIGHT);
      }
    }
  }

  // Gradient tips: the row beneath each crest tip steps down to the light
  // tone, giving tips a 3-step base -> light -> tip ramp.
  if (pattern === 2) {
    for (let y = 0; y < floorY; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (b.col[i] !== C_ACCENT || b.solid[i] !== 1) continue;
        const j = (y + 1) * w + x;
        if (b.solid[j] === 1 && b.col[j] === C_BASE) put(b, x, y + 1, C_LIGHT);
      }
    }
  }

  return rasterize(b, [
    [0, 0, 0, 0], fam.outline, fam.base, fam.light, fam.tip,
    [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0],
    patternAccent(a.patternHue), // id 10: surface pattern pixels
  ], undefined, C_BASE);
}

// ---------------------------------------------------------------------------
// Cache key
// ---------------------------------------------------------------------------

/**
 * Stable cache key: appearance/traits hash + kind + frame (+ size bucket for
 * plants/corals whose sprite geometry depends on runtime size, quantized by
 * the caller, e.g. 6 px buckets).
 */
export function spriteKey(kind: CreatureKind, genome: Genome, frame: number, sizeBucket = 0): string {
  return `${kind}-${geneSeed(genome).toString(36)}-f${wrap(frame, 4)}-s${sizeBucket}`;
}
