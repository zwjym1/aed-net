import { MinHeap } from "../core/spatialGraph";
import { choiceWeighted, createMulberry32 } from "../core/mulberry32";
import {
  CAMPUS_PERIODS,
  FACILITY_COST_WAN,
  buildDemandPoints,
  createCampusCoverageContext,
  facilityTypeOf,
  getRelocationCostWan,
  isCandidateAvailable,
  periodDemandWeight,
  solveCampusSpatiotemporalMclp,
  type CampusCoverageContext,
  type MarginalPoint,
  type PeriodId,
  type PlanResult,
  type SpatiotemporalAnalysis,
  type SpatiotemporalEvaluation,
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
  CampusAedFacilityType,
  CampusGraph,
  CampusGraphEdge,
  CampusGraphNode,
  CompiledBuilding,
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
  simulatePathPhysicsV2,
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
import {
  getCampusPopulationModel,
  type CampusPopulationModel,
} from "../kernel/campusPopulation";
import {
  buildReachabilityTable,
  evaluateLivePlacement as evaluateLivePlacementFromTables,
  type LivePlacementEvaluation,
  type LivePlacementInput,
  type ReachabilityTable,
} from "../kernel/reachabilityCache";

/**
 * 唯一服务层：三步工作流（体检 -> 拍板 -> 落地）业务数据层 + UI 行级调度 / 压力测试，
 * 默认 physicsV2 + 真实 DEM，零框架耦合、纯离线确定性计算。
 */

export const GOLDEN_SEC = 240;
export const BASE_BUDGET_K = 4;
export const MC_TRIALS = 500;
export const MC_SEED = 20260401;

/**
 * 两套“覆盖栋数”口径的统一命名，防止同一张卡上数字看似矛盾：
 * - floorReachable：可达预计算表口径，任一楼层落点往返 ≤240s 即计入（用于人数/楼层水位线/拖拽预览）；
 * - anchorRetrievable：完整往返物理模拟口径，≥3 层楼从 2 楼中点、≤2 层楼从大厅出发 ≤240s 才计入（首屏/取机卡口径）。
 * 两者都不修改物理内核参数，只在展示与文档中明确区分。
 */
export const BUILDING_COVERAGE_CALIBERS = {
  floorReachable: {
    label: "四分钟内至少一层可达栋数",
    shortLabel: "至少一层可达",
    note: "按可达预计算表统计：任一楼层落点往返 ≤240 秒即计入，不代表整栋楼都能在四分钟内取回。",
  },
  anchorRetrievable: {
    label: "四分钟内可取回栋数（2 楼/大厅起算）",
    shortLabel: "2 楼/大厅起算可取回",
    note: "按完整路径物理模拟统计：≥3 层楼从 2 楼中点、≤2 层楼从大厅出发，取机+返回+贴片 ≤240 秒才计入。",
  },
} as const;

export type PlanMode = "relocate_only" | "keep_and_add";
export type PlanFocus = "all_day" | "morning_rush" | "evening_sport" | "late_night";
export type InstallForm = "indoor_wall" | "outdoor_24h_pillar";
export type Focus = "all" | "morning" | "evening" | "night";
export interface DispatchSegment {
  grade: number;
  crowded: boolean;
  seconds: number;
}
export interface DispatchRow {
  seconds: number;
  legacy: number;
  site: string;
  path: CampusGraphNode[];
  segments: DispatchSegment[];
  detail: string;
}
export interface ExistingAed {
  nodeId: string;
  facilityType: CampusAedFacilityType;
  label: string;
}
export interface CampusKpi {
  periodId: PeriodId;
  existingCount: number;
  totalBuildings: number;
  activeBuildings: number;
  reachableCount: number;
  timeoutCount: number;
  unavailableCount: number;
  coveragePct: number;
  nightReachableCount: number;
  nightCoveragePct: number;
  blindSpotIds: string[];
}
export type PlanModeV2 = "budget" | "goal_seek";
export interface FacilityOperation {
  action: "keep" | "relocate" | "upgrade" | "buy";
  fromNodeId?: string;
  nodeId: string;
  label: string;
  facilityType: CampusAedFacilityType;
  facilityTypeLabel: string;
  costWan: number;
  coords: GeoPoint;
}
export interface ProcurementItem {
  batch: number;
  action: "upgrade" | "buy";
  actionLabel: string;
  fromNodeId?: string;
  nodeId: string;
  label: string;
  facilityType: CampusAedFacilityType;
  facilityTypeLabel: string;
  costWan: number;
  marginalGainPp: number;
  gainPerWanPp: number;
  marginalGainPeople: number;
  gainPerWanPeople: number;
  cumulativeWan: number;
  cumulativeCoveragePct: number;
  coords: GeoPoint;
}
export interface BudgetPlanResult {
  mode: "budget";
  budgetWan: number;
  focus: PlanFocus;
  before: CoverageNumbers;
  after: CoverageNumbers;
  improvement: CoverageImprovement;
  totalDevices: number;
  spendWan: number;
  remainingWan: number;
  operations: FacilityOperation[];
  purchases: FacilityOperation[];
  summary: string;
}
export interface GoalSeekResult {
  mode: "goal_seek";
  targetCoveragePct: number;
  achievable: boolean;
  achievedCoveragePct: number;
  focus: PlanFocus;
  before: CoverageNumbers;
  after: CoverageNumbers;
  improvement: CoverageImprovement;
  totalDevices: number;
  totalBudgetWan: number;
  phase1Relocations: FacilityOperation[];
  phase2Procurement: ProcurementItem[];
  summary: string;
}
export type PracticalPlanInput =
  | { mode: "budget"; budgetWan: number; focus?: PlanFocus }
  | { mode: "goal_seek"; targetCoveragePct: number; focus?: PlanFocus };
export type PracticalPlanResult = BudgetPlanResult | GoalSeekResult;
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

export interface PeopleCoverageSlot {
  timeSlot: CampusTimeSlot;
  label: string;
  totalPeople: number;
  coveredPeople: number;
  coveredPeoplePct: number;
  coveredBuildings: number;
  totalBuildings: number;
}

export interface CoverageNumbers {
  compositeCoveragePct: number;
  currentPeriodCoveragePct: number;
  currentPeriodId: PeriodId;
  nightCoveragePct: number;
  periodCoverage: { periodId: PeriodId; label: string; coveragePct: number }[];
  /** 救人优先人数口径：主口径时段（all_day / morning_rush → 早八）覆盖人数。 */
  coveredPeople: number;
  totalActivePeople: number;
  coveredPeoplePct: number;
  coveredBuildings: number;
  totalBuildings: number;
  /** 深夜静默期覆盖人数（同一点位集合，22:30 后仅 24h 点位可用）。 */
  lateNightCoveredPeople: number;
  lateNightCoveredPeoplePct: number;
  byTimeSlot: PeopleCoverageSlot[];
}

export interface CoverageImprovement {
  compositePp: number;
  currentPeriodPp: number;
  nightPp: number;
  coveredPeopleNet: number;
  coveredPeoplePctDelta: number;
  lateNightCoveredPeopleNet: number;
}

export interface DataCaliber {
  label: string;
  totalBuildings: number;
  activeBuildings: number;
  candidates: number;
  totalActivePeople: number;
  peoplePerDot: number;
  dotsPerSlot: number;
  note: string;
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
  improvement: CoverageImprovement;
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
    beforeCoveredPeople: number;
    afterCoveredPeople: number;
    netAddedPeople: number;
    beforeNightCoveredPeople: number;
    afterNightCoveredPeople: number;
    nightAddedPeople: number;
    totalActivePeople: number;
    totalBuildingsActive: number;
    candidateCount: number;
    peoplePerDot: number;
    dataCaliber: string;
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

function signedPeople(value: number): string {
  const abs = Math.abs(value).toLocaleString("en-US");
  return value >= 0 ? `+${abs}` : `-${abs}`;
}

function installFormLabel(form: InstallForm): string {
  return form === "outdoor_24h_pillar" ? "室外 24h 恒温立柱" : "室内壁挂";
}

export function facilityTypeLabel(facilityType: CampusAedFacilityType): string {
  if (facilityType === "outdoor_24h_pillar") return "室外 24h 恒温立柱";
  if (facilityType === "indoor_24h_staffed") return "宿管站 / 岗亭 24h 壁挂";
  return "室内公共壁挂";
}

function wanText(value: number): string {
  return String(Number(value.toFixed(1)));
}

function roundWan(value: number): number {
  return Number(value.toFixed(2));
}

/** 财务动作标签：迁移 0万 / 升级室外柱 +1.4万 / 新购宿管站 1.8万 / 新购室外柱 3.2万。 */
export function facilityActionLabel(
  action: FacilityOperation["action"],
  facilityType: CampusAedFacilityType,
  costWan: number,
): string {
  if (action === "keep") return "保留";
  if (action === "upgrade") return `升级室外柱 +${wanText(costWan)}万`;
  if (action === "buy") {
    if (facilityType === "indoor_24h_staffed") return `新购宿管站 ${wanText(costWan)}万`;
    if (facilityType === "outdoor_24h_pillar") return `新购室外柱 ${wanText(costWan)}万`;
    return `新购室内壁挂 ${wanText(costWan)}万`;
  }
  return `迁移 ${wanText(costWan)}万`;
}

function cabinetTypeOfFacility(facilityType: CampusAedFacilityType): AedCabinetType {
  if (facilityType === "outdoor_24h_pillar") return "outdoor_24h";
  if (facilityType === "indoor_24h_staffed") return "reception_staffed";
  return "indoor_wall";
}

interface FacadeArc {
  edge: CampusGraphEdge;
  input: PhysicsEdgeInput;
  cost: number;
  crowded: boolean;
}
interface FacadeNetwork {
  config: PhysicsV2Config;
  incoming: Map<string, FacadeArc[]>;
  crowds: CampusGraphNode[];
}
interface FacadeTree {
  distance: Map<string, number>;
  next: Map<string, FacadeArc>;
}
interface FacadePlan {
  additions: string[];
  relocation: string[];
  curve: number[];
}

function focusMeta(focus: PlanFocus): { periodId: PeriodId; solverPeriod?: PeriodId; label: string } {
  if (focus === "morning_rush") {
    return { periodId: "morning", solverPeriod: "morning", label: "早八教学区" };
  }
  if (focus === "evening_sport") {
    return { periodId: "evening", solverPeriod: "evening", label: "傍晚运动 / 体测" };
  }
  if (focus === "late_night") {
    return { periodId: "night", solverPeriod: "night", label: "深夜静默期" };
  }
  return { periodId: "morning", label: "全时段均衡" };
}

const PEOPLE_SLOT_LABEL: Record<CampusTimeSlot, string> = {
  morning_rush: "早八教学区",
  noon_peak: "午间就餐",
  evening_sport: "傍晚运动",
  late_night: "深夜静默",
};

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

  // ---- 合并自 dispatchFacade：UI 行级调度与压力测试状态 ----
  base: string[] = [];
  sites: string[] = [];
  private readonly facadeNetworks = new Map<PeriodId, FacadeNetwork>();
  private readonly facadeTrees = new Map<string, FacadeTree>();
  private readonly rowsCache = new Map<string, DispatchRow>();
  private readonly facadePlans = new Map<Focus, FacadePlan>();
  private blockedEdges = new Set<CampusGraphEdge>();
  private facadeDemands?: ReturnType<typeof buildDemandPoints>;
  private inventory: ExistingAed[] = [];
  private readonly demoInventory: ExistingAed[];
  private readonly kpiCache = new Map<string, CampusKpi>();
  private readonly coverageContexts = new Map<string, CampusCoverageContext>();
  private readonly curveSolutions = new Map<string, Map<number, SpatiotemporalEvaluation & { selectedNodeIds: string[] }>>();
  private readonly reachabilityTables = new Map<string, ReachabilityTable>();
  private liveTimeSlot: CampusTimeSlot = "morning_rush";

  constructor(graph: CampusGraph, options: WorkflowOptions = {}) {
    this.graph = graph;
    this.options = { ...options };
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
    this.demoInventory = this.buildDemoInventory();
    this.inventory = this.demoInventory.map((item) => ({ ...item }));
    this.applyInventory();
    this.legacy =
      this.profile === "realistic_v2"
        ? new DispatchWorkflow(graph, { ...options, physicsProfile: "legacy_v1" })
        : null;
  }

  // ---- 自定义现有台账：默认 4 台示范设备 ----
  private buildDemoInventory(): ExistingAed[] {
    const names = ["国家重点实验室", "2#教学楼", "工程训练中心", "文渊楼C区"];
    const indoor = this.graph.candidates.filter((c) => c.kind === "indoor" && facilityTypeOf(c) === "indoor_public");
    const rank = (c: CampusAedCandidate) => {
      const i = names.indexOf(this.buildingsById.get(c.buildingId ?? "")?.name ?? "");
      return i >= 0 ? i : c.category === "teaching" ? names.length : names.length + 1;
    };
    indoor.sort((a, b) => rank(a) - rank(b) || a.nodeId.localeCompare(b.nodeId));
    const picked: string[] = [];
    for (const c of indoor) {
      const node = this.graph.nodes.get(c.nodeId)!;
      if (picked.every((id) => {
        const n = this.graph.nodes.get(id)!;
        return Math.hypot(n.x - node.x, n.y - node.y) > 220;
      })) picked.push(c.nodeId);
      if (picked.length === 4) break;
    }
    for (const c of indoor) {
      if (picked.length === 4) break;
      if (!picked.includes(c.nodeId)) picked.push(c.nodeId);
    }
    return picked.map((nodeId) => {
      const candidate = this.candidateById.get(nodeId);
      return {
        nodeId,
        facilityType: candidate ? facilityTypeOf(candidate) : "indoor_public",
        label: candidate?.label ?? nodeId,
      };
    });
  }

  private applyInventory(): void {
    this.base = this.inventory.map((item) => item.nodeId);
    this.sites = [...this.base];
    this.kpiCache.clear();
    this.facadePlans.clear();
    this.rowsCache.clear();
    this.inspectCache.clear();
    this.statusCache.clear();
    this.presetsCache = null;
  }

  getExistingInventory(): ExistingAed[] {
    return this.inventory.map((item) => ({ ...item }));
  }

  // ==================== 四时段人口 / 极速拖拽可达预计算 ====================

  getPopulationModel(): CampusPopulationModel {
    return getCampusPopulationModel(this.graph);
  }

  getDataCaliber(): DataCaliber {
    const model = this.getPopulationModel();
    const active = this.graph.buildings.filter((building) => !building.isAuxiliary).length;
    const candidates = this.graph.candidates.length;
    return {
      label: `长清校区主口径（现役 ${active} 栋 / 候选 ${candidates} 个 / 在校活跃 ${model.baselinePeople.toLocaleString("en-US")} 人）`,
      totalBuildings: this.graph.buildings.length,
      activeBuildings: active,
      candidates,
      totalActivePeople: model.baselinePeople,
      peoplePerDot: model.peoplePerDot,
      dotsPerSlot: model.dotsPerSlot,
      note: model.note,
    };
  }

  setTimeSlot(timeSlot: CampusTimeSlot): void {
    this.liveTimeSlot = timeSlot;
  }

  private closedEdgeKeyInfo(): { key: string; keys: Set<string> } {
    if (this.blockedEdges.size === 0) return { key: "none", keys: new Set() };
    const keys = new Set<string>();
    for (const edge of this.blockedEdges) keys.add(`${edge.src}->${edge.dst}:${edge.kind}`);
    let hash = 2166136261 >>> 0;
    for (const key of [...keys].sort()) {
      for (let i = 0; i < key.length; i += 1) {
        hash ^= key.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
    }
    return { key: `closed:${keys.size}:${(hash >>> 0).toString(16)}`, keys };
  }

  private reachabilityFor(timeSlot: CampusTimeSlot, weather?: WeatherCondition): ReachabilityTable {
    const resolvedWeather = this.weatherOf(weather);
    const closed = this.closedEdgeKeyInfo();
    const key = `${this.profile}|${timeSlot}|${resolvedWeather}|${closed.key}|${this.options.rescuer ?? ""}|${this.options.deterministicDelayQuantile ?? 0.5}`;
    const cached = this.reachabilityTables.get(key);
    if (cached) return cached;
    const table = buildReachabilityTable(this.graph, timeSlot, resolvedWeather, {
      closedEdgeKeys: closed.keys,
      closedEdgeKey: closed.key,
      population: this.getPopulationModel().byTimeSlot[timeSlot],
      profile: this.profile,
      rescuer: this.options.rescuer,
      deterministicDelayQuantile: this.options.deterministicDelayQuantile,
    });
    this.reachabilityTables.set(key, table);
    return table;
  }

  /** 切换时段 / 天气时运行一次：全候选点 240s 截断往返预计算。 */
  precomputeReachability(timeSlot: CampusTimeSlot, weather?: WeatherCondition): ReachabilityTable {
    return this.reachabilityFor(timeSlot, weather);
  }

  getReachabilityTable(timeSlot: CampusTimeSlot, weather?: WeatherCondition): ReachabilityTable {
    return this.reachabilityFor(timeSlot, weather);
  }

  /**
   * 实时拖拽 / 悬停评估（<1ms，零 Dijkstra 重跑）：
   * 将第 focusIndex 台 AED 预览移动到 previewCandidateId，合并其余在场 AED 覆盖。
   */
  evaluateLivePlacement(
    activePlacements: readonly LivePlacementInput[],
    focusIndex: number,
    previewCandidateId: string | null,
    context: { timeSlot?: CampusTimeSlot; periodId?: PeriodId; weather?: WeatherCondition } = {},
  ): LivePlacementEvaluation {
    const timeSlot =
      context.timeSlot ??
      (context.periodId ? periodIdToTimeSlot(context.periodId) : this.liveTimeSlot);
    const weather = this.weatherOf(context.weather);
    const table = this.reachabilityFor(timeSlot, weather);
    const nightTable = timeSlot === "late_night" ? table : this.reachabilityFor("late_night", weather);
    return evaluateLivePlacementFromTables(
      table,
      activePlacements,
      focusIndex,
      previewCandidateId ?? null,
      nightTable,
    );
  }

  private peopleCoverageFor(
    selectedNodeIds: readonly string[],
    focus: PlanFocus,
  ): Pick<
    CoverageNumbers,
    | "coveredPeople"
    | "totalActivePeople"
    | "coveredPeoplePct"
    | "coveredBuildings"
    | "totalBuildings"
    | "lateNightCoveredPeople"
    | "lateNightCoveredPeoplePct"
    | "byTimeSlot"
  > {
    const selected = [...new Set(selectedNodeIds)];
    const weather = this.weatherOf();
    const byTimeSlot: PeopleCoverageSlot[] = [];
    for (const timeSlot of ["morning_rush", "noon_peak", "evening_sport", "late_night"] as const) {
      const table = this.reachabilityFor(timeSlot, weather);
      const dots = table.population.dots;
      const dotMask = new Uint8Array(dots.length);
      for (const id of selected) {
        const entry = table.candidates.get(id);
        if (!entry) continue;
        for (let k = 0; k < entry.coveredDotIndices.length; k += 1) {
          dotMask[entry.coveredDotIndices[k]] = 1;
        }
      }
      let coveredPeople = 0;
      for (let i = 0; i < dots.length; i += 1) {
        if (dotMask[i]) coveredPeople += dots[i].peopleRepresented;
      }
      let coveredBuildings = 0;
      for (const buildingId of table.buildingIds) {
        let maxFloor = 0;
        for (const id of selected) {
          const entry = table.candidates.get(id);
          const floor = entry?.buildingMaxFloor[buildingId] ?? 0;
          if (floor > maxFloor) maxFloor = floor;
        }
        if (maxFloor > 0) coveredBuildings += 1;
      }
      const totalPeople = table.totalActivePeople;
      byTimeSlot.push({
        timeSlot,
        label: PEOPLE_SLOT_LABEL[timeSlot],
        totalPeople,
        coveredPeople,
        coveredPeoplePct: totalPeople > 0 ? Number(((coveredPeople / totalPeople) * 100).toFixed(4)) : 0,
        coveredBuildings,
        totalBuildings: table.totalBuildings,
      });
    }
    const mainSlot = periodIdToTimeSlot(focusMeta(focus).periodId);
    const main = byTimeSlot.find((slot) => slot.timeSlot === mainSlot) ?? byTimeSlot[0];
    const night = byTimeSlot.find((slot) => slot.timeSlot === "late_night") ?? byTimeSlot[byTimeSlot.length - 1];
    return {
      coveredPeople: main.coveredPeople,
      totalActivePeople: main.totalPeople,
      coveredPeoplePct: main.coveredPeoplePct,
      coveredBuildings: main.coveredBuildings,
      totalBuildings: main.totalBuildings,
      lateNightCoveredPeople: night.coveredPeople,
      lateNightCoveredPeoplePct: night.coveredPeoplePct,
      byTimeSlot,
    };
  }

  addExistingAed(nodeId: string, facilityType?: CampusAedFacilityType): ExistingAed[] {
    if (!this.graph.nodes.has(nodeId)) throw new Error(`未知节点：${nodeId}`);
    if (this.inventory.some((item) => item.nodeId === nodeId)) return this.getExistingInventory();
    const candidate = this.candidateById.get(nodeId) ?? this.graph.candidates.find((c) => c.nodeId === nodeId);
    const node = this.graph.nodes.get(nodeId)!;
    const resolvedType: CampusAedFacilityType =
      facilityType ??
      (candidate
        ? facilityTypeOf(candidate)
        : node.layer === "outdoor"
          ? "outdoor_24h_pillar"
          : "indoor_public");
    const label = candidate?.label ?? (node.buildingId ? `${this.buildingsById.get(node.buildingId)?.name ?? "校内点位"} · 增设点` : `校内点位 ${nodeId}`);
    this.inventory.push({ nodeId, facilityType: resolvedType, label });
    this.applyInventory();
    return this.getExistingInventory();
  }

  moveExistingAed(from: string, to: string): void {
    const index = this.inventory.findIndex(item => item.nodeId === from);
    const target = this.candidateById.get(to);
    if (index < 0 || !target || this.base.includes(to)) return;
    this.inventory[index] = { nodeId: to, label: target.label, facilityType: facilityTypeOf(target) };
    this.applyInventory();
  }

  removeExistingAed(nodeId: string): ExistingAed[] {
    const before = this.inventory.length;
    this.inventory = this.inventory.filter((item) => item.nodeId !== nodeId);
    if (this.inventory.length !== before) this.applyInventory();
    return this.getExistingInventory();
  }

  resetToDemoInventory(): ExistingAed[] {
    this.inventory = this.demoInventory.map((item) => ({ ...item }));
    this.applyInventory();
    return this.getExistingInventory();
  }

  /** 四分钟内至少一层可达栋数（与可达预计算表 buildingMaxFloor 同口径）。 */
  floorReachableBuildingCount(timeSlot: CampusTimeSlot, sites: readonly string[] = this.sites): number {
    const table = this.reachabilityFor(timeSlot, this.weatherOf());
    const selected = [...new Set(sites)];
    let covered = 0;
    for (const buildingId of table.buildingIds) {
      let maxFloor = 0;
      for (const id of selected) {
        const floor = table.candidates.get(id)?.buildingMaxFloor[buildingId] ?? 0;
        if (floor > maxFloor) maxFloor = floor;
      }
      if (maxFloor > 0) covered += 1;
    }
    return covered;
  }

  /** 当前时段四分钟内可取回栋数（与首屏 row() 同口径：≥3 层楼从 2 楼、低层楼从大厅起算）。 */
  retrievableBuildingCount(period: PeriodId = "morning", sites: readonly string[] = this.sites): number {
    const selected = [...sites];
    return this.selectableBuildings().filter((building) => this.row(building.id, period, selected).seconds <= GOLDEN_SEC).length;
  }

  getKpi(period: PeriodId = "morning"): CampusKpi {
    const key = `${period}|${this.base.join(",")}`;
    const cached = this.kpiCache.get(key);
    if (cached) return cached;
    const active = this.graph.buildings.filter((b) => !b.isAuxiliary);
    let reachableCount = 0;
    let timeoutCount = 0;
    let unavailableCount = 0;
    const blindSpotIds: string[] = [];
    for (const building of active) {
      const row = this.row(building.id, period, this.base);
      if (row.seconds <= GOLDEN_SEC) reachableCount += 1;
      else {
        blindSpotIds.push(building.id);
        if (Number.isFinite(row.seconds)) timeoutCount += 1;
        else unavailableCount += 1;
      }
    }
    let nightReachable = 0;
    for (const building of active) {
      if (this.row(building.id, "night", this.base).seconds <= GOLDEN_SEC) nightReachable += 1;
    }
    const total = active.length;
    const kpi: CampusKpi = {
      periodId: period,
      existingCount: this.inventory.length,
      totalBuildings: this.graph.buildings.length,
      activeBuildings: total,
      reachableCount,
      timeoutCount,
      unavailableCount,
      coveragePct: total ? Number(((reachableCount / total) * 100).toFixed(2)) : 0,
      nightReachableCount: nightReachable,
      nightCoveragePct: total ? Number(((nightReachable / total) * 100).toFixed(2)) : 0,
      blindSpotIds,
    };
    this.kpiCache.set(key, kpi);
    return kpi;
  }

  selectableBuildings(): CompiledBuilding[] {
    return this.graph.buildings.filter((building) => !building.isAuxiliary);
  }

  private clearRoutes(): void {
    this.facadeNetworks.clear();
    this.facadeTrees.clear();
    this.rowsCache.clear();
    this.facadePlans.clear();
    this.crowdCache.clear();
    this.kpiCache.clear();
  }

  setWeather(weather: WeatherCondition): void {
    if (weather === this.weatherOf()) return;
    this.options.weather = weather;
    this.legacy?.setWeather(weather);
    this.clearRoutes();
    this.coverageContexts.clear();
    this.curveSolutions.clear();
    this.advancedCache = null;
    this.lastProposal = null;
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
      if (this.profile === "legacy_v1" && (edge.kind === "connector_footway" || edge.legacyExcluded)) {
        outbound.set(edge, Infinity);
        returnCost.set(edge, Infinity);
        continue;
      }
      if (this.profile !== "legacy_v1" && edge.kind === "elevator") {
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
        if (this.profile === "legacy_v1" && (edge.kind === "connector_footway" || edge.legacyExcluded)) {
          reversedOutbound.set(edge, Infinity);
          continue;
        }
        if (this.profile !== "legacy_v1" && edge.kind === "elevator") {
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
      cabinetTypeOfFacility(facilityTypeOf(candidate)),
      this.options.deterministicDelayQuantile ?? 0.5,
    ).totalSec;
  }

  private opDelays(candidate: CampusAedCandidate): { grabSec: number; deploySec: number } {
    if (this.profile === "legacy_v1") return { grabSec: 30, deploySec: 0 };
    const delays = sampleAedOperationDelays(
      cabinetTypeOfFacility(facilityTypeOf(candidate)),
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
      // 深夜 22:30 后仅 indoor_public 锁门不可用；24h 宿管站/岗亭与室外立柱全天可用。
      if (!isCandidateAvailable(candidate, slotPeriodId(timeSlot))) continue;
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
      return { status: "locked", overtimeSec: null, blockReason: "深夜门禁锁门，室内公共 AED 不可达" };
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
    /** 指定站点池：盲区样例必须基于当前现状台账（base），而不是隐藏的全局最优候选点。 */
    sitePool?: readonly string[];
  }): DualLineReport {
    const weather = this.weatherOf(params.weather);
    const pool = params.sitePool && params.sitePool.length
      ? [...new Set(params.sitePool)]
      : this.graph.candidates.map((c) => c.nodeId);
    const poolKey = params.sitePool
      ? `pool:${[...new Set(params.sitePool)].sort().join(",")}`
      : "all";
    const key = `${params.buildingId}|${params.timeSlot}|${weather}|${params.floor ?? "auto"}|${this.profile}|${poolKey}`;
    const cached = this.inspectCache.get(key);
    if (cached) return cached;
    const building = this.buildingsById.get(params.buildingId);
    if (!building) throw new Error(`未知楼宇：${params.buildingId}`);
    const floor = params.floor ?? Math.min(Math.max(1, building.levels), 2);
    const anchorNode = this.graph.nodes.get(`${building.id}_f${floor}_mid`) ?? this.graph.nodes.get(building.lobbyNodeId);
    if (!anchorNode) throw new Error(`楼宇缺少锚点：${params.buildingId}`);
    const allSites = pool;
    const distances = this.siteDistances(params.timeSlot, weather, allSites);
    let best = this.pickBestSite(anchorNode.id, distances, allSites, params.timeSlot);
    if (!best.candidate) {
      const sorted = this.graph.candidates
        .filter((c) => allSites.includes(c.nodeId))
        .sort((a, b) => {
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

  inspectBuilding(params: {
    buildingId: string;
    timeSlot: CampusTimeSlot;
    weather?: WeatherCondition;
    floor?: number;
    sitePool?: readonly string[];
  }): DualLineReport {
    return this.inspectInternal(params);
  }

  getBlindSpotPresets(): BlindSpotPreset[] {
    if (this.presetsCache) return this.presetsCache;
    const presets: BlindSpotPreset[] = [];
    // 盲区样例严格以当前现状台账（base，默认 4 台示范 AED）为唯一点位池，
    // 不再偷偷使用“全局最优候选点”，否则会把设施缺口伪装成已覆盖。
    const ledgerPool = this.base.length ? [...this.base] : this.graph.candidates.map((c) => c.nodeId);
    const sports = this.graph.buildings
      .filter((b) => b.category === "sports")
      .sort((a, b) => b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    let sportsPick: {
      building: CompiledBuilding;
      bestReport: DualLineReport;
      blockedReport: DualLineReport | null;
    } | null = null;
    for (const candidate of sports.slice(0, 6)) {
      const bestReport = this.inspectInternal({ buildingId: candidate.id, timeSlot: "evening_sport", weather: "clear", sitePool: ledgerPool });
      // 在现状台账的每个点位中寻找真实被围墙/水域阻断的直线；若最优点位本身即被阻断则直接采用。
      const bestBlocked = bestReport.straightLine.collisions.some((h) => h.kind === "barrier" || h.kind === "water");
      let blockedReport: DualLineReport | null = bestBlocked ? bestReport : null;
      if (!blockedReport) {
        for (const site of ledgerPool) {
          const one = this.inspectInternal({ buildingId: candidate.id, timeSlot: "evening_sport", weather: "clear", sitePool: [site] });
          if (one.straightLine.collisions.some((h) => h.kind === "barrier" || h.kind === "water")) {
            blockedReport = one;
            break;
          }
        }
      }
      if (blockedReport) {
        sportsPick = { building: candidate, bestReport, blockedReport };
        break;
      }
    }
    if (!sportsPick) {
      const anchor = sports[0] ?? this.graph.buildings
        .filter((b) => b.category === "teaching")
        .sort((a, b) => a.id.localeCompare(b.id))[0];
      if (anchor) {
        const report = this.inspectInternal({ buildingId: anchor.id, timeSlot: "evening_sport", weather: "clear", sitePool: ledgerPool });
        sportsPick = { building: anchor, bestReport: report, blockedReport: null };
      }
    }
    if (sportsPick) {
      const { building: sportsBuilding, bestReport, blockedReport } = sportsPick;
      const report = blockedReport ?? bestReport;
      const first = report.straightLine.collisions.find((h) => h.kind === "barrier" || h.kind === "water")
        ?? report.straightLine.collisions[0];
      const targetLabel = report.straightLine.targetSiteLabel;
      const bestLabel = bestReport.straightLine.targetSiteLabel;
      const bestSecText = bestReport.roundtripSec !== null ? `${bestReport.roundtripSec}s` : "不可达";
      const desc = first && blockedReport
        ? `${sportsBuilding.name} 前往现状台账点位「${targetLabel}」的直线被${first.reason}阻断（碰撞点 ${first.x.toFixed(0)}, ${first.y.toFixed(0)}），真实绕行 ${blockedReport.roundtripSec ?? "不可达"}；现状台账最近可达点位「${bestLabel}」往返 ${bestSecText}${bestReport.roundtripSec !== null && bestReport.roundtripSec > GOLDEN_SEC ? "，已远超 240s 黄金窗" : ""}。`
        : `${sportsBuilding.name} 傍晚运动时段沿现状台账最近点位「${bestLabel}」真实绕行往返 ${bestSecText}。`;
      presets.push({
        id: "blind_sports_wall",
        index: 1,
        title: "被围墙/水域阻挡的操场",
        description: desc,
        buildingId: sportsBuilding.id,
        buildingName: sportsBuilding.name,
        timeSlot: "evening_sport",
        weather: "clear",
        floor: report.floor,
        expectedIssue: "围墙 / 水域阻断直线 + 傍晚运动超时",
      });
    }
    const dorms = this.graph.buildings
      .filter((b) => b.category === "dormitory")
      .sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    const dormPick = dorms[0] ?? null;
    if (dormPick) {
      const floor = Math.max(1, dormPick.levels);
      const report = this.inspectInternal({ buildingId: dormPick.id, timeSlot: "late_night", weather: "clear", floor, sitePool: ledgerPool });
      const desc = report.roundtripSec !== null
        ? `${dormPick.name}（${dormPick.levels} 层）${floor}F 深夜室内 AED 锁闭，现状台账内 24h 点位往返 ${report.roundtripSec}s。`
        : `${dormPick.name}（${dormPick.levels} 层）${floor}F 深夜室内 AED 锁闭，且现状台账无 24h 值守/室外立柱可用，当前不可达。`;
      presets.push({
        id: "blind_dorm_late_night",
        index: 2,
        title: "深夜断供的宿舍高层",
        description: desc,
        buildingId: dormPick.id,
        buildingName: dormPick.name,
        timeSlot: "late_night",
        weather: "clear",
        floor,
        expectedIssue: "深夜门禁锁闭室内 AED + 现状台账缺乏 24h 点位",
      });
    }
    const teachings = this.graph.buildings
      .filter((b) => b.category === "teaching")
      .sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id));
    let teachingPick: { building: CompiledBuilding; report: DualLineReport; floor: number } | null = null;
    for (const candidate of teachings.slice(0, 10)) {
      const floor = Math.max(2, Math.min(candidate.levels, 6));
      const report = this.inspectInternal({ buildingId: candidate.id, timeSlot: "morning_rush", weather: "clear", floor, sitePool: ledgerPool });
      if (report.realPath.crowdSlowdownPct > 0) {
        teachingPick = { building: candidate, report, floor };
        break;
      }
    }
    if (!teachingPick && teachings[0]) {
      const candidate = teachings[0];
      const floor = Math.max(2, Math.min(candidate.levels, 6));
      const report = this.inspectInternal({ buildingId: candidate.id, timeSlot: "morning_rush", weather: "clear", floor, sitePool: ledgerPool });
      teachingPick = { building: candidate, report, floor };
    }
    if (teachingPick) {
      const { building: teachingBuilding, report, floor } = teachingPick;
      presets.push({
        id: "blind_teaching_morning_rush",
        index: 3,
        title: "早八拥堵的教学楼高层",
        description: `${teachingBuilding.name}（${teachingBuilding.levels} 层）早八 ${floor}F 触发 Fruin 拥堵封顶，拥堵降速 ${report.realPath.crowdSlowdownPct.toFixed(1)}%，现状台账内最近点位往返 ${report.roundtripSec ?? "不可达"}s。`,
        buildingId: teachingBuilding.id,
        buildingName: teachingBuilding.name,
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
    const people = this.peopleCoverageFor(plan.selectedNodeIds, focus);
    return {
      compositeCoveragePct: Number(plan.compositeCoveragePct.toFixed(4)),
      currentPeriodCoveragePct: periodCoverage.find((p) => p.periodId === periodId)?.coveragePct ?? 0,
      currentPeriodId: periodId,
      nightCoveragePct: periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0,
      periodCoverage,
      ...people,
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
      input.focus === "morning_rush" || input.focus === "evening_sport" || input.focus === "late_night"
        ? input.focus
        : "all_day";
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
      improvement: this.improvementOf(before, after),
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
    const caliber = this.getDataCaliber();
    const peopleNet = proposal.after.coveredPeople - proposal.before.coveredPeople;
    const nightPeopleNet = proposal.after.lateNightCoveredPeople - proposal.before.lateNightCoveredPeople;
    const signedPp = (value: number): string => `${value >= 0 ? "+" : ""}${value.toFixed(2)}pp`;
    const lines = [
      "# 校园 AED 布点改造建议单",
      "",
      "## 一、体检结论（physicsV2 + 离线 DEM）",
      "",
      `- 改造前：综合覆盖 ${proposal.before.compositeCoveragePct.toFixed(2)}% · 当前时段（${meta.label}）${proposal.before.currentPeriodCoveragePct.toFixed(2)}% · 深夜 ${proposal.before.nightCoveragePct.toFixed(2)}%`,
      `- 救人优先人数口径：覆盖人数 ${proposal.before.coveredPeople.toLocaleString("en-US")} 人（${proposal.before.coveredPeoplePct.toFixed(2)}%） · ${BUILDING_COVERAGE_CALIBERS.floorReachable.label} ${proposal.before.coveredBuildings}/${proposal.before.totalBuildings} · 深夜覆盖人数 ${proposal.before.lateNightCoveredPeople.toLocaleString("en-US")} 人`,
      `- 数据口径（唯一主口径）：${caliber.label} · 每 ${caliber.peoplePerDot} 人 = 1 颗光点（每时段 ${caliber.dotsPerSlot} 颗） · ${caliber.note}。全量原始 OSM 底图仅作内核校验，不与主口径混用。`,
      ...presets.map((p) => `- 典型盲区 ${p.index} · ${p.title}：${p.description}`),
      "",
      "## 二、方案对比（拍板）",
      "",
      "| 指标 | 改造前 | 改造后 | 改善 |",
      "| --- | ---: | ---: | ---: |",
      `| 综合覆盖 | ${proposal.before.compositeCoveragePct.toFixed(2)}% | ${proposal.after.compositeCoveragePct.toFixed(2)}% | ${signedPp(proposal.improvement.compositePp)} |`,
      `| 当前时段（${meta.label}） | ${proposal.before.currentPeriodCoveragePct.toFixed(2)}% | ${proposal.after.currentPeriodCoveragePct.toFixed(2)}% | ${signedPp(proposal.improvement.currentPeriodPp)} |`,
      `| 深夜覆盖 | ${proposal.before.nightCoveragePct.toFixed(2)}% | ${proposal.after.nightCoveragePct.toFixed(2)}% | ${signedPp(proposal.improvement.nightPp)} |`,
      `| 覆盖人数（主口径时段） | ${proposal.before.coveredPeople.toLocaleString("en-US")} 人 | ${proposal.after.coveredPeople.toLocaleString("en-US")} 人 | ${signedPeople(peopleNet)} 人 |`,
      `| ${BUILDING_COVERAGE_CALIBERS.floorReachable.label} | ${proposal.before.coveredBuildings}/${proposal.before.totalBuildings} | ${proposal.after.coveredBuildings}/${proposal.after.totalBuildings} | ${signedPeople(proposal.after.coveredBuildings - proposal.before.coveredBuildings)} 栋 |`,
      `| 深夜覆盖人数（22:30 后） | ${proposal.before.lateNightCoveredPeople.toLocaleString("en-US")} 人 | ${proposal.after.lateNightCoveredPeople.toLocaleString("en-US")} 人 | ${signedPeople(nightPeopleNet)} 人 |`,
      "",
      `- 楼栋口径提示：${BUILDING_COVERAGE_CALIBERS.floorReachable.label} = ${BUILDING_COVERAGE_CALIBERS.floorReachable.note}；${BUILDING_COVERAGE_CALIBERS.anchorRetrievable.label} = ${BUILDING_COVERAGE_CALIBERS.anchorRetrievable.note}两套口径并存但含义不同，请勿直接互减。`,
      `- 模式：${proposal.mode === "keep_and_add" ? `保留并新增 ${proposal.addCount} 台` : "仅迁移不新增预算"} · 总台数 K=${proposal.budgetK} · 关注口径：${meta.label}`,
      `- 救人优先结论：覆盖人数 ${proposal.before.coveredPeople.toLocaleString("en-US")} → ${proposal.after.coveredPeople.toLocaleString("en-US")}（净增 ${signedPeople(peopleNet)} 人）；深夜覆盖人数 ${proposal.before.lateNightCoveredPeople.toLocaleString("en-US")} → ${proposal.after.lateNightCoveredPeople.toLocaleString("en-US")}（${signedPeople(nightPeopleNet)} 人）。`,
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
        beforeCoveredPeople: proposal.before.coveredPeople,
        afterCoveredPeople: proposal.after.coveredPeople,
        netAddedPeople: peopleNet,
        beforeNightCoveredPeople: proposal.before.lateNightCoveredPeople,
        afterNightCoveredPeople: proposal.after.lateNightCoveredPeople,
        nightAddedPeople: nightPeopleNet,
        totalActivePeople: proposal.after.totalActivePeople,
        totalBuildingsActive: proposal.after.totalBuildings,
        candidateCount: caliber.candidates,
        peoplePerDot: caliber.peoplePerDot,
        dataCaliber: caliber.label,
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

  // ==================== 合并自 dispatchFacade：UI 行级调度与压力测试 ====================

  private routeNetwork(p: PeriodId): FacadeNetwork {
    const cached = this.facadeNetworks.get(p);
    if (cached) return cached;
    const config = this.configFor(periodIdToTimeSlot(p), this.weatherOf());
    const incoming = new Map<string, FacadeArc[]>();
    const hotspots = new Set<CampusGraphNode>();
    for (const edge of this.graph.edges) {
      if (edge.kind === "elevator" || this.blockedEdges.has(edge)) continue;
      const input = campusEdgeToPhysicsInput(this.graph, edge, this.elevations, this.buildingsById, config.timeSlot);
      const out = computeEdgePhysicsStep(input, config);
      if (out.locked) continue;
      const back = computeEdgePhysicsStep({ ...input, deltaElevationM: -input.deltaElevationM }, config, { leg: "return" });
      const crowded = out.crowdCapped || out.queueDelaySec >= 1;
      if (crowded) hotspots.add(this.graph.nodes.get(edge.src)!);
      const list = incoming.get(edge.dst) ?? [];
      list.push({ edge, input, cost: out.durationSec + back.durationSec, crowded });
      incoming.set(edge.dst, list);
    }
    const result = { config, incoming, crowds: [...hotspots] };
    this.facadeNetworks.set(p, result);
    return result;
  }

  private routeTree(site: string, p: PeriodId, bounded: boolean): FacadeTree {
    const key = `${p}:${site}`;
    const cached = this.facadeTrees.get(key);
    if (cached) return cached;
    const { incoming } = this.routeNetwork(p);
    const distance = new Map([[site, 0]]);
    const next = new Map<string, FacadeArc>();
    const heap = new MinHeap<{ id: string; time: number }>((a, b) => a.time - b.time);
    heap.push({ id: site, time: 0 });
    while (heap.size) {
      const cur = heap.pop()!;
      if (cur.time !== distance.get(cur.id)) continue;
      for (const arc of incoming.get(cur.id) ?? []) {
        const src = arc.edge.src;
        const time = cur.time + arc.cost;
        if ((bounded && time > GOLDEN_SEC) || time >= (distance.get(src) ?? Infinity)) continue;
        distance.set(src, time);
        next.set(src, arc);
        heap.push({ id: src, time });
      }
    }
    const result = { distance, next };
    if (!bounded) this.facadeTrees.set(key, result);
    return result;
  }

  private routeArcs(anchor: string, site: string, tree: FacadeTree): FacadeArc[] {
    const arcs: FacadeArc[] = [];
    while (anchor !== site) {
      const arc = tree.next.get(anchor)!;
      arcs.push(arc);
      anchor = arc.edge.dst;
    }
    return arcs;
  }

  private facilityOfSite(site: string): CampusAedFacilityType {
    const candidate = this.candidateById.get(site);
    if (candidate) return facilityTypeOf(candidate);
    return this.graph.nodes.get(site)?.layer === "outdoor" ? "outdoor_24h_pillar" : "indoor_public";
  }

  private simulateRoute(arcs: FacadeArc[], site: string, p: PeriodId, stochasticSeed?: number) {
    const config = this.routeNetwork(p).config;
    return simulatePathPhysicsV2(arcs.map((a) => a.input), stochasticSeed === undefined ? config : { ...config, stochasticSeed }, {
      cabinetType: cabinetTypeOfFacility(this.facilityOfSite(site)),
    });
  }

  private bestRoute(anchor: string, p: PeriodId, sites: string[]) {
    const choices = sites.flatMap((site) => {
      const candidate = this.candidateById.get(site);
      if (!candidate || !isCandidateAvailable(candidate, p)) return [];
      const tree = this.routeTree(site, p, false);
      const lower = tree.distance.get(anchor);
      return lower === undefined ? [] : [{ site, tree, lower }];
    }).sort((a, b) => a.lower - b.lower);
    let winner: { site: string; arcs: FacadeArc[]; report: ReturnType<typeof simulatePathPhysicsV2> } | undefined;
    for (const { site, tree, lower } of choices) {
      if (winner && lower >= winner.report.totalSec) break;
      const arcs = this.routeArcs(anchor, site, tree);
      const report = this.simulateRoute(arcs, site, p);
      if (!winner || report.totalSec < winner.report.totalSec) winner = { site, arcs, report };
    }
    return winner;
  }

  // 与楼栋判定共用往返模拟和门禁，返回各节点的实际耗时，不插值跨越障碍。
  reachFromAed(site: string, period: PeriodId) {
    const seconds = new Map<string, number>();
    const edges = new Set<CampusGraphEdge>();
    const candidate = this.candidateById.get(site);
    if (!candidate || !isCandidateAvailable(candidate, period)) return { seconds, edges };
    const tree = this.routeTree(site, period, true);
    for (const [id, lower] of tree.distance) {
      if (lower > GOLDEN_SEC) continue;
      const arcs = this.routeArcs(id, site, tree);
      const total = this.simulateRoute(arcs, site, period).totalSec;
      if (total <= GOLDEN_SEC) seconds.set(id, total);
    }
    for (const id of seconds.keys()) {
      for (const arc of this.routeNetwork(period).incoming.get(id) ?? []) {
        if (seconds.has(arc.edge.src)) edges.add(arc.edge);
      }
    }
    return { seconds, edges };
  }

  row(id: string, p: PeriodId, sites = this.sites): DispatchRow {
    const key = `${id}:${p}:${sites.join(",")}`;
    const cached = this.rowsCache.get(key);
    if (cached) return cached;
    const building = this.buildingsById.get(id);
    const anchor = building && building.levels >= 3 ? `${id}_f2_mid` : building?.lobbyNodeId ?? "";
    const best = this.bestRoute(anchor, p, sites);
    if (!best) {
      const detail = !building
        ? "无此建筑"
        : p === "night"
          ? "深夜门禁或路网阻断，未找到可达的 24h 值守点 / 室外 AED。"
          : "无可达 AED，请检查封路或站点配置。";
      return { seconds: Infinity, legacy: Infinity, site: "", path: [], segments: [], detail };
    }
    const { site, arcs, report } = best;
    const path = [this.graph.nodes.get(anchor)!, ...arcs.map((a) => this.graph.nodes.get(a.edge.dst)!)];
    const segments = arcs.map(({ input, crowded }, i) => ({
      grade: path[i].layer === "outdoor" && path[i + 1].layer === "outdoor" && input.lengthM > 0
        ? input.deltaElevationM / input.lengthM
        : 0,
      crowded: report.segments[i].crowdCapped || crowded,
      seconds: report.segments[i].durationSec,
    }));
    const legacy = simulatePathPhysicsV2(arcs.map((a) => a.input), { ...this.routeNetwork(p).config, profile: "legacy_v1" }, {
      cabinetType: cabinetTypeOfFacility(this.facilityOfSite(site)),
    }).totalSec;
    const detail = `去程 ${report.outboundRunSec.toFixed(1)}s · 取机开箱 ${report.aedGrabSec.toFixed(1)}s · 负重返程 ${report.returnRunSec.toFixed(1)}s · 贴片 ${report.patientDeploySec.toFixed(1)}s。` +
      `累计爬升 ${report.totalElevationGainM.toFixed(1)}m，Tobler 坡度修正，Fruin 拥堵瓶颈 ${report.bottleneckEdgeIds.length} 处，峰值疲劳负荷 ${report.peakFatigueLoad.toFixed(2)}。`;
    const row: DispatchRow = { seconds: report.totalSec, legacy, site, path, segments, detail };
    this.rowsCache.set(key, row);
    return row;
  }

  private facadeWeighted(p: PeriodId) {
    this.facadeDemands ??= buildDemandPoints(this.graph);
    const period = CAMPUS_PERIODS.find((t) => t.id === p)!;
    return this.facadeDemands.map((d) => ({ p, anchor: d.anchorNodeId, weight: periodDemandWeight(d, period) }))
      .filter((d) => d.weight > 0);
  }

  private facadePlan(focus: Focus): FacadePlan {
    const cached = this.facadePlans.get(focus);
    if (cached) return cached;
    const periods = CAMPUS_PERIODS.filter((t) => focus === "all" || t.id === focus);
    const demands = periods.flatMap((t) => this.facadeWeighted(t.id));
    const total = demands.reduce((n, d) => n + d.weight, 0);
    const coverage = new Map<string, number[]>();
    const candidates = [...this.graph.candidates].sort((a, b) => Number((b.kind === "outdoor")) - Number((a.kind === "outdoor")));
    for (const c of candidates) {
      const covered: number[] = [];
      for (const { id: p } of periods) {
        if (!isCandidateAvailable(c, p)) continue;
        const tree = this.routeTree(c.nodeId, p, true);
        demands.forEach(({ p: period, anchor }, index) => {
          if (period !== p || (tree.distance.get(anchor) ?? Infinity) > GOLDEN_SEC) return;
          const arcs = this.routeArcs(anchor, c.nodeId, tree);
          if (this.simulateRoute(arcs, c.nodeId, p).survivable240) covered.push(index);
        });
      }
      coverage.set(c.nodeId, covered);
    }
    const select = (fixed: string[], count: number) => {
      const selected = new Set(fixed);
      const covered = new Set(fixed.flatMap((site) => coverage.get(site) ?? []));
      const picks: string[] = [];
      const curve: number[] = [];
      for (let i = 0; i < count; i++) {
        let best = "";
        let gain = -1;
        for (const [site, indices] of coverage) {
          if (selected.has(site)) continue;
          let score = 0;
          for (const j of indices) if (!covered.has(j)) score += demands[j].weight;
          if (score > gain) { best = site; gain = score; }
        }
        if (best) {
          selected.add(best);
          picks.push(best);
          for (const j of coverage.get(best)!) covered.add(j);
        }
        const weight = demands.reduce((n, d, j) => n + (covered.has(j) ? d.weight : 0), 0);
        curve.push(total ? 100 * (weight / total) : 0);
      }
      return { picks, curve };
    };
    const purchase = select(this.base, 10);
    const result = { additions: purchase.picks, relocation: select([], this.base.length).picks, curve: purchase.curve };
    this.facadePlans.set(focus, result);
    return result;
  }

  curve(focus: Focus): number[] {
    return [...this.facadePlan(focus).curve];
  }

  optimize(add: number, focus: Focus): number[] {
    const plan = this.facadePlan(focus);
    this.sites = add > 0 ? [...this.base, ...plan.additions.slice(0, add)] : [...plan.relocation];
    return [...plan.curve];
  }

  stress(p: PeriodId): number {
    const demands = this.facadeWeighted(p);
    if (!demands.length) return 0;
    const weights = demands.map((d) => d.weight);
    const rng = createMulberry32(20260401);
    const routes = demands.map((d) => this.bestRoute(d.anchor, p, this.sites));
    let hits = 0;
    for (let i = 0; i < 500; i++) {
      const route = choiceWeighted(rng, routes, weights);
      const seed = Math.floor(rng() * 0x100000000);
      if (route && this.simulateRoute(route.arcs, route.site, p, seed).survivable240) hits++;
    }
    return hits;
  }

  close(text: string): string {
    const query = text.trim();
    const blocked = new Set<CampusGraphEdge>();
    let label = "恢复全部道路";
    if (query) {
      const landmark = this.graph.buildings.filter((b) => query.includes(b.name)).sort((a, b) => b.name.length - a.name.length)[0];
      const stairs = /楼梯|梯间/.test(query);
      const gate = /门禁|入口|出口|大门|正门/.test(query);
      const side = query.match(/([东西南北])(?:侧|边|区|门|面)/)?.[1];
      const zones = /操场|运动场|球场|田径场/.test(query) ? this.graph.leisureZones : [];
      const group = /宿舍|公寓/.test(query) ? "dormitory" : /食堂/.test(query) ? "canteen" : /教学/.test(query) ? "teaching" : undefined;
      const buildings = landmark ? [landmark] : this.graph.buildings.filter((b) => group && b.category === group);
      const centers = [...buildings.map((b) => this.graph.nodes.get(b.portalNodeId) ?? b.centroid), ...zones.map((z) => this.graph.nodes.get(z.nearestNodeId)!)];
      const direction = (x: number, y: number) => side === "西" ? x < 0 : side === "东" ? x > 0 : side === "北" ? y > 0 : side === "南" ? y < 0 : true;
      if (!stairs && !gate && !centers.length && !side) return "未识别地点，请指定建筑附近道路或楼梯，原路网未变。";
      const center = this.graph.buildings.reduce((sum, b) => ({ x: sum.x + b.centroid.x / this.graph.buildings.length, y: sum.y + b.centroid.y / this.graph.buildings.length }), { x: 0, y: 0 });
      for (const e of this.graph.edges) {
        const a = this.graph.nodes.get(e.src)!;
        const b = this.graph.nodes.get(e.dst)!;
        const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
        if (stairs || gate) {
          if (stairs ? !e.kind.startsWith("stair_") : e.kind !== "building_portal") continue;
          const building = this.buildingsById.get(e.buildingId ?? "");
          if (!building || (buildings.length && !buildings.includes(building))) continue;
          if (direction(x - building.centroid.x, y - building.centroid.y)) blocked.add(e);
        } else if (e.layer === "outdoor" || e.kind === "portal_sidewalk") {
          const near = centers.length ? centers.some((c) => Math.hypot(x - c.x, y - c.y) <= 65 && direction(x - c.x, y - c.y)) : direction(x - center.x, y - center.y);
          if (near) blocked.add(e);
        }
      }
      if (!blocked.size) return "未匹配到可封闭路段，原路网未变。";
      label = `已封闭 ${blocked.size} 条有向通行边`;
    }
    this.blockedEdges = blocked;
    this.clearRoutes();
    const count = this.graph.buildings.filter((b) => !b.isAuxiliary && this.row(b.id, "morning", this.base).seconds <= GOLDEN_SEC).length;
    const active = this.graph.buildings.filter((b) => !b.isAuxiliary).length;
    return `${label}；早高峰重算后 ${count}/${active} 栋可在 ${GOLDEN_SEC} 秒内完成施救准备。`;
  }

  // ==================== 预算 / 达标反推双模式（复用 Greedy + 2-opt 内核） ====================

  private coverageContext(focus: PlanFocus): CampusCoverageContext {
    return this.fullCoverageContext(focus);
  }

  private fullCoverageContext(focus: PlanFocus): CampusCoverageContext {
    const meta = focusMeta(focus);
    const key = `full|${this.profile}|${focus}|${this.options.rescuer ?? ""}|${this.options.deterministicDelayQuantile ?? 0.5}|${this.options.weather ?? ""}`;
    const cached = this.coverageContexts.get(key);
    if (cached) return cached;
    const context = createCampusCoverageContext(this.graph, {
      weather: "clear",
      physicsProfile: this.profile,
      rescuer: this.options.rescuer,
      deterministicDelayQuantile: this.options.deterministicDelayQuantile,
      physicsWeather:
        this.options.weather && this.options.weather !== "clear" ? this.options.weather : "clear",
      focusPeriod: meta.solverPeriod,
    });
    this.coverageContexts.set(key, context);
    return context;
  }

  private solutionFor(focus: PlanFocus, k: number): SpatiotemporalEvaluation & { selectedNodeIds: string[] } {
    let bucket = this.curveSolutions.get(focus);
    if (!bucket) {
      bucket = new Map();
      this.curveSolutions.set(focus, bucket);
    }
    const cached = bucket.get(k);
    if (cached) return cached;
    const context = this.coverageContext(focus);
    const solution = context.solveK(k);
    bucket.set(k, solution);
    return solution;
  }

  private coverageNumbersFrom(
    evaluation: Pick<SpatiotemporalEvaluation, "compositeCoveragePct" | "periodCoverage">,
    focus: PlanFocus,
    selectedNodeIds: readonly string[],
  ): CoverageNumbers {
    const { periodId } = focusMeta(focus);
    const periodCoverage = evaluation.periodCoverage.map((p) => ({
      periodId: p.periodId,
      label: p.label,
      coveragePct: Number(p.coveragePct.toFixed(4)),
    }));
    const people = this.peopleCoverageFor(selectedNodeIds, focus);
    return {
      compositeCoveragePct: Number(evaluation.compositeCoveragePct.toFixed(4)),
      currentPeriodCoveragePct: periodCoverage.find((p) => p.periodId === periodId)?.coveragePct ?? 0,
      currentPeriodId: periodId,
      nightCoveragePct: periodCoverage.find((p) => p.periodId === "night")?.coveragePct ?? 0,
      periodCoverage,
      ...people,
    };
  }

  private improvementOf(before: CoverageNumbers, after: CoverageNumbers): CoverageImprovement {
    return {
      compositePp: Number((after.compositeCoveragePct - before.compositeCoveragePct).toFixed(4)),
      currentPeriodPp: Number((after.currentPeriodCoveragePct - before.currentPeriodCoveragePct).toFixed(4)),
      nightPp: Number((after.nightCoveragePct - before.nightCoveragePct).toFixed(4)),
      coveredPeopleNet: after.coveredPeople - before.coveredPeople,
      coveredPeoplePctDelta: Number((after.coveredPeoplePct - before.coveredPeoplePct).toFixed(4)),
      lateNightCoveredPeopleNet: after.lateNightCoveredPeople - before.lateNightCoveredPeople,
    };
  }

  private relocationCostForDevice(existing: ExistingAed, targetNodeId: string): number {
    return getRelocationCostWan(existing.facilityType, this.facilityOfSite(targetNodeId));
  }

  private existingOperation(current: ExistingAed, targetNodeId: string): FacilityOperation {
    const targetType = this.facilityOfSite(targetNodeId);
    const candidate = this.candidateById.get(targetNodeId);
    const node = this.graph.nodes.get(targetNodeId);
    const coords = node ? this.pointOf(node.x, node.y) : { x: 0, y: 0, lon: 0, lat: 0 };
    if (targetNodeId === current.nodeId) {
      return {
        action: "keep",
        fromNodeId: current.nodeId,
        nodeId: current.nodeId,
        label: candidate?.label ?? current.label,
        facilityType: targetType,
        facilityTypeLabel: facilityTypeLabel(targetType),
        costWan: 0,
        coords,
      };
    }
    const costWan = this.relocationCostForDevice(current, targetNodeId);
    return {
      action: costWan > 0 ? "upgrade" : "relocate",
      fromNodeId: current.nodeId,
      nodeId: targetNodeId,
      label: candidate?.label ?? targetNodeId,
      facilityType: targetType,
      facilityTypeLabel: facilityTypeLabel(targetType),
      costWan,
      coords,
    };
  }

  private buyOperation(nodeId: string): FacilityOperation {
    const facilityType = this.facilityOfSite(nodeId);
    const candidate = this.candidateById.get(nodeId);
    const node = this.graph.nodes.get(nodeId);
    const coords = node ? this.pointOf(node.x, node.y) : { x: 0, y: 0, lon: 0, lat: 0 };
    return {
      action: "buy",
      nodeId,
      label: candidate?.label ?? nodeId,
      facilityType,
      facilityTypeLabel: facilityTypeLabel(facilityType),
      costWan: FACILITY_COST_WAN[facilityType],
      coords,
    };
  }

  /**
   * 把现有设备分配到选中点位：总费用 = 迁移差价 + 未覆盖点位新购价。
   * 费用相同优先让现有设备落位 24h 宿管站 > 室外立柱 > 室内公共，保证同档挪机与升级室外柱的财务口径清晰。
   */
  private assignExistingToSelection(
    existing: readonly ExistingAed[],
    selected: readonly string[],
  ): { targets: (string | undefined)[]; purchases: string[] } {
    const sites = [...new Set(selected)];
    const n = existing.length;
    const k = sites.length;
    if (k === 0) return { targets: existing.map((item) => item.nodeId), purchases: [] };
    if (n === 0) return { targets: [], purchases: sites };
    const weightOf = (nodeId: string): number => {
      const type = this.facilityOfSite(nodeId);
      return type === "indoor_24h_staffed" ? 3 : type === "outdoor_24h_pillar" ? 2 : 1;
    };
    const delta = (i: number, j: number): number => {
      const site = sites[j];
      const cost = this.relocationCostForDevice(existing[i], site);
      return cost - FACILITY_COST_WAN[this.facilityOfSite(site)];
    };
    const stateCount = 1 << n;
    const fullMask = stateCount - 1;
    interface Parent {
      prevMask: number;
      deviceIndex: number;
    }
    const parents: Parent[][] = Array.from({ length: k + 1 }, () =>
      Array.from({ length: stateCount }, () => ({ prevMask: -1, deviceIndex: -1 })),
    );
    let bestDelta = new Float64Array(stateCount).fill(Infinity);
    let bestWeight = new Float64Array(stateCount).fill(-Infinity);
    bestDelta[0] = 0;
    bestWeight[0] = 0;
    for (let j = 0; j < k; j += 1) {
      const nextDelta = new Float64Array(stateCount).fill(Infinity);
      const nextWeight = new Float64Array(stateCount).fill(-Infinity);
      const weight = weightOf(sites[j]);
      for (let mask = 0; mask < stateCount; mask += 1) {
        if (!Number.isFinite(bestDelta[mask])) continue;
        if (
          bestDelta[mask] < nextDelta[mask] - 1e-9 ||
          (Math.abs(bestDelta[mask] - nextDelta[mask]) <= 1e-9 &&
            bestWeight[mask] > nextWeight[mask] + 1e-9)
        ) {
          nextDelta[mask] = bestDelta[mask];
          nextWeight[mask] = bestWeight[mask];
          parents[j + 1][mask] = { prevMask: mask, deviceIndex: -1 };
        }
        for (let i = 0; i < n; i += 1) {
          if (mask & (1 << i)) continue;
          const newMask = mask | (1 << i);
          const nd = bestDelta[mask] + delta(i, j);
          const nw = bestWeight[mask] + weight;
          if (
            nd < nextDelta[newMask] - 1e-9 ||
            (Math.abs(nd - nextDelta[newMask]) <= 1e-9 && nw > nextWeight[newMask] + 1e-9)
          ) {
            nextDelta[newMask] = nd;
            nextWeight[newMask] = nw;
            parents[j + 1][newMask] = { prevMask: mask, deviceIndex: i };
          }
        }
      }
      bestDelta = nextDelta;
      bestWeight = nextWeight;
    }
    const targets: (string | undefined)[] = Array.from({ length: n }, () => undefined);
    let mask = fullMask;
    for (let j = k; j >= 1; j -= 1) {
      const parent = parents[j][mask];
      if (!parent || parent.deviceIndex < 0) continue;
      targets[parent.deviceIndex] = sites[j - 1];
      mask = parent.prevMask;
    }
    const assigned = new Set(targets.filter((target): target is string => Boolean(target)));
    const purchases = sites.filter((site) => !assigned.has(site));
    return { targets, purchases };
  }

  private marginalPeopleGains(selected: readonly string[], focus: PlanFocus): Map<string, number> {
    const timeSlot = periodIdToTimeSlot(focusMeta(focus).periodId);
    const table = this.reachabilityFor(timeSlot, this.weatherOf());
    const dots = table.population.dots;
    const counts = new Uint16Array(dots.length);
    const entries = new Map<string, Uint16Array>();
    for (const id of selected) {
      const entry = table.candidates.get(id);
      if (!entry) continue;
      entries.set(id, entry.coveredDotIndices);
      for (let index = 0; index < entry.coveredDotIndices.length; index += 1) {
        const dotIndex = entry.coveredDotIndices[index];
        if (counts[dotIndex] < 2) counts[dotIndex] += 1;
      }
    }
    const result = new Map<string, number>();
    for (const id of selected) {
      const indices = entries.get(id);
      if (!indices) {
        result.set(id, 0);
        continue;
      }
      let uniquePeople = 0;
      for (let index = 0; index < indices.length; index += 1) {
        const dotIndex = indices[index];
        if (counts[dotIndex] === 1) uniquePeople += dots[dotIndex].peopleRepresented;
      }
      result.set(id, uniquePeople);
    }
    return result;
  }

  planByBudget(budgetWan: number, focus: PlanFocus = "all_day"): BudgetPlanResult {
    const budget = Number.isFinite(budgetWan) ? Math.max(0, budgetWan) : 0;
    const context = this.coverageContext(focus);
    const fullContext = this.fullCoverageContext(focus);
    const existing = this.inventory.map((item) => ({ ...item }));
    const before = this.coverageNumbersFrom(fullContext.evaluate(this.base), focus, this.base);

    const targets = existing.map((item) => item.nodeId);
    const purchases: string[] = [];
    const evalCache = new Map<string, SpatiotemporalEvaluation>();
    const evaluateSet = (ids: readonly string[]): SpatiotemporalEvaluation => {
      const unique = [...new Set(ids)];
      const key = [...unique].sort().join("|");
      let cached = evalCache.get(key);
      if (!cached) {
        cached = context.evaluate(unique);
        evalCache.set(key, cached);
      }
      return cached;
    };
    const currentIds = (): string[] => [...new Set([...targets, ...purchases])];
    const recomputeSpend = (): number => {
      let sum = 0;
      for (let i = 0; i < existing.length; i += 1) {
        sum += this.relocationCostForDevice(existing[i], targets[i]);
      }
      for (const nodeId of purchases) {
        sum += FACILITY_COST_WAN[this.facilityOfSite(nodeId)];
      }
      return roundWan(sum);
    };

    interface CandidateAction {
      kind: "move" | "buy";
      deviceIndex?: number;
      nodeId: string;
      deltaCost: number;
      gain: number;
      score: number;
    }
    const betterAction = (a: CandidateAction, b: CandidateAction | null): boolean => {
      if (!b) return true;
      if (a.score !== b.score) return a.score > b.score;
      if (Math.abs(a.gain - b.gain) > 1e-12) return a.gain > b.gain;
      if (Math.abs(a.deltaCost - b.deltaCost) > 1e-12) return a.deltaCost < b.deltaCost;
      return a.nodeId.localeCompare(b.nodeId) < 0;
    };

    let spend = recomputeSpend();
    let currentEval = evaluateSet(currentIds());
    const maxSteps = existing.length * this.graph.candidates.length + this.graph.candidates.length + 10;
    for (let step = 0; step < maxSteps; step += 1) {
      const selectedIds = currentIds();
      const selectedSet = new Set(selectedIds);
      let best: CandidateAction | null = null;
      for (let i = 0; i < existing.length; i += 1) {
        const oldTarget = targets[i];
        const oldCost = this.relocationCostForDevice(existing[i], oldTarget);
        const blocked = new Set<string>(purchases);
        for (let j = 0; j < targets.length; j += 1) {
          if (j !== i) blocked.add(targets[j]);
        }
        for (const candidate of this.graph.candidates) {
          const nodeId = candidate.nodeId;
          if (nodeId === oldTarget || blocked.has(nodeId)) continue;
          const newCost = this.relocationCostForDevice(existing[i], nodeId);
          const deltaCost = roundWan(newCost - oldCost);
          if (spend + deltaCost > budget + 1e-9) continue;
          const newIds = selectedIds.filter((id) => id !== oldTarget);
          newIds.push(nodeId);
          const newEval = evaluateSet(newIds);
          const gain = newEval.compositeCoveragePct - currentEval.compositeCoveragePct;
          if (gain <= 1e-9) continue;
          const score = deltaCost <= 1e-9 ? Number.POSITIVE_INFINITY : gain / deltaCost;
          const action: CandidateAction = {
            kind: "move",
            deviceIndex: i,
            nodeId,
            deltaCost,
            gain,
            score,
          };
          if (betterAction(action, best)) best = action;
        }
      }
      for (const candidate of this.graph.candidates) {
        const nodeId = candidate.nodeId;
        if (selectedSet.has(nodeId)) continue;
        const cost = FACILITY_COST_WAN[this.facilityOfSite(nodeId)];
        if (spend + cost > budget + 1e-9) continue;
        const newEval = evaluateSet([...selectedIds, nodeId]);
        const gain = newEval.compositeCoveragePct - currentEval.compositeCoveragePct;
        if (gain <= 1e-9) continue;
        const action: CandidateAction = {
          kind: "buy",
          nodeId,
          deltaCost: cost,
          gain,
          score: gain / cost,
        };
        if (betterAction(action, best)) best = action;
      }
      if (!best) break;
      const chosenAction: CandidateAction = best;
      if (chosenAction.kind === "move") {
        targets[chosenAction.deviceIndex!] = chosenAction.nodeId;
      } else {
        purchases.push(chosenAction.nodeId);
      }
      spend = roundWan(spend + chosenAction.deltaCost);
      currentEval = evaluateSet(currentIds());
    }

    const existingOps = existing.map((item, i) => this.existingOperation(item, targets[i]));
    const buyOps = purchases.map((nodeId) => this.buyOperation(nodeId));
    const operations = [...existingOps, ...buyOps];
    const finalIds = currentIds();
    const after = this.coverageNumbersFrom(evaluateSet(finalIds), focus, finalIds);
    const relocations = existingOps.filter((op) => op.action === "relocate").length;
    const upgrades = existingOps.filter((op) => op.action === "upgrade").length;
    const spendWan = roundWan(operations.reduce((sum, op) => sum + op.costWan, 0));
    const actionParts = [
      `零元挪机 ${relocations} 台`,
      ...(upgrades > 0 ? [`升级室外立柱 ${upgrades} 台`] : []),
      `新购 ${buyOps.length} 台`,
    ];
    return {
      mode: "budget",
      budgetWan: roundWan(budget),
      focus,
      before,
      after,
      improvement: this.improvementOf(before, after),
      totalDevices: finalIds.length,
      spendWan,
      remainingWan: roundWan(budget - spendWan),
      operations,
      purchases: buyOps,
      summary: `预算 ${budget.toFixed(1)} 万元：${actionParts.join("，")}，合计花费 ${spendWan.toFixed(1)} 万元（结余 ${(budget - spendWan).toFixed(1)} 万元），综合风险加权覆盖率 ${before.compositeCoveragePct.toFixed(2)}% → ${after.compositeCoveragePct.toFixed(2)}%；覆盖人数 ${before.coveredPeople.toLocaleString("en-US")} → ${after.coveredPeople.toLocaleString("en-US")}（净增 ${signedPeople(after.coveredPeople - before.coveredPeople)} 人），深夜覆盖人数 ${before.lateNightCoveredPeople.toLocaleString("en-US")} → ${after.lateNightCoveredPeople.toLocaleString("en-US")}（${signedPeople(after.lateNightCoveredPeople - before.lateNightCoveredPeople)} 人）。`,
    };
  }

  planByGoalSeek(targetCoveragePct: number, focus: PlanFocus = "all_day"): GoalSeekResult {
    if (!Number.isFinite(targetCoveragePct) || targetCoveragePct <= 0 || targetCoveragePct > 100) {
      throw new Error("目标覆盖率须在 (0, 100] 之间");
    }
    const target = targetCoveragePct;
    const context = this.coverageContext(focus);
    const fullContext = this.fullCoverageContext(focus);
    const existing = this.inventory.map((item) => ({ ...item }));
    const existingCount = existing.length;
    const before = this.coverageNumbersFrom(fullContext.evaluate(this.base), focus, this.base);
    const maxK = Math.min(this.graph.candidates.length, 40);
    const startK = Math.max(1, existingCount);
    // 覆盖率随 K 单调递增：用二分定位满足目标的最小总台数，减少重复求解。
    let lo = startK;
    let hi = maxK;
    let achievable = false;
    if (this.solutionFor(focus, maxK).compositeCoveragePct >= target - 1e-9) {
      achievable = true;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (this.solutionFor(focus, mid).compositeCoveragePct >= target - 1e-9) hi = mid;
        else lo = mid + 1;
      }
    }
    const chosenK = achievable ? lo : maxK;
    const chosen = this.solutionFor(focus, chosenK);
    const selected = [...new Set(chosen.selectedNodeIds)];
    const assignment = this.assignExistingToSelection(existing, selected);
    const existingOps = existing.map((item, i) =>
      this.existingOperation(item, assignment.targets[i] ?? item.nodeId),
    );
    const phase1Relocations = existingOps.filter((op) => op.costWan === 0);
    const upgradeOps = existingOps.filter((op) => op.costWan > 0);
    const evaluation = context.evaluate(selected);
    const after = this.coverageNumbersFrom(evaluation, focus, selected);
    const fullComposite = evaluation.compositeCoveragePct;
    const marginalPeople = this.marginalPeopleGains(selected, focus);
    const phase2Base = [
      ...upgradeOps.map((op) => ({
        action: "upgrade" as const,
        fromNodeId: op.fromNodeId,
        nodeId: op.nodeId,
        label: op.label,
        facilityType: op.facilityType,
        facilityTypeLabel: op.facilityTypeLabel,
        costWan: op.costWan,
      })),
      ...assignment.purchases.map((nodeId) => {
        const facilityType = this.facilityOfSite(nodeId);
        const candidate = this.candidateById.get(nodeId);
        return {
          action: "buy" as const,
          fromNodeId: undefined,
          nodeId,
          label: candidate?.label ?? nodeId,
          facilityType,
          facilityTypeLabel: facilityTypeLabel(facilityType),
          costWan: FACILITY_COST_WAN[facilityType],
        };
      }),
    ];
    const phase2Items = phase2Base.map((item) => {
      const without = context.evaluate(selected.filter((id) => id !== item.nodeId));
      const marginalGainPp = Number(Math.max(0, fullComposite - without.compositeCoveragePct).toFixed(4));
      const marginalGainPeople = marginalPeople.get(item.nodeId) ?? 0;
      return {
        ...item,
        marginalGainPp,
        gainPerWanPp: item.costWan > 0 ? Number((marginalGainPp / item.costWan).toFixed(4)) : 0,
        marginalGainPeople,
        gainPerWanPeople: item.costWan > 0 ? Number((marginalGainPeople / item.costWan).toFixed(4)) : 0,
      };
    });
    phase2Items.sort(
      (a, b) =>
        b.gainPerWanPp - a.gainPerWanPp ||
        b.gainPerWanPeople - a.gainPerWanPeople ||
        a.costWan - b.costWan ||
        a.nodeId.localeCompare(b.nodeId),
    );
    const phase1Targets = [...new Set(phase1Relocations.map((op) => op.nodeId))];
    let cumulativeWan = 0;
    const phase2Procurement: ProcurementItem[] = phase2Items.map((item, index) => {
      cumulativeWan = roundWan(cumulativeWan + item.costWan);
      const cumulativeIds = [
        ...new Set([
          ...phase1Targets,
          ...phase2Items.slice(0, index + 1).map((entry) => entry.nodeId),
        ]),
      ];
      const cumulativeEval = context.evaluate(cumulativeIds);
      const node = this.graph.nodes.get(item.nodeId);
      return {
        batch: index + 1,
        action: item.action,
        actionLabel: facilityActionLabel(item.action, item.facilityType, item.costWan),
        fromNodeId: item.fromNodeId,
        nodeId: item.nodeId,
        label: item.label,
        facilityType: item.facilityType,
        facilityTypeLabel: item.facilityTypeLabel,
        costWan: item.costWan,
        marginalGainPp: item.marginalGainPp,
        gainPerWanPp: item.gainPerWanPp,
        marginalGainPeople: item.marginalGainPeople,
        gainPerWanPeople: item.gainPerWanPeople,
        cumulativeWan,
        cumulativeCoveragePct: Number(cumulativeEval.compositeCoveragePct.toFixed(4)),
        coords: node ? this.pointOf(node.x, node.y) : { x: 0, y: 0, lon: 0, lat: 0 },
      };
    });
    const totalBudgetWan = roundWan(phase2Procurement.reduce((sum, item) => sum + item.costWan, 0));
    const phase1Count = phase1Relocations.filter((op) => op.action === "relocate").length;
    const upgradeCount = phase2Procurement.filter((item) => item.action === "upgrade").length;
    const purchaseCount = phase2Procurement.filter((item) => item.action === "buy").length;
    return {
      mode: "goal_seek",
      targetCoveragePct: target,
      achievable,
      achievedCoveragePct: Number(fullComposite.toFixed(4)),
      focus,
      before,
      after,
      improvement: this.improvementOf(before, after),
      totalDevices: selected.length,
      totalBudgetWan,
      phase1Relocations,
      phase2Procurement,
      summary: achievable
        ? `综合风险加权覆盖率目标 ${target.toFixed(1)}%：当前候选点下启发式找到的达标方案为 ${selected.length} 台（一期 0 元同档迁移 ${phase1Count} 台${upgradeCount > 0 ? `，二期升级室外立柱 ${upgradeCount} 台` : ""}，新购 ${purchaseCount} 台），总预算 ${totalBudgetWan.toFixed(1)} 万元，达成 ${fullComposite.toFixed(2)}%；覆盖人数 ${before.coveredPeople.toLocaleString("en-US")} → ${after.coveredPeople.toLocaleString("en-US")}（净增 ${signedPeople(after.coveredPeople - before.coveredPeople)} 人），深夜覆盖人数 ${before.lateNightCoveredPeople.toLocaleString("en-US")} → ${after.lateNightCoveredPeople.toLocaleString("en-US")}（${signedPeople(after.lateNightCoveredPeople - before.lateNightCoveredPeople)} 人）。`
        : `综合风险加权覆盖率目标 ${target.toFixed(1)}% 本次未找到达标方案：${selected.length} 台（升级 ${upgradeCount} 台，新购 ${purchaseCount} 台，预算 ${totalBudgetWan.toFixed(1)} 万元）估算达成 ${fullComposite.toFixed(2)}%；覆盖人数 ${before.coveredPeople.toLocaleString("en-US")} → ${after.coveredPeople.toLocaleString("en-US")}（净增 ${signedPeople(after.coveredPeople - before.coveredPeople)} 人），深夜覆盖人数 ${before.lateNightCoveredPeople.toLocaleString("en-US")} → ${after.lateNightCoveredPeople.toLocaleString("en-US")}（${signedPeople(after.lateNightCoveredPeople - before.lateNightCoveredPeople)} 人）。`,
    };
  }

  solvePracticalPlan(input: PracticalPlanInput): PracticalPlanResult {
    if (input.mode === "budget") {
      return this.planByBudget(input.budgetWan, input.focus ?? "all_day");
    }
    return this.planByGoalSeek(input.targetCoveragePct, input.focus ?? "all_day");
  }
}

export { DispatchWorkflow as Dispatch };

export function createDispatchWorkflow(
  graph: CampusGraph,
  options: WorkflowOptions = {},
): DispatchWorkflow {
  return new DispatchWorkflow(graph, options);
}
