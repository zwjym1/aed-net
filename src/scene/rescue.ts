import type { AedEdge, AedNode } from '../types/aed';
import type { PlanEvaluation, PresetRuntime } from '../ui/coverageEngine';
import { humanNodeLabel } from '../ui/humanLabels';

export interface Leg {
  from: AedNode;
  to: AedNode;
  start: number;
  end: number;
  stage: string;
  note: string;
}

// 内核输出距离表而不是父指针。只沿满足最短距离等式的入边回溯，去、返分别计算。
function shortest(runtime: PresetRuntime, src: string, dst: string) {
  const distance = runtime.graph.dijkstra(src);
  const result: AedEdge[] = [];
  while (dst !== src) {
    const edge = runtime.preset.edges.find(e => e.dst === dst &&
      Math.abs(distance.get(e.src)! + e.costSec - distance.get(dst)!) < 1e-8)!;
    result.unshift(edge);
    dst = edge.src;
  }
  return result;
}

export function rescue(runtime: PresetRuntime, plan: PlanEvaluation, id: string, detour = '') {
  const { nodeById, physics, matrix } = runtime;
  const total = plan.responseByNode.get(id)!;
  const label = humanNodeLabel(runtime.preset, id);
  const legs: Leg[] = [];
  const stats = { label, total, out: 0, up: 0, down: 0, prep: 0, back: 0 };
  const victim = nodeById.get(id)!;
  if (!Number.isFinite(total)) return { stats, victim, legs };
  const aed = plan.aedNodeIds.find(key => matrix.get(id)!.get(key) === total)!;
  let t = 0;
  function add(src: string, dst: string, seconds: number, stage: string, note: string) {
    legs.push({ from: nodeById.get(src)!, to: nodeById.get(dst)!, start: t, end: t + seconds, stage, note });
    t += seconds;
  }
  function walk(edges: AedEdge[], returning: boolean) {
    for (const e of edges) {
      const up = e.kind === 'stair_up', down = e.kind === 'stair_down';
      stats[up ? 'up' : down ? 'down' : returning ? 'back' : 'out'] += e.costSec;
      const stage = up ? '爬楼中' : down ? '下楼中' : returning ? '携机折返' : '跑向 AED';
      const note = up || down ? `${up ? '↑ 上' : '↓ 下'}1 层 +${+e.costSec.toFixed(1)}s` :
        e.kind === 'gate' ? '通过门禁' : !returning ? detour : '';
      add(e.src, e.dst, e.costSec, stage, note);
    }
  }
  walk(shortest(runtime, id, aed), false);
  stats.prep = physics.tPrepSec;
  add(aed, aed, stats.prep, '开箱准备', '已取到 AED');
  walk(shortest(runtime, aed, id), true);
  return { stats, victim, legs };
}
export type Rescue = ReturnType<typeof rescue>;
