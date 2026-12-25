import type { AedNode, AedPreset, MonteCarloTrialRecord } from "../types/aed";
import { runMonteCarlo500Series } from "../core/mclpSolver";
import { MinHeap, type RoundtripMatrix } from "../core/spatialGraph";
import {
  campusEdgeCost,
  compareElevatorVsStairs,
  dijkstraCampus,
  type BuildingCategory,
  type CampusAedCandidate,
  type CampusGraph,
  type CampusGraphEdge,
  type CampusGraphNode,
  type CompiledBuilding,
  type FrictionConfig,
} from "./campusGraph";
import {
  CAMPUS_PERIODS,
  buildDemandPoints,
  isCandidateAvailable,
  periodDemandWeight,
  solveCampusSpatiotemporalMclp,
  type DemandCategory,
  type DemandPoint,
  type PeriodId,
  type SpatiotemporalAnalysis,
  type SpatiotemporalOptions,
  type TimePeriod,
} from "./spatiotemporalMclp";
import {
  campusEdgeToPhysicsInput,
  campusPhysicsV2Config,
  getCampusElevationMap,
  periodIdToTimeSlot,
} from "./campusPhysicsV2";
import {
  deterministicOperationSec,
  estimateEdgeDurationSec,
  type PhysicsProfileId,
} from "./physicsV2";

/**
 * 真实校园实景视图的数据旁路：
 * - 复用 spatiotemporalMclp 的四时段需求/门禁/风险权重；
 * - 复用现有 runMonteCarlo500Series（同源 Mulberry32、同种子、同配速/开箱抖动）；
 * - 输出每栋楼的应急卡（楼梯、电梯陷阱、当前时段往返秒数、夜间改去点位）。
 */

export const CAMPUS_MC_TRIALS = 500;
export const CAMPUS_MC_SEED = 20260401;
export const CAMPUS_PREP_SEC = 30;
export const CAMPUS_T_GOLDEN_SEC = 240;

export interface CampusPeriodHeatPoint {
  id: string;
  label: string;
  category: DemandCategory;
  lon: number;
  lat: number;
  weight: number;
  normalized: number;
  buildingId?: string;
  areaM2: number;
}

export interface CampusMonteCarloPeriodBreakdown {
  periodId: PeriodId;
  label: string;
  trials: number;
  traditionalCovered: number;
  traditionalMissed: number;
  robustCovered: number;
  robustMissed: number;
}

export interface CampusMonteCarloResult {
  trials: number;
  seed: number;
  tGoldenSec: number;
  prepSec: number;
  demandCount: number;
  traditionalCoveredTrials: number;
  traditionalMissedTrials: number;
  robustCoveredTrials: number;
  robustMissedTrials: number;
  traditionalCoverageRatePct: number;
  robustCoverageRatePct: number;
  periodBreakdown: CampusMonteCarloPeriodBreakdown[];
  records: MonteCarloTrialRecord[];
}

export interface CampusBuildingEmergencyCard {
  buildingId: string;
  name: string;
  category: BuildingCategory;
  levels: number;
  areaM2: number;
  periodId: PeriodId;
  cardFloor: number;
  /** 推荐楼梯：A 端 / B 端；1F 平层时为 none。 */
  stairSlot: "a" | "b" | "none";
  stairLabel: string;
  stairTimeSec: number;
  stairsUpSec: number;
  elevatorSec: number;
  elevatorWorstSec: number;
  elevatorWaitSec: number;
  elevatorForbidden: boolean;
  /** 当前时段最近可用 AED 的往返秒数（含 30s 开箱）。 */
  aedNodeId: string;
  aedLabel: string;
  aedKind: "indoor" | "outdoor";
  responseSec: number;
  coveredWithinGolden: boolean;
  /** 夜间 22:30 后室内 AED 不可达时的室外 24h 立柱兜底。 */
  nightFallbackNodeId: string;
  nightFallbackLabel: string;
  nightFallbackSec: number;
  nightFallbackFromRobustPlan: boolean;
  nightLocked: boolean;
  nightNote: string;
}

export interface CampusRealModel {
  graph: CampusGraph;
  physicsProfile: PhysicsProfileId;
  analysis: SpatiotemporalAnalysis;
  monteCarlo: CampusMonteCarloResult;
  heatByPeriod: Record<PeriodId, CampusPeriodHeatPoint[]>;
  cardsByPeriod: Record<PeriodId, Map<string, CampusBuildingEmergencyCard>>;
  demands: DemandPoint[];
}

interface CandidateDistances {
  forwardToAnchor: Map<string, number>;
  reverseToAnchor: Map<string, number>;
}

type VariantKey = "base" | "morning";

function buildReversedAdjacency(graph: CampusGraph): Map<string, CampusGraphEdge[]> {
  const reversed = new Map<string, CampusGraphEdge[]>();
  for (const nodeId of graph.nodes.keys()) {
    reversed.set(nodeId, []);
  }
  for (const edge of graph.edges) {
    const flipped: CampusGraphEdge = { ...edge, src: edge.dst, dst: edge.src };
    const bucket = reversed.get(flipped.src);
    if (bucket) {
      bucket.push(flipped);
    } else {
      reversed.set(flipped.src, [flipped]);
    }
  }
  return reversed;
}

function buildingCardFloor(levels: number): number {
  return Math.min(Math.max(1, levels), 2);
}

function stairSlotLabels(graph: CampusGraph, buildingId: string): {
  a: string;
  b: string;
  slotA: { x: number; y: number };
  slotB: { x: number; y: number };
} {
  const a = graph.nodes.get(`${buildingId}_f1_a`);
  const b = graph.nodes.get(`${buildingId}_f1_b`);
  if (!a || !b) {
    return {
      a: "A 端楼梯",
      b: "B 端楼梯",
      slotA: { x: 0, y: 0 },
      slotB: { x: 1, y: 0 },
    };
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  return {
    a: horizontal ? "西端楼梯" : "南端楼梯",
    b: horizontal ? "东端楼梯" : "北端楼梯",
    slotA: { x: a.x, y: a.y },
    slotB: { x: b.x, y: b.y },
  };
}

function pickStair(
  graph: CampusGraph,
  buildingId: string,
  cardFloor: number,
): {
  slot: "a" | "b" | "none";
  label: string;
  timeSec: number;
} {
  const labels = stairSlotLabels(graph, buildingId);
  const a = graph.nodes.get(`${buildingId}_f1_a`);
  const mid = graph.nodes.get(`${buildingId}_f1_mid`);
  const b = graph.nodes.get(`${buildingId}_f1_b`);
  if (!a || !mid || !b || cardFloor <= 1) {
    return { slot: "none", label: "1F 平层，无需上楼", timeSec: 0 };
  }
  const walk = graph.options.walkSpeedMps;
  const ground = graph.nodes.get(
    graph.buildings.find((item) => item.id === buildingId)?.groundAccessNodeId ?? "",
  );
  const corridorM = Math.hypot(b.x - a.x, b.y - a.y);
  const groundSlot = ground?.id.endsWith("_a")
    ? "a"
    : ground?.id.endsWith("_b")
      ? "b"
      : "mid";
  const horizontalToA = groundSlot === "a" ? 0 : groundSlot === "b" ? corridorM : corridorM / 2;
  const horizontalToB = groundSlot === "b" ? 0 : groundSlot === "a" ? corridorM : corridorM / 2;
  const vertical = (cardFloor - 1) * graph.options.stairUpSecPerFloor;
  const timeA = horizontalToA / walk + vertical;
  const timeB = horizontalToB / walk + vertical;

  const portal = graph.nodes.get(
    graph.buildings.find((item) => item.id === buildingId)?.portalNodeId ?? "",
  );
  const distA = portal ? Math.hypot(labels.slotA.x - portal.x, labels.slotA.y - portal.y) : 0;
  const distB = portal ? Math.hypot(labels.slotB.x - portal.x, labels.slotB.y - portal.y) : 1;

  const chooseA =
    Math.abs(timeA - timeB) < 1e-6 ? distA <= distB : timeA < timeB;
  return chooseA
    ? { slot: "a", label: labels.a, timeSec: timeA }
    : { slot: "b", label: labels.b, timeSec: timeB };
}

function roundtripForCandidate(
  distances: CandidateDistances | undefined,
  anchorNodeId: string,
  prepSec: number,
): number {
  const forward = distances?.forwardToAnchor.get(anchorNodeId) ?? Infinity;
  const reverse = distances?.reverseToAnchor.get(anchorNodeId) ?? Infinity;
  return Number.isFinite(forward) && Number.isFinite(reverse)
    ? forward + prepSec + reverse
    : Infinity;
}

function pickNearestCandidate(
  candidateIds: readonly string[],
  candidateById: Map<string, CampusAedCandidate>,
  distances: Map<string, CandidateDistances>,
  anchorNodeId: string,
  prepSec: number,
  availabilityPeriod?: PeriodId,
  opSecFor: (candidate: CampusAedCandidate) => number = () => prepSec,
): { candidate: CampusAedCandidate; roundtripSec: number } | null {
  let best: { candidate: CampusAedCandidate; roundtripSec: number } | null = null;
  for (const id of candidateIds) {
    const candidate = candidateById.get(id);
    if (!candidate) {
      continue;
    }
    if (availabilityPeriod && !isCandidateAvailable(candidate, availabilityPeriod)) {
      continue;
    }
    const roundtripSec = roundtripForCandidate(
      distances.get(id),
      anchorNodeId,
      opSecFor(candidate),
    );
    if (!best || roundtripSec < best.roundtripSec) {
      best = { candidate, roundtripSec };
    }
  }
  return best;
}

function periodNote(
  category: BuildingCategory,
  nightFallbackLabel: string,
  nightFallbackSec: number,
): string {
  if (category === "dormitory") {
    return `22:30 后宿舍门禁关闭，室内不可达；改去 ${nightFallbackLabel}（往返 ${nightFallbackSec.toFixed(1)}s）`;
  }
  if (category === "teaching" || category === "library" || category === "sports" || category === "canteen" || category === "medical") {
    return `22:30 后教学楼/场馆门禁关闭，室内 AED 不可达；改去 ${nightFallbackLabel}（往返 ${nightFallbackSec.toFixed(1)}s）`;
  }
  return `该楼无室内 AED 候选；夜间由 ${nightFallbackLabel} 兜底（往返 ${nightFallbackSec.toFixed(1)}s）`;
}

function buildMonteCarlo(
  graph: CampusGraph,
  analysis: SpatiotemporalAnalysis,
  demands: DemandPoint[],
  periodCache: Map<PeriodId, Map<string, CandidateDistances>>,
  opSecFor: (candidate: CampusAedCandidate) => number,
): CampusMonteCarloResult {
  const candidateById = new Map(graph.candidates.map((c) => [c.nodeId, c]));
  const candidateIds = graph.candidates.map((c) => c.nodeId);
  const expandedNodes: AedNode[] = [];
  const matrix: RoundtripMatrix = new Map();

  for (const period of CAMPUS_PERIODS) {
    const distances = periodCache.get(period.id)!;
    for (const demand of demands) {
      const weight = periodDemandWeight(demand, period);
      if (weight <= 0) {
        continue;
      }
      const nodeId = `${period.id}::${demand.id}`;
      expandedNodes.push({
        nodeId,
        x: demand.lon,
        y: demand.lat,
        z: 0,
        weight,
        zone: period.id,
        canPlace: false,
      });
      const row = new Map<string, number>();
      for (const candidate of graph.candidates) {
        if (!isCandidateAvailable(candidate, period.id)) {
          row.set(candidate.nodeId, Infinity);
          continue;
        }
        row.set(
          candidate.nodeId,
          roundtripForCandidate(
            distances.get(candidate.nodeId),
            demand.anchorNodeId,
            opSecFor(candidate),
          ),
        );
      }
      matrix.set(nodeId, row);
    }
  }

  const preset: AedPreset = {
    presetId: "campus_qilu_real_monte_carlo",
    name: "齐鲁工业大学长清校区 · 真实校园 500 次蒙特卡洛",
    budgetK: analysis.budgetK,
    baselineAeds: [],
    nodes: expandedNodes,
    edges: [],
    candidateNodeIds: candidateIds,
  };

  const series = runMonteCarlo500Series(
    preset,
    analysis.traditionalPlan.selectedNodeIds,
    analysis.robustPlan.selectedNodeIds,
    matrix,
    {
      mcTrials: CAMPUS_MC_TRIALS,
      mcSeed: CAMPUS_MC_SEED,
      tGoldenSec: CAMPUS_T_GOLDEN_SEC,
      tPrepSec: CAMPUS_PREP_SEC,
    },
  );

  const periodBreakdownMap = new Map<PeriodId, CampusMonteCarloPeriodBreakdown>();
  for (const period of CAMPUS_PERIODS) {
    periodBreakdownMap.set(period.id, {
      periodId: period.id,
      label: period.label,
      trials: 0,
      traditionalCovered: 0,
      traditionalMissed: 0,
      robustCovered: 0,
      robustMissed: 0,
    });
  }
  for (const record of series.records) {
    const periodId = record.victimNodeId.split("::")[0] as PeriodId;
    const stat = periodBreakdownMap.get(periodId);
    if (!stat) {
      continue;
    }
    stat.trials += 1;
    if (record.baselineCovered) {
      stat.traditionalCovered += 1;
    } else {
      stat.traditionalMissed += 1;
    }
    if (record.optimizedCovered) {
      stat.robustCovered += 1;
    } else {
      stat.robustMissed += 1;
    }
  }

  return {
    trials: series.trials,
    seed: series.seed,
    tGoldenSec: CAMPUS_T_GOLDEN_SEC,
    prepSec: CAMPUS_PREP_SEC,
    demandCount: demands.length,
    traditionalCoveredTrials: series.baselineCoveredTrials,
    traditionalMissedTrials: series.trials - series.baselineCoveredTrials,
    robustCoveredTrials: series.optimizedCoveredTrials,
    robustMissedTrials: series.trials - series.optimizedCoveredTrials,
    traditionalCoverageRatePct: series.baselineCoverageRatePct,
    robustCoverageRatePct: series.optimizedCoverageRatePct,
    periodBreakdown: CAMPUS_PERIODS.map((period) => periodBreakdownMap.get(period.id)!),
    records: series.records,
  };
}

export function createCampusRealModel(
  graph: CampusGraph,
  options: SpatiotemporalOptions = {},
): CampusRealModel {
  const physicsProfile = options.physicsProfile ?? "realistic_v2";
  const weather = options.weather ?? "clear";
  const quantile = options.deterministicDelayQuantile ?? 0.5;
  const analysis = solveCampusSpatiotemporalMclp(graph, { ...options, weather });
  const demands = buildDemandPoints(graph);
  const candidateById = new Map(graph.candidates.map((c) => [c.nodeId, c]));

  // 与 spatiotemporalMclp 相同锚点：需求点 + 每栋楼应急卡的典型楼层。
  const anchorIds = new Set<string>();
  for (const demand of demands) {
    anchorIds.add(demand.anchorNodeId);
  }
  for (const building of graph.buildings) {
    const floor = buildingCardFloor(building.levels);
    const id = `${building.id}_f${floor}_mid`;
    if (graph.nodes.has(id)) {
      anchorIds.add(id);
    }
  }

  const reversedAdjacency = buildReversedAdjacency(graph);
  const periodCache = new Map<PeriodId, Map<string, CandidateDistances>>();
  const buildLegacyVariantCache = (): Map<VariantKey, Map<string, CandidateDistances>> => {
    const stairSlipFactor = weather === "rain_snow" ? 1.15 : 1;
    const variantFrictions: { key: VariantKey; friction: FrictionConfig }[] = [
      {
        key: "base",
        friction: { weather, stairCongestionFactor: 1, stairSlipFactor },
      },
      {
        key: "morning",
        friction: { weather, stairCongestionFactor: 1.2, stairSlipFactor },
      },
    ];
    const variantCache = new Map<VariantKey, Map<string, CandidateDistances>>();
    for (const variant of variantFrictions) {
      const cache = new Map<string, CandidateDistances>();
      // legacy_v1 对照口径：桥接边与中部楼梯井补建边不进入 legacy 路网，确保历史基线数值零漂移。
      const costOf = (edge: CampusGraphEdge): number =>
        edge.kind === "connector_footway" || edge.legacyExcluded
          ? Infinity
          : campusEdgeCost(edge, variant.friction);
      for (const candidate of graph.candidates) {
        const forward = dijkstraCampus(graph, candidate.nodeId, costOf);
        const reverse = dijkstraCampus(
          { nodes: graph.nodes, adjacency: reversedAdjacency },
          candidate.nodeId,
          costOf,
        );
        const forwardToAnchor = new Map<string, number>();
        const reverseToAnchor = new Map<string, number>();
        for (const anchorId of anchorIds) {
          forwardToAnchor.set(anchorId, forward.get(anchorId) ?? Infinity);
          reverseToAnchor.set(anchorId, reverse.get(anchorId) ?? Infinity);
        }
        cache.set(candidate.nodeId, { forwardToAnchor, reverseToAnchor });
      }
      variantCache.set(variant.key, cache);
    }
    return variantCache;
  };

  let legacyVariantCache: Map<VariantKey, Map<string, CandidateDistances>> | null = null;
  if (physicsProfile === "legacy_v1") {
    legacyVariantCache = buildLegacyVariantCache();
    for (const period of CAMPUS_PERIODS) {
      const variant: VariantKey = period.stairCongestionFactor !== 1 ? "morning" : "base";
      periodCache.set(period.id, legacyVariantCache.get(variant)!);
    }
  } else {
    const elevations = getCampusElevationMap(graph);
    const buildingsById = new Map(graph.buildings.map((building) => [building.id, building]));
    for (const period of CAMPUS_PERIODS) {
      const config = campusPhysicsV2Config(periodIdToTimeSlot(period.id), {
        rescuer: options.rescuer,
        weather: options.physicsWeather ?? (weather === "clear" ? "clear" : "rain_wet"),
        deterministicDelayQuantile: quantile,
      });
      const returnCostOriginal = new Map<CampusGraphEdge, number>();
      for (const edge of graph.edges) {
        if (edge.kind === "elevator") {
          returnCostOriginal.set(edge, Infinity);
          continue;
        }
        const input = campusEdgeToPhysicsInput(
          graph,
          edge,
          elevations,
          buildingsById,
          config.timeSlot,
        );
        returnCostOriginal.set(
          edge,
          estimateEdgeDurationSec(input, config, { leg: "return", carry: true }),
        );
      }
      const outboundCostReversed = new Map<CampusGraphEdge, number>();
      for (const bucket of reversedAdjacency.values()) {
        for (const edge of bucket) {
          if (edge.kind === "elevator") {
            outboundCostReversed.set(edge, Infinity);
            continue;
          }
          const input = campusEdgeToPhysicsInput(
            graph,
            edge,
            elevations,
            buildingsById,
            config.timeSlot,
          );
          outboundCostReversed.set(
            edge,
            estimateEdgeDurationSec(input, config, { leg: "outbound", carry: false }),
          );
        }
      }
      const cache = new Map<string, CandidateDistances>();
      for (const candidate of graph.candidates) {
        const forward = dijkstraCampus(
          graph,
          candidate.nodeId,
          (edge) => returnCostOriginal.get(edge) ?? Infinity,
        );
        const reverse = dijkstraCampus(
          { nodes: graph.nodes, adjacency: reversedAdjacency },
          candidate.nodeId,
          (edge) => outboundCostReversed.get(edge) ?? Infinity,
        );
        const forwardToAnchor = new Map<string, number>();
        const reverseToAnchor = new Map<string, number>();
        for (const anchorId of anchorIds) {
          forwardToAnchor.set(anchorId, forward.get(anchorId) ?? Infinity);
          reverseToAnchor.set(anchorId, reverse.get(anchorId) ?? Infinity);
        }
        cache.set(candidate.nodeId, { forwardToAnchor, reverseToAnchor });
      }
      periodCache.set(period.id, cache);
    }
  }
  const opSecFor = (candidate: CampusAedCandidate): number =>
    physicsProfile === "realistic_v2"
      ? deterministicOperationSec(
          candidate.kind === "outdoor" ? "outdoor_24h" : "indoor_wall",
          quantile,
        ).totalSec
      : CAMPUS_PREP_SEC;
  void legacyVariantCache;

  const monteCarlo = buildMonteCarlo(graph, analysis, demands, periodCache, opSecFor);

  const heatByPeriod = {} as Record<PeriodId, CampusPeriodHeatPoint[]>;
  for (const period of CAMPUS_PERIODS) {
    const points: CampusPeriodHeatPoint[] = [];
    let maxWeight = 0;
    for (const demand of demands) {
      const weight = periodDemandWeight(demand, period);
      if (weight <= 0) {
        continue;
      }
      maxWeight = Math.max(maxWeight, weight);
      points.push({
        id: demand.id,
        label: demand.label,
        category: demand.category,
        lon: demand.lon,
        lat: demand.lat,
        weight,
        normalized: 0,
        buildingId: demand.buildingId,
        areaM2: demand.areaM2,
      });
    }
    for (const point of points) {
      point.normalized = maxWeight > 0 ? point.weight / maxWeight : 0;
    }
    heatByPeriod[period.id] = points;
  }

  const cardsByPeriod = {} as Record<PeriodId, Map<string, CampusBuildingEmergencyCard>>;
  for (const period of CAMPUS_PERIODS) {
    const distances = periodCache.get(period.id)!;
    const nightDistances = periodCache.get("night")!;
    const escapeDistances =
      physicsProfile === "realistic_v2" ? periodCache.get("evening")! : nightDistances;
    const robustIds = analysis.robustPlan.selectedNodeIds;
    const robustOutdoorIds = robustIds.filter(
      (id) => candidateById.get(id)?.kind === "outdoor",
    );
    const outdoorFallbackIds =
      robustOutdoorIds.length > 0
        ? robustOutdoorIds
        : graph.candidates.filter((c) => c.kind === "outdoor").map((c) => c.nodeId);

    const cards = new Map<string, CampusBuildingEmergencyCard>();
    for (const building of graph.buildings) {
      const cardFloor = buildingCardFloor(building.levels);
      const anchorNodeId = `${building.id}_f${cardFloor}_mid`;
      if (!graph.nodes.has(anchorNodeId)) {
        continue;
      }
      const current = pickNearestCandidate(
        robustIds,
        candidateById,
        distances,
        anchorNodeId,
        CAMPUS_PREP_SEC,
        period.id,
        opSecFor,
      ) ?? pickNearestCandidate(
        graph.candidates.map((c) => c.nodeId),
        candidateById,
        distances,
        anchorNodeId,
        CAMPUS_PREP_SEC,
        period.id,
        opSecFor,
      );
      if (!current) {
        continue;
      }
      let nightFallback = pickNearestCandidate(
        outdoorFallbackIds,
        candidateById,
        nightDistances,
        anchorNodeId,
        CAMPUS_PREP_SEC,
        undefined,
        opSecFor,
      );
      if (
        physicsProfile === "realistic_v2" &&
        (!nightFallback || !Number.isFinite(nightFallback.roundtripSec))
      ) {
        nightFallback = pickNearestCandidate(
          outdoorFallbackIds,
          candidateById,
          escapeDistances,
          anchorNodeId,
          CAMPUS_PREP_SEC,
          undefined,
          opSecFor,
        );
      }
      if (!nightFallback) {
        continue;
      }
      const stair = pickStair(graph, building.id, cardFloor);
      const elevator = compareElevatorVsStairs(cardFloor, {
        stairUpSecPerFloor: graph.options.stairUpSecPerFloor,
        elevatorWaitSec: graph.options.elevatorWaitSec,
        elevatorTravelSecPerFloor: graph.options.elevatorTravelSecPerFloor,
      });
      const elevatorWorstSec = 90 + graph.options.elevatorTravelSecPerFloor * cardFloor;
      const elevatorForbidden =
        cardFloor <= 1 ? false : stair.timeSec <= elevatorWorstSec;
      const nightLocked =
        building.category === "teaching" ||
        building.category === "library" ||
        building.category === "sports" ||
        building.category === "canteen" ||
        building.category === "medical" ||
        building.category === "dormitory";
      const nightFallbackFromRobustPlan = robustOutdoorIds.includes(
        nightFallback.candidate.nodeId,
      );
      cards.set(building.id, {
        buildingId: building.id,
        name: building.name,
        category: building.category,
        levels: building.levels,
        areaM2: building.areaM2,
        periodId: period.id,
        cardFloor,
        stairSlot: stair.slot,
        stairLabel: stair.label,
        stairTimeSec: stair.timeSec,
        stairsUpSec: stair.timeSec,
        elevatorSec: elevator.elevatorSec,
        elevatorWorstSec,
        elevatorWaitSec: graph.options.elevatorWaitSec,
        elevatorForbidden,
        aedNodeId: current.candidate.nodeId,
        aedLabel: current.candidate.label,
        aedKind: current.candidate.kind,
        responseSec: current.roundtripSec,
        coveredWithinGolden: current.roundtripSec <= CAMPUS_T_GOLDEN_SEC + 1e-9,
        nightFallbackNodeId: nightFallback.candidate.nodeId,
        nightFallbackLabel: nightFallback.candidate.label,
        nightFallbackSec: nightFallback.roundtripSec,
        nightFallbackFromRobustPlan,
        nightLocked,
        nightNote: periodNote(
          building.category,
          nightFallback.candidate.label,
          nightFallback.roundtripSec,
        ),
      });
    }
    cardsByPeriod[period.id] = cards;
  }

  return {
    graph,
    physicsProfile,
    analysis,
    monteCarlo,
    heatByPeriod,
    cardsByPeriod,
    demands,
  };
}

export function periodById(periodId: PeriodId): TimePeriod {
  const period = CAMPUS_PERIODS.find((item) => item.id === periodId);
  if (!period) {
    throw new Error(`Unknown campus period: ${periodId}`);
  }
  return period;
}

export interface CampusDoorPoint {
  x: number;
  y: number;
  edgeIndex: number;
  t: number;
}

interface SegmentHit {
  t: number;
  u: number;
  x: number;
  y: number;
}

function segmentHit(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number },
  d: { x: number; y: number },
): SegmentHit | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-12) {
    return null;
  }
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) {
    return null;
  }
  return {
    t: Math.max(0, Math.min(1, t)),
    u: Math.max(0, Math.min(1, u)),
    x: a.x + rX * t,
    y: a.y + rY * t,
  };
}

/** 计算建筑门户到室内地面接入点的连线与建筑轮廓的交点（门洞位置）。 */
export function computeBuildingDoor(
  graph: CampusGraph,
  building: CompiledBuilding,
): CampusDoorPoint | null {
  const portal = graph.nodes.get(building.portalNodeId);
  const ground = graph.nodes.get(building.groundAccessNodeId);
  if (!portal || !ground) {
    return null;
  }
  const ring = building.footprint;
  let best: CampusDoorPoint | null = null;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) {
      continue;
    }
    const hit = segmentHit(portal, ground, a, b);
    if (hit && (!best || hit.t < best.t)) {
      best = { x: hit.x, y: hit.y, edgeIndex: i, t: hit.t };
    }
  }
  return best;
}

export interface CampusRouteScenario {
  id: string;
  title: string;
  fromCandidateId: string;
  fromLabel: string;
  targetBuildingId: string;
  targetBuildingName: string;
  anchorNodeId: string;
  totalSec: number;
  edges: CampusGraphEdge[];
  nodes: CampusGraphNode[];
  door: CampusDoorPoint | null;
  stairSlot: "a" | "b";
  stairLabel: string;
  outdoorEdgeCount: number;
  portalEdgeCount: number;
  stairEdgeCount: number;
}

function shortestPathWithPredecessors(
  graph: CampusGraph,
  from: string,
  to: string,
  ignoreConnectors = false,
): { edges: CampusGraphEdge[]; nodes: CampusGraphNode[]; totalSec: number } | null {
  if (!graph.nodes.has(from) || !graph.nodes.has(to)) {
    return null;
  }
  const costOf = (edge: CampusGraphEdge): number =>
    ignoreConnectors && (edge.kind === "connector_footway" || edge.legacyExcluded)
      ? Infinity
      : campusEdgeCost(edge, { weather: "clear", stairCongestionFactor: 1, stairSlipFactor: 1 });
  const dist = new Map<string, number>();
  const prev = new Map<string, { nodeId: string; edge: CampusGraphEdge }>();
  for (const id of graph.nodes.keys()) {
    dist.set(id, Infinity);
  }
  dist.set(from, 0);
  const heap = new MinHeap<{ nodeId: string; distance: number }>((a, b) => a.distance - b.distance);
  heap.push({ nodeId: from, distance: 0 });
  while (heap.size > 0) {
    const current = heap.pop()!;
    if (current.distance > (dist.get(current.nodeId) ?? Infinity)) {
      continue;
    }
    if (current.nodeId === to) {
      break;
    }
    for (const edge of graph.adjacency.get(current.nodeId) ?? []) {
      const nextDistance = current.distance + costOf(edge);
      if (nextDistance < (dist.get(edge.dst) ?? Infinity)) {
        dist.set(edge.dst, nextDistance);
        prev.set(edge.dst, { nodeId: current.nodeId, edge });
        heap.push({ nodeId: edge.dst, distance: nextDistance });
      }
    }
  }
  if (from !== to && !prev.has(to)) {
    return null;
  }
  const edges: CampusGraphEdge[] = [];
  let cursor = to;
  while (cursor !== from) {
    const step = prev.get(cursor);
    if (!step) {
      return null;
    }
    edges.unshift(step.edge);
    cursor = step.nodeId;
  }
  const nodeIds = [from, ...edges.map((edge) => edge.dst)];
  const nodes = nodeIds
    .map((id) => graph.nodes.get(id))
    .filter((node): node is CampusGraphNode => node !== undefined);
  if (nodes.length !== nodeIds.length) {
    return null;
  }
  return { edges, nodes, totalSec: dist.get(to) ?? Infinity };
}

export interface CampusRouteScenarioOptions {
  /** 覆盖默认目标楼名顺序（用于按重点片区选择跟跑目标）。 */
  targetBuildingNames?: readonly string[];
}

/**
 * 选取一条真实跑动路线：优先从鲁棒方案的室外 24h 立柱出发，
 * 沿真实道路 → 建筑门洞 → 室内走廊 → 楼梯井到达典型楼层。
 */
export function buildCampusRouteScenario(
  graph: CampusGraph,
  model: CampusRealModel,
  options: CampusRouteScenarioOptions = {},
): CampusRouteScenario | null {
  const candidateById = new Map(graph.candidates.map((c) => [c.nodeId, c]));
  const robustIds = model.analysis.robustPlan.selectedNodeIds;
  const orderedSources = [...robustIds].sort((a, b) => {
    const ka = candidateById.get(a)?.kind === "outdoor" ? 0 : 1;
    const kb = candidateById.get(b)?.kind === "outdoor" ? 0 : 1;
    return ka - kb || a.localeCompare(b);
  });
  const preferredNames =
    options.targetBuildingNames ??
    ["实验楼", "15号楼", "九号楼", "八号楼", "第三食堂", "第二食堂", "教学楼"];
  const targets = preferredNames
    .map((name) => graph.buildings.find((building) => building.name === name))
    .filter((building): building is CompiledBuilding => building !== undefined);

  for (const target of targets) {
    const cardFloor = buildingCardFloor(target.levels);
    const anchorNodeId = `${target.id}_f${cardFloor}_mid`;
    if (!graph.nodes.has(anchorNodeId)) {
      continue;
    }
    let best: {
      source: string;
      path: { edges: CampusGraphEdge[]; nodes: CampusGraphNode[]; totalSec: number };
    } | null = null;
    for (const source of orderedSources) {
      const path = shortestPathWithPredecessors(
        graph,
        source,
        anchorNodeId,
        model.physicsProfile === "legacy_v1",
      );
      if (!path) {
        continue;
      }
      const outdoorEdgeCount = path.edges.filter((edge) => edge.layer === "outdoor").length;
      const portalEdgeCount = path.edges.filter((edge) => edge.layer === "portal").length;
      const stairEdgeCount = path.edges.filter((edge) => edge.kind.startsWith("stair")).length;
      if (outdoorEdgeCount < 3 || portalEdgeCount < 1 || stairEdgeCount < 1) {
        continue;
      }
      if (!best || path.totalSec < best.path.totalSec) {
        best = { source, path };
      }
    }
    if (!best) {
      continue;
    }
    const candidate = candidateById.get(best.source);
    if (!candidate) {
      continue;
    }
    const stairEdge = best.path.edges.find((edge) => edge.kind.startsWith("stair"));
    const stairSlot: "a" | "b" = stairEdge
      ? stairEdge.src.endsWith("_a") || stairEdge.dst.endsWith("_a")
        ? "a"
        : "b"
      : "a";
    const labels = stairSlotLabels(graph, target.id);
    const door = computeBuildingDoor(graph, target);
    return {
      id: `${best.source}->${target.id}`,
      title: `${candidate.label} → ${target.name}`,
      fromCandidateId: best.source,
      fromLabel: candidate.label,
      targetBuildingId: target.id,
      targetBuildingName: target.name,
      anchorNodeId,
      totalSec: best.path.totalSec,
      edges: best.path.edges,
      nodes: best.path.nodes,
      door,
      stairSlot,
      stairLabel: stairSlot === "a" ? labels.a : labels.b,
      outdoorEdgeCount: best.path.edges.filter((edge) => edge.layer === "outdoor").length,
      portalEdgeCount: best.path.edges.filter((edge) => edge.layer === "portal").length,
      stairEdgeCount: best.path.edges.filter((edge) => edge.kind.startsWith("stair")).length,
    };
  }
  return null;
}
