import type { Genome, InnovationTracker } from '../genome';
import { brainEfficiency, FISH_EXTRA_START, LEGACY_OUTPUT_START, OLD_FISH_INPUTS, OLD_FISH_OUTPUTS, IO, LEGACY_FISH_IO } from '../genome';
import { compileNet, evaluateNet } from './neat';
import type { CompiledNet } from './neat';

export interface Brain {
  genome: Genome;
  /** Evaluate one step. inputs.length === IO[type].inputs, out.length === IO[type].outputs. */
  think(inputs: Float32Array, out: Float32Array): void;
  /** Node ids aligned with activationArray slots (inputs first, outputs last). */
  nodeIds: readonly number[];
  /** Last activation per node, indexed by nodeIds slot (fully rewritten each think). */
  activationArray: Float32Array;
  /** Lazily built {nodeId: activation} map for the inspector (id -> last value). */
  activationMap(): Map<number, number>;
  /** Computed brain-size efficiency (logarithmic; replaces the legacy gene). */
  efficiency: number;
  /** Node count of the compiled net (= order.length). */
  nodeCount: number;
  /** Enabled edge count of the compiled net (= flatWeight.length). */
  enabledEdgeCount: number;
  /** True when the genome carries at least one evolvable delta input. */
  hasDelta: boolean;
  /**
   * Previous thought's base inputs backing the delta computation; null when
   * the genome has no delta nodes. Writable so save/load can restore the
   * delta memory (persistence reads/writes it directly).
   */
  prevInputs: Float32Array | null;
  /** True once one thought has run with delta nodes (prevInputs filled). */
  hasPrevThought: boolean;
}

/**
 * Real NEAT brain: the genome is compiled once into a topologically ordered
 * net (inputs first, outputs last, hidden between); `think` runs tanh over
 * bias + weighted incoming activations, skipping disabled connections, with
 * no per-think allocation (flat activation array, reused every call). When
 * the genome carries delta inputs, the previous thought's base inputs are
 * kept so each delta reads current - previous (0 on the first thought);
 * genomes without delta nodes take the zero-overhead path.
 */
export function createBrain(genome: Genome, tracker?: InnovationTracker): Brain {
  void tracker;
  const net: CompiledNet = compileNet(genome);
  const io = genome.type === 'fish' && !net.routes ? LEGACY_FISH_IO : IO[genome.type];
  const activationArray = new Float32Array(net.order.length);
  const map = new Map<number, number>();
  const hasDelta = net.hasDelta;
  // Merely loading a pre-expansion brain must not tax it for disconnected
  // sensors and zero-bias actions. Once recruited they have the normal cost.
  let costNodes = net.nodeCount;
  if (genome.type === 'fish') {
    const active = new Set<number>();
    for (const c of genome.connections) if (c.enabled) { active.add(c.from); active.add(c.to); }
    // Charge for learned wiring like any other sensor, not for unused coordinate inputs.
    for (const n of genome.nodes) {
      if (n.id >= LEGACY_OUTPUT_START + OLD_FISH_OUTPUTS && n.id < FISH_EXTRA_START + io.inputs - OLD_FISH_INPUTS && !active.has(n.id)
        && (n.id >= FISH_EXTRA_START || n.bias === 0)) costNodes--;
    }
  }
  const brain: Brain = {
    genome,
    prevInputs: hasDelta ? new Float32Array(io.inputs) : null,
    hasPrevThought: false,
    think(inputs: Float32Array, out: Float32Array): void {
      const prev = hasDelta && brain.hasPrevThought ? brain.prevInputs : null;
      evaluateNet(net, io, inputs, activationArray, out, hasDelta ? prev : undefined);
      if (hasDelta && brain.prevInputs) {
        brain.prevInputs.set(inputs.length > io.inputs ? inputs.subarray(0, io.inputs) : inputs);
        brain.hasPrevThought = true;
      }
    },
    nodeIds: net.order,
    activationArray,
    efficiency: brainEfficiency(genome.type, costNodes, net.enabledEdgeCount),
    nodeCount: net.nodeCount,
    enabledEdgeCount: net.enabledEdgeCount,
    hasDelta,
    activationMap(): Map<number, number> {
      map.clear();
      for (let i = 0; i < net.order.length; i++) map.set(net.order[i], activationArray[i]);
      return map;
    },
  };
  return brain;
}
