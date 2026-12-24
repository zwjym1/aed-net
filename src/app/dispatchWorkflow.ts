import { MinHeap } from "../core/spatialGraph";
import {
  CAMPUS_PERIODS,
  solveCampusSpatiotemporalMclp,
  type MarginalPoint,
  type PeriodId,
  type PlanResult,
  type SpatiotemporalAnalysis,
  type SpatiotemporalOptions,
} from "../kernel/spatiotemporalMclp";
import {
  campusEdgeToPhysicsInput,
  campusPhysicsV2Config,
  getCampusElevationMap,
  periodIdToTimeSlot,
} from "../kernel/campusPhysicsV2";
import type {
  BuildingCategory,
  CampusAedCandidate,
  CampusGraph,
  CampusGraphEdge,
  CampusGraphNode,
} from "../kernel/campusGraph";
import { compareElevatorVsStairs } from "../kernel/campusGraph";
import {
  RESCUER_PRESETS,
  computeEdgePhysicsStep,
  deterministicOperationSec,
  estimateEdgeDurationSec,
  outdoorWeatherFactor,
  runAedOperationMonteCarlo,
  sampleAedOperationDelays,
  stepWeatherFactor,
  toblerSlopeFactor,
  type AedCabinetType,
  type CampusTimeSlot,
  type PhysicsEdgeInput,
  type PhysicsV2Config,
  type WeatherCondition,
} from "../kernel/physicsV2";
import { compileConstraintsLocal } from "../ai/constraintCompiler";
import { finalizeCompiledConstraints, validateConstraintDraft } from "../ai/constraintValidation";
import type { AedConstraints, AedPreset } from "../types/aed";

/**
 * 三步工作流（体检 -> 拍板 -> 落地）业务数据层（默认 physicsV2 + 真实 DEM）。
 * 说明：并发 UI 会话占用了 dispatchFacade.ts，这里保持为独立、零框架耦合的完整数据接口，
 * 避免覆盖其可视化契约，同时满足业务语义与高级验证能力。
 */

export const GOLDEN_SEC = 240;
export const BASE_BUDGET_K = 4;
export const MC_TRIALS = 500;
export const MC_SEED = 20260401;

export type PlanMode = "relocate_only" | "keep_and_add";
export type PlanFocus = "all_day" | "evening_sport" | "late_night";
export type InstallForm = "indoor_wall" | "outdoor_24h_pillar";
export type ReachabilityStatus = "reachable" | "timeout" | "locked";
export type CollisionKind = "barrier" | "water" | "locked_door";
export type PhysicsProfile = "realistic_v2" | "legacy_v1";

export interface WorkflowOptions {
  physicsProfile?: PhysicsProfile;
  rescuer?: SpatiotemporalOptions["rescuer"];
  weather?: WeatherCondition;
  deterministicDelayQuantile?: 0.5 | 0.75;
}

export interface GeoPoint {
  x: number;
  y: number;
  lon: number;
  lat: number;
}

export interface CollisionHit {
  kind: CollisionKind;
  reason: string;
  x: number;
  y: number;
  lon: number;
  lat: number;
  t: number;
  detail: string;
}

export interface PathSegmentTelemetry {
  edgeId: string;
  edgeKind: string;
  leg: "outbound" | "return";
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  lengthM: number;
  grade: number;
  durationSec: number;
  crowdCapped: boolean;
  crowdSlowdownPct: number;
  elevationDeltaM: number;
  locked: boolean;
}

export interface BuildingReachabilityRow {
  buildingId: string;
  buildingName: string;
  category: BuildingCategory;
  levels: number;
  floor: number;
  status: ReachabilityStatus;
  roundtripSec: number | null;
  overtimeSec: number | null;
  limitSec: number;
  bestSiteId: string | null;
  bestSiteLabel: string;
  installForm: InstallForm;
  blockReason: string;
}

export interface DualLineReport {
  buildingId: string;
  buildingName: string;
  timeSlot: CampusTimeSlot;
  weather: WeatherCondition;
  floor: number;
  status: ReachabilityStatus;
  roundtripSec: number | null;
  overtimeSec: number | null;
  straightLine: {
    from: GeoPoint;
    to: GeoPoint;
    targetSiteId: string | null;
    targetSiteLabel: string;
    distanceM: number;
    blocked: boolean;
    collisions: CollisionHit[];
  };
  realPath: {
    site: string | null;
    siteLabel: string;
    installForm: InstallForm;
    outboundSec: number;
    returnSec: number;
    grabSec: number;
    deploySec: number;
    totalSec: number;
    path: CampusGraphNode[];
    segments: PathSegmentTelemetry[];
    returnPath: CampusGraphNode[];
    returnSegments: PathSegmentTelemetry[];
    fruinCapped: boolean;
    crowdSlowdownPct: number;
    totalElevationGainM: number;
    peakFatigueLoad: number;
    bottleneckEdgeIds: string[];
  };
}

export interface BlindSpotPreset {
  id: string;
  index: 1 | 2 | 3;
  title: string;
  description: string;
  buildingId: string;
  buildingName: string;
  timeSlot: CampusTimeSlot;
  weather: WeatherCondition;
  floor: number;
  expectedIssue: string;
}

export interface ProposePlanInput {
  mode: PlanMode;
  addCount: number;
  focus: PlanFocus;
}

export interface CoverageNumbers {
  compositeCoveragePct: number;
  currentPeriodCoveragePct: number;
  currentPeriodId: PeriodId;
  nightCoveragePct: number;
  periodCoverage: { periodId: PeriodId; label: string; coveragePct: number }[];
}

export interface ProposedAction {
  action: "keep" | "relocate" | "add";
  nodeId: string;
  fromNodeId?: string;
  label: string;
  landmarkName: string;
  installForm: InstallForm;
  installFormLabel: string;
  coords: GeoPoint;
}

export interface PlanProposal {
  mode: PlanMode;
  addCount: number;
  focus: PlanFocus;
  budgetK: number;
  before: CoverageNumbers;
  after: CoverageNumbers;
  improvement: { compositePp: number; currentPeriodPp: number; nightPp: number };
  actions: ProposedAction[];
  procurementAdvice: string;
  marginalCurve: MarginalPoint[];
  inflectionK: number;
}

export interface ProposalReportData {
  title: string;
  markdown: string;
  metrics: {
    mode: PlanMode;
    budgetK: number;
    beforeCompositePct: number;
    afterCompositePct: number;
    beforeNightPct: number;
    afterNightPct: number;
    keepCount: number;
    relocateCount: number;
    addCount: number;
    inflectionK: number;
    blindSpotPresetCount: number;
  };
}

export interface EmergencyCardData {
  title: string;
  building: {
    buildingId: string;
    name: string;
    category: BuildingCategory;
    levels: number;
    floor: number;
    areaM2: number;
  };
  day: {
    timeSlot: CampusTimeSlot;
    weather: WeatherCondition;
    status: ReachabilityStatus;
    seconds: number;
    site: string | null;
    siteLabel: string;
    installForm: InstallForm;
    installFormLabel: string;
    path: CampusGraphNode[];
    segments: PathSegmentTelemetry[];
    crowdCapped: boolean;
    crowdSlowdownPct: number;
    bottlenecks: string[];
    elevator: {
      floors: number;
      stairsUpSec: number;
      elevatorSec: number;
      elevatorWorstSec: number;
      elevatorForbidden: boolean;
      alert: string;
    };
  };
  night: {
    locked: boolean;
    note: string;
    fallbackSite: string | null;
    fallbackLabel: string;
    fallbackSeconds: number | null;
    fromPortal: boolean;
    path: CampusGraphNode[];
    segments: PathSegmentTelemetry[];
  };
  markdown: string;
}

export interface MonteCarloSummary {
  cabinetType: AedCabinetType;
  trials: number;
  seed: number;
  meanSec: number;
  p50Sec: number;
  p90Sec: number;
  minSec: number;
  maxSec: number;
}

export interface ProfileSide {
  profile: PhysicsProfile;
  traditional: {
    compositeCoveragePct: number;
    nightCoveragePct: number;
    indoorCount: number;
    outdoorCount: number;
    selectedNodeIds: string[];
  };
  robust: {
    compositeCoveragePct: number;
    nightCoveragePct: number;
    indoorCount: number;
    outdoorCount: number;
    selectedNodeIds: string[];
  };
  periodCoverage: { periodId: PeriodId; traditionalPct: number; robustPct: number }[];
}

export interface SamplePreset {
  id: "preset1" | "preset2" | "preset3";
  index: 1 | 2 | 3;
  name: string;
  description: string;
  sites: string[];
  labels: string[];
  compositeCoveragePct: number;
  nightCoveragePct: number;
  installForms: InstallForm[];
}

export interface ParsedConstraintResult {
  ok: boolean;
  cleared: boolean;
  message: string;
  constraints: AedConstraints | null;
  effectiveBudgetK: number | null;
  budgetAdjusted: boolean;
}

export interface AdvancedVerificationData {
  monteCarlo: {
    trials: number;
    seed: number;
    indoorWall: MonteCarloSummary;
    outdoor24h: MonteCarloSummary;
  };
  marginalCurve: MarginalPoint[];
  inflectionK: number;
  profileComparison: {
    physicsV2: ProfileSide;
    legacyV1: ProfileSide;
    delta: { compositePp: number; nightPp: number };
  };
  constraintExamples: { text: string; result: ParsedConstraintResult }[];
  samplePresets: SamplePreset[];
}

interface SiteDistances {
  outboundToSite: Map<string, number>;
  returnToSite: Map<string, number>;
}

interface CostBundle {
  config: PhysicsV2Config;
  outbound: Map<CampusGraphEdge, number>;
  returnCost: Map<CampusGraphEdge, number>;
  reversedOutbound: Map<CampusGraphEdge, number>;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function toInstallForm(kind: "indoor" | "outdoor"): InstallForm {
  return kind === "outdoor" ? "outdoor_24h_pillar" : "indoor_wall";
}

function installFormLabel(form: InstallForm): string {
  return form === "outdoor_24h_pillar" ? "室外 24h 恒温立柱" : "室内壁挂";
}

function focusMeta(focus: PlanFocus): { periodId: PeriodId; solverPeriod?: PeriodId; label: string } {
  if (focus === "evening_sport") {
    return { periodId: "evening", solverPeriod: "evening", label: "傍晚运动 / 体测" };
  }
  if (focus === "late_night") {
    return { periodId: "night", solverPeriod: "night", label: "深夜静默期" };
  }
  return { periodId: "morning", label: "全时段均衡" };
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

function toCoord(x: number, y: number, lon: number, lat: number): GeoPoint {
  return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)), lon, lat };
}

export class DispatchWorkflow {
  private readonly graph: CampusGraph;
  private readonly options: WorkflowOptions;
  private readonly profile: PhysicsProfile;
  private readonly elevations: Map<string, number>;
  private readonly buildingsById: Map<string, CampusGraph["buildings"][number]>;
  private readonly candidateById: Map<string, CampusAedCandidate>;
  private readonly reversedAdjacency: Map<string, CampusGraphEdge[]>;
  private readonly cosLat: number;
  private readonly costCache = new Map<string, CostBundle>();
  private readonly siteCache = new Map<string, Map<string, SiteDistances>>();
  private readonly analysisCache = new Map<string, SpatiotemporalAnalysis>();
  private readonly inspectCache = new Map<string, DualLineReport>();
  private readonly statusCache = new Map<string, BuildingReachabilityRow[]>();
  private readonly crowdCache = new Map<PeriodId, { x: number; y: number }[]>();
  private presetsCache: BlindSpotPreset[] | null = null;
  private lastProposal: PlanProposal | null = null;
  private advancedCache: AdvancedVerificationData | null = null;
  private readonly legacy: DispatchWorkflow | null;

  constructor(graph: CampusGraph, options: WorkflowOptions = {}) {
    this.graph = graph;
    this.options = options;
    this.profile = options.physicsProfile ?? "realistic_v2";
    this.cosLat = Math.cos((graph.origin.lat * Math.PI) / 180);
    this.elevations = getCampusElevationMap(graph);
    this.buildingsById = new Map(graph.buildings.map((b) => [b.id, b]));
    this.candidateById = new Map(graph.candidates.map((c) => [c.nodeId, c]));
    const reversed = new Map<string, CampusGraphEdge[]>();
    for (const id of graph.nodes.keys()) reversed.set(id, []);
    for (const edge of graph.edges) {
      const flipped: CampusGraphEdge = { ...edge, src: edge.dst, dst: edge.src };
      const bucket = reversed.get(flipped.src);
      if (bucket) bucket.push(flipped);
      else reversed.set(flipped.src, [flipped]);
    }
    this.reversedAdjacency = reversed;
    this.legacy =
      this.profile === "realistic_v2"
        ? new DispatchWorkflow(graph, { ...options, physicsProfile: "legacy_v1" })
        : null;
  }

  private getLegacy(): DispatchWorkflow {
    return this.legacy ?? this;
  }

  private weatherOf(weather?: WeatherCondition): WeatherCondition {
    return weather ?? this.options.weather ?? "clear";
  }

  private pointOf(x: number, y: number): GeoPoint {
    const mPerLon = 111320 * this.cosLat;
    return toCoord(
      x,
      y,
      this.graph.origin.lon + x / mPerLon,
      this.graph.origin.lat + y / 110540,
    );
  }

  private configFor(timeSlot: CampusTimeSlot, weather: WeatherCondition): PhysicsV2Config {
    const base = campusPhysicsV2Config(timeSlot, {
      rescuer: this.options.rescuer,
      weather,
      deterministicDelayQuantile: this.options.deterministicDelayQuantile ?? 0.5,
    });
    return this.profile === "legacy_v1" ? { ...base, profile: "legacy_v1" } : base;
  }

  private costsFor(timeSlot: CampusTimeSlot, weather: WeatherCondition): CostBundle {
    const key = `${timeSlot}|${weather}|${this.profile}`;
    const cached = this.costCache.get(key);
    if (cached) return cached;
    const config = this.configFor(timeSlot, weather);
    const outbound = new Map<CampusGraphEdge, number>();
    const returnCost = new Map<CampusGraphEdge, number>();
    for (const edge of this.graph.edges) {
      if (this.profile === "legacy_v1" && edge.kind === "connector_footway") {
        outbound.set(edge, Infinity);
        returnCost.set(edge, Infinity);
        continue;
      }
      const input = campusEdgeToPhysicsInput(
        this.graph,
        edge,
        this.elevations,
        this.buildingsById,
        timeSlot,
      );
      outbound.set(edge, estimateEdgeDurationSec(input, config, { leg: "outbound", carry: false }));
      returnCost.set(edge, estimateEdgeDurationSec(input, config, { leg: "return", carry: true }));
    }
    const reversedOutbound = new Map<CampusGraphEdge, number>();
    for (const bucket of this.reversedAdjacency.values()) {
      for (const edge of bucket) {
        if (this.profile === "legacy_v1" && edge.kind === "connector_footway") {
          reversedOutbound.set(edge, Infinity);
          continue;
        }
        const input = campusEdgeToPhysicsInput(
          this.graph,
          edge,
          this.elevations,
          this.buildingsById,
          timeSlot,
        );
        reversedOutbound.set(
          edge,
          estimateEdgeDurationSec(input, config, { leg: "outbound", carry: false }),
        );
      }
    }
    const bundle = { config, outbound, returnCost, reversedOutbound };
    this.costCache.set(key, bundle);
    return bundle;
  }

  private dijkstra(
    adjacency: Map<string, CampusGraphEdge[]>,
    source: string,
    costMap: Map<CampusGraphEdge, number>,
  ): { dist: Map<string, number>; prev: Map<string, CampusGraphEdge> } {
    const dist = new Map<string, number>();
    const prev = new Map<string, CampusGraphEdge>();
    for (const id of this.graph.nodes.keys()) dist.set(id, Infinity);
    if (!dist.has(source)) return { dist, prev };
    dist.set(source, 0);
    const heap = new MinHeap<{ id: string; d: number }>((a, b) => a.d - b.d);
    heap.push({ id: source, d: 0 });
    while (heap.size > 0) {
      const cur = heap.pop() as { id: string; d: number };
      if (cur.d > (dist.get(cur.id) ?? Infinity)) continue;
      for (const edge of adjacency.get(cur.id) ?? []) {
        const cost = costMap.get(edge) ?? Infinity;
        if (!Number.isFinite(cost)) continue;
        const next = cur.d + cost;
        if (next < (dist.get(edge.dst) ?? Infinity)) {
          dist.set(edge.dst, next);
          prev.set(edge.dst, edge);
          heap.push({ id: edge.dst, d: next });
        }
      }
    }
    return { dist, prev };
  }

  private siteDistances(
    timeSlot: CampusTimeSlot,
    weather: WeatherCondition,
    sites: readonly string[],
  ): Map<string, SiteDistances> {
    const sorted = [...new Set(sites)].filter((id) => this.graph.nodes.has(id)).sort();
    const key = `${timeSlot}|${weather}|${this.profile}|${sorted.join(",")}`;
    const cached = this.siteCache.get(key);
    if (cached) return cached;
    const costs = this.costsFor(timeSlot, weather);
    const out = new Map<string, SiteDistances>();
    for (const site of sorted) {
      const ret = this.dijkstra(this.graph.adjacency, site, costs.returnCost).dist;
      const outDist = this.dijkstra(this.reversedAdjacency, site, costs.reversedOutbound).dist;
      out.set(site, { outboundToSite: outDist, returnToSite: ret });
    }
    this.siteCache.set(key, out);
    return out;
  }

  private opSecFor(candidate: CampusAedCandidate): number {
    if (this.profile === "legacy_v1") return 30;
    return deterministicOperationSec(
      candidate.kind === "outdoor" ? "outdoor_24h" : "indoor_wall",
      this.options.deterministicDelayQuantile ?? 0.5,
    ).totalSec;
  }

  private opDelays(candidate: CampusAedCandidate): { grabSec: number; deploySec: number } {
    if (this.profile === "legacy_v1") return { grabSec: 30, deploySec: 0 };
    const delays = sampleAedOperationDelays(
      candidate.kind === "outdoor" ? "outdoor_24h" : "indoor_wall",
      { deterministicDelayQuantile: this.options.deterministicDelayQuantile ?? 0.5 },
    );
    return { grabSec: delays.grabSec, deploySec: delays.deploySec };
  }

  private pickBestSite(
    nodeId: string,
    distances: Map<string, SiteDistances>,
    sites: readonly string[],
    timeSlot: CampusTimeSlot,
  ): {
    site: string | null;
    totalSec: number;
    outboundSec: number;
    returnSec: number;
    candidate: CampusAedCandidate | null;
  } {
    let bestSite: string | null = null;
    let bestTotal = Infinity;
    let bestOut = Infinity;
    let bestRet = Infinity;
    let bestCandidate: CampusAedCandidate | null = null;
    for (const site of [...new Set(sites)].sort()) {
      const candidate = this.candidateById.get(site);
      const entry = distances.get(site);
      if (!candidate || !entry) continue;
      // 深夜 22:30 后室内 AED 点位不对外开放（与 spatiotemporalMclp 夜间可用性口径一致）。
      if (timeSlot === "late_night" && candidate.kind === "indoor") continue;
      const outbound = entry.outboundToSite.get(nodeId) ?? Infinity;
      const ret = entry.returnToSite.get(nodeId) ?? Infinity;
      const total = Number.isFinite(outbound) && Number.isFinite(ret)
        ? outbound + this.opSecFor(candidate) + ret
        : Infinity;
      if (bestSite === null || total < bestTotal) {
        bestSite = site;
        bestTotal = total;
        bestOut = outbound;
        bestRet = ret;
        bestCandidate = candidate;
      }
    }
    return { site: bestSite, totalSec: bestTotal, outboundSec: bestOut, returnSec: bestRet, candidate: bestCandidate };
  }

  private classify(totalSec: number, timeSlot: CampusTimeSlot): {
    status: ReachabilityStatus;
    overtimeSec: number | null;
    blockReason: string;
  } {
    if (Number.isFinite(totalSec)) {
      if (totalSec <= GOLDEN_SEC) return { status: "reachable", overtimeSec: 0, blockReason: "" };
      return { status: "timeout", overtimeSec: totalSec - GOLDEN_SEC, blockReason: "超过黄金四分钟" };
    }
    if (timeSlot === "late_night") {
      return { status: "locked", overtimeSec: null, blockReason: "深夜门禁锁门，室内 AED 不可达" };
    }
    return { status: "timeout", overtimeSec: null, blockReason: "路网不可达" };
  }

  private unimpededSpeed(input: PhysicsEdgeInput, config: PhysicsV2Config, fatigue: number, leg: "outbound" | "return"): number {
    const params = RESCUER_PRESETS[config.rescuer];
    const carry = leg === "return" ? params.carryFactor : 1;
    const outdoor = input.kind === "outdoor_road" || input.kind === "outdoor_steps";
    const weatherOutdoor = outdoor ? outdoorWeatherFactor(config.weather) : 1;
    const weatherStair = input.kind === "outdoor_steps" ? stepWeatherFactor(config.weather) : 1;
    if (input.kind === "elevator") return 1;
    if (input.kind === "indoor_stair" || input.kind === "outdoor_steps") {
      const vertical = Math.abs(input.deltaElevationM);
      if (vertical <= 1e-6) return params.vBaseMps * fatigue * weatherStair * carry;
      const goingUp = input.deltaElevationM > 0;
      const factor = goingUp ? fatigue : 0.5 + 0.5 * fatigue;
      return (goingUp ? params.vzUpMps : params.vzDownMps) * factor * weatherStair * carry;
    }
    const length = Math.max(0, input.lengthM);
    const slope = length > 0.1 ? input.deltaElevationM / length : 0;
    return params.vBaseMps * toblerSlopeFactor(slope) * fatigue * weatherOutdoor * carry;
  }

  private routeDetail(
    anchorNodeId: string,
    siteId: string,
    timeSlot: CampusTimeSlot,
    weather: WeatherCondition,
    leg: "outbound" | "return",
  ): {
    path: CampusGraphNode[];
    segments: PathSegmentTelemetry[];
    bottleneckEdgeIds: string[];
    elevationGainM: number;
    peakFatigueLoad: number;
  } {
    const costs = this.costsFor(timeSlot, weather);
    const from = leg === "outbound" ? anchorNodeId : siteId;
    const to = leg === "outbound" ? siteId : anchorNodeId;
    const costMap = leg === "outbound" ? costs.outbound : costs.returnCost;
    const { dist, prev } = this.dijkstra(this.graph.adjacency, from, costMap);
    if (!Number.isFinite(dist.get(to) ?? Infinity)) {
      return { path: [], segments: [], bottleneckEdgeIds: [], elevationGainM: 0, peakFatigueLoad: 0 };
    }
    const edges: CampusGraphEdge[] = [];
    let cursor = to;
    while (cursor !== from) {
      const edge = prev.get(cursor);
      if (!edge) break;
      edges.unshift(edge);
      cursor = edge.src;
    }
    const start = this.graph.nodes.get(from);
    const path: CampusGraphNode[] = start ? [start] : [];
    const segments: PathSegmentTelemetry[] = [];
    const bottlenecks: string[] = [];
    let fatigueLoad = 0;
    let peakLoad = 0;
    let elevationGain = 0;
    for (const edge of edges) {
      const input = campusEdgeToPhysicsInput(this.graph, edge, this.elevations, this.buildingsById, timeSlot);
      const step = computeEdgePhysicsStep(input, costs.config, {
        leg,
        fatigueLoad,
        carry: leg === "return",
      });
      const unimpeded = this.unimpededSpeed(input, costs.config, step.fatigueMultiplier, leg);
      const slowdown = step.crowdCapped && unimpeded > 1e-6
        ? clamp((1 - step.effectiveSpeedMps / unimpeded) * 100, 0, 100)
        : 0;
      const fromNode = this.graph.nodes.get(edge.src);
      const toNode = this.graph.nodes.get(edge.dst);
      if (!fromNode || !toNode) continue;
      const lengthM = Math.max(edge.lengthM, 1e-6);
      segments.push({
        edgeId: input.id,
        edgeKind: edge.kind,
        leg,
        fromX: fromNode.x,
        fromY: fromNode.y,
        toX: toNode.x,
        toY: toNode.y,
        lengthM: edge.lengthM,
        grade: input.deltaElevationM / lengthM,
        durationSec: costMap.get(edge) ?? step.durationSec,
        crowdCapped: step.crowdCapped,
        crowdSlowdownPct: Number(slowdown.toFixed(2)),
        elevationDeltaM: input.deltaElevationM,
        locked: !Number.isFinite(step.durationSec),
      });
      path.push(toNode);
      if (input.deltaElevationM > 0) elevationGain += input.deltaElevationM;
      fatigueLoad += step.deltaLoad;
      if (fatigueLoad > peakLoad) peakLoad = fatigueLoad;
      if ((step.crowdCapped || !Number.isFinite(step.durationSec)) && !bottlenecks.includes(input.id)) {
        bottlenecks.push(input.id);
      }
    }
    return {
      path,
      segments,
      bottleneckEdgeIds: bottlenecks,
      elevationGainM: elevationGain,
      peakFatigueLoad: peakLoad,
    };
  }

  private segmentIntersection(
    a: { x: number; y: number },
    b: { x: number; y: number },
    c: { x: number; y: number },
    d: { x: number; y: number },
  ): { t: number; x: number; y: number } | null {
    const rx = b.x - a.x;
    const ry = b.y - a.y;
    const sx = d.x - c.x;
    const sy = d.y - c.y;
    const denom = rx * sy - ry * sx;
    if (Math.abs(denom) < 1e-12) return null;
    const qx = c.x - a.x;
    const qy = c.y - a.y;
    const t = (qx * sy - qy * sx) / denom;
    const u = (qx * ry - qy * rx) / denom;
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
    const tc = clamp(t, 0, 1);
    return { t: tc, x: a.x + rx * tc, y: a.y + ry * tc };
  }

  private pointInPolygon(p: { x: number; y: number }, ring: readonly { x: number; y: number }[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const xi = ring[i].x;
      const yi = ring[i].y;
      const xj = ring[j].x;
      const yj = ring[j].y;
      if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  private straightLineCollisions(
    from: { x: number; y: number },
    to: { x: number; y: number },
    timeSlot: CampusTimeSlot,
    target: CampusAedCandidate | null,
  ): CollisionHit[] {
    const hits: CollisionHit[] = [];
    const add = (point: { t: number; x: number; y: number }, kind: CollisionKind, reason: string, detail: string) => {
      const geo = this.pointOf(point.x, point.y);
      hits.push({
        kind,
        reason,
        x: geo.x,
        y: geo.y,
        lon: geo.lon,
        lat: geo.lat,
        t: Number(point.t.toFixed(4)),
        detail,
      });
    };
    for (const barrier of this.graph.obstacles.barriers) {
      for (let i = 1; i < barrier.length; i += 1) {
        const hit = this.segmentIntersection(from, to, barrier[i - 1], barrier[i]);
        if (hit) add(hit, "barrier", "围墙", "直线穿越围墙 / 栅栏");
      }
    }
    for (const water of this.graph.obstacles.waters) {
      let entered = false;
      for (let i = 1; i < water.length; i += 1) {
        const hit = this.segmentIntersection(from, to, water[i - 1], water[i]);
        if (hit) {
          add(hit, "water", "水域", "直线穿越水体边界");
          entered = true;
        }
      }
      if (!entered) {
        const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        if (this.pointInPolygon(mid, water)) {
          add({ t: 0.5, x: mid.x, y: mid.y }, "water", "水域", "直线穿越水体");
        }
      }
    }
    if (timeSlot === "late_night") {
      for (const building of this.graph.buildings) {
        if (building.category === "dormitory") continue;
        const ring = building.footprint;
        for (let i = 0; i < ring.length; i += 1) {
          const hit = this.segmentIntersection(from, to, ring[i], ring[(i + 1) % ring.length]);
          if (hit) add(hit, "locked_door", "门禁锁门", `${building.name} 深夜闭楼`);
        }
      }
      if (target && target.kind === "indoor" && target.buildingId) {
        const building = this.buildingsById.get(target.buildingId);
        const portal = building ? this.graph.nodes.get(building.portalNodeId) : undefined;
        const node = portal ?? this.graph.nodes.get(target.nodeId);
        if (node) {
          const total = Math.max(1e-6, Math.hypot(to.x - from.x, to.y - from.y));
          const t = clamp(Math.hypot(node.x - from.x, node.y - from.y) / total, 0, 1);
          add({ t, x: node.x, y: node.y }, "locked_door", "门禁锁门", `${building?.name ?? "室内点位"} 室内 AED 深夜锁闭`);
        }
      }
    }
    hits.sort((a, b) => a.t - b.t);
    return hits;
  }

  private inspectInternal(params: {
    buildingId: string;
    timeSlot: CampusTimeSlot;
    weather?: WeatherCondition;
    floor?: number;
  }): DualLineReport {
    const weather = this.weatherOf(params.weather);
    const key = `${params.buildingId}|${params.timeSlot}|${weather}|${params.floor ?? "auto"}|${this.profile}`;
    const cached = this.inspectCache.get(key);
    if (cached) return cached;
    const building = this.buildingsById.get(params.buildingId);
    if (!building) throw new Error(`未知楼宇：${params.buildingId}`);
    const floor = params.floor ?? Math.min(Math.max(1, building.levels), 2);
    const anchorNode = this.graph.nodes.get(`${building.id}_f${floor}_mid`) ?? this.graph.nodes.get(building.lobbyNodeId);
    if (!anchorNode) throw new Error(`楼宇缺少锚点：${params.buildingId}`);
    const allSites = this.graph.candidates.map((c) => c.nodeId);
    const distances = this.siteDistances(params.timeSlot, weather, allSites);
    let best = this.pickBestSite(anchorNode.id, distances, allSites, params.timeSlot);
    if (!best.candidate) {
      const sorted = [...this.graph.candidates].sort((a, b) => {
        const na = this.graph.nodes.get(a.nodeId);
        const nb = this.graph.nodes.get(b.nodeId);
        if (!na || !nb) return a.nodeId.localeCompare(b.nodeId);
        return Math.hypot(na.x - anchorNode.x, na.y - anchorNode.y) - Math.hypot(nb.x - anchorNode.x, nb.y - anchorNode.y) || a.nodeId.localeCompare(b.nodeId);
      });
      const cand = sorted[0] ?? null;
      if (cand) best = { site: cand.nodeId, totalSec: Infinity, outboundSec: Infinity, returnSec: Infinity, candidate: cand };
    }
    const targetNode = best.site ? this.graph.nodes.get(best.site) : undefined;
    const from = { x: anchorNode.x, y: anchorNode.y };
    const to = targetNode ? { x: targetNode.x, y: targetNode.y } : from;
    const collisions = targetNode ? this.straightLineCollisions(from, to, params.timeSlot, best.candidate) : [];
    const cls = this.classify(best.totalSec, params.timeSlot);
    const outDetail = best.site && Number.isFinite(best.outboundSec)
      ? this.routeDetail(anchorNode.id, best.site, params.timeSlot, weather, "outbound")
      : { path: [], segments: [], bottleneckEdgeIds: [], elevationGainM: 0, peakFatigueLoad: 0 };
    const retDetail = best.site && Number.isFinite(best.returnSec)
      ? this.routeDetail(anchorNode.id, best.site, params.timeSlot, weather, "return")
      : { path: [], segments: [], bottleneckEdgeIds: [], elevationGainM: 0, peakFatigueLoad: 0 };
    const delays = best.candidate ? this.opDelays(best.candidate) : { grabSec: 0, deploySec: 0 };
    const capped = outDetail.segments.filter((segment) => segment.crowdCapped);
    const slowdown = capped.length
      ? Number((capped.reduce((sum, s) => sum + s.crowdSlowdownPct, 0) / capped.length).toFixed(2))
      : 0;
    const report: DualLineReport = {
      buildingId: building.id,
      buildingName: building.name,
      timeSlot: params.timeSlot,
      weather,
      floor,
      status: cls.status,
      roundtripSec: Number.isFinite(best.totalSec) ? Number(best.totalSec.toFixed(2)) : null,
      overtimeSec: Number.isFinite(best.totalSec) && cls.overtimeSec !== null
        ? Number(cls.overtimeSec.toFixed(2))
        : null,
      straightLine: {
        from: this.pointOf(from.x, from.y),
        to: this.pointOf(to.x, to.y),
        targetSiteId: best.site,
        targetSiteLabel: best.candidate?.label ?? "—",
        distanceM: Number(Math.hypot(to.x - from.x, to.y - from.y).toFixed(2)),
        blocked: collisions.length > 0,
        collisions,
      },
      realPath: {
        site: best.site,
        siteLabel: best.candidate?.label ?? "—",
        installForm: best.candidate ? toInstallForm(best.candidate.kind) : "indoor_wall",
        outboundSec: Number.isFinite(best.outboundSec) ? Number(best.outboundSec.toFixed(2)) : Infinity,
        returnSec: Number.isFinite(best.returnSec) ? Number(best.returnSec.toFixed(2)) : Infinity,
        grabSec: Number(delays.grabSec.toFixed(2)),
        deploySec: Number(delays.deploySec.toFixed(2)),
        totalSec: Number.isFinite(best.totalSec) ? Number(best.totalSec.toFixed(2)) : Infinity,
        path: outDetail.path,
        segments: outDetail.segments,
        returnPath: retDetail.path,
        returnSegments: retDetail.segments,
        fruinCapped: outDetail.segments.some((s) => s.crowdCapped),
        crowdSlowdownPct: slowdown,
        totalElevationGainM: Number((outDetail.elevationGainM + retDetail.elevationGainM).toFixed(2)),
        peakFatigueLoad: Number(Math.max(outDetail.peakFatigueLoad, retDetail.peakFatigueLoad).toFixed(4)),
        bottleneckEdgeIds: [...new Set([...outDetail.bottleneckEdgeIds, ...retDetail.bottleneckEdgeIds])],
      },
    };
    this.inspectCache.set(key, report);
    return report;
  }

  // ---------- 1. 查盲区 ----------

  listBuildingReachability(params: { timeSlot: CampusTimeSlot; weather?: WeatherCondition }): BuildingReachabilityRow[] {
    const weather = this.weatherOf(params.weather);
    const key = `${params.timeSlot}|${weather}|${this.profile}`;
    const cached = this.statusCache.get(key);
    if (cached) return cached;
    const allSites = this.graph.candidates.map((c) => c.nodeId);
    const distances = this.siteDistances(params.timeSlot, weather, allSites);
    const rows: BuildingReachabilityRow[] = [];
    for (const building of this.graph.buildings) {
      const floor = Math.min(Math.max(1, building.levels), 2);
      const anchor = `${building.id}_f${floor}_mid`;
      if (!this.graph.nodes.has(anchor)) continue;
      const best = this.pickBestSite(anchor, distances, allSites, params.timeSlot);
      const cls = this.classify(best.totalSec, params.timeSlot);
      rows.push({
        buildingId: building.id,
        buildingName: building.name,
        category: building.category,
        levels: building.levels,
        floor,
        status: cls.status,
        roundtripSec: Number.isFinite(best.totalSec) ? Number(best.totalSec.toFixed(2)) : null,
        overtimeSec: Number.isFinite(best.totalSec) && cls.overtimeSec !== null ? Number(cls.overtimeSec.toFixed(2)) : null,
        limitSec: GOLDEN_SEC,
        bestSiteId: best.site,
        bestSiteLabel: best.candidate?.label ?? "—",
        installForm: best.candidate ? toInstallForm(best.candidate.kind) : "indoor_wall",
        blockReason: cls.blockReason,
      });
    }
    this.statusCache.set(key, rows);
    return rows;
  }

  inspectBuilding(params: { buildingId: string; timeSlot: CampusTimeSlot; weather?: WeatherCondition; floor?: number }): DualLineReport {
    return this.inspectInternal(params);
  }

  getBlindSpotPresets(): BlindSpotPreset[] {
    if (this.presetsCache) return this.presetsCache;
    const presets: BlindSpotPreset[] = [];
    const sports = this.graph.buildings.filter((b) => b.category === "sports").sort((a, b) => b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    let sportsPick = sports[0] ?? null;
    for (const candidate of sports.slice(0, 6)) {
      const report = this.inspectInternal({ buildingId: candidate.id, timeSlot: "evening_sport", weather: "clear" });
      if (report.straightLine.collisions.some((h) => h.kind === "barrier" || h.kind === "water") || report.status !== "reachable") {
        sportsPick = candidate;
        break;
      }
    }
    if (sportsPick) {
      const report = this.inspectInternal({ buildingId: sportsPick.id, timeSlot: "evening_sport", weather: "clear" });
      const first = report.straightLine.collisions[0];
      presets.push({
        id: "blind_sports_wall",
        index: 1,
        title: "被围墙阻挡的操场",
        description: first
          ? `${sportsPick.name} 直线取机被${first.reason}阻断（碰撞点 ${first.x.toFixed(0)}, ${first.y.toFixed(0)}），真实绕行往返 ${report.roundtripSec ?? "不可达"}s。`
          : `${sportsPick.name} 傍晚运动时段真实绕行往返 ${report.roundtripSec ?? "不可达"}s。`,
        buildingId: sportsPick.id,
        buildingName: sportsPick.name,
        timeSlot: "evening_sport",
        weather: "clear",
        floor: report.floor,
        expectedIssue: "围墙 / 水域阻断直线 + 傍晚运动超时",
      });
    }
    const dorms = this.graph.buildings.filter((b) => b.category === "dormitory").sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    const dormPick = dorms[0] ?? null;
    if (dormPick) {
      const floor = Math.max(1, dormPick.levels);
      const report = this.inspectInternal({ buildingId: dormPick.id, timeSlot: "late_night", weather: "clear", floor });
      presets.push({
        id: "blind_dorm_late_night",
        index: 2,
        title: "深夜断供的宿舍高层",
        description: `${dormPick.name}（${dormPick.levels} 层）${floor}F 深夜室内 AED 锁闭，室外 24h 立柱往返 ${report.roundtripSec ?? "不可达"}s。`,
        buildingId: dormPick.id,
        buildingName: dormPick.name,
        timeSlot: "late_night",
        weather: "clear",
        floor,
        expectedIssue: "深夜门禁锁闭室内 AED + 高层垂直耗时",
      });
    }
    const teachings = this.graph.buildings.filter((b) => b.category === "teaching").sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    let teachingPick = teachings[0] ?? null;
    for (const candidate of teachings.slice(0, 8)) {
      const floor = Math.max(2, Math.min(candidate.levels, 6));
      const report = this.inspectInternal({ buildingId: candidate.id, timeSlot: "morning_rush", weather: "clear", floor });
      if (report.realPath.fruinCapped || report.realPath.bottleneckEdgeIds.length > 0) {
        teachingPick = candidate;
        break;
      }
    }
    if (teachingPick) {
      const floor = Math.max(2, Math.min(teachingPick.levels, 6));
      const report = this.inspectInternal({ buildingId: teachingPick.id, timeSlot: "morning_rush", weather: "clear", floor });
      presets.push({
        id: "blind_teaching_morning_rush",
        index: 3,
        title: "早八拥堵的教学楼高层",
        description: `${teachingPick.name}（${teachingPick.levels} 层）早八 ${floor}F 触发 Fruin 拥堵封顶，拥堵降速 ${report.realPath.crowdSlowdownPct.toFixed(1)}%，往返 ${report.roundtripSec ?? "不可达"}s。`,
        buildingId: teachingPick.id,
        buildingName: teachingPick.name,
        timeSlot: "morning_rush",
        weather: "clear",
        floor,
        expectedIssue: "早八楼梯逆行拥堵 + 高层疲劳衰减",
      });
    }
    this.presetsCache = presets;
    return presets;
  }

  // ---------- 2. 定方案 ----------

  private getAnalysis(
    budgetK: number,
    weather: "clear" | "rain_snow",
    solverFocus?: PeriodId,
    profileOverride?: PhysicsProfile,
  ): SpatiotemporalAnalysis {
    const profile = profileOverride ?? this.profile;
    const key = `${profile}|${budgetK}|${weather}|${solverFocus ?? "balanced"}|${this.options.rescuer ?? ""}|${this.options.deterministicDelayQuantile ?? 0.5}|${this.options.weather ?? ""}`;
    const cached = this.analysisCache.get(key);
    if (cached) return cached;
    const analysis = solveCampusSpatiotemporalMclp(this.graph, {
      weather,
      budgetK,
      maxCurveK: 10,
      physicsProfile: profile,
      rescuer: this.options.rescuer,
      deterministicDelayQuantile: this.options.deterministicDelayQuantile,
      physicsWeather:
        this.options.weather && this.options.weather !== "clear"
          ? this.options.weather
          : weather === "clear"
            ? "clear"
            : "rain_wet",
      focusPeriod: solverFocus,
    });
    this.analysisCache.set(key, analysis);
    return analysis;
  }

  private coverageOf(plan: PlanResult, focus: PlanFocus): CoverageNumbers {
    const { periodId } = focusMeta(focus);
    const periodCoverage = plan.periodCoverage.map((p) => ({
      periodId: p.periodId,
      label: p.label,
      coveragePct: Number(p.coveragePct.toFixed(4)),
    }));
    return {
      compositeCoveragePct: Number(plan.compositeCoveragePct.toFixed(4)),
      currentPeriodCoveragePct: periodCoverage.find((p) => p.periodId === periodId)?.coveragePct ?? 0,
      currentPeriodId: periodId,
      nightCoveragePct: periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0,
      periodCoverage,
    };
  }

  private inflectionK(curve: MarginalPoint[]): number {
    if (curve.length === 0) return BASE_BUDGET_K;
    const firstGain = curve[0]?.marginalGainPct ?? 0;
    let fallback = BASE_BUDGET_K;
    for (let i = 0; i < curve.length; i += 1) {
      const point = curve[i];
      if (point.k <= BASE_BUDGET_K) fallback = point.k;
      if (i >= 2 && point.marginalGainPct < Math.max(1.5, firstGain * 0.2)) return point.k;
    }
    return fallback;
  }

  private landmarkOf(candidate: CampusAedCandidate): string {
    if (candidate.buildingId) {
      const building = this.buildingsById.get(candidate.buildingId);
      if (building) return building.name;
    }
    return candidate.label.replace(/^24h 室外立柱\s*·\s*/, "").replace(/\s*·\s*1F 大厅$/, "");
  }

  proposePlan(input: ProposePlanInput): PlanProposal {
    const mode: PlanMode = input.mode === "keep_and_add" ? "keep_and_add" : "relocate_only";
    const focus: PlanFocus =
      input.focus === "evening_sport" || input.focus === "late_night" ? input.focus : "all_day";
    const rawAdd = Number.isFinite(input.addCount) ? Math.floor(input.addCount) : 0;
    const addCount = mode === "keep_and_add" ? clamp(rawAdd, 0, 10) : 0;
    const meta = focusMeta(focus);
    const baseAnalysis = this.getAnalysis(BASE_BUDGET_K, "clear", meta.solverPeriod);
    const baseCount = baseAnalysis.traditionalPlan.selectedNodeIds.length;
    const budgetK = mode === "keep_and_add" ? baseCount + addCount : baseCount;
    const afterAnalysis = this.getAnalysis(budgetK, "clear", meta.solverPeriod);
    const before = this.coverageOf(baseAnalysis.traditionalPlan, focus);
    const after = this.coverageOf(afterAnalysis.robustPlan, focus);
    const currentIds = [...baseAnalysis.traditionalPlan.selectedNodeIds];
    const proposedIds = [...afterAnalysis.robustPlan.selectedNodeIds];
    const used = new Set<string>();
    const actions: ProposedAction[] = [];
    const push = (action: ProposedAction["action"], nodeId: string, fromNodeId?: string) => {
      const candidate = this.candidateById.get(nodeId);
      const node = candidate ? this.graph.nodes.get(candidate.nodeId) : undefined;
      if (!candidate || !node) return;
      const form = toInstallForm(candidate.kind);
      actions.push({
        action,
        nodeId,
        fromNodeId,
        label: candidate.label,
        landmarkName: this.landmarkOf(candidate),
        installForm: form,
        installFormLabel: installFormLabel(form),
        coords: this.pointOf(node.x, node.y),
      });
    };
    for (const id of proposedIds) {
      if (currentIds.includes(id)) {
        used.add(id);
        push("keep", id, id);
        continue;
      }
      const relocateFrom = currentIds.find((cid) => !used.has(cid));
      if (relocateFrom) {
        used.add(relocateFrom);
        push("relocate", id, relocateFrom);
      } else {
        push("add", id);
      }
    }
    const curve = afterAnalysis.marginalCurve;
    const inflectionK = this.inflectionK(curve);
    const inflectionPoint = curve.find((p) => p.k === inflectionK) ?? curve[0];
    const firstGain = curve[0]?.marginalGainPct ?? 0;
    const procurementAdvice =
      `K=1→2 单台边际增益约 +${firstGain.toFixed(2)}pp，K=${inflectionPoint?.k ?? budgetK} 后单台增益降至 ` +
      `${(inflectionPoint?.marginalGainPct ?? 0).toFixed(2)}pp 拐点，建议本次锁定 ${budgetK} 台` +
      `${mode === "keep_and_add" ? `（现有 ${baseCount} 台基础上新增 ${addCount} 台）` : "（仅迁移、不新增预算）"}，再增配收益递减。`;
    const proposal: PlanProposal = {
      mode,
      addCount,
      focus,
      budgetK,
      before,
      after,
      improvement: {
        compositePp: Number((after.compositeCoveragePct - before.compositeCoveragePct).toFixed(4)),
        currentPeriodPp: Number((after.currentPeriodCoveragePct - before.currentPeriodCoveragePct).toFixed(4)),
        nightPp: Number((after.nightCoveragePct - before.nightCoveragePct).toFixed(4)),
      },
      actions,
      procurementAdvice,
      marginalCurve: curve,
      inflectionK,
    };
    this.lastProposal = proposal;
    return proposal;
  }

  // ---------- 3. 导出用 ----------

  buildProposalReportData(input?: ProposePlanInput): ProposalReportData {
    const proposal = input
      ? this.proposePlan(input)
      : this.lastProposal ?? this.proposePlan({ mode: "relocate_only", addCount: 0, focus: "all_day" });
    const presets = this.getBlindSpotPresets();
    const keepCount = proposal.actions.filter((a) => a.action === "keep").length;
    const relocateCount = proposal.actions.filter((a) => a.action === "relocate").length;
    const addCount = proposal.actions.filter((a) => a.action === "add").length;
    const labels: Record<ProposedAction["action"], string> = { keep: "保持", relocate: "迁移", add: "新增" };
    const meta = focusMeta(proposal.focus);
    const lines = [
      "# 校园 AED 布点改造建议单",
      "",
      "## 一、体检结论（physicsV2 + 离线 DEM）",
      "",
      `- 改造前：综合覆盖 ${proposal.before.compositeCoveragePct.toFixed(2)}% · 当前时段（${meta.label}）${proposal.before.currentPeriodCoveragePct.toFixed(2)}% · 深夜 ${proposal.before.nightCoveragePct.toFixed(2)}%`,
      ...presets.map((p) => `- 典型盲区 ${p.index} · ${p.title}：${p.description}`),
      "",
      "## 二、方案对比（拍板）",
      "",
      "| 指标 | 改造前 | 改造后 | 改善 |",
      "| --- | ---: | ---: | ---: |",
      `| 综合覆盖 | ${proposal.before.compositeCoveragePct.toFixed(2)}% | ${proposal.after.compositeCoveragePct.toFixed(2)}% | +${proposal.improvement.compositePp.toFixed(2)}pp |`,
      `| 当前时段（${meta.label}） | ${proposal.before.currentPeriodCoveragePct.toFixed(2)}% | ${proposal.after.currentPeriodCoveragePct.toFixed(2)}% | +${proposal.improvement.currentPeriodPp.toFixed(2)}pp |`,
      `| 深夜覆盖 | ${proposal.before.nightCoveragePct.toFixed(2)}% | ${proposal.after.nightCoveragePct.toFixed(2)}% | +${proposal.improvement.nightPp.toFixed(2)}pp |`,
      "",
      `- 模式：${proposal.mode === "keep_and_add" ? `保留并新增 ${proposal.addCount} 台` : "仅迁移不新增预算"} · 总台数 K=${proposal.budgetK} · 关注口径：${meta.label}`,
      "",
      "## 三、推荐点位与安装形式（落地）",
      "",
      "| 动作 | 地标 / 点位 | 安装形式 | 经纬度 | 坐标 (x, y) |",
      "| --- | --- | --- | --- | --- |",
      ...proposal.actions.map((a) =>
        `| ${labels[a.action]}${a.action === "relocate" && a.fromNodeId ? `（原 ${a.fromNodeId}）` : ""} | ${a.label}（${a.landmarkName}） | ${a.installFormLabel} | ${a.coords.lon.toFixed(6)}, ${a.coords.lat.toFixed(6)} | ${a.coords.x.toFixed(1)}, ${a.coords.y.toFixed(1)} |`,
      ),
      "",
      "## 四、采购建议摘要",
      "",
      `- ${proposal.procurementAdvice}`,
      `- 边际收益拐点 K*=${proposal.inflectionK}；室内壁挂须落实夜间门禁/值班取机，室外点位采用 24h 恒温立柱并纳入巡检。`,
    ];
    return {
      title: "校园 AED 布点改造建议单",
      markdown: lines.join("\n"),
      metrics: {
        mode: proposal.mode,
        budgetK: proposal.budgetK,
        beforeCompositePct: proposal.before.compositeCoveragePct,
        afterCompositePct: proposal.after.compositeCoveragePct,
        beforeNightPct: proposal.before.nightCoveragePct,
        afterNightPct: proposal.after.nightCoveragePct,
        keepCount,
        relocateCount,
        addCount,
        inflectionK: proposal.inflectionK,
        blindSpotPresetCount: presets.length,
      },
    };
  }

  buildBuildingEmergencyCardData(
    buildingId: string,
    options: { dayTimeSlot?: CampusTimeSlot; weather?: WeatherCondition; floor?: number } = {},
  ): EmergencyCardData {
    const building = this.buildingsById.get(buildingId);
    if (!building) throw new Error(`未知楼宇：${buildingId}`);
    const weather = this.weatherOf(options.weather);
    const floor = options.floor ?? Math.min(Math.max(1, building.levels), 2);
    const dayTimeSlot = options.dayTimeSlot ?? "morning_rush";
    const anchorId = this.graph.nodes.has(`${building.id}_f${floor}_mid`)
      ? `${building.id}_f${floor}_mid`
      : building.lobbyNodeId;
    const allSites = this.graph.candidates.map((c) => c.nodeId);
    const dayDistances = this.siteDistances(dayTimeSlot, weather, allSites);
    const dayBest = this.pickBestSite(anchorId, dayDistances, allSites, dayTimeSlot);
    const cls = this.classify(dayBest.totalSec, dayTimeSlot);
    const dayDetail = dayBest.site && Number.isFinite(dayBest.totalSec)
      ? this.routeDetail(anchorId, dayBest.site, dayTimeSlot, weather, "outbound")
      : { path: [], segments: [], bottleneckEdgeIds: [], elevationGainM: 0, peakFatigueLoad: 0 };
    const capped = dayDetail.segments.filter((s) => s.crowdCapped);
    const slowdown = capped.length
      ? Number((capped.reduce((sum, s) => sum + s.crowdSlowdownPct, 0) / capped.length).toFixed(2))
      : 0;
    const stairs = compareElevatorVsStairs(Math.max(1, floor));
    const elevatorWorstSec = 90 + floor * this.graph.options.elevatorTravelSecPerFloor;
    const elevatorForbidden = floor > 1 && (stairs.stairsFaster || stairs.stairsUpSec <= elevatorWorstSec);
    const outdoorSites = this.graph.candidates.filter((c) => c.kind === "outdoor").map((c) => c.nodeId);
    const nightDistances = this.siteDistances("late_night", "clear", outdoorSites);
    let nightBest = this.pickBestSite(anchorId, nightDistances, outdoorSites, "late_night");
    let fromPortal = false;
    let fallbackAnchor = anchorId;
    if (!Number.isFinite(nightBest.totalSec) && this.graph.nodes.has(building.portalNodeId)) {
      fromPortal = true;
      fallbackAnchor = building.portalNodeId;
      nightBest = this.pickBestSite(fallbackAnchor, nightDistances, outdoorSites, "late_night");
    }
    const nightDetail = nightBest.site && Number.isFinite(nightBest.totalSec)
      ? this.routeDetail(fallbackAnchor, nightBest.site, "late_night", "clear", "outbound")
      : { path: [], segments: [], bottleneckEdgeIds: [], elevationGainM: 0, peakFatigueLoad: 0 };
    const dayForm = dayBest.candidate ? toInstallForm(dayBest.candidate.kind) : "indoor_wall";
    const nightNote = building.category === "dormitory"
      ? `22:30 后室内 AED 锁闭，改用室外 24h 立柱 ${nightBest.candidate?.label ?? "—"}（往返 ${Number.isFinite(nightBest.totalSec) ? nightBest.totalSec.toFixed(1) + "s" : "不可达"}）。`
      : `22:30 后${building.name}门禁关闭、室内 AED 不可达，改用室外 24h 立柱 ${nightBest.candidate?.label ?? "—"}（${fromPortal ? "出楼后" : ""}往返 ${Number.isFinite(nightBest.totalSec) ? nightBest.totalSec.toFixed(1) + "s" : "不可达"}）。`;
    const card: EmergencyCardData = {
      title: "黄金四分钟取机指引卡",
      building: {
        buildingId: building.id,
        name: building.name,
        category: building.category,
        levels: building.levels,
        floor,
        areaM2: building.areaM2,
      },
      day: {
        timeSlot: dayTimeSlot,
        weather,
        status: cls.status,
        seconds: Number.isFinite(dayBest.totalSec) ? Number(dayBest.totalSec.toFixed(2)) : Infinity,
        site: dayBest.site,
        siteLabel: dayBest.candidate?.label ?? "—",
        installForm: dayForm,
        installFormLabel: installFormLabel(dayForm),
        path: dayDetail.path,
        segments: dayDetail.segments,
        crowdCapped: dayDetail.segments.some((s) => s.crowdCapped),
        crowdSlowdownPct: slowdown,
        bottlenecks: dayDetail.bottleneckEdgeIds,
        elevator: {
          floors: floor,
          stairsUpSec: Number(stairs.stairsUpSec.toFixed(2)),
          elevatorSec: Number(stairs.elevatorSec.toFixed(2)),
          elevatorWorstSec: Number(elevatorWorstSec.toFixed(2)),
          elevatorForbidden,
          alert: elevatorForbidden ? "严禁等电梯 · 直接冲楼梯" : "可使用电梯",
        },
      },
      night: {
        locked: true,
        note: nightNote,
        fallbackSite: nightBest.site,
        fallbackLabel: nightBest.candidate?.label ?? "—",
        fallbackSeconds: Number.isFinite(nightBest.totalSec) ? Number(nightBest.totalSec.toFixed(2)) : null,
        fromPortal,
        path: nightDetail.path,
        segments: nightDetail.segments,
      },
      markdown: "",
    };
    card.markdown = [
      `# 黄金四分钟取机指引卡 · ${building.name}`,
      "",
      `- 楼宇：${building.name}（${building.levels} 层 / 典型楼层 F${floor}）`,
      `- 白天（${dayTimeSlot}）最优取机：${card.day.siteLabel} · 往返 ${Number.isFinite(card.day.seconds) ? card.day.seconds.toFixed(1) + "s" : "不可达"} · ${card.day.installFormLabel}`,
      `- 垂直取机警示：${card.day.elevator.alert}（冲楼梯 ${stairs.stairsUpSec.toFixed(0)}s vs 电梯 ${stairs.elevatorSec.toFixed(0)}s）`,
      `- 白天瓶颈：${card.day.bottlenecks.length ? `${card.day.bottlenecks.length} 处 · 拥堵降速 ${card.day.crowdSlowdownPct.toFixed(1)}%` : "无"}`,
      `- 深夜替代：${card.night.note}`,
    ].join("\n");
    return card;
  }

  // ---------- 4. 高级验证 ----------

  private profileSide(profile: PhysicsProfile, analysis: SpatiotemporalAnalysis): ProfileSide {
    const side = (plan: PlanResult) => ({
      compositeCoveragePct: Number(plan.compositeCoveragePct.toFixed(4)),
      nightCoveragePct: Number((plan.periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0).toFixed(4)),
      indoorCount: plan.indoorCount,
      outdoorCount: plan.outdoorCount,
      selectedNodeIds: [...plan.selectedNodeIds],
    });
    return {
      profile,
      traditional: side(analysis.traditionalPlan),
      robust: side(analysis.robustPlan),
      periodCoverage: CAMPUS_PERIODS.map((period) => ({
        periodId: period.id,
        traditionalPct: analysis.traditionalPlan.periodCoverage.find((p) => p.periodId === period.id)?.coveragePct ?? 0,
        robustPct: analysis.robustPlan.periodCoverage.find((p) => p.periodId === period.id)?.coveragePct ?? 0,
      })),
    };
  }

  getSamplePresets(): SamplePreset[] {
    const analysis = this.getAnalysis(BASE_BUDGET_K, "clear");
    const last = analysis.marginalCurve[analysis.marginalCurve.length - 1] ?? null;
    const build = (
      id: SamplePreset["id"],
      index: 1 | 2 | 3,
      name: string,
      description: string,
      sites: string[],
      composite: number,
      night: number,
    ): SamplePreset => {
      const candidates = sites.map((nodeId) => this.candidateById.get(nodeId)).filter((c): c is CampusAedCandidate => Boolean(c));
      return {
        id,
        index,
        name,
        description,
        sites: [...sites],
        labels: candidates.map((c) => c.label),
        compositeCoveragePct: Number(composite.toFixed(4)),
        nightCoveragePct: Number(night.toFixed(4)),
        installForms: candidates.map((c) => toInstallForm(c.kind)),
      };
    };
    const presets: SamplePreset[] = [
      build(
        "preset1",
        1,
        "传统教学楼 4 台",
        "4 台全部安装在教学楼大厅，白天集中、深夜门禁后全部不可达。",
        analysis.traditionalPlan.selectedNodeIds,
        analysis.traditionalPlan.compositeCoveragePct,
        analysis.traditionalPlan.periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0,
      ),
      build(
        "preset2",
        2,
        "鲁棒混合 4 台",
        "多时段风险加权求解：室内外混合，深夜由室外 24h 立柱兜底。",
        analysis.robustPlan.selectedNodeIds,
        analysis.robustPlan.compositeCoveragePct,
        analysis.robustPlan.periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0,
      ),
    ];
    if (last) {
      presets.push(
        build(
          "preset3",
          3,
          "全时段扩容 K=10",
          "沿 K=1..10 边际曲线扩容至 10 台，验证高预算下的边际递减。",
          last.selectedNodeIds,
          last.compositeCoveragePct,
          last.nightCoveragePct,
        ),
      );
    }
    return presets;
  }

  selectSamplePreset(index: 1 | 2 | 3): SamplePreset {
    const presets = this.getSamplePresets();
    return presets.find((p) => p.index === index) ?? presets[0];
  }

  parseNaturalLanguageConstraints(text: string): ParsedConstraintResult {
    const draft = validateConstraintDraft(text);
    if (!draft.ok) {
      return { ok: false, cleared: false, message: draft.message, constraints: null, effectiveBudgetK: null, budgetAdjusted: false };
    }
    if (draft.text.length === 0) {
      return { ok: true, cleared: true, message: "已清除约束 · 恢复原始场景", constraints: null, effectiveBudgetK: null, budgetAdjusted: false };
    }
    const preset: AedPreset = {
      presetId: "campus_qilu_workflow",
      name: "长清校区约束编译上下文",
      budgetK: BASE_BUDGET_K,
      baselineAeds: [],
      nodes: [],
      edges: [],
      candidateNodeIds: this.graph.candidates.map((c) => c.nodeId),
    };
    const compiled = compileConstraintsLocal(draft.text, { preset });
    const final = finalizeCompiledConstraints(draft.text, compiled, preset);
    return {
      ok: final.kind === "applied",
      cleared: false,
      message: final.message,
      constraints: final.constraints,
      effectiveBudgetK: final.effectiveBudgetK,
      budgetAdjusted: final.budgetAdjusted,
    };
  }

  getAdvancedVerification(): AdvancedVerificationData {
    if (this.advancedCache) return this.advancedCache;
    const analysis = this.getAnalysis(BASE_BUDGET_K, "clear");
    const mc = (cabinetType: AedCabinetType): MonteCarloSummary => {
      const r = runAedOperationMonteCarlo(cabinetType, MC_TRIALS, MC_SEED);
      return {
        cabinetType,
        trials: r.trials,
        seed: r.seed,
        meanSec: Number(r.mean.toFixed(4)),
        p50Sec: Number(r.p50.toFixed(4)),
        p90Sec: Number(r.p90.toFixed(4)),
        minSec: Number(r.min.toFixed(4)),
        maxSec: Number(r.max.toFixed(4)),
      };
    };
    const v2 = this.profileSide("realistic_v2", this.getAnalysis(BASE_BUDGET_K, "clear", undefined, "realistic_v2"));
    const legacyAnalysis = this.getLegacy() === this
      ? this.getAnalysis(BASE_BUDGET_K, "clear", undefined, "legacy_v1")
      : this.getLegacy().getAnalysis(BASE_BUDGET_K, "clear", undefined, "legacy_v1");
    const legacySide = this.profileSide("legacy_v1", legacyAnalysis);
    const examples = ["放3台", "封锁西侧楼梯", "教学楼主干道权重2倍"].map((text) => ({
      text,
      result: this.parseNaturalLanguageConstraints(text),
    }));
    this.advancedCache = {
      monteCarlo: {
        trials: MC_TRIALS,
        seed: MC_SEED,
        indoorWall: mc("indoor_wall"),
        outdoor24h: mc("outdoor_24h"),
      },
      marginalCurve: analysis.marginalCurve,
      inflectionK: this.inflectionK(analysis.marginalCurve),
      profileComparison: {
        physicsV2: v2,
        legacyV1: legacySide,
        delta: {
          compositePp: Number((v2.robust.compositeCoveragePct - legacySide.robust.compositeCoveragePct).toFixed(4)),
          nightPp: Number((v2.robust.nightCoveragePct - legacySide.robust.nightCoveragePct).toFixed(4)),
        },
      },
      constraintExamples: examples,
      samplePresets: this.getSamplePresets(),
    };
    return this.advancedCache;
  }

  crowds(periodId: PeriodId): { x: number; y: number }[] {
    const cached = this.crowdCache.get(periodId);
    if (cached) return cached;
    const timeSlot = periodIdToTimeSlot(periodId);
    const config = this.configFor(timeSlot, this.weatherOf());
    const points: { x: number; y: number }[] = [];
    const seen = new Set<string>();
    for (const edge of this.graph.edges) {
      const input = campusEdgeToPhysicsInput(this.graph, edge, this.elevations, this.buildingsById, timeSlot);
      const step = computeEdgePhysicsStep(input, config, { leg: "outbound", fatigueLoad: 0, carry: false });
      if (!step.crowdCapped && step.queueDelaySec < 1) continue;
      if (seen.has(edge.src)) continue;
      const node = this.graph.nodes.get(edge.src);
      if (!node) continue;
      seen.add(edge.src);
      points.push({ x: node.x, y: node.y });
      if (points.length >= 200) break;
    }
    this.crowdCache.set(periodId, points);
    return points;
  }
}

export function createDispatchWorkflow(
  graph: CampusGraph,
  options: WorkflowOptions = {},
): DispatchWorkflow {
  return new DispatchWorkflow(graph, options);
}
