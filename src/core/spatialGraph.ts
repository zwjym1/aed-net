import type { AedEdge, AedNode, AedPreset } from "../types/aed";

export class MinHeap<T> {
  private readonly values: T[] = [];
  private readonly compare: (a: T, b: T) => number;

  constructor(compare: (a: T, b: T) => number) {
    this.compare = compare;
  }

  get size(): number {
    return this.values.length;
  }

  push(value: T): void {
    const values = this.values;
    values.push(value);
    let index = values.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (this.compare(values[parent], values[index]) <= 0) {
        break;
      }
      [values[parent], values[index]] = [values[index], values[parent]];
      index = parent;
    }
  }

  pop(): T | undefined {
    const values = this.values;
    if (values.length === 0) {
      return undefined;
    }
    const top = values[0];
    const last = values.pop() as T;
    if (values.length > 0) {
      values[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < values.length && this.compare(values[left], values[smallest]) < 0) {
          smallest = left;
        }
        if (right < values.length && this.compare(values[right], values[smallest]) < 0) {
          smallest = right;
        }
        if (smallest === index) {
          break;
        }
        [values[smallest], values[index]] = [values[index], values[smallest]];
        index = smallest;
      }
    }
    return top;
  }
}

export interface SpatialGraph {
  presetId: string;
  nodeById: Map<string, AedNode>;
  adjacency: Map<string, AedEdge[]>;
  dijkstra(sourceId: string): Map<string, number>;
}

interface HeapEntry {
  nodeId: string;
  distance: number;
}

export function dijkstra(
  adjacency: ReadonlyMap<string, readonly AedEdge[]>,
  sourceId: string,
): Map<string, number> {
  const distances = new Map<string, number>();
  for (const nodeId of adjacency.keys()) {
    distances.set(nodeId, Infinity);
  }
  if (!distances.has(sourceId)) {
    return distances;
  }

  distances.set(sourceId, 0);
  const heap = new MinHeap<HeapEntry>((a, b) => a.distance - b.distance);
  heap.push({ nodeId: sourceId, distance: 0 });

  while (heap.size > 0) {
    const current = heap.pop() as HeapEntry;
    const known = distances.get(current.nodeId) ?? Infinity;
    if (current.distance > known) {
      continue;
    }

    const edges = adjacency.get(current.nodeId) ?? [];
    for (const edge of edges) {
      const nextDistance = current.distance + edge.costSec;
      const nextKnown = distances.get(edge.dst) ?? Infinity;
      if (nextDistance < nextKnown) {
        distances.set(edge.dst, nextDistance);
        heap.push({ nodeId: edge.dst, distance: nextDistance });
      }
    }
  }

  return distances;
}

export function buildSpatialGraph(preset: AedPreset): SpatialGraph {
  const nodeById = new Map<string, AedNode>();
  const adjacency = new Map<string, AedEdge[]>();

  for (const node of preset.nodes) {
    nodeById.set(node.nodeId, node);
    adjacency.set(node.nodeId, []);
  }
  for (const edge of preset.edges) {
    const outgoing = adjacency.get(edge.src);
    if (outgoing) {
      outgoing.push(edge);
    }
  }

  return {
    presetId: preset.presetId,
    nodeById,
    adjacency,
    dijkstra(sourceId: string): Map<string, number> {
      return dijkstra(adjacency, sourceId);
    },
  };
}

export type RoundtripMatrix = Map<string, Map<string, number>>;

export function allPairsRoundtripToCandidates(
  graph: SpatialGraph,
  candidateNodeIds: readonly string[],
  tPrepSec: number,
): RoundtripMatrix {
  const distancesFromCandidate = new Map<string, Map<string, number>>();
  for (const candidateId of candidateNodeIds) {
    distancesFromCandidate.set(candidateId, graph.dijkstra(candidateId));
  }

  const roundtrip: RoundtripMatrix = new Map();
  for (const nodeId of graph.nodeById.keys()) {
    const row = new Map<string, number>();
    for (const candidateId of candidateNodeIds) {
      const fromNode = graph.dijkstra(nodeId).get(candidateId) ?? Infinity;
      const fromCandidate = distancesFromCandidate.get(candidateId)?.get(nodeId) ?? Infinity;
      row.set(candidateId, fromNode + tPrepSec + fromCandidate);
    }
    roundtrip.set(nodeId, row);
  }

  return roundtrip;
}
