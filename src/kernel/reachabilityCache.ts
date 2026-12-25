import type {
  CampusAedFacilityType,
  CampusGraph,
  CampusGraphEdge,
} from "./campusGraph";
import {
  facilityTypeOf,
  isCandidateAvailable,
  type PeriodId,
} from "./spatiotemporalMclp";
import {
  campusEdgeToPhysicsInput,
  campusPhysicsV2Config,
  getCampusElevationMap,
} from "./campusPhysicsV2";
import {
  deterministicOperationSec,
  estimateEdgeDurationSec,
  type AedCabinetType,
  type CampusTimeSlot,
  type PhysicsProfileId,
  type WeatherCondition,
} from "./physicsV2";
import {
  getCampusPopulationModel,
  type CampusPopulationSlot,
} from "./campusPopulation";

export const LIVE_GOLDEN_SEC = 240;

export type LiveEdgeStatus = "other_only" | "focus_unique" | "focus_overlap";

export interface ReachableOutdoorEdge {
  edgeId: string;
  roundTripSec: number;
  /** 预计算表内部的室外边索引，用于实时拖拽时 O(边数) 合并，不参与序列化。 */
  edgeIndex?: number;
}

export interface CandidateReachability {
  candidateId: string;
  label: string;
  facilityType: CampusAedFacilityType;
  available: boolean;
  opSec: number;
  reachableOutdoorEdges: ReachableOutdoorEdge[];
  /** 每栋现役建筑在 240s 黄金窗内能跑回的最高楼层；0 表示不可达。 */
  buildingMaxFloor: Record<string, number>;
  coveredDotIndices: Uint16Array;
  coveredPeople: number;
  coveredBuildings: number;
}

export interface OutdoorEdgeMeta {
  edgeId: string;
  src: string;
  dst: string;
}

export interface ReachabilityTable {
  timeSlot: CampusTimeSlot;
  weather: WeatherCondition;
  closedEdgeKey: string;
  profile: PhysicsProfileId;
  candidates: Map<string, CandidateReachability>;
  outdoorEdges: OutdoorEdgeMeta[];
  population: CampusPopulationSlot;
  buildingIds: string[];
  buildingLevels: Record<string, number>;
  totalBuildings: number;
  totalActivePeople: number;
  computeMs: number;
}

export interface ReachabilityBuildOptions {
  closedEdgeKeys?: ReadonlySet<string>;
  closedEdgeKey?: string;
  population?: CampusPopulationSlot;
  profile?: PhysicsProfileId;
  rescuer?: "average_student" | "athletic" | "conservative";
  deterministicDelayQuantile?: 0.5 | 0.75;
}

export interface LiveEdgeClassification {
  edgeId: string;
  status: LiveEdgeStatus;
  roundTripSec: number;
}

export interface LiveBuildingWaterline {
  maxFloor: number;
  totalFloors: number;
  ratio: number;
}

export interface LiveFocusMetrics {
  ownCoveredPeople: number;
  netAddedPeople: number;
  overlapPeople: number;
  overlapPct: number;
  candidateLabel: string;
  facilityType: CampusAedFacilityType;
}

export interface LivePlacementEvaluation {
  timeSlot: CampusTimeSlot;
  weather: WeatherCondition;
  closedEdgeKey: string;
  edges: LiveEdgeClassification[];
  buildings: Record<string, LiveBuildingWaterline>;
  dotMask: Uint8Array;
  totalActivePeople: number;
  coveredPeople: number;
  coveredPeoplePct: number;
  lateNightCoveredPeople: number;
  coveredBuildings: number;
  totalBuildings: number;
  focusMetrics?: LiveFocusMetrics;
}

export type LivePlacementInput = string | { nodeId: string };

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function slotPeriodId(timeSlot: CampusTimeSlot): PeriodId {
  switch (timeSlot) {
    case "morning_rush":
      return "morning";
    case "noon_peak":
      return "meal";
    case "evening_sport":
      return "evening";
    case "late_night":
      return "night";
  }
}

function cabinetTypeOfFacility(facilityType: CampusAedFacilityType): AedCabinetType {
  if (facilityType === "outdoor_24h_pillar") return "outdoor_24h";
  if (facilityType === "indoor_24h_staffed") return "reception_staffed";
  return "indoor_wall";
}

interface GraphTopology {
  nodeIndex: Map<string, number>;
  nodeCount: number;
  edges: CampusGraphEdge[];
  edgeInputIds: string[];
  /** 正向邻接：按原边方向 src→dst。 */
  out: { to: number; edgeIdx: number }[][];
  /** 反向邻接：按原边方向 dst→src。 */
  rev: { to: number; edgeIdx: number }[][];
  outdoorEdges: (OutdoorEdgeMeta & { aIdx: number; bIdx: number })[];
}

const topologyCache = new WeakMap<CampusGraph, GraphTopology>();

function canonicalOutdoorEdgeId(edge: CampusGraphEdge): string {
  const a = edge.src <= edge.dst ? edge.src : edge.dst;
  const b = edge.src <= edge.dst ? edge.dst : edge.src;
  return `${a}|${b}|${edge.kind}`;
}

function getTopology(graph: CampusGraph): GraphTopology {
  const cached = topologyCache.get(graph);
  if (cached) return cached;
  const nodeIndex = new Map<string, number>();
  for (const id of graph.nodes.keys()) nodeIndex.set(id, nodeIndex.size);
  const nodeCount = nodeIndex.size;
  const out: { to: number; edgeIdx: number }[][] = Array.from({ length: nodeCount }, () => []);
  const rev: { to: number; edgeIdx: number }[][] = Array.from({ length: nodeCount }, () => []);
  const edges = graph.edges;
  const edgeInputIds: string[] = new Array(edges.length);
  const outdoorMap = new Map<string, OutdoorEdgeMeta & { aIdx: number; bIdx: number }>();
  for (let edgeIdx = 0; edgeIdx < edges.length; edgeIdx += 1) {
    const edge = edges[edgeIdx];
    edgeInputIds[edgeIdx] = `${edge.src}->${edge.dst}:${edge.kind}`;
    const srcIdx = nodeIndex.get(edge.src);
    const dstIdx = nodeIndex.get(edge.dst);
    if (srcIdx === undefined || dstIdx === undefined) continue;
    out[srcIdx].push({ to: dstIdx, edgeIdx });
    rev[dstIdx].push({ to: srcIdx, edgeIdx });
    if (edge.layer === "outdoor") {
      const edgeId = canonicalOutdoorEdgeId(edge);
      if (!outdoorMap.has(edgeId)) {
        outdoorMap.set(edgeId, {
          edgeId,
          src: edge.src,
          dst: edge.dst,
          aIdx: srcIdx,
          bIdx: dstIdx,
        });
      }
    }
  }
  const topology: GraphTopology = {
    nodeIndex,
    nodeCount,
    edges,
    edgeInputIds,
    out,
    rev,
    outdoorEdges: [...outdoorMap.values()],
  };
  topologyCache.set(graph, topology);
  return topology;
}

interface CostEntry {
  outbound: Float64Array;
  returnCost: Float64Array;
}

const costCache = new WeakMap<CampusGraph, Map<string, CostEntry>>();

function getEdgeCosts(
  graph: CampusGraph,
  timeSlot: CampusTimeSlot,
  weather: WeatherCondition,
  options: ReachabilityBuildOptions,
): CostEntry {
  const profile = options.profile ?? "realistic_v2";
  const rescuer = options.rescuer ?? "average_student";
  const quantile = options.deterministicDelayQuantile ?? 0.5;
  const key = `${profile}|${timeSlot}|${weather}|${rescuer}|${quantile}`;
  let byGraph = costCache.get(graph);
  if (!byGraph) {
    byGraph = new Map();
    costCache.set(graph, byGraph);
  }
  const cached = byGraph.get(key);
  if (cached) return cached;

  const elevations = getCampusElevationMap(graph);
  const buildingsById = new Map(graph.buildings.map((building) => [building.id, building]));
  const baseConfig = campusPhysicsV2Config(timeSlot, {
    rescuer,
    weather,
    deterministicDelayQuantile: quantile,
  });
  const config = profile === "legacy_v1" ? { ...baseConfig, profile } : baseConfig;
  const outbound = new Float64Array(graph.edges.length);
  const returnCost = new Float64Array(graph.edges.length);
  for (let edgeIdx = 0; edgeIdx < graph.edges.length; edgeIdx += 1) {
    const edge = graph.edges[edgeIdx];
    if (config.profile !== "legacy_v1" && edge.kind === "elevator") {
      // 急救路径严禁等电梯，与求解器 / row() 保持同一楼梯口径。
      outbound[edgeIdx] = Infinity;
      returnCost[edgeIdx] = Infinity;
      continue;
    }
    if (config.profile === "legacy_v1" && (edge.kind === "connector_footway" || edge.legacyExcluded)) {
      // legacy_v1 对照口径与求解器保持一致：桥接边与中部楼梯井补建边不参与。
      outbound[edgeIdx] = Infinity;
      returnCost[edgeIdx] = Infinity;
      continue;
    }
    const input = campusEdgeToPhysicsInput(graph, edge, elevations, buildingsById, timeSlot);
    outbound[edgeIdx] = estimateEdgeDurationSec(input, config, { leg: "outbound", carry: false });
    returnCost[edgeIdx] = estimateEdgeDurationSec(input, config, { leg: "return", carry: true });
  }
  const entry: CostEntry = { outbound, returnCost };
  byGraph.set(key, entry);
  return entry;
}

function heapPush(nodes: number[], dists: number[], node: number, d: number): void {
  let i = nodes.length;
  nodes.push(node);
  dists.push(d);
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (dists[p] <= d) break;
    nodes[i] = nodes[p];
    dists[i] = dists[p];
    i = p;
  }
  nodes[i] = node;
  dists[i] = d;
}

function dijkstraCutoff(
  adjacency: { to: number; edgeIdx: number }[][],
  cost: Float64Array,
  closedMask: Uint8Array,
  source: number,
  limitSec: number,
  dist: Float64Array,
  heapNodes: number[],
  heapDists: number[],
): void {
  dist.fill(Infinity);
  if (source < 0 || source >= dist.length) return;
  dist[source] = 0;
  heapNodes.length = 0;
  heapDists.length = 0;
  heapPush(heapNodes, heapDists, source, 0);
  while (heapNodes.length > 0) {
    // pop min
    const topNode = heapNodes[0];
    const topDist = heapDists[0];
    const last = heapNodes.length - 1;
    const lastNode = heapNodes[last];
    const lastDist = heapDists[last];
    heapNodes.pop();
    heapDists.pop();
    if (last > 0) {
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        if (l >= last) break;
        const r = l + 1;
        let c = l;
        if (r < last && heapDists[r] < heapDists[l]) c = r;
        if (heapDists[c] >= lastDist) break;
        heapNodes[i] = heapNodes[c];
        heapDists[i] = heapDists[c];
        i = c;
      }
      heapNodes[i] = lastNode;
      heapDists[i] = lastDist;
    }
    if (topDist > (dist[topNode] ?? Infinity)) continue;
    if (topDist > limitSec) break;
    const bucket = adjacency[topNode];
    for (let k = 0; k < bucket.length; k += 1) {
      const { to, edgeIdx } = bucket[k];
      if (closedMask[edgeIdx]) continue;
      const weight = cost[edgeIdx];
      if (!Number.isFinite(weight)) continue;
      const next = topDist + weight;
      if (next > limitSec) continue;
      if (next < dist[to]) {
        dist[to] = next;
        heapPush(heapNodes, heapDists, to, next);
      }
    }
  }
}

function coverageBitsetToIndices(mask: Uint8Array): Uint16Array {
  let count = 0;
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) count += 1;
  const out = new Uint16Array(count);
  let cursor = 0;
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) out[cursor++] = i;
  return out;
}

export function buildReachabilityTable(
  graph: CampusGraph,
  timeSlot: CampusTimeSlot,
  weather: WeatherCondition,
  options: ReachabilityBuildOptions = {},
): ReachabilityTable {
  const started = nowMs();
  const topology = getTopology(graph);
  const costs = getEdgeCosts(graph, timeSlot, weather, options);
  const population = options.population ?? getCampusPopulationModel(graph).byTimeSlot[timeSlot];
  const closedEdgeKeys = options.closedEdgeKeys;
  const closedMask = new Uint8Array(graph.edges.length);
  if (closedEdgeKeys && closedEdgeKeys.size > 0) {
    for (let i = 0; i < topology.edgeInputIds.length; i += 1) {
      if (closedEdgeKeys.has(topology.edgeInputIds[i])) closedMask[i] = 1;
    }
  }
  const closedEdgeKey = options.closedEdgeKey ?? `custom:${closedEdgeKeys?.size ?? 0}`;
  const profile = options.profile ?? "realistic_v2";
  const quantile = options.deterministicDelayQuantile ?? 0.5;
  const period = slotPeriodId(timeSlot);

  const activeBuildings = graph.buildings
    .filter((building) => !building.isAuxiliary)
    .sort((a, b) => a.id.localeCompare(b.id));
  const buildingIds = activeBuildings.map((building) => building.id);
  const buildingLevels: Record<string, number> = {};
  for (const building of activeBuildings) buildingLevels[building.id] = building.levels;

  const dotNodeIndices = new Int32Array(population.dots.length);
  for (let i = 0; i < population.dots.length; i += 1) {
    const idx = topology.nodeIndex.get(population.dots[i].nodeId);
    dotNodeIndices[i] = idx === undefined ? -1 : idx;
  }
  const buildingFloorIndices = activeBuildings.map((building) => {
    const indices = new Int32Array(building.levels);
    for (let floor = 1; floor <= building.levels; floor += 1) {
      const idx = topology.nodeIndex.get(`${building.id}_f${floor}_mid`);
      indices[floor - 1] = idx === undefined ? -1 : idx;
    }
    return indices;
  });

  const totalPeople = population.totalPeople;
  const forwardDist = new Float64Array(topology.nodeCount);
  const reverseDist = new Float64Array(topology.nodeCount);
  const heapNodes: number[] = [];
  const heapDists: number[] = [];
  const dotMask = new Uint8Array(population.dots.length);
  const edgeCount = topology.outdoorEdges.length;
  const edgeBest = new Float64Array(edgeCount);

  const candidates = new Map<string, CandidateReachability>();
  for (const candidate of graph.candidates) {
    const facilityType = facilityTypeOf(candidate);
    const available = isCandidateAvailable(candidate, period);
    const opSec = deterministicOperationSec(cabinetTypeOfFacility(facilityType), quantile).totalSec;
    const buildingMaxFloor: Record<string, number> = {};
    for (const buildingId of buildingIds) buildingMaxFloor[buildingId] = 0;

    if (!available) {
      candidates.set(candidate.nodeId, {
        candidateId: candidate.nodeId,
        label: candidate.label,
        facilityType,
        available,
        opSec,
        reachableOutdoorEdges: [],
        buildingMaxFloor,
        coveredDotIndices: new Uint16Array(0),
        coveredPeople: 0,
        coveredBuildings: 0,
      });
      continue;
    }

    const sourceIdx = topology.nodeIndex.get(candidate.nodeId);
    const legLimit = Math.max(0, LIVE_GOLDEN_SEC - opSec);
    if (sourceIdx === undefined) {
      candidates.set(candidate.nodeId, {
        candidateId: candidate.nodeId,
        label: candidate.label,
        facilityType,
        available,
        opSec,
        reachableOutdoorEdges: [],
        buildingMaxFloor,
        coveredDotIndices: new Uint16Array(0),
        coveredPeople: 0,
        coveredBuildings: 0,
      });
      continue;
    }
    // 去程 AED→受害者使用 returnCost（负重）；受害者→AED 使用 outbound 反向。
    dijkstraCutoff(
      topology.out,
      costs.returnCost,
      closedMask,
      sourceIdx,
      legLimit,
      forwardDist,
      heapNodes,
      heapDists,
    );
    dijkstraCutoff(
      topology.rev,
      costs.outbound,
      closedMask,
      sourceIdx,
      legLimit,
      reverseDist,
      heapNodes,
      heapDists,
    );
    const roundTripAt = (nodeIdx: number): number => {
      if (nodeIdx < 0) return Infinity;
      const f = forwardDist[nodeIdx];
      const r = reverseDist[nodeIdx];
      if (!Number.isFinite(f) || !Number.isFinite(r)) return Infinity;
      const total = f + opSec + r;
      return total <= LIVE_GOLDEN_SEC + 1e-6 ? total : Infinity;
    };

    // 建筑楼层水位线
    let coveredBuildings = 0;
    for (let b = 0; b < activeBuildings.length; b += 1) {
      const building = activeBuildings[b];
      const floorIndices = buildingFloorIndices[b];
      let maxFloor = 0;
      for (let floor = building.levels; floor >= 1; floor -= 1) {
        if (Number.isFinite(roundTripAt(floorIndices[floor - 1]))) {
          maxFloor = floor;
          break;
        }
      }
      buildingMaxFloor[building.id] = maxFloor;
      if (maxFloor > 0) coveredBuildings += 1;
    }

    // 人口光点覆盖
    dotMask.fill(0);
    let coveredPeople = 0;
    for (let i = 0; i < population.dots.length; i += 1) {
      if (Number.isFinite(roundTripAt(dotNodeIndices[i]))) {
        dotMask[i] = 1;
        coveredPeople += population.dots[i].peopleRepresented;
      }
    }
    const coveredDotIndices = coverageBitsetToIndices(dotMask);

    // 室外可达边
    edgeBest.fill(Infinity);
    for (let e = 0; e < edgeCount; e += 1) {
      const meta = topology.outdoorEdges[e];
      const ta = roundTripAt(meta.aIdx);
      const tb = roundTripAt(meta.bIdx);
      const best = Math.min(ta, tb);
      if (Number.isFinite(best)) edgeBest[e] = best;
    }
    const reachableOutdoorEdges: ReachableOutdoorEdge[] = [];
    for (let e = 0; e < edgeCount; e += 1) {
      const best = edgeBest[e];
      if (Number.isFinite(best)) {
        reachableOutdoorEdges.push({
          edgeId: topology.outdoorEdges[e].edgeId,
          roundTripSec: Number(best.toFixed(2)),
          edgeIndex: e,
        });
      }
    }

    candidates.set(candidate.nodeId, {
      candidateId: candidate.nodeId,
      label: candidate.label,
      facilityType,
      available,
      opSec,
      reachableOutdoorEdges,
      buildingMaxFloor,
      coveredDotIndices,
      coveredPeople,
      coveredBuildings,
    });
  }

  const computeMs = Number((nowMs() - started).toFixed(2));
  return {
    timeSlot,
    weather,
    closedEdgeKey,
    profile,
    candidates,
    outdoorEdges: topology.outdoorEdges.map(({ edgeId, src, dst }) => ({ edgeId, src, dst })),
    population,
    buildingIds,
    buildingLevels,
    totalBuildings: activeBuildings.length,
    totalActivePeople: totalPeople,
    computeMs,
  };
}

export function normalizePlacementId(placement: LivePlacementInput): string {
  return typeof placement === "string" ? placement : placement.nodeId;
}

/**
 * 实时拖拽/悬停评估（纯查表，零 Dijkstra）：
 * - 将 focusIndex 对应 AED 从原位移动到 previewCandidateId（为空则保持原位）；
 * - 合并其余在场 AED 的覆盖，输出边分类 / 楼层水位线 / 光点掩码 / 人数指标。
 */
export function evaluateLivePlacement(
  table: ReachabilityTable,
  activePlacements: readonly LivePlacementInput[],
  focusIndex: number,
  previewCandidateId: string | null | undefined,
  nightTable?: ReachabilityTable,
): LivePlacementEvaluation {
  const placements = activePlacements.map(normalizePlacementId);
  const hasFocusSlot = Number.isInteger(focusIndex) && focusIndex >= 0 && focusIndex < placements.length;
  const previewId = previewCandidateId && previewCandidateId.length > 0 ? previewCandidateId : null;
  const focusNodeId = previewId ?? (hasFocusSlot ? placements[focusIndex] : null);
  const otherIds = new Set<string>();
  for (let i = 0; i < placements.length; i += 1) {
    if (hasFocusSlot && i === focusIndex) continue;
    otherIds.add(placements[i]);
  }
  if (!hasFocusSlot && focusNodeId) {
    // 没有有效焦点槽位时，所有在场点位均为 other，preview 单列为 focus。
  }
  const focusEntry = focusNodeId ? table.candidates.get(focusNodeId) ?? null : null;
  const otherEntries: CandidateReachability[] = [];
  for (const id of otherIds) {
    const entry = table.candidates.get(id);
    if (entry) otherEntries.push(entry);
  }
  const mergedEntries = focusEntry ? [...otherEntries, focusEntry] : otherEntries;

  const dots = table.population.dots;
  const dotMask = new Uint8Array(dots.length);
  const otherDotMask = new Uint8Array(dots.length);
  for (const entry of otherEntries) {
    const indices = entry.coveredDotIndices;
    for (let k = 0; k < indices.length; k += 1) {
      otherDotMask[indices[k]] = 1;
      dotMask[indices[k]] = 1;
    }
  }
  if (focusEntry) {
    const indices = focusEntry.coveredDotIndices;
    for (let k = 0; k < indices.length; k += 1) dotMask[indices[k]] = 1;
  }
  let coveredPeople = 0;
  for (let i = 0; i < dots.length; i += 1) if (dotMask[i]) coveredPeople += dots[i].peopleRepresented;

  let otherCoveredPeople = 0;
  for (let i = 0; i < dots.length; i += 1) if (otherDotMask[i]) otherCoveredPeople += dots[i].peopleRepresented;

  // 建筑楼层水位线
  const buildings: Record<string, LiveBuildingWaterline> = {};
  let coveredBuildings = 0;
  for (const buildingId of table.buildingIds) {
    let maxFloor = 0;
    for (const entry of mergedEntries) {
      const floor = entry.buildingMaxFloor[buildingId] ?? 0;
      if (floor > maxFloor) maxFloor = floor;
    }
    const totalFloors = table.buildingLevels[buildingId] ?? 0;
    const ratio = totalFloors > 0 ? maxFloor / totalFloors : 0;
    buildings[buildingId] = { maxFloor, totalFloors, ratio };
    if (maxFloor > 0) coveredBuildings += 1;
  }

  // 路网边分类
  const edgeCount = table.outdoorEdges.length;
  const otherTimes = new Float64Array(edgeCount);
  otherTimes.fill(Infinity);
  for (const entry of otherEntries) {
    for (const edge of entry.reachableOutdoorEdges) {
      const idx = edge.edgeIndex;
      if (idx === undefined) continue;
      if (edge.roundTripSec < otherTimes[idx]) otherTimes[idx] = edge.roundTripSec;
    }
  }
  const focusTimes = new Float64Array(edgeCount);
  focusTimes.fill(Infinity);
  if (focusEntry) {
    for (const edge of focusEntry.reachableOutdoorEdges) {
      const idx = edge.edgeIndex;
      if (idx === undefined) continue;
      if (edge.roundTripSec < focusTimes[idx]) focusTimes[idx] = edge.roundTripSec;
    }
  }
  const edges: LiveEdgeClassification[] = [];
  for (let e = 0; e < edgeCount; e += 1) {
    const ft = focusTimes[e];
    const ot = otherTimes[e];
    const focusReach = Number.isFinite(ft);
    const otherReach = Number.isFinite(ot);
    if (!focusReach && !otherReach) continue;
    let status: LiveEdgeStatus;
    let roundTripSec: number;
    if (focusReach && otherReach) {
      status = "focus_overlap";
      roundTripSec = Math.min(ft, ot);
    } else if (focusReach) {
      status = "focus_unique";
      roundTripSec = ft;
    } else {
      status = "other_only";
      roundTripSec = ot;
    }
    edges.push({
      edgeId: table.outdoorEdges[e].edgeId,
      status,
      roundTripSec: Number(roundTripSec.toFixed(2)),
    });
  }

  // 深夜覆盖人数（同一合并点位集合在深夜时段的可达人数）
  const nightSource = table.timeSlot === "late_night" ? table : nightTable;
  let lateNightCoveredPeople = 0;
  if (nightSource) {
    const nightDots = nightSource.population.dots;
    const nightMask = new Uint8Array(nightDots.length);
    const mergedIds = new Set<string>(otherIds);
    if (focusNodeId) mergedIds.add(focusNodeId);
    for (const id of mergedIds) {
      const entry = nightSource.candidates.get(id);
      if (!entry) continue;
      for (let k = 0; k < entry.coveredDotIndices.length; k += 1) {
        nightMask[entry.coveredDotIndices[k]] = 1;
      }
    }
    for (let i = 0; i < nightDots.length; i += 1) {
      if (nightMask[i]) lateNightCoveredPeople += nightDots[i].peopleRepresented;
    }
  }

  const totalActivePeople = table.totalActivePeople;
  const focusMetrics: LiveFocusMetrics | undefined = focusEntry
    ? (() => {
        const ownCoveredPeople = focusEntry.coveredPeople;
        let overlapPeople = 0;
        for (let k = 0; k < focusEntry.coveredDotIndices.length; k += 1) {
          if (otherDotMask[focusEntry.coveredDotIndices[k]]) overlapPeople += dots[focusEntry.coveredDotIndices[k]].peopleRepresented;
        }
        void otherCoveredPeople;
        return {
          ownCoveredPeople,
          netAddedPeople: ownCoveredPeople - overlapPeople,
          overlapPeople,
          overlapPct: ownCoveredPeople > 0 ? (overlapPeople / ownCoveredPeople) * 100 : 0,
          candidateLabel: focusEntry.label,
          facilityType: focusEntry.facilityType,
        };
      })()
    : undefined;

  return {
    timeSlot: table.timeSlot,
    weather: table.weather,
    closedEdgeKey: table.closedEdgeKey,
    edges,
    buildings,
    dotMask,
    totalActivePeople,
    coveredPeople,
    coveredPeoplePct: totalActivePeople > 0 ? (coveredPeople / totalActivePeople) * 100 : 0,
    lateNightCoveredPeople,
    coveredBuildings,
    totalBuildings: table.totalBuildings,
    focusMetrics,
  };
}
