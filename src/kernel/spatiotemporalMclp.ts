import type { AedNode, AedPreset, MclpSolution } from "../types/aed";
import { solveMclpGreedy2Opt } from "../core/mclpSolver";
import type { RoundtripMatrix } from "../core/spatialGraph";
import {
  campusEdgeCost,
  compareElevatorVsStairs,
  dijkstraCampus,
  type BuildingCategory,
  type CampusAedCandidate,
  type CampusAedFacilityType,
  type CampusGraph,
  type CampusGraphEdge,
  type FrictionConfig,
} from "./campusGraph";
import {
  campusEdgeToPhysicsInput,
  campusPhysicsV2Config,
  getCampusElevationMap,
  periodIdToTimeSlot,
} from "./campusPhysicsV2";
import { dormClusterDisplayName } from "./campusNaming";
import {
  deterministicOperationSec,
  estimateEdgeDurationSec,
  type PhysicsProfileId,
  type RescuerPreset,
  type WeatherCondition,
} from "./physicsV2";

/**
 * 时空风险加权鲁棒 MCLP（旁路模块）。
 * 复用现有 Greedy + 2-opt 求解器：把四个时段 × 潮汐人口 × 生理风险 × 门禁可达性
 * 展开为加权需求节点，再交给 solveMclpGreedy2Opt 求解。
 */

export type PeriodId = "morning" | "meal" | "evening" | "night";

export interface TimePeriod {
  id: PeriodId;
  label: string;
  hours: string;
  riskMultiplier: number;
  stairCongestionFactor: number;
}

export const CAMPUS_PERIODS: readonly TimePeriod[] = [
  {
    id: "morning",
    label: "早八 / 上课高峰",
    hours: "08:00–11:30",
    riskMultiplier: 1.0,
    stairCongestionFactor: 1.2,
  },
  {
    id: "meal",
    label: "午晚就餐高峰",
    hours: "11:30–13:30",
    riskMultiplier: 1.2,
    stairCongestionFactor: 1.0,
  },
  {
    id: "evening",
    label: "傍晚运动 / 体测",
    hours: "16:30–21:00",
    riskMultiplier: 3.5,
    stairCongestionFactor: 1.0,
  },
  {
    id: "night",
    label: "深夜静默期",
    hours: "22:30–06:30",
    riskMultiplier: 2.2,
    stairCongestionFactor: 1.0,
  },
];

export type DemandCategory = BuildingCategory | "sports_field";

const PERIOD_POPULATION_FACTORS: Record<PeriodId, Record<DemandCategory, number>> = {
  morning: {
    teaching: 1.0,
    library: 0.9,
    dormitory: 0.12,
    canteen: 0.2,
    sports: 0.15,
    medical: 0.4,
    sports_field: 0.06,
    other: 0,
  },
  meal: {
    teaching: 0.25,
    library: 0.25,
    dormitory: 0.35,
    canteen: 1.0,
    sports: 0.3,
    medical: 0.35,
    sports_field: 0.1,
    other: 0,
  },
  evening: {
    teaching: 0.15,
    library: 0.22,
    dormitory: 0.3,
    canteen: 0.6,
    sports: 0.75,
    medical: 0.2,
    sports_field: 0.9,
    other: 0,
  },
  night: {
    teaching: 0.03,
    library: 0.01,
    dormitory: 1.8,
    canteen: 0,
    sports: 0,
    medical: 0.08,
    sports_field: 0,
    other: 0,
  },
};

const POPULATION_DENSITY: Record<BuildingCategory, number> = {
  teaching: 0.1,
  library: 0.035,
  dormitory: 0.05,
  canteen: 0.07,
  sports: 0.03,
  medical: 0.02,
  other: 0,
};

export interface SpatiotemporalOptions {
  prepSec?: number;
  tGoldenSec?: number;
  budgetK?: number;
  maxCurveK?: number;
  weather?: "clear" | "rain_snow";
  morningStairCongestion?: number;
  /** 物理引擎开关：默认 realistic_v2（physicsV2 + 离线 DEM）；legacy_v1 仅作高级验证抽屉对照口径。 */
  physicsProfile?: PhysicsProfileId;
  rescuer?: RescuerPreset;
  deterministicDelayQuantile?: 0.5 | 0.75;
  physicsWeather?: WeatherCondition;
  /** 决策偏好时段：该时段权重上浮（×2.5），其余时段下调（×0.75），用于“优先照顾”方案求解。 */
  focusPeriod?: PeriodId;
  /** 可选候选点子集（预算/达标反推模式仅允许 24h 值守点与室外立柱入池）。 */
  candidateNodeIds?: readonly string[];
}

export interface DemandPoint {
  id: string;
  label: string;
  category: DemandCategory;
  anchorNodeId: string;
  populationBase: number;
  lon: number;
  lat: number;
  buildingId?: string;
  areaM2: number;
}

export interface PeriodCoverage {
  periodId: PeriodId;
  label: string;
  hours: string;
  riskMultiplier: number;
  coveragePct: number;
  coveredWeight: number;
  totalWeight: number;
  availableCandidateCount: number;
}

export interface SpatiotemporalEvaluation {
  selectedNodeIds: string[];
  selectedLabels: string[];
  compositeCoveragePct: number;
  meanPeriodCoveragePct: number;
  coveredWeight: number;
  totalWeight: number;
  periodCoverage: PeriodCoverage[];
}

export interface PlanResult extends SpatiotemporalEvaluation {
  kind: "traditional" | "robust";
  indoorCount: number;
  outdoorCount: number;
}

export interface MarginalPoint {
  k: number;
  compositeCoveragePct: number;
  marginalGainPct: number;
  nightCoveragePct: number;
  indoorCount: number;
  outdoorCount: number;
  selectedNodeIds: string[];
}

export interface SpatiotemporalAnalysis {
  weather: "clear" | "rain_snow";
  prepSec: number;
  tGoldenSec: number;
  budgetK: number;
  demandCount: number;
  candidateCount: number;
  indoorCandidateCount: number;
  outdoorCandidateCount: number;
  periods: readonly TimePeriod[];
  traditionalPlan: PlanResult;
  robustPlan: PlanResult;
  marginalCurve: MarginalPoint[];
  elevatorTrap: {
    floors: number;
    stairsUpSec: number;
    elevatorSec: number;
    stairsFaster: boolean;
    savedSec: number;
  }[];
}

interface SpatiotemporalProblem {
  graph: CampusGraph;
  demands: DemandPoint[];
  periods: readonly TimePeriod[];
  preset: AedPreset;
  matrix: RoundtripMatrix;
  expandedMeta: {
    nodeId: string;
    periodId: PeriodId;
    demandId: string;
    weight: number;
    anchorNodeId: string;
  }[];
  candidateById: Map<string, CampusAedCandidate>;
  tGoldenSec: number;
  prepSec: number;
  budgetK: number;
  weather: "clear" | "rain_snow";
  morningStairCongestion: number;
  physicsProfile: PhysicsProfileId;
  deterministicDelayQuantile: 0.5 | 0.75;
}

/** 三类高校真实设施：室内公共壁挂 / 24h 值守室内壁挂 / 室外 24h 恒温立柱。 */
export function facilityTypeOf(candidate: CampusAedCandidate): CampusAedFacilityType {
  if (candidate.facilityType) return candidate.facilityType;
  return candidate.kind === "outdoor" ? "outdoor_24h_pillar" : "indoor_public";
}

/** 单台设备造价（万元）：室内壁挂 1.8 万；室外 24h 立柱 3.2 万。 */
export const FACILITY_COST_WAN: Record<CampusAedFacilityType, number> = {
  indoor_public: 1.8,
  indoor_24h_staffed: 1.8,
  outdoor_24h_pillar: 3.2,
};

export type FacilityType = CampusAedFacilityType;

/** 同档挪机 0 万；室内公共壁挂升级室外 24h 立柱需补差价 +1.4 万（防冻恒温柜 + 破路拉电 + 基座）。 */
export const RELOCATE_COST_WAN = 0;

/** 设施迁移差价：同档/降级拆机复用为 0 万，升级到更高造价档位补差价。 */
export function getRelocationCostWan(fromType: FacilityType, toType: FacilityType): number {
  return Number(Math.max(0, FACILITY_COST_WAN[toType] - FACILITY_COST_WAN[fromType]).toFixed(2));
}

/**
 * 深夜静默期（22:30 后）：
 * - indoor_public（教学 / 办公楼室内壁挂）锁门不可用；
 * - indoor_24h_staffed（宿舍一楼宿管值班室 / 校门岗亭）全天可用；
 * - outdoor_24h_pillar 全天可用。
 */
export function isCandidateAvailable(
  candidate: CampusAedCandidate,
  periodId: PeriodId,
): boolean {
  const facility = facilityTypeOf(candidate);
  if (facility === "indoor_public") {
    return periodId !== "night";
  }
  return true;
}

export function buildDemandPoints(graph: CampusGraph): DemandPoint[] {
  const demands: DemandPoint[] = [];
  const outdoorNodes = [...graph.nodes.values()].filter((node) => node.layer === "outdoor");
  const nearestOutdoorNodeId = (x: number, y: number): string | null => {
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const node of outdoorNodes) {
      const d = Math.hypot(node.x - x, node.y - y);
      if (d < bestDist) {
        bestDist = d;
        bestId = node.id;
      }
    }
    return bestId;
  };
  const dormGroups = new Map<
    string,
    { x: number; y: number; pop: number; area: number; names: string[]; lon: number; lat: number }
  >();
  for (const building of graph.buildings) {
    if (building.category === "other") {
      continue;
    }
    const levels = Math.max(1, building.levels);
    const density = POPULATION_DENSITY[building.category];
    const populationBase = Math.max(1, building.areaM2 * levels * density);
    if (building.category === "dormitory") {
      // 宿舍按 400m 网格聚合为“宿舍群”需求点，避免把同群多栋宿舍重复计为独立散点。
      const cellX = Math.floor(building.centroid.x / 400);
      const cellY = Math.floor(building.centroid.y / 400);
      const key = `${cellX},${cellY}`;
      const prev = dormGroups.get(key);
      if (prev) {
        prev.x += building.centroid.x;
        prev.y += building.centroid.y;
        prev.lon += building.centroid.lon;
        prev.lat += building.centroid.lat;
        prev.pop += populationBase;
        prev.area += building.areaM2;
        prev.names.push(building.name);
      } else {
        dormGroups.set(key, {
          x: building.centroid.x,
          y: building.centroid.y,
          lon: building.centroid.lon,
          lat: building.centroid.lat,
          pop: populationBase,
          area: building.areaM2,
          names: [building.name],
        });
      }
      continue;
    }
    const anchorFloor = levels >= 3 ? 2 : 1;
    const anchorNodeId = `${building.id}_f${anchorFloor}_mid`;
    if (!graph.nodes.has(anchorNodeId)) {
      continue;
    }
    demands.push({
      id: `demand_${building.id}`,
      label: building.name,
      category: building.category,
      anchorNodeId,
      populationBase,
      lon: building.centroid.lon,
      lat: building.centroid.lat,
      buildingId: building.id,
      areaM2: building.areaM2,
    });
  }
  const dormEntries = [...dormGroups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  let dormSeq = 0;
  for (const [key, group] of dormEntries) {
    const count = group.names.length;
    const cx = group.x / count;
    const cy = group.y / count;
    const anchorNodeId = nearestOutdoorNodeId(cx, cy);
    if (!anchorNodeId) {
      continue;
    }
    dormSeq += 1;
    demands.push({
      id: `demand_dorm_${key.replace(",", "_")}`,
      label: `${dormClusterDisplayName({
        lon: group.lon / count,
        lat: group.lat / count,
        memberNames: group.names,
      })}（${count} 栋 · ${group.names.slice(0, 2).join("、")}${count > 2 ? "等" : ""}）`,
      category: "dormitory",
      anchorNodeId,
      populationBase: group.pop,
      lon: group.lon / count,
      lat: group.lat / count,
      areaM2: group.area,
    });
  }
  for (const zone of graph.leisureZones) {
    if (!graph.nodes.has(zone.nearestNodeId)) {
      continue;
    }
    demands.push({
      id: `demand_${zone.id}`,
      label: zone.name,
      category: "sports_field",
      anchorNodeId: zone.nearestNodeId,
      populationBase: Math.max(100, zone.areaM2 * 0.07),
      lon: zone.centroid.lon,
      lat: zone.centroid.lat,
      areaM2: zone.areaM2,
    });
  }
  return demands;
}

export function periodDemandWeight(demand: DemandPoint, period: TimePeriod): number {
  const popFactor = PERIOD_POPULATION_FACTORS[period.id][demand.category] ?? 0;
  if (popFactor <= 0) {
    return 0;
  }
  let bonus = 1;
  // 早八阶梯大教室人密加成 ×1.4
  if (period.id === "morning" && demand.category === "teaching" && demand.areaM2 >= 5000) {
    bonus = 1.4;
  }
  return demand.populationBase * popFactor * period.riskMultiplier * bonus;
}

function buildReversedAdjacency(graph: CampusGraph): Map<string, CampusGraphEdge[]> {
  const reversed = new Map<string, CampusGraphEdge[]>();
  for (const nodeId of graph.nodes.keys()) {
    reversed.set(nodeId, []);
  }
  for (const edge of graph.edges) {
    const flipped: CampusGraphEdge = {
      ...edge,
      src: edge.dst,
      dst: edge.src,
    };
    const bucket = reversed.get(flipped.src);
    if (bucket) {
      bucket.push(flipped);
    } else {
      reversed.set(flipped.src, [flipped]);
    }
  }
  return reversed;
}

function buildProblem(graph: CampusGraph, options: SpatiotemporalOptions = {}): SpatiotemporalProblem {
  const prepSec = options.prepSec ?? 30;
  const tGoldenSec = options.tGoldenSec ?? 240;
  const budgetK = options.budgetK ?? 4;
  const weather = options.weather ?? "clear";
  const morningStairCongestion = options.morningStairCongestion ?? 1.2;
  const physicsProfile = options.physicsProfile ?? "realistic_v2";
  const deterministicDelayQuantile = options.deterministicDelayQuantile ?? 0.5;
  const periods = CAMPUS_PERIODS;
  const demands = buildDemandPoints(graph);
  const allowed = options.candidateNodeIds ? new Set(options.candidateNodeIds) : null;
  const candidates = allowed
    ? graph.candidates.filter((candidate) => allowed.has(candidate.nodeId))
    : graph.candidates;
  const candidateById = new Map<string, CampusAedCandidate>();
  for (const candidate of candidates) {
    candidateById.set(candidate.nodeId, candidate);
  }
  const anchorIds = [...new Set(demands.map((d) => d.anchorNodeId))];
  const reversedAdjacency = buildReversedAdjacency(graph);

  // 两个摩擦变体：base（午/晚/夜）与 morning（楼梯拥堵 1.2）
  const stairSlipFactor = weather === "rain_snow" ? 1.15 : 1;
  const variantFrictions: { key: "base" | "morning"; friction: FrictionConfig }[] = [
    {
      key: "base",
      friction: { weather, stairCongestionFactor: 1, stairSlipFactor },
    },
    {
      key: "morning",
      friction: {
        weather,
        stairCongestionFactor: morningStairCongestion,
        stairSlipFactor,
      },
    },
  ];

  interface CandidateDistances {
    forwardToAnchor: Map<string, number>;
    reverseToAnchor: Map<string, number>;
  }
  const distanceCache = new Map<"base" | "morning", Map<string, CandidateDistances>>();
  const v2PeriodCache = new Map<PeriodId, Map<string, CandidateDistances>>();
  if (physicsProfile === "legacy_v1") {
    for (const variant of variantFrictions) {
      const cache = new Map<string, CandidateDistances>();
      // legacy_v1 为升级前对照口径：新补建的合规桥接边不进入 legacy 路网，确保历史数值零漂移。
      const costOf = (edge: CampusGraphEdge): number =>
        edge.kind === "connector_footway" || edge.legacyExcluded
          ? Infinity
          : campusEdgeCost(edge, variant.friction);
      for (const candidate of candidates) {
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
      distanceCache.set(variant.key, cache);
    }
  } else {
    // physicsV2：按时段构造静态等效边权（Tobler 坡度 + Fruin 拥堵 + 门洞排队 + 锁门），
    // 去程（受害者→AED，空手）与返程（AED→受害者，负重）分别做 τ-Dijkstra。
    const elevations = getCampusElevationMap(graph);
    const buildingsById = new Map(graph.buildings.map((building) => [building.id, building]));
    for (const period of periods) {
      const config = campusPhysicsV2Config(periodIdToTimeSlot(period.id), {
        rescuer: options.rescuer,
        weather: options.physicsWeather ?? (weather === "clear" ? "clear" : "rain_wet"),
        deterministicDelayQuantile,
      });
      const returnCostOriginal = new Map<CampusGraphEdge, number>();
      for (const edge of graph.edges) {
        // 急救路径严禁等电梯：所有 realistic_v2 求解与楼梯口径统一，电梯边不参与最短路。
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
      for (const candidate of candidates) {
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
      v2PeriodCache.set(period.id, cache);
    }
  }

  const expandedNodes: AedNode[] = [];
  const expandedMeta: SpatiotemporalProblem["expandedMeta"] = [];
  const matrix: RoundtripMatrix = new Map();
  const candidateIds = candidates.map((c) => c.nodeId);

  const indoorOpTotal =
    physicsProfile === "realistic_v2"
      ? deterministicOperationSec("indoor_wall", deterministicDelayQuantile).totalSec
      : prepSec;
  const outdoorOpTotal =
    physicsProfile === "realistic_v2"
      ? deterministicOperationSec("outdoor_24h", deterministicDelayQuantile).totalSec
      : prepSec;
  const staffedOpTotal =
    physicsProfile === "realistic_v2"
      ? deterministicOperationSec("reception_staffed", deterministicDelayQuantile).totalSec
      : prepSec;
  const opSecForFacility = (facility: CampusAedFacilityType): number => {
    if (facility === "outdoor_24h_pillar") return outdoorOpTotal;
    if (facility === "indoor_24h_staffed") return staffedOpTotal;
    return indoorOpTotal;
  };

  for (const period of periods) {
    const useMorningVariant = period.stairCongestionFactor !== 1;
    const cache =
      physicsProfile === "realistic_v2"
        ? v2PeriodCache.get(period.id)!
        : distanceCache.get(useMorningVariant ? "morning" : "base")!;
    const focusFactor =
      options.focusPeriod === undefined
        ? 1
        : period.id === options.focusPeriod
          ? 2.5
          : 0.75;
    for (const demand of demands) {
      const weight = periodDemandWeight(demand, period) * focusFactor;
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
      expandedMeta.push({
        nodeId,
        periodId: period.id,
        demandId: demand.id,
        weight,
        anchorNodeId: demand.anchorNodeId,
      });
      const row = new Map<string, number>();
      for (const candidate of candidates) {
        if (!isCandidateAvailable(candidate, period.id)) {
          row.set(candidate.nodeId, Infinity);
          continue;
        }
        const dist = cache.get(candidate.nodeId);
        const forward = dist?.forwardToAnchor.get(demand.anchorNodeId) ?? Infinity;
        const reverse = dist?.reverseToAnchor.get(demand.anchorNodeId) ?? Infinity;
        const opSec =
          physicsProfile === "realistic_v2"
            ? opSecForFacility(facilityTypeOf(candidate))
            : prepSec;
        const roundtrip =
          Number.isFinite(forward) && Number.isFinite(reverse)
            ? forward + opSec + reverse
            : Infinity;
        row.set(candidate.nodeId, roundtrip);
      }
      matrix.set(nodeId, row);
    }
  }

  const preset: AedPreset = {
    presetId: "campus_qilu_spatiotemporal",
    name: "齐鲁工业大学长清校区 · 时空风险 MCLP",
    budgetK,
    baselineAeds: [],
    nodes: expandedNodes,
    edges: [],
    candidateNodeIds: candidateIds,
  };

  return {
    graph,
    demands,
    periods,
    preset,
    matrix,
    expandedMeta,
    candidateById,
    tGoldenSec,
    prepSec,
    budgetK,
    weather,
    morningStairCongestion,
    physicsProfile,
    deterministicDelayQuantile,
  };
}

const EPS = 1e-9;

function evaluateSelection(
  problem: SpatiotemporalProblem,
  selectedNodeIds: readonly string[],
): SpatiotemporalEvaluation {
  const periodStats = new Map<
    PeriodId,
    { coveredWeight: number; totalWeight: number; available: Set<string> }
  >();
  for (const period of problem.periods) {
    const available = new Set<string>();
    for (const candidate of problem.candidateById.values()) {
      if (isCandidateAvailable(candidate, period.id)) {
        available.add(candidate.nodeId);
      }
    }
    periodStats.set(period.id, { coveredWeight: 0, totalWeight: 0, available });
  }
  const selected = selectedNodeIds.filter((id) => problem.candidateById.has(id));
  for (const meta of problem.expandedMeta) {
    const stats = periodStats.get(meta.periodId)!;
    stats.totalWeight += meta.weight;
    const row = problem.matrix.get(meta.nodeId);
    if (!row) {
      continue;
    }
    const covered = selected.some((candidateId) => {
      if (!stats.available.has(candidateId)) {
        return false;
      }
      const t = row.get(candidateId);
      return t !== undefined && t <= problem.tGoldenSec + EPS;
    });
    if (covered) {
      stats.coveredWeight += meta.weight;
    }
  }
  const periodCoverage: PeriodCoverage[] = problem.periods.map((period) => {
    const stats = periodStats.get(period.id)!;
    return {
      periodId: period.id,
      label: period.label,
      hours: period.hours,
      riskMultiplier: period.riskMultiplier,
      coveragePct: stats.totalWeight > 0 ? (stats.coveredWeight / stats.totalWeight) * 100 : 0,
      coveredWeight: stats.coveredWeight,
      totalWeight: stats.totalWeight,
      availableCandidateCount: stats.available.size,
    };
  });
  let coveredWeight = 0;
  let totalWeight = 0;
  for (const p of periodCoverage) {
    coveredWeight += p.coveredWeight;
    totalWeight += p.totalWeight;
  }
  const compositeCoveragePct = totalWeight > 0 ? (coveredWeight / totalWeight) * 100 : 0;
  const meanPeriodCoveragePct =
    periodCoverage.reduce((sum, p) => sum + p.coveragePct, 0) / Math.max(1, periodCoverage.length);
  return {
    selectedNodeIds: [...selectedNodeIds],
    selectedLabels: selectedNodeIds.map((id) => problem.candidateById.get(id)?.label ?? id),
    compositeCoveragePct,
    meanPeriodCoveragePct,
    coveredWeight,
    totalWeight,
    periodCoverage,
  };
}

function countKinds(
  problem: SpatiotemporalProblem,
  selectedNodeIds: readonly string[],
): { indoorCount: number; outdoorCount: number } {
  let indoorCount = 0;
  let outdoorCount = 0;
  for (const id of selectedNodeIds) {
    const candidate = problem.candidateById.get(id);
    if (!candidate) {
      continue;
    }
    if (candidate.kind === "indoor") {
      indoorCount += 1;
    } else {
      outdoorCount += 1;
    }
  }
  return { indoorCount, outdoorCount };
}

function pickTraditionalPlan(problem: SpatiotemporalProblem, k: number): string[] {
  const areaByBuilding = new Map(problem.graph.buildings.map((b) => [b.id, b.areaM2]));
  const teaching = problem.graph.candidates
    .filter((c) => c.kind === "indoor" && c.category === "teaching")
    .sort((a, b) => {
      const areaDiff =
        (areaByBuilding.get(b.buildingId ?? "") ?? 0) -
        (areaByBuilding.get(a.buildingId ?? "") ?? 0);
      return areaDiff !== 0 ? areaDiff : a.nodeId.localeCompare(b.nodeId);
    })
    .map((c) => c.nodeId);
  const library = problem.graph.candidates
    .filter((c) => c.kind === "indoor" && c.category === "library")
    .map((c) => c.nodeId);
  const pool = [...teaching, ...library];
  return pool.slice(0, Math.min(k, pool.length));
}

export function solveCampusSpatiotemporalMclp(
  graph: CampusGraph,
  options: SpatiotemporalOptions = {},
): SpatiotemporalAnalysis {
  const problem = buildProblem(graph, options);
  const budgetK = problem.budgetK;

  // 传统方案：4 台全装教学楼大厅
  const traditionalIds = pickTraditionalPlan(problem, budgetK);
  const traditionalEval = evaluateSelection(problem, traditionalIds);
  const traditionalKinds = countKinds(problem, traditionalIds);
  const traditionalPlan: PlanResult = {
    kind: "traditional",
    ...traditionalEval,
    ...traditionalKinds,
  };

  // 多时段鲁棒求解：复用现有 Greedy + 2-opt
  const robustSolution: MclpSolution = solveMclpGreedy2Opt(
    problem.preset,
    problem.matrix,
    problem.tGoldenSec,
    budgetK,
  );
  const robustEval = evaluateSelection(problem, robustSolution.selectedNodeIds);
  const robustKinds = countKinds(problem, robustSolution.selectedNodeIds);
  const robustPlan: PlanResult = {
    kind: "robust",
    ...robustEval,
    ...robustKinds,
  };

  // K=1→10 边际收益曲线
  const maxK = Math.min(options.maxCurveK ?? 10, problem.graph.candidates.length);
  const marginalCurve: MarginalPoint[] = [];
  let previousComposite = 0;
  for (let k = 1; k <= maxK; k += 1) {
    const solution = solveMclpGreedy2Opt(problem.preset, problem.matrix, problem.tGoldenSec, k);
    const evaluation = evaluateSelection(problem, solution.selectedNodeIds);
    const kinds = countKinds(problem, solution.selectedNodeIds);
    const night = evaluation.periodCoverage.find((p) => p.periodId === "night");
    marginalCurve.push({
      k,
      compositeCoveragePct: evaluation.compositeCoveragePct,
      marginalGainPct: evaluation.compositeCoveragePct - previousComposite,
      nightCoveragePct: night?.coveragePct ?? 0,
      indoorCount: kinds.indoorCount,
      outdoorCount: kinds.outdoorCount,
      selectedNodeIds: solution.selectedNodeIds,
    });
    previousComposite = evaluation.compositeCoveragePct;
  }

  const elevatorTrap = [3, 4, 5, 6].map((floors) => compareElevatorVsStairs(floors));

  return {
    weather: problem.weather,
    prepSec: problem.prepSec,
    tGoldenSec: problem.tGoldenSec,
    budgetK,
    demandCount: problem.demands.length,
    candidateCount: problem.graph.candidates.length,
    indoorCandidateCount: problem.graph.candidates.filter((c) => c.kind === "indoor").length,
    outdoorCandidateCount: problem.graph.candidates.filter((c) => c.kind === "outdoor").length,
    periods: problem.periods,
    traditionalPlan,
    robustPlan,
    marginalCurve,
    elevatorTrap,
  };
}

/** 预算 / 目标反推模式复用的覆盖评估上下文（复用同一 Greedy + 2-opt 内核与覆盖矩阵）。 */
export interface CampusCoverageContext {
  periods: readonly TimePeriod[];
  tGoldenSec: number;
  candidateById: Map<string, CampusAedCandidate>;
  evaluate(selectedNodeIds: readonly string[]): SpatiotemporalEvaluation;
  solveK(budgetK: number): SpatiotemporalEvaluation & { selectedNodeIds: string[] };
}

export function createCampusCoverageContext(
  graph: CampusGraph,
  options: SpatiotemporalOptions = {},
): CampusCoverageContext {
  const problem = buildProblem(graph, options);
  return {
    periods: problem.periods,
    tGoldenSec: problem.tGoldenSec,
    candidateById: problem.candidateById,
    evaluate(selectedNodeIds: readonly string[]): SpatiotemporalEvaluation {
      return evaluateSelection(problem, selectedNodeIds);
    },
    solveK(budgetK: number): SpatiotemporalEvaluation & { selectedNodeIds: string[] } {
      const solution = solveMclpGreedy2Opt(
        problem.preset,
        problem.matrix,
        problem.tGoldenSec,
        budgetK,
      );
      const evaluation = evaluateSelection(problem, solution.selectedNodeIds);
      return { ...evaluation, selectedNodeIds: solution.selectedNodeIds };
    },
  };
}








