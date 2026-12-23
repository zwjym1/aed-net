import {
  eval2DPlanarCoverage,
  eval3DCoverage,
  runMonteCarlo500,
  solveMclpGreedy2Opt,
} from "../core/mclpSolver";
import {
  allPairsRoundtripToCandidates,
  buildSpatialGraph,
  type RoundtripMatrix,
  type SpatialGraph,
} from "../core/spatialGraph";
import type {
  AedNode,
  AedPreset,
  CoverageEvaluation,
  MclpSolution,
  MonteCarloResult,
  PhysicsConfig,
} from "../types/aed";
import { designTokens } from "./designTokens";

const EPS = 1e-9;

/** 4 档展示阈值占黄金窗比例：0.5 → 120s，0.75 → 180s，1.0 → 240s。 */
export const COVERAGE_BAND_RATIOS = designTokens.coverageScale
  .filter((band) => Number.isFinite(band.ratio))
  .map((band) => band.ratio) as readonly number[];

export type CoverageTier = 1 | 2 | 3 | 4;
export type PlanMode2D3D = "2d" | "3d";

export interface NodeCoverageState {
  responseSec: number;
  covered: boolean;
  /** 1..4 对应 coverageScale 四档（4 = 超时/不可达）。 */
  tier: CoverageTier;
  /** 0..3 色阶下标，与 designTokens.coverageScale 对齐。 */
  bandIndex: number;
}

export interface PlanEvaluation {
  mode: PlanMode2D3D;
  aedNodeIds: string[];
  coverage: CoverageEvaluation;
  responseByNode: Map<string, number>;
  stateByNode: Map<string, NodeCoverageState>;
}

export interface PresetRuntime {
  preset: AedPreset;
  physics: PhysicsConfig;
  graph: SpatialGraph;
  matrix: RoundtripMatrix;
  nodeById: Map<string, AedNode>;
  candidateNodes: AedNode[];
  floors: number[];
  baseline2D: CoverageEvaluation;
  baseline3D: CoverageEvaluation;
  optimal: MclpSolution;
  monteCarlo: MonteCarloResult;
  optimalNetGainPct: number;
}

export function preparePresetRuntime(
  preset: AedPreset,
  physics: PhysicsConfig,
): PresetRuntime {
  const graph = buildSpatialGraph(preset);
  const matrix = allPairsRoundtripToCandidates(
    graph,
    preset.candidateNodeIds,
    physics.tPrepSec,
  );
  const nodeById = new Map<string, AedNode>();
  for (const node of preset.nodes) {
    nodeById.set(node.nodeId, node);
  }
  const candidateNodes = preset.candidateNodeIds
    .map((nodeId) => nodeById.get(nodeId))
    .filter((node): node is AedNode => node !== undefined);
  const floors = [...new Set(preset.nodes.map((node) => node.z))].sort((a, b) => a - b);

  const baseline2D = eval2DPlanarCoverage(
    preset,
    preset.baselineAeds,
    physics.rPlanar2dM,
  );
  const baseline3D = eval3DCoverage(
    preset,
    preset.baselineAeds,
    matrix,
    physics.tGoldenSec,
  );
  const optimal = solveMclpGreedy2Opt(preset, matrix, physics.tGoldenSec);
  const monteCarlo = runMonteCarlo500(
    preset,
    preset.baselineAeds,
    optimal.selectedNodeIds,
    matrix,
    physics,
  );

  return {
    preset,
    physics,
    graph,
    matrix,
    nodeById,
    candidateNodes,
    floors,
    baseline2D,
    baseline3D,
    optimal,
    monteCarlo,
    optimalNetGainPct: optimal.coveragePct - baseline3D.coveragePct,
  };
}

/** 松手 / 切换预设 / 计划变更后，重新调用内核求解器与蒙特卡洛。 */
export function recomputeOptimal(runtime: PresetRuntime): MclpSolution {
  const optimal = solveMclpGreedy2Opt(
    runtime.preset,
    runtime.matrix,
    runtime.physics.tGoldenSec,
  );
  const monteCarlo = runMonteCarlo500(
    runtime.preset,
    runtime.preset.baselineAeds,
    optimal.selectedNodeIds,
    runtime.matrix,
    runtime.physics,
  );
  runtime.optimal = optimal;
  runtime.monteCarlo = monteCarlo;
  runtime.optimalNetGainPct = optimal.coveragePct - runtime.baseline3D.coveragePct;
  return optimal;
}

/** 把 T_3D 映射为 4 档离散覆盖色阶（展示口径，不改内核 240s 覆盖判定）。 */
export function tierForResponse(responseSec: number, tGoldenSec: number): CoverageTier {
  if (!Number.isFinite(responseSec)) {
    return 4;
  }
  if (responseSec <= tGoldenSec * 0.5 + EPS) {
    return 1;
  }
  if (responseSec <= tGoldenSec * 0.75 + EPS) {
    return 2;
  }
  if (responseSec <= tGoldenSec + EPS) {
    return 3;
  }
  return 4;
}

function stateFor(responseSec: number, covered: boolean, tier: CoverageTier): NodeCoverageState {
  return {
    responseSec,
    covered,
    tier,
    bandIndex: tier - 1,
  };
}

/**
 * 3D 实时评估：覆盖率直接调用 Session 1 的 eval3DCoverage，口径与测试完全一致；
 * 同时计算每个节点的最短往返 T_3D 并映射到 4 档展示色阶。
 */
export function evaluatePlan3D(
  runtime: PresetRuntime,
  aedNodeIds: readonly string[],
): PlanEvaluation {
  const ids = [...aedNodeIds];
  const coverage = eval3DCoverage(
    runtime.preset,
    ids,
    runtime.matrix,
    runtime.physics.tGoldenSec,
  );

  const responseByNode = new Map<string, number>();
  const stateByNode = new Map<string, NodeCoverageState>();

  for (const node of runtime.preset.nodes) {
    const row = runtime.matrix.get(node.nodeId);
    let best = Number.POSITIVE_INFINITY;
    for (const aedId of ids) {
      const value = row?.get(aedId) ?? Number.POSITIVE_INFINITY;
      if (value < best) {
        best = value;
      }
    }
    const tier = tierForResponse(best, runtime.physics.tGoldenSec);
    responseByNode.set(node.nodeId, best);
    stateByNode.set(node.nodeId, stateFor(best, tier <= 3, tier));
  }

  return {
    mode: "3d",
    aedNodeIds: ids,
    coverage,
    responseByNode,
    stateByNode,
  };
}

/**
 * 2D 假覆盖评估：忽略楼层与楼梯，仅按平面半径 rPlanar2dM 判定。
 * 展示口径：覆盖 → 1 档绿色，未覆盖 → 4 档朱红。
 */
export function evaluatePlan2D(
  runtime: PresetRuntime,
  aedNodeIds: readonly string[],
): PlanEvaluation {
  const ids = [...aedNodeIds];
  const coverage = eval2DPlanarCoverage(
    runtime.preset,
    ids,
    runtime.physics.rPlanar2dM,
  );

  const aeds = ids
    .map((nodeId) => runtime.nodeById.get(nodeId))
    .filter((node): node is AedNode => node !== undefined);

  const responseByNode = new Map<string, number>();
  const stateByNode = new Map<string, NodeCoverageState>();

  for (const node of runtime.preset.nodes) {
    let minDist = Number.POSITIVE_INFINITY;
    for (const aed of aeds) {
      const dist = Math.hypot(node.x - aed.x, node.y - aed.y);
      if (dist < minDist) {
        minDist = dist;
      }
    }
    const planarResponse = Number.isFinite(minDist)
      ? (minDist * 2) / runtime.physics.vFlatMps + runtime.physics.tPrepSec
      : Number.POSITIVE_INFINITY;
    const covered = minDist <= runtime.physics.rPlanar2dM + EPS;
    const tier: CoverageTier = covered ? 1 : 4;
    responseByNode.set(node.nodeId, planarResponse);
    stateByNode.set(node.nodeId, stateFor(planarResponse, covered, tier));
  }

  return {
    mode: "2d",
    aedNodeIds: ids,
    coverage,
    responseByNode,
    stateByNode,
  };
}

export function evaluatePlan(
  runtime: PresetRuntime,
  aedNodeIds: readonly string[],
  mode: PlanMode2D3D,
): PlanEvaluation {
  return mode === "2d"
    ? evaluatePlan2D(runtime, aedNodeIds)
    : evaluatePlan3D(runtime, aedNodeIds);
}
