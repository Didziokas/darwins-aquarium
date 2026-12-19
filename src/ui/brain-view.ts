import { deltaInputIndex, inputId, inputIndex, IO, isDeltaInputId, outputIndex, gateIndex, GOALS, POSITION_START,
  FISH_OUTPUT_START, MOTOR, isMotorGenome, type Genome, type NodeGene } from '../sim/genome';
import type { Creature } from './inspector';

export const BRAIN_POS_RGB = '44,232,245';
export const BRAIN_NEG_RGB = '228,59,68';
export const BRAIN_OFF_RGB = '90,105,136';

export function brainLinkColor(enabled: boolean, weight: number, base = 0.25, span = 0.75, offAlpha = 0.18): string {
  if (!enabled) return `rgba(${BRAIN_OFF_RGB},${offAlpha.toFixed(3)})`;
  const alpha = Math.min(1, base + Math.min(span, Math.abs(weight) / 4));
  return `rgba(${weight >= 0 ? BRAIN_POS_RGB : BRAIN_NEG_RGB},${alpha.toFixed(3)})`;
}

export function brainActivationColor(value: number): string | null {
  const intensity = Math.min(1, Math.abs(value));
  if (intensity <= 0.02) return null;
  return `rgba(${value >= 0 ? BRAIN_POS_RGB : BRAIN_NEG_RGB},${intensity.toFixed(3)})`;
}

export function brainInputLabel(type: Genome['type'], id: number): string {
  const names = IO[type].inputNames;
  if (isDeltaInputId(id)) return 'Δ' + (names[deltaInputIndex(id)] ?? `in${id}`);
  return names[inputIndex(type, id)] ?? `in${id}`;
}

export function brainOutputLabel(type: Genome['type'], id: number): string {
  const io = IO[type];
  return io.outputNames[outputIndex(type, id)] ?? `out${id}`;
}

function label(type: Genome['type'], node: NodeGene): string {
  if (node.type === 'input') return brainInputLabel(type, node.id);
  if (node.type === 'output') return brainOutputLabel(type, node.id);
  if (type === 'fish' && gateIndex(node.id) >= 0) return `gate ${GOALS[gateIndex(node.id)]}`;
  return `h${node.id}`;
}

/** Fixed multiplicative paths are part of the controller, but not mutable
 * NEAT edges. Draw them separately and never report a fictitious weight. */
function displayLinks(g: Genome) {
  const links = g.connections.map(c => ({ ...c, route: false }));
  if (!isMotorGenome(g)) return links;
  const route = (from: number, to: number) => links.push({ from, to, weight: 0, enabled: true, innovation: -1, route: true });
  for (const n of g.nodes) {
    const channel = gateIndex(n.id);
    if (channel < 0) continue;
    for (let i = 0; i < 3; i++) route(inputId('fish', POSITION_START + channel * 3 + i), n.id);
    route(n.id, FISH_OUTPUT_START + MOTOR.x);
    route(n.id, FISH_OUTPUT_START + MOTOR.y);
  }
  return links;
}

/** Fixed topology per selection. Only activations change between thoughts. */
function layout(genome: Genome, connectedOnly = false) {
  const wired = new Set(genome.connections.map(c => c.from));
  return (['input', 'hidden', 'output'] as const).flatMap((type, col) => {
    const column = genome.nodes.filter(n => n.type === type && (!connectedOnly || type !== 'input' || wired.has(n.id)
      || (genome.type === 'fish' && !isDeltaInputId(n.id) && inputIndex('fish', n.id) >= POSITION_START)));
    return column.map((node, i) => ({
      node, name: label(genome.type, node), col,
      y: (i + 0.5) / column.length,
    }));
  });
}

export function mountBrainView(root: HTMLElement) {
  const preview = root.querySelector<HTMLCanvasElement>('#brain-canvas')!;
  const ctx = preview.getContext('2d')!;
  const dialog = document.createElement('dialog');
  dialog.className = 'brain-modal';
  dialog.setAttribute('aria-labelledby', 'brain-modal-title');
  dialog.innerHTML = `
    <div class="panel brain-modal-box">
      <div class="brain-modal-head">
        <strong id="brain-modal-title"></strong>
        <button id="brain-sensors" aria-pressed="false">Wired sensors</button>
        <button id="brain-reset">All links</button>
        <button id="brain-modal-close" autofocus>Close</button>
      </div>
      <div class="brain-detail">
        <strong id="node-value"></strong>
        <div id="node-links"></div>
      </div>
      <div class="brain-scroll"><div class="brain-graph"></div></div>
      <p class="brain-key"><span>Cyan: positive</span> · <span>Red: negative</span> · Gray: disabled · Gold: position routing</p>
    </div>`;
  document.body.append(dialog);
  const graph = dialog.querySelector<HTMLElement>('.brain-graph')!;
  const value = dialog.querySelector<HTMLElement>('#node-value')!;
  const weights = dialog.querySelector<HTMLElement>('#node-links')!;
  const reset = dialog.querySelector<HTMLButtonElement>('#brain-reset')!;
  const sensors = dialog.querySelector<HTMLButtonElement>('#brain-sensors')!;
  const title = dialog.querySelector<HTMLElement>('#brain-modal-title')!;
  const svgNS = 'http://www.w3.org/2000/svg';
  let current: Creature | null = null;
  let pinned: number | null = null;
  let hovered: number | null = null;
  let renderGraph: () => void = () => {};
  let renderPreview: () => void = () => {};

  function buildGraph(e: Creature, positions: ReturnType<typeof layout>): void {
    title.textContent = `${e.kind} brain · ${positions.length}${positions.length === e.genome.nodes.length ? '' : '/' + e.genome.nodes.length} nodes`;
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    graph.replaceChildren(svg);
    const nodes = positions.map(({ node, name, col, y }) => {
      const x = 28 + col * 22;
      const button = document.createElement('button');
      button.className = `brain-node ${node.type}`;
      button.style.left = `${x}%`;
      button.style.top = `${y * 100}%`;
      const dot = document.createElement('i');
      const text = document.createElement('span');
      // Narrow displays can wrap between words without changing the IO label.
      for (const word of name.split(/(?=[A-Z])/)) {
        if (text.childNodes.length) text.append(document.createElement('wbr'));
        text.append(word);
      }
      button.append(dot, text);
      button.onpointerenter = ev => {
        if (ev.pointerType !== 'touch' && pinned === null) {
          hovered = node.id;
          renderGraph();
        }
      };
      button.onpointerleave = () => {
        if (hovered === node.id) {
          hovered = null;
          renderGraph();
        }
      };
      button.onclick = () => {
        hovered = null;
        pinned = pinned === node.id ? null : node.id;
        renderGraph();
      };
      graph.append(button);
      return { button, dot, x, y, node, name };
    });
    const byId = new Map(nodes.map(n => [n.node.id, n]));
    const rows = Math.max(...['input', 'hidden', 'output'].map(type => nodes.filter(n => n.node.type === type).length));
    graph.style.setProperty('--rows', String(rows));
    const links = displayLinks(e.genome).filter(c => byId.has(c.from) && byId.has(c.to)).map(c => {
      const from = byId.get(c.from)!;
      const to = byId.get(c.to)!;
      const line = document.createElementNS(svgNS, 'line');
      line.setAttribute('x1', `${from.x}%`);
      line.setAttribute('y1', `${from.y * 100}%`);
      line.setAttribute('x2', `${to.x}%`);
      line.setAttribute('y2', `${to.y * 100}%`);
      line.setAttribute('stroke', c.route ? 'rgba(255,206,129,.5)' : brainLinkColor(c.enabled, c.weight, 0.36, 0.64, 0.55));
      if (!c.enabled) line.setAttribute('stroke-dasharray', '4 3');
      svg.append(line);
      return { c, line, from, to };
    });
    let lastId: number | null | undefined;
    renderGraph = () => {
      const id = pinned ?? hovered;
      const active = id === null ? null : byId.get(id);
      const acts = e.brain.activationMap();
      if (lastId !== id) {
        const details: string[] = [];
        for (const { c, line, from, to } of links) {
          const adjacent = c.from === id || c.to === id;
          line.style.display = id === null || adjacent ? '' : 'none';
          if (adjacent) details.push(`${from.name} → ${to.name}: ${c.route ? 'position route' : c.weight.toFixed(3)}${c.enabled ? '' : ' (disabled)'}`);
        }
        if (active && e.kind === 'fish' && active.node.type === 'hidden' && gateIndex(active.node.id) >= 0) {
          details.unshift(`${active.name}: routes X/Y into facing. Positive follows, negative reverses, zero blocks.`);
        }
        weights.textContent = active ? details.join('   ·   ') || 'No connections' : 'Select a node to pin it. Δ measures change since the last decision.';
        weights.scrollTop = 0;
        graph.classList.toggle('filtered', !!active);
        for (const { node, button } of nodes) button.classList.toggle('focused', id === node.id);
        lastId = id;
      }
      for (const { node, button, dot } of nodes) {
        dot.style.backgroundColor = brainActivationColor(acts.get(node.id) ?? 0) ?? 'transparent';
        if (button.ariaPressed !== String(pinned === node.id)) button.ariaPressed = String(pinned === node.id);
      }
      value.textContent = active
        ? `${pinned !== null ? 'Pinned · ' : ''}${active.name} · Activation ${(acts.get(active.node.id) ?? 0).toFixed(3)} · Bias ${active.node.bias.toFixed(3)}`
        : 'Hover or tap a node to inspect its connections.';
    };
    graph.parentElement!.scrollTo(0, 0);
  }

  function clear(): void {
    pinned = hovered = null;
    renderGraph();
  }
  reset.onclick = clear;
  sensors.onclick = () => {
    if (!current) return;
    const wired = sensors.getAttribute('aria-pressed') !== 'true';
    sensors.setAttribute('aria-pressed', String(wired));
    buildGraph(current, layout(current.genome, wired));
    clear();
  };
  graph.onclick = ev => { if (ev.target === graph) clear(); };
  dialog.querySelector<HTMLButtonElement>('#brain-modal-close')!.onclick = () => dialog.close();
  dialog.onclick = ev => { if (ev.target === dialog) dialog.close(); };
  root.querySelector<HTMLButtonElement>('#open-brain')!.onclick = () => {
    if (!current) return;
    dialog.showModal();
    sensors.hidden = current.kind !== 'fish';
    const wired = current.kind === 'fish' && layout(current.genome, true).length < current.genome.nodes.length;
    sensors.setAttribute('aria-pressed', String(wired));
    buildGraph(current, layout(current.genome, wired));
    clear();
  };

  return {
    select(e: Creature | null) {
      dialog.close();
      current = e;
      graph.replaceChildren();
      renderGraph = renderPreview = () => {};
      if (!e) return;
      const positions = layout(e.genome, true);
      const inputs = positions.filter(p => p.col === 0).length;
      preview.height = Math.max(156, 8 + inputs * 5);
      const points = positions.map(({ node, col, y }) => ({
        id: node.id, radius: col === 0 && inputs > 24 ? 2 : 3,
        x: 12 + col * (preview.width / 2 - 12), y: 4 + y * (preview.height - 8),
      }));
      const byId = new Map(points.map(p => [p.id, p]));
      const links = displayLinks(e.genome);
      renderPreview = () => {
        ctx.clearRect(0, 0, preview.width, preview.height);
        for (const c of links) {
          const a = byId.get(c.from)!;
          const b = byId.get(c.to)!;
          if (!a || !b) continue;
          ctx.strokeStyle = c.route ? 'rgba(255,206,129,.5)' : brainLinkColor(c.enabled, c.weight);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        const acts = e.brain.activationMap();
        for (const p of points) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
          ctx.fillStyle = '#17233b';
          ctx.fill();
          ctx.fillStyle = brainActivationColor(acts.get(p.id) ?? 0) ?? '#506785';
          ctx.fill();
          if (p.radius > 2) {
            ctx.strokeStyle = '#99b5cb';
            ctx.stroke();
          }
        }
      };
    },
    update() {
      if (dialog.open) renderGraph();
      else renderPreview();
    },
  };
}
