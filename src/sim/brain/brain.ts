import type { Genome, InnovationTracker } from '../genome';
import { IO } from '../genome';
import { compileNet, evaluateNet } from './neat';
import type { CompiledNet } from './neat';

export interface Brain {
  genome: Genome;
  /** Evaluate one step. inputs.length === IO[type].inputs, out.length === IO[type].outputs. */
  think(inputs: Float32Array, out: Float32Array): void;
  /** Node ids aligned with activationArray slots (inputs first, outputs last). */
  nodeIds: readonly number[];
  /** Last activation per node, indexed by nodeIds slot (re-zeroed each think). */
  activationArray: Float32Array;
  /** Lazily built {nodeId: activation} map for the inspector (id -> last value). */
  activationMap(): Map<number, number>;
}

/**
 * Real NEAT brain: the genome is compiled once into a topologically ordered
 * net (inputs first, outputs last, hidden between); `think` runs tanh over
 * bias + weighted incoming activations, skipping disabled connections, with
 * no per-think allocation (flat activation array, reused every call).
 */
export function createBrain(genome: Genome, tracker?: InnovationTracker): Brain {
  void tracker;
  const io = IO[genome.type];
  const net: CompiledNet = compileNet(genome);
  const activationArray = new Float32Array(net.order.length);
  const map = new Map<number, number>();
  return {
    genome,
    think(inputs: Float32Array, out: Float32Array): void {
      evaluateNet(net, io, inputs, activationArray, out);
    },
    nodeIds: net.order,
    activationArray,
    activationMap(): Map<number, number> {
      map.clear();
      for (let i = 0; i < net.order.length; i++) map.set(net.order[i], activationArray[i]);
      return map;
    },
  };
}
