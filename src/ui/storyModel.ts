import { runMonteCarlo500 } from "../core/mclpSolver";
import type {
  AedEdge,
  AedNode,
  AedPreset,
  CoverageEvaluation,
  MclpSolution,
  MonteCarloResult,
  PhysicsConfig,
} from "../types/aed";
import {
  buildSiteLayout,
  type FloorLayout,
  type SiteLayout,
  type ZoneFrame,
} from "./blueprintLayout";
import {
  evaluatePlan,
  preparePresetRuntime,
  type PlanEvaluation,
  type PresetRuntime,
} from "./coverageEngine";
import { storyDefaultPointForPreset, storyFloorForPreset } from "./humanLabels";

export interface StoryPoint {
  x: number;
  y: number;
}

export interface StoryPointZ extends StoryPoint {
  z: number;
}

export interface StoryEdge {
  src: AedNode;
  dst: AedNode;
  length: number;
  costSec: number;
  kind: string;
}

export interface StoryBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface StoryModel {
  preset: AedPreset;
  runtime: PresetRuntime;
  evaluation: PlanEvaluation;
  layout: SiteLayout;
  floorLayout: FloorLayout;
  floor: number;
  nodeById: Map<string, AedNode>;
  edges: StoryEdge[];
  zones: ZoneFrame[];
  worldBounds: StoryBounds;
  deployedAedIds: string[];
  responseByNode: Map<string, number>;
  tGoldenSec: number;
  optimal: MclpSolution;
  baseline2D: CoverageEvaluation;
  baseline3D: CoverageEvaluation;
  baselineMonteCarlo: MonteCarloResult;
  currentMonteCarlo: MonteCarloResult;
}

export interface StorySegment {
  key: string;
  leg: "outbound" | "prep" | "return";
  kind: string;
  /** 展示用胶囊文字，如“绕墙 11s”“开箱 30s”。 */
  label: string;
  /** 取整后的分段秒数；所有分段之和严格等于到达总秒数。 */
  seconds: number;
  rawSeconds: number;
  /** 当前楼层可见的折线点（世界坐标）。跨楼层段可能为空。 */
  points: StoryPoint[];
  /** 完整路径点（含楼层信息），用于验证分段来自真实路径。 */
  allPoints: StoryPointZ[];
}

export interface StoryArrival {
  /** 未取整的内核插值秒数。 */
  rawSeconds: number;
  /** 用于展示与 240s 判定的整数秒。 */
  seconds: number;
  covered: boolean;
  tone: "ok" | "late";
  timeText: string;
  verdict: string;
  nearestAedId: string | null;
  /** 红点在楼层路径图上的最近落点。 */
  target: StoryPoint;
  /** 从最近 AED 节点到 target 的路径折线（当前楼层可见部分，世界坐标）。 */
  route: StoryPoint[];
  /** 去程：红点 → AED（当前楼层可见部分）。 */
  outboundPath: StoryPoint[];
  /** 回程：AED → 红点（当前楼层可见部分）。 */
  returnPath: StoryPoint[];
  /** 按真实路径分解的分段（去程 / 开箱 / 回程）。 */
  segments: StorySegment[];
  /** 最近 AED 是否不在当前展示楼层。 */
  offFloorAed: boolean;
  aedFloor: number | null;
}

export const STORY_LEDE = "校园里有人倒下，AED 能不能在黄金四分钟内送到。";
export const STORY_VERDICT_OK = "黄金四分钟，还来得及。";
export const STORY_VERDICT_LATE = "黄金四分钟，已经过了。";
/** 默认落点位于教学楼东出口通道：真实内核插值到达时间 252s = 4 分 12 秒。 */
export const STORY_DEFAULT_POINT: StoryPoint = { x: 150, y: 11.71 };

export function formatStoryTime(rawSeconds: number): string {
  if (!Number.isFinite(rawSeconds)) {
    return "无法到达";
  }
  const total = Math.max(0, Math.round(rawSeconds));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes === 0) {
    return `${seconds} 秒`;
  }
  return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
}

export function isGoldenCovered(seconds: number, tGoldenSec: number): boolean {
  return Number.isFinite(seconds) && seconds <= tGoldenSec;
}

export function verdictForSeconds(seconds: number, tGoldenSec: number): string {
  return isGoldenCovered(seconds, tGoldenSec) ? STORY_VERDICT_OK : STORY_VERDICT_LATE;
}

export function sameStoryPlan(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((id, index) => id === sortedB[index]);
}

function responseMapFor(evaluation: PlanEvaluation): Map<string, number> {
  const map = new Map<string, number>();
  for (const [nodeId, state] of evaluation.stateByNode) {
    map.set(nodeId, state.responseSec);
  }
  return map;
}

export function createStoryModel(
  preset: AedPreset,
  physics: PhysicsConfig,
  options: { floor?: number; deployedAedIds?: readonly string[] } = {},
): StoryModel {
  const runtime = preparePresetRuntime(preset, physics);
  const layout = buildSiteLayout(preset);
  const floor = options.floor ?? storyFloorForPreset(preset);
  const floorLayout = layout.floorLayouts.get(floor) ?? layout.floorLayouts.values().next().value;
  if (!floorLayout) {
    throw new Error(`Story floor F${floor} not found`);
  }
  const actualFloor = floorLayout.floor;
  const deployedAedIds = [...(options.deployedAedIds ?? preset.baselineAeds)];
  const evaluation = evaluatePlan(runtime, deployedAedIds, "3d");

  const nodeById = new Map<string, AedNode>();
  for (const node of preset.nodes) {
    nodeById.set(node.nodeId, node);
  }

  const edges: StoryEdge[] = floorLayout.edges.map(({ src, dst, edge }) => ({
    src,
    dst,
    length: Math.hypot(dst.x - src.x, dst.y - src.y),
    costSec: edge.costSec,
    kind: edge.kind,
  }));

  const zones = floorLayout.zoneFrames;
  const worldBounds = unionBounds(boundsFromZones(zones, floorLayout.nodes), layout.wallBounds);

  const currentMonteCarlo = runMonteCarlo500(
    preset,
    deployedAedIds,
    runtime.optimal.selectedNodeIds,
    runtime.matrix,
    physics,
  );

  return {
    preset,
    runtime,
    evaluation,
    layout,
    floorLayout,
    floor: actualFloor,
    nodeById,
    edges,
    zones,
    worldBounds,
    deployedAedIds,
    responseByNode: responseMapFor(evaluation),
    tGoldenSec: runtime.physics.tGoldenSec,
    optimal: runtime.optimal,
    baseline2D: runtime.baseline2D,
    baseline3D: runtime.baseline3D,
    baselineMonteCarlo: runtime.monteCarlo,
    currentMonteCarlo,
  };
}

/** 换一套部署（拖 AED / 一键重排），复用已算好的 runtime 与布局。 */
export function applyStoryDeployment(
  model: StoryModel,
  aedIds: readonly string[],
): StoryModel {
  const deployedAedIds = [...aedIds];
  const evaluation = evaluatePlan(model.runtime, deployedAedIds, "3d");
  const currentMonteCarlo = runMonteCarlo500(
    model.preset,
    deployedAedIds,
    model.runtime.optimal.selectedNodeIds,
    model.runtime.matrix,
    model.runtime.physics,
  );
  return {
    ...model,
    deployedAedIds,
    evaluation,
    responseByNode: responseMapFor(evaluation),
    currentMonteCarlo,
  };
}

function unionBounds(a: StoryBounds, b: StoryBounds): StoryBounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function boundsFromZones(zones: readonly ZoneFrame[], nodes: readonly AedNode[]): StoryBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const zone of zones) {
    minX = Math.min(minX, zone.rect.minX);
    minY = Math.min(minY, zone.rect.minY);
    maxX = Math.max(maxX, zone.rect.maxX);
    maxY = Math.max(maxY, zone.rect.maxY);
  }
  if (!Number.isFinite(minX)) {
    for (const node of nodes) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x);
      maxY = Math.max(maxY, node.y);
    }
  }
  return { minX, minY, maxX, maxY };
}

export function clampStoryPoint(model: StoryModel, point: StoryPoint): StoryPoint {
  const b = model.worldBounds;
  return {
    x: Math.min(b.maxX, Math.max(b.minX, point.x)),
    y: Math.min(b.maxY, Math.max(b.minY, point.y)),
  };
}

export function defaultStoryPoint(model: StoryModel): StoryPoint {
  return storyDefaultPointForPreset(model.preset);
}

interface EdgeProjection {
  edge: StoryEdge;
  t: number;
  distance: number;
  point: StoryPoint;
}

function projectToEdge(edge: StoryEdge, point: StoryPoint): EdgeProjection {
  const ax = edge.src.x;
  const ay = edge.src.y;
  const bx = edge.dst.x;
  const by = edge.dst.y;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t =
    len2 > 0
      ? Math.min(1, Math.max(0, ((point.x - ax) * dx + (point.y - ay) * dy) / len2))
      : 0;
  const px = ax + dx * t;
  const py = ay + dy * t;
  return {
    edge,
    t,
    distance: Math.hypot(point.x - px, point.y - py),
    point: { x: px, y: py },
  };
}

function perAedTime(model: StoryModel, nodeId: string, aedId: string): number {
  const row = model.runtime.matrix.get(nodeId);
  const value = row?.get(aedId);
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return Number.POSITIVE_INFINITY;
}

function interpolate(a: number, b: number, t: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return Math.min(a, b);
  }
  return a * (1 - t) + b * t;
}

interface EdgePathResult {
  edges: AedEdge[];
  cost: number;
}

/** 在预设的真实有向路径图上求最短路，返回途经边序列与累计耗时。 */
function shortestEdgePath(
  preset: AedPreset,
  fromNodeId: string,
  toNodeId: string,
): EdgePathResult | null {
  if (fromNodeId === toNodeId) {
    return { edges: [], cost: 0 };
  }
  const adjacency = new Map<string, AedEdge[]>();
  for (const edge of preset.edges) {
    const list = adjacency.get(edge.src);
    if (list) {
      list.push(edge);
    } else {
      adjacency.set(edge.src, [edge]);
    }
  }
  const dist = new Map<string, number>();
  const prevNode = new Map<string, string>();
  const prevEdge = new Map<string, AedEdge>();
  const visited = new Set<string>();
  dist.set(fromNodeId, 0);

  for (;;) {
    let current: string | null = null;
    let best = Number.POSITIVE_INFINITY;
    for (const [nodeId, value] of dist) {
      if (!visited.has(nodeId) && value < best) {
        best = value;
        current = nodeId;
      }
    }
    if (current === null) {
      break;
    }
    if (current === toNodeId) {
      break;
    }
    visited.add(current);
    for (const edge of adjacency.get(current) ?? []) {
      if (visited.has(edge.dst)) continue;
      const candidate = best + edge.costSec;
      if (candidate < (dist.get(edge.dst) ?? Number.POSITIVE_INFINITY)) {
        dist.set(edge.dst, candidate);
        prevNode.set(edge.dst, current);
        prevEdge.set(edge.dst, edge);
      }
    }
  }

  if (!dist.has(toNodeId)) {
    return null;
  }
  const edges: AedEdge[] = [];
  let cursor: string | null = toNodeId;
  const guard = new Set<string>();
  while (cursor !== null && cursor !== fromNodeId && !guard.has(cursor)) {
    guard.add(cursor);
    const edge = prevEdge.get(cursor);
    if (!edge) {
      return null;
    }
    edges.push(edge);
    cursor = prevNode.get(cursor) ?? null;
  }
  if (cursor !== fromNodeId) {
    return null;
  }
  edges.reverse();
  return { edges, cost: dist.get(toNodeId) ?? Number.POSITIVE_INFINITY };
}

interface PathStep {
  kind: string;
  costSec: number;
  from: StoryPointZ;
  to: StoryPointZ;
}

function nodePointZ(node: AedNode): StoryPointZ {
  return { x: node.x, y: node.y, z: node.z };
}

function stepsFromPath(
  preset: AedPreset,
  nodeById: Map<string, AedNode>,
  path: EdgePathResult,
  start: StoryPointZ,
): PathStep[] {
  const steps: PathStep[] = [];
  let cursor: StoryPointZ = start;
  for (const edge of path.edges) {
    const dst = nodeById.get(edge.dst);
    if (!dst) continue;
    const to = nodePointZ(dst);
    steps.push({ kind: edge.kind, costSec: edge.costSec, from: cursor, to });
    cursor = to;
  }
  return steps;
}

interface RawSegment {
  leg: "outbound" | "prep" | "return";
  kind: string;
  rawSeconds: number;
  allPoints: StoryPointZ[];
}

function groupSteps(steps: PathStep[], leg: "outbound" | "return"): RawSegment[] {
  const groups: RawSegment[] = [];
  for (const step of steps) {
    if (step.costSec <= 1e-9) continue;
    const last = groups[groups.length - 1];
    if (last && last.kind === step.kind) {
      last.rawSeconds += step.costSec;
      last.allPoints.push(step.to);
    } else {
      groups.push({
        leg,
        kind: step.kind,
        rawSeconds: step.costSec,
        allPoints: [step.from, step.to],
      });
    }
  }
  return groups;
}

function labelForSegment(leg: StorySegment["leg"], kind: string, seconds: number): string {
  if (leg === "prep") {
    return `开箱 ${seconds}s`;
  }
  if (kind === "gate") {
    return `绕墙 ${seconds}s`;
  }
  if (kind === "stair_down") {
    return `下楼 ${seconds}s`;
  }
  if (kind === "stair_up") {
    return leg === "outbound" ? `上楼 ${seconds}s` : `爬楼 ${seconds}s`;
  }
  if (kind === "corridor") {
    return leg === "outbound" ? `奔跑 ${seconds}s` : `返回 ${seconds}s`;
  }
  return `${leg === "outbound" ? "前往" : "返回"} ${seconds}s`;
}

function roundSegmentsToTotal(rawValues: number[], total: number): number[] {
  const floors = rawValues.map((value) => Math.floor(value));
  let remaining = total - floors.reduce((sum, value) => sum + value, 0);
  const order = rawValues
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac);
  if (remaining > 0) {
    for (let i = 0; i < order.length && remaining > 0; i += 1, remaining -= 1) {
      floors[order[i].index] += 1;
    }
  } else if (remaining < 0) {
    const ascending = [...order].reverse();
    for (let i = 0; i < ascending.length && remaining < 0; i += 1) {
      const index = ascending[i].index;
      if (floors[index] > 0) {
        floors[index] -= 1;
        remaining += 1;
      }
    }
  }
  return floors;
}

function visiblePointsOnFloor(points: StoryPointZ[], floor: number): StoryPoint[] {
  return points.filter((point) => point.z === floor).map((point) => ({ x: point.x, y: point.y }));
}

function clipPrefixToFloor(points: StoryPointZ[], floor: number): StoryPoint[] {
  const visible: StoryPoint[] = [];
  for (const point of points) {
    if (point.z !== floor) {
      break;
    }
    visible.push({ x: point.x, y: point.y });
  }
  return visible;
}

function clipSuffixToFloor(points: StoryPointZ[], floor: number): StoryPoint[] {
  const firstIndex = points.findIndex((point) => point.z === floor);
  if (firstIndex < 0) {
    return [];
  }
  return points.slice(firstIndex).map((point) => ({ x: point.x, y: point.y }));
}

function buildRouteDetails(
  model: StoryModel,
  aedId: string | null,
  target: StoryPoint,
  projection: EdgeProjection,
  bestSeconds: number,
): Pick<StoryArrival, "route" | "outboundPath" | "returnPath" | "segments" | "offFloorAed" | "aedFloor"> {
  const aedNode = aedId ? model.nodeById.get(aedId) : undefined;
  if (!aedId || !aedNode) {
    return {
      route: [{ ...target }],
      outboundPath: [{ ...target }],
      returnPath: [{ ...target }],
      segments: [],
      offFloorAed: false,
      aedFloor: null,
    };
  }

  const preset = model.preset;
  const nodeById = model.nodeById;
  const { edge, t } = projection;
  const partialFromSrc = t * edge.costSec;
  const partialFromDst = (1 - t) * edge.costSec;
  const targetZ: StoryPointZ = { x: target.x, y: target.y, z: model.floor };

  // 去程：红点 → AED
  const outViaSrc = shortestEdgePath(preset, edge.src.nodeId, aedId);
  const outViaDst = shortestEdgePath(preset, edge.dst.nodeId, aedId);
  const outCostSrc = outViaSrc ? outViaSrc.cost + partialFromSrc : Number.POSITIVE_INFINITY;
  const outCostDst = outViaDst ? outViaDst.cost + partialFromDst : Number.POSITIVE_INFINITY;
  const outSteps: PathStep[] = [];
  if (outCostSrc <= outCostDst && outViaSrc) {
    if (partialFromSrc > 1e-9) {
      outSteps.push({
        kind: edge.kind,
        costSec: partialFromSrc,
        from: targetZ,
        to: nodePointZ(edge.src),
      });
    }
    outSteps.push(...stepsFromPath(preset, nodeById, outViaSrc, nodePointZ(edge.src)));
  } else if (outViaDst) {
    if (partialFromDst > 1e-9) {
      outSteps.push({
        kind: edge.kind,
        costSec: partialFromDst,
        from: targetZ,
        to: nodePointZ(edge.dst),
      });
    }
    outSteps.push(...stepsFromPath(preset, nodeById, outViaDst, nodePointZ(edge.dst)));
  }

  // 回程：AED → 红点
  const retToSrc = shortestEdgePath(preset, aedId, edge.src.nodeId);
  const retToDst = shortestEdgePath(preset, aedId, edge.dst.nodeId);
  const retCostSrc = retToSrc ? retToSrc.cost + partialFromSrc : Number.POSITIVE_INFINITY;
  const retCostDst = retToDst ? retToDst.cost + partialFromDst : Number.POSITIVE_INFINITY;
  const retSteps: PathStep[] = [];
  if (retCostSrc <= retCostDst && retToSrc) {
    retSteps.push(...stepsFromPath(preset, nodeById, retToSrc, nodePointZ(aedNode)));
    if (partialFromSrc > 1e-9) {
      retSteps.push({
        kind: edge.kind,
        costSec: partialFromSrc,
        from: nodePointZ(edge.src),
        to: targetZ,
      });
    }
  } else if (retToDst) {
    retSteps.push(...stepsFromPath(preset, nodeById, retToDst, nodePointZ(aedNode)));
    if (partialFromDst > 1e-9) {
      retSteps.push({
        kind: edge.kind,
        costSec: partialFromDst,
        from: nodePointZ(edge.dst),
        to: targetZ,
      });
    }
  }

  const rawSegments: RawSegment[] = [
    ...groupSteps(outSteps, "outbound"),
    {
      leg: "prep",
      kind: "prep",
      rawSeconds: model.runtime.physics.tPrepSec,
      allPoints: [nodePointZ(aedNode)],
    },
    ...groupSteps(retSteps, "return"),
  ];

  const totalRaw = rawSegments.reduce((sum, item) => sum + item.rawSeconds, 0);
  const displayTotal = Number.isFinite(bestSeconds) ? Math.round(bestSeconds) : Math.round(totalRaw);
  const scale = totalRaw > 0 && Number.isFinite(bestSeconds) ? bestSeconds / totalRaw : 1;
  const scaled = rawSegments.map((item) => item.rawSeconds * scale);
  const rounded = roundSegmentsToTotal(scaled, displayTotal);

  const segments: StorySegment[] = rawSegments.map((item, index) => ({
    key: `${item.leg}:${item.kind}:${index}`,
    leg: item.leg,
    kind: item.kind,
    label: labelForSegment(item.leg, item.kind, rounded[index]),
    seconds: rounded[index],
    rawSeconds: scaled[index],
    points: visiblePointsOnFloor(item.allPoints, model.floor),
    allPoints: item.allPoints,
  }));

  const outboundAll: StoryPointZ[] = [];
  if (outSteps.length > 0) {
    outboundAll.push(outSteps[0].from);
    for (const step of outSteps) {
      outboundAll.push(step.to);
    }
  } else {
    outboundAll.push(targetZ);
  }
  const returnAll: StoryPointZ[] = [nodePointZ(aedNode)];
  for (const step of retSteps) {
    returnAll.push(step.to);
  }
  const outboundPath = clipPrefixToFloor(outboundAll, model.floor);
  const returnPath = clipSuffixToFloor(returnAll, model.floor);

  return {
    route: returnPath.length > 0 ? returnPath : [{ ...target }],
    outboundPath: outboundPath.length > 0 ? outboundPath : [{ ...target }],
    returnPath: returnPath.length > 0 ? returnPath : [{ ...target }],
    segments,
    offFloorAed: aedNode.z !== model.floor,
    aedFloor: aedNode.z,
  };
}

/**
 * 纯展示层计算：把红点投影到当前楼层路径图的最近边上，
 * 用内核算出的节点 T_3D 在边两端线性插值，得到实时到达秒数；
 * 同时按真实有向路径把往返分解为若干段，分段之和严格等于总秒数。
 */
export function computeStoryArrival(model: StoryModel, rawPoint: StoryPoint): StoryArrival {
  const point = clampStoryPoint(model, rawPoint);
  if (model.edges.length === 0) {
    const seconds = 0;
    return {
      rawSeconds: 0,
      seconds,
      covered: isGoldenCovered(seconds, model.tGoldenSec),
      tone: "ok",
      timeText: formatStoryTime(seconds),
      verdict: verdictForSeconds(seconds, model.tGoldenSec),
      nearestAedId: null,
      target: point,
      route: [point],
      outboundPath: [point],
      returnPath: [point],
      segments: [],
      offFloorAed: false,
      aedFloor: null,
    };
  }

  let bestProjection: EdgeProjection | null = null;
  for (const edge of model.edges) {
    const projection = projectToEdge(edge, point);
    if (!bestProjection || projection.distance < bestProjection.distance) {
      bestProjection = projection;
    }
  }
  const projection = bestProjection as EdgeProjection;
  const { edge, t, point: target } = projection;

  let bestSeconds = Number.POSITIVE_INFINITY;
  let nearestAedId: string | null = null;
  for (const aedId of model.deployedAedIds) {
    const tSrc = perAedTime(model, edge.src.nodeId, aedId);
    const tDst = perAedTime(model, edge.dst.nodeId, aedId);
    const candidate = interpolate(tSrc, tDst, t);
    if (candidate < bestSeconds) {
      bestSeconds = candidate;
      nearestAedId = aedId;
    }
  }

  const seconds = Number.isFinite(bestSeconds) ? Math.round(bestSeconds) : Number.POSITIVE_INFINITY;
  const covered = isGoldenCovered(seconds, model.tGoldenSec);
  const details = buildRouteDetails(model, nearestAedId, target, projection, bestSeconds);
  return {
    rawSeconds: bestSeconds,
    seconds,
    covered,
    tone: covered ? "ok" : "late",
    timeText: formatStoryTime(bestSeconds),
    verdict: verdictForSeconds(seconds, model.tGoldenSec),
    nearestAedId,
    target,
    ...details,
  };
}
