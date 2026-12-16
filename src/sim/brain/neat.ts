import type { Genome } from '../genome';
import { deltaInputIndex, inputIndex, IO, outputStart } from '../genome';

/** One enabled incoming edge of a node, pre-resolved for evaluation. */
export interface NetEdge { from: number; weight: number }

/** Precompiled feed-forward network: topological node order + incoming edge lists. */
export interface CompiledNet {
  /** Every node id of the genome in evaluation order: inputs first, outputs last. */
  order: number[];
  /** Slot of each node id inside the flat activation array (same order as `order`). */
  slotOf: Map<number, number>;
  /** Enabled incoming edges per target node id (absent = no enabled inputs). */
  incoming: Map<number, NetEdge[]>;
  /** Node bias by id (drives hidden/output activation together with summed inputs). */
  bias: Map<number, number>;
  /**
   * Flat edge dispatch for the evaluate hot loop: for activation slot s the
   * contributing edges are flatFrom/flatWeight[flatStart[s]..flatStart[s+1]),
   * built in the same order as the `incoming` lists so sums accumulate
   * bit-identically to the map-based path. flatBias[s] is bias(order[s]).
   */
  flatStart: Int32Array;
  flatFrom: Int32Array;
  flatWeight: Float64Array;
  flatBias: Float64Array;
  /**
   * Output index per activation slot for the genome's own IO shape (built at
   * compile time), -1 when the slot is not an output. Lets the evaluate hot
   * loop map activations to outputs without re-deriving `id - inputs - 1`.
   * `outSlotIo` pins the io shape the table was built for; evaluateNet falls
   * back to the derived mapping when a caller evaluates with a different io.
   */
  outSlot: Int32Array;
  outSlotIo: number;
  /** The genome type's base input count at compile time (delta inputs excluded). */
  baseInputs: number;
  /**
   * Input source per activation slot (aligned with `order`): -1 when the slot
   * is not an input; otherwise 0..baseInputs-1 for a base input node id, or
   * baseInputs + deltaIndex for a delta input node id.
   */
  inputSource: Int32Array;
  /** Skip leading input nodes in the compute pass, and trailing non-input
   * nodes in the sensor pass. Topological ordering can interleave the rest. */
  firstComputed: number;
  inputEnd: number;
  /** True when the genome carries at least one delta input node. */
  hasDelta: boolean;
  /** Number of nodes in evaluation order (= order.length). */
  nodeCount: number;
  /** Number of enabled, forward-referenced edges (= flatWeight.length). */
  enabledEdgeCount: number;
}

/**
 * Compile a genome into an evaluatable net: Kahn topological sort over the
 * enabled connections (dangling edges skipped), leftover cyclic nodes (defensive;
 * valid genomes are acyclic) appended in id order.
 */
export function compileNet(genome: Genome): CompiledNet {
  const bias = new Map<number, number>();
  const nodeSet = new Set<number>();
  for (const n of genome.nodes) {
    bias.set(n.id, n.bias);
    nodeSet.add(n.id);
  }
  const incoming = new Map<number, NetEdge[]>();
  const outgoing = new Map<number, number[]>();
  const indegree = new Map<number, number>();
  for (const id of nodeSet) {
    outgoing.set(id, []);
    indegree.set(id, 0);
  }
  for (const c of genome.connections) {
    if (!c.enabled) continue;
    if (!nodeSet.has(c.from) || !nodeSet.has(c.to)) continue; // dangling edge guard
    let list = incoming.get(c.to);
    if (!list) {
      list = [];
      incoming.set(c.to, list);
    }
    list.push({ from: c.from, weight: c.weight });
    outgoing.get(c.from)!.push(c.to);
    indegree.set(c.to, indegree.get(c.to)! + 1);
  }
  const order: number[] = [];
  const ready: number[] = [];
  for (const id of nodeSet) {
    if (indegree.get(id) === 0) ready.push(id);
  }
  const typeOf = new Map<number, string>();
  for (const node of genome.nodes) typeOf.set(node.id, node.type);
  ready.sort((a, b) => Number(typeOf.get(b) === 'input') - Number(typeOf.get(a) === 'input') || a - b);
  for (let qi = 0; qi < ready.length; qi++) {
    const id = ready[qi];
    order.push(id);
    for (const to of outgoing.get(id)!) {
      const d = indegree.get(to)! - 1;
      indegree.set(to, d);
      if (d === 0) ready.push(to);
    }
  }
  if (order.length < nodeSet.size) {
    const seen = new Set(order);
    for (const id of nodeSet) {
      if (!seen.has(id)) order.push(id); // cycle leftovers, ascending id
    }
  }
  const slotOf = new Map<number, number>();
  for (let i = 0; i < order.length; i++) slotOf.set(order[i], i);
  // flat dispatch: same edge order as the incoming lists, forward references
  // (slot >= s) excluded exactly as the map-based evaluate skips them
  const n = order.length;
  const flatStart = new Int32Array(n + 1);
  const flatBias = new Float64Array(n);
  for (let s = 0; s < n; s++) flatBias[s] = bias.get(order[s]) ?? 0;
  let total = 0;
  for (let s = 0; s < n; s++) {
    flatStart[s] = total;
    const edges = incoming.get(order[s]);
    if (edges) {
      for (const e of edges) {
        const slot = slotOf.get(e.from)!;
        if (slot < s) total++;
      }
    }
  }
  flatStart[n] = total;
  const flatFrom = new Int32Array(total);
  const flatWeight = new Float64Array(total);
  let k = 0;
  for (let s = 0; s < n; s++) {
    const edges = incoming.get(order[s]);
    if (edges) {
      for (const e of edges) {
        const slot = slotOf.get(e.from)!;
        if (slot < s) {
          flatFrom[k] = slot;
          flatWeight[k] = e.weight;
          k++;
        }
      }
    }
  }
  // output-slot table for the genome's own IO shape (-1 = not an output)
  const gio = IO[genome.type];
  const outSlot = new Int32Array(n).fill(-1);
  for (let s = 0; s < n; s++) {
    const outIdx = order[s] - outputStart(genome.type);
    if (typeOf.get(order[s]) === 'output' && outIdx >= 0 && outIdx < gio.outputs) outSlot[s] = outIdx;
  }
  // input-source table: stable base input IDs -> sensor index,
  // delta inputs (10000+i with i < gio.inputs) -> gio.inputs + i, everything
  // else -1 (invalid/malformed input ids stay -1 so evaluateNet fills 0
  // instead of reading out of bounds)
  const inputSource = new Int32Array(n).fill(-1);
  let hasDelta = false;
  for (let s = 0; s < n; s++) {
    if (typeOf.get(order[s]) !== 'input') continue;
    const di = deltaInputIndex(order[s]);
    if (di >= 0) {
      if (di < gio.inputs) {
        inputSource[s] = gio.inputs + di;
        hasDelta = true;
      }
    } else {
      const index = inputIndex(genome.type, order[s]);
      if (index >= 0 && index < gio.inputs) inputSource[s] = index;
    }
  }
  let firstComputed = 0;
  while (firstComputed < n && inputSource[firstComputed] >= 0) firstComputed++;
  let inputEnd = n;
  while (inputEnd > 0 && inputSource[inputEnd - 1] < 0) inputEnd--;
  return {
    order, slotOf, incoming, bias, flatStart, flatFrom, flatWeight, flatBias,
    outSlot, outSlotIo: (gio.inputs << 16) | gio.outputs,
    baseInputs: gio.inputs,
    inputSource, firstComputed, inputEnd,
    hasDelta,
    nodeCount: order.length,
    enabledEdgeCount: flatWeight.length,
  };
}

/**
 * Evaluate one step into `out` (tanh activations) and fill the flat
 * `activations` array (slot per node, inputs first). Zero-forward-references
 * (defensive cycles) read as 0, matching the previous map-based semantics.
 * Allocates nothing. `out` is zero-filled first so removed output nodes read
 * as 0 (live outputs are overwritten afterwards). Every input slot is filled
 * before evaluation: base inputs echo `inputs`, delta inputs read
 * `inputs[i] - prevInputs[i]` (0 on the first thought or without prevInputs).
 * Slots whose `inputSource` is >= 0 are sources, not tanh nodes, and are
 * skipped by the activation loop. The output mapping uses the compile-time
 * outSlot table whenever the caller's io matches the compiled shape (always
 * true in the simulation; the derived mapping is kept for foreign io shapes).
 */
export function evaluateNet(
  net: CompiledNet,
  io: { inputs: number; outputs: number },
  inputs: Float32Array,
  activations: Float32Array,
  out: Float32Array,
  prevInputs?: Float32Array | null,
): void {
  out.fill(0);
  const n = net.order.length;
  for (let s = 0; s < net.inputEnd; s++) {
    const src = net.inputSource[s];
    if (src < 0) continue;
    if (src < net.baseInputs) {
      activations[s] = inputs[src] ?? 0;
    } else {
      const bi = src - net.baseInputs;
      activations[s] = prevInputs ? (inputs[bi] ?? 0) - (prevInputs[bi] ?? 0) : 0;
    }
  }
  const fastOut = ((io.inputs << 16) | io.outputs) === net.outSlotIo;
  for (let s = net.firstComputed; s < n; s++) {
    if (net.inputSource[s] >= 0) continue; // input source, not a tanh node
    let sum = net.flatBias[s];
    const end = net.flatStart[s + 1];
    for (let k = net.flatStart[s]; k < end; k++) {
      sum += net.flatWeight[k] * activations[net.flatFrom[k]];
    }
    const v = Math.tanh(sum);
    activations[s] = v;
    if (fastOut) {
      const outIdx = net.outSlot[s];
      if (outIdx >= 0) out[outIdx] = v;
    } else {
      const outIdx = io.inputs === IO.fish.inputs ? net.outSlot[s] : net.order[s] - io.inputs - 1;
      if (outIdx >= 0 && outIdx < io.outputs) out[outIdx] = v;
    }
  }
}

/** Stateless convenience: compile + evaluate in one call (allocates per call). */
export function evaluate(genome: Genome, inputs: Float32Array, out: Float32Array): void {
  const net = compileNet(genome);
  const activations = new Float32Array(net.order.length);
  evaluateNet(net, IO[genome.type], inputs, activations, out);
}
