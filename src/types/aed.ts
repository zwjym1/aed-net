export interface AedNode {
  nodeId: string;
  x: number;
  y: number;
  z: number;
  weight: number;
  zone: string;
  canPlace: boolean;
}

export interface AedEdge {
  src: string;
  dst: string;
  costSec: number;
  kind: string;
}

export interface PhysicsConfig {
  vFlatMps: number;
  tStairUpSec: number;
  tStairDownSec: number;
  tPrepSec: number;
  tGoldenSec: number;
  rPlanar2dM: number;
  mcTrials: number;
  mcSeed: number;
}

export interface AedPreset {
  presetId: string;
  name: string;
  budgetK: number;
  baselineAeds: string[];
  nodes: AedNode[];
  edges: AedEdge[];
  candidateNodeIds: string[];
}

export interface AedPresetPayload {
  project: string;
  kernel: string;
  physicsConfig: PhysicsConfig;
  presets: AedPreset[];
}

export interface CoverageEvaluation {
  coveredWeight: number;
  totalWeight: number;
  coveragePct: number;
  coveredNodeIds: string[];
}

export interface MclpSolution extends CoverageEvaluation {
  selectedNodeIds: string[];
}

export interface MonteCarloResult {
  trials: number;
  seed: number;
  baselineCoveredTrials: number;
  optimizedCoveredTrials: number;
  baselineCoverageRatePct: number;
  optimizedCoverageRatePct: number;
}

/** 单次蒙特卡洛试验的完整记录，用于生成与汇总同源的图表序列。 */
export interface MonteCarloTrialRecord {
  /** 1-based 试验序号。 */
  trial: number;
  victimNodeId: string;
  paceFactor: number;
  prepJitter: number;
  baselineResponseSec: number;
  optimizedResponseSec: number;
  baselineCovered: boolean;
  optimizedCovered: boolean;
}

export interface MonteCarloSeriesResult extends MonteCarloResult {
  records: MonteCarloTrialRecord[];
}

export type EdgeDirection = "east" | "west" | "north" | "south";

export interface LockedEdgeConstraint {
  /** 无预设上下文时为语义 ID（如 stair:east），有预设时为 src->dst:kind。 */
  edgeId: string;
  src: string | null;
  dst: string | null;
  kind: string;
  direction: EdgeDirection | null;
  reason: string;
}

export type WeightOverrides = Record<string, number>;
export type PhysicsPatch = Partial<PhysicsConfig>;

export interface AedConstraints {
  budgetK: number;
  lockedEdges: LockedEdgeConstraint[];
  weightOverrides: WeightOverrides;
  physicsPatch: PhysicsPatch;
  /** true 表示本次结果来自零 Key 本地确定性正则降级。 */
  fallbackUsed: boolean;
  targetCoveragePct: number | null;
  maxResponseSec: number | null;
  priorityZones: string[];
  allowedZones: string[];
  excludedNodeIds: string[];
  requiredNodeIds: string[];
  rawText: string;
  compiler: "llm" | "regex_fallback";
}
