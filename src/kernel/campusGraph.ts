import { MinHeap } from "../core/spatialGraph";
import {
  assignBuildingIdentities,
  dormClusterDisplayName,
  isPlaceholderBuildingName,
  leisureEntranceSuffix,
  leisureZoneDisplayName,
} from "./campusNaming";

/** 室外合规桥接硬上限：超过 35m 的连线一律视为伪桥接，不再放宽。 */
export const MAX_CONNECTOR_LENGTH_M = 35;

/**
 * 校园三层耦合路由图（旁路模块，不改动原有单楼求解内核）。
 * - 室外层：OSM highway 折线在交点/丁字口切分，按真实弧长计权；barrier / natural=water 刚性阻断。
 * - 门户层：优先使用 OSM entrance；缺失时将建筑轮廓中点向最近人行道做垂足投影生成默认正门。
 * - 室内层：按轮廓中轴线 + 两端楼梯井参数化生成多层骨架，读取 building:levels（缺失时按用途给默认层数）。
 * - 物理摩擦：楼梯上行/下行、电梯期望等待（45–90s）、雨雪室外折损、台阶湿滑折损均可配置。
 */

export interface CampusGeoFeature {
  type: string;
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates: unknown };
}

export interface CampusGeoJson {
  type: string;
  features: CampusGeoFeature[];
  bbox?: number[];
  name?: string;
  source?: string;
  license?: string;
}

export type BuildingCategory =
  | "teaching"
  | "dormitory"
  | "canteen"
  | "sports"
  | "library"
  | "medical"
  | "other";

export type GraphLayer = "outdoor" | "portal" | "indoor" | "vertical";

export type ConnectivityStatus = "connected" | "osm_data_gap";

export interface CampusGraphNode {
  id: string;
  layer: GraphLayer;
  x: number;
  y: number;
  z: number;
  lon: number;
  lat: number;
  kind: string;
  buildingId?: string;
  floor?: number;
  /** 超出 35m 硬上限仍未连通的边缘点显式标记为 osm_data_gap，不伪造道路。 */
  connectivityStatus?: ConnectivityStatus;
}

export type CampusAedFacilityType = "indoor_public" | "indoor_24h_staffed" | "outdoor_24h_pillar";

export interface CampusGraphEdge {
  src: string;
  dst: string;
  costSec: number;
  lengthM: number;
  kind: string;
  layer: GraphLayer;
  /** 是否暴露在室外（雨雪折损作用于该边）。 */
  exposed: boolean;
  buildingId?: string;
  floor?: number;
  highway?: string;
  /**
   * 补充结构边标记：楼层中部楼梯井与对应走廊用于 realistic_v2 物理标定，
   * legacy_v1 对照口径继续使用升级前的端部楼梯 + 原走廊骨架，以保持历史基线零漂移。
   */
  legacyExcluded?: boolean;
}

export interface CompiledBuilding {
  id: string;
  name: string;
  shortName: string;
  zoneName: string;
  isPrimaryLandmark: boolean;
  isAuxiliary: boolean;
  category: BuildingCategory;
  levels: number;
  footprint: { x: number; y: number }[];
  centroid: { x: number; y: number; lon: number; lat: number };
  areaM2: number;
  entranceSource: "osm" | "projected";
  portalNodeId: string;
  lobbyNodeId: string;
  groundAccessNodeId: string;
}

export interface CampusAedCandidate {
  nodeId: string;
  kind: "indoor" | "outdoor";
  facilityType: CampusAedFacilityType;
  label: string;
  buildingId?: string;
  category?: BuildingCategory;
  lon: number;
  lat: number;
}

export interface OutdoorConnectivity {
  nodeCount: number;
  edgeCount: number;
  componentCount: number;
  largestComponentNodes: number;
  largestComponentSharePct: number;
  largestComponentLengthM: number;
  largestComponentLengthSharePct: number;
  totalLengthM: number;
}

/** 合规近邻桥接统计（deterministic connector_footway）。 */
export interface OutdoorBridgeRecord {
  src: string;
  dst: string;
  lengthM: number;
  /** 该桥接是否超过主口径最大桥接距离（为达成连通目标而确定性放宽）。 */
  relaxed: boolean;
}

export interface OutdoorBridgingStats {
  /** 桥接前原始连通分量数。 */
  componentsBefore: number;
  /** 桥接后剩余连通分量数。 */
  componentsAfter: number;
  /** 新增 connector_footway 无向桥数量。 */
  bridgeCount: number;
  /** 新增 connector_footway 有向边数量（双向即 2×桥数）。 */
  bridgeEdgeCount: number;
  /** 被桥接并入的孤立分量数。 */
  bridgedComponentCount: number;
  /** 主口径最大桥接距离（米）。 */
  maxBridgeLimitM: number;
  /** 实际用到的最大桥接长度（米）。 */
  maxBridgeLengthM: number;
  /** 放宽口径后实际生效的最大桥接上限（米）。 */
  effectiveMaxBridgeLimitM: number;
  relaxedBridgeCount: number;
  bridgeLengthTotalM: number;
  targetSharePct: number;
  bridges: OutdoorBridgeRecord[];
}

export interface CampusObstacleGeometry {
  /** 围墙 / fence 折线（已投影到本地米制坐标）。 */
  barriers: Vec2[][];
  /** 水体多边形外环（已投影到本地米制坐标）。 */
  waters: Vec2[][];
}

export interface CampusGraphOptions {
  origin?: { lon: number; lat: number };
  walkSpeedMps?: number;
  snapToleranceM?: number;
  floorHeightM?: number;
  stairUpSecPerFloor?: number;
  stairDownSecPerFloor?: number;
  /** 电梯期望等待时间，允许 45–90 秒。 */
  elevatorWaitSec?: number;
  elevatorTravelSecPerFloor?: number;
  portalDelaySec?: number;
  includeElevators?: boolean;
  /** 合规桥接最大距离（米），硬上限 35，不允许放宽。 */
  bridgeMaxDistanceM?: number;
  /** 连通性统计目标（最大分量占比 %），仅用于统计展示，不再触发放宽桥接。 */
  bridgeTargetSharePct?: number;
}

export interface CampusGraph {
  origin: { lon: number; lat: number };
  nodes: Map<string, CampusGraphNode>;
  edges: CampusGraphEdge[];
  adjacency: Map<string, CampusGraphEdge[]>;
  buildings: CompiledBuilding[];
  candidates: CampusAedCandidate[];
  leisureZones: CompiledLeisureZone[];
  entrances: { lon: number; lat: number; x: number; y: number }[];
  outdoorConnectivity: OutdoorConnectivity;
  outdoorBridging: OutdoorBridgingStats;
  obstacles: CampusObstacleGeometry;
  options: Required<CampusGraphOptions>;
  dijkstra(sourceId: string, costOf?: (edge: CampusGraphEdge) => number): Map<string, number>;
}

export interface CompiledLeisureZone {
  id: string;
  name: string;
  category: string;
  centroid: { x: number; y: number; lon: number; lat: number };
  areaM2: number;
  nearestNodeId: string;
  /** 场地投影多边形外环（米制局部坐标），用于人口光点在场地内确定性撒点。 */
  ring: { x: number; y: number }[];
}

export interface FrictionConfig {
  weather: "clear" | "rain_snow";
  /** 楼梯拥堵折损，例如早八课间 1.2 表示楼梯耗时 +20%。 */
  stairCongestionFactor: number;
  /** 台阶湿滑折损，雨雪天气建议 1.15。 */
  stairSlipFactor: number;
}

export const DEFAULT_FRICTION: FrictionConfig = {
  weather: "clear",
  stairCongestionFactor: 1,
  stairSlipFactor: 1,
};

const DEG_TO_M_LAT = 110540;
const DEG_TO_M_LON = 111320;

interface Vec2 {
  x: number;
  y: number;
}

interface Projector {
  toXY(lon: number, lat: number): Vec2;
  toLonLat(x: number, y: number): { lon: number; lat: number };
}

function makeProjector(origin: { lon: number; lat: number }): Projector {
  const cosLat = Math.cos((origin.lat * Math.PI) / 180);
  const mPerLon = DEG_TO_M_LON * cosLat;
  return {
    toXY(lon: number, lat: number): Vec2 {
      return { x: (lon - origin.lon) * mPerLon, y: (lat - origin.lat) * DEG_TO_M_LAT };
    },
    toLonLat(x: number, y: number): { lon: number; lat: number } {
      return { lon: origin.lon + x / mPerLon, lat: origin.lat + y / DEG_TO_M_LAT };
    },
  };
}

function distance(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegment(p: Vec2, a: Vec2, b: Vec2): { t: number; point: Vec2; dist: number } {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 < 1e-12) {
    return { t: 0, point: { x: a.x, y: a.y }, dist: distance(p, a) };
  }
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  const point = { x: a.x + vx * t, y: a.y + vy * t };
  return { t, point, dist: distance(p, point) };
}

function cross(a: Vec2, b: Vec2, c: Vec2): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function properIntersection(
  a: Vec2,
  b: Vec2,
  c: Vec2,
  d: Vec2,
): { t: number; u: number } | null {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  const eps = 1e-9;
  if (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  ) {
    return { t: d3 / (d3 - d4), u: d1 / (d1 - d2) };
  }
  return null;
}

function ringSignedArea(ring: Vec2[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    sum += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  }
  return sum / 2;
}

function ringAreaM2(ring: Vec2[]): number {
  return Math.abs(ringSignedArea(ring));
}

function ringCentroid(ring: Vec2[]): Vec2 {
  let cx = 0;
  let cy = 0;
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const f = ring[j].x * ring[i].y - ring[i].x * ring[j].y;
    area += f;
    cx += (ring[j].x + ring[i].x) * f;
    cy += (ring[j].y + ring[i].y) * f;
  }
  if (Math.abs(area) < 1e-9) {
    let sx = 0;
    let sy = 0;
    for (const p of ring) {
      sx += p.x;
      sy += p.y;
    }
    return { x: sx / Math.max(1, ring.length), y: sy / Math.max(1, ring.length) };
  }
  return { x: cx / (3 * area), y: cy / (3 * area) };
}

function pointInRing(p: Vec2, ring: Vec2[]): boolean {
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

function pointInAnyRing(p: Vec2, rings: Vec2[][]): boolean {
  for (const ring of rings) {
    if (pointInRing(p, ring)) {
      return true;
    }
  }
  return false;
}

function asCoord(value: unknown): [number, number] | null {
  if (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  ) {
    return [value[0], value[1]];
  }
  return null;
}

function lineStringCoords(geometry: { type: string; coordinates: unknown }): [number, number][][] {
  if (geometry.type === "LineString") {
    const coords = geometry.coordinates;
    if (!Array.isArray(coords)) {
      return [];
    }
    const line = coords.map(asCoord).filter((p): p is [number, number] => p !== null);
    return line.length >= 2 ? [line] : [];
  }
  if (geometry.type === "MultiLineString") {
    const lines = geometry.coordinates;
    if (!Array.isArray(lines)) {
      return [];
    }
    const out: [number, number][][] = [];
    for (const rawLine of lines) {
      if (!Array.isArray(rawLine)) {
        continue;
      }
      const line = rawLine.map(asCoord).filter((p): p is [number, number] => p !== null);
      if (line.length >= 2) {
        out.push(line);
      }
    }
    return out;
  }
  return [];
}

function polygonOuterRings(geometry: {
  type: string;
  coordinates: unknown;
}): [number, number][][] {
  if (geometry.type === "Polygon") {
    const coords = geometry.coordinates;
    if (!Array.isArray(coords) || !Array.isArray(coords[0])) {
      return [];
    }
    const ring = (coords[0] as unknown[])
      .map(asCoord)
      .filter((p): p is [number, number] => p !== null);
    return ring.length >= 4 ? [ring] : [];
  }
  if (geometry.type === "MultiPolygon") {
    const coords = geometry.coordinates;
    if (!Array.isArray(coords)) {
      return [];
    }
    const rings: [number, number][][] = [];
    for (const poly of coords) {
      if (!Array.isArray(poly) || !Array.isArray(poly[0])) {
        continue;
      }
      const ring = (poly[0] as unknown[])
        .map(asCoord)
        .filter((p): p is [number, number] => p !== null);
      if (ring.length >= 4) {
        rings.push(ring);
      }
    }
    return rings;
  }
  return [];
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function classifyBuilding(properties: Record<string, unknown>): BuildingCategory {
  const name = readString(properties.name);
  const building = readString(properties.building).toLowerCase();
  if (/医院|医务|校医/.test(name) || building === "hospital" || building === "clinic") {
    return "medical";
  }
  if (/图书馆/.test(name) || building === "library") {
    return "library";
  }
  if (/食堂|餐厅|餐饮/.test(name) || building === "canteen") {
    return "canteen";
  }
  if (/体育馆|艺体|体育|运动|球馆|游泳/.test(name) || building.includes("sports")) {
    return "sports";
  }
  if (building === "dormitory" || /宿舍|公寓/.test(name)) {
    return "dormitory";
  }
  if (
    /教学|实验|实训|报告厅|文渊|文澜|文淙|文津|机电|信息|电气|化工|轻工|材料|计算|工程训练|行政|办公/.test(
      name,
    ) ||
    ["university", "school", "college", "faculty"].includes(building)
  ) {
    return "teaching";
  }
  if (/^([0-9]+|四|五|六|七|八|九|十|十一|十二|十三|十四|十五|十六|十七|十八|十九|二十)[号#]?楼$/.test(name)) {
    return "dormitory";
  }
  return "other";
}

function defaultLevels(category: BuildingCategory): number {
  switch (category) {
    case "teaching":
      return 5;
    case "library":
      return 5;
    case "dormitory":
      return 6;
    case "canteen":
      return 3;
    case "sports":
      return 2;
    case "medical":
      return 2;
    default:
      return 2;
  }
}

function readLevels(properties: Record<string, unknown>, category: BuildingCategory): number {
  const raw = properties["building:levels"];
  const parsed = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed >= 1) {
    return Math.max(1, Math.min(12, Math.round(parsed)));
  }
  return defaultLevels(category);
}

interface NodeIndexEntry {
  id: string;
  x: number;
  y: number;
  lon: number;
  lat: number;
}

class SpatialNodeIndex {
  private readonly grid = new Map<string, NodeIndexEntry[]>();
  private readonly entries: NodeIndexEntry[] = [];
  private readonly tolerance: number;
  private readonly projector: Projector;
  private readonly layer: GraphLayer;
  private readonly kind: string;

  constructor(
    tolerance: number,
    projector: Projector,
    layer: GraphLayer,
    kind: string,
  ) {
    this.tolerance = tolerance;
    this.projector = projector;
    this.layer = layer;
    this.kind = kind;
  }

  getOrCreate(p: Vec2): string {
    const cellX = Math.floor(p.x / this.tolerance);
    const cellY = Math.floor(p.y / this.tolerance);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const bucket = this.grid.get(`${cellX + dx},${cellY + dy}`);
        if (!bucket) {
          continue;
        }
        for (const entry of bucket) {
          if (Math.hypot(entry.x - p.x, entry.y - p.y) <= this.tolerance) {
            return entry.id;
          }
        }
      }
    }
    const id = `out_${this.entries.length}`;
    const { lon, lat } = this.projector.toLonLat(p.x, p.y);
    const entry: NodeIndexEntry = { id, x: p.x, y: p.y, lon, lat };
    this.entries.push(entry);
    const key = `${cellX},${cellY}`;
    const bucket = this.grid.get(key);
    if (bucket) {
      bucket.push(entry);
    } else {
      this.grid.set(key, [entry]);
    }
    return id;
  }

  all(): NodeIndexEntry[] {
    return this.entries;
  }
}

interface RoadSegment {
  road: RawRoad;
  a: Vec2;
  b: Vec2;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  ts: number[];
}

interface RawRoad {
  index: number;
  id: string;
  highway: string;
  name: string;
  points: Vec2[];
}

interface RawBuilding {
  id: string;
  name: string;
  named: boolean;
  buildingTag: string;
  shortName: string;
  zoneName: string;
  isPrimaryLandmark: boolean;
  isAuxiliary: boolean;
  category: BuildingCategory;
  levels: number;
  footprint: Vec2[];
  centroid: Vec2;
  areaM2: number;
}

interface RawLeisure {
  id: string;
  name: string;
  category: string;
  ring: Vec2[];
  centroid: Vec2;
  areaM2: number;
}

interface RawEntrance {
  lon: number;
  lat: number;
  x: number;
  y: number;
}

function bboxOfFeatures(features: CampusGeoFeature[]): {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
} {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) {
      return;
    }
    if (typeof value[0] === "number" && typeof value[1] === "number") {
      minLon = Math.min(minLon, value[0]);
      maxLon = Math.max(maxLon, value[0]);
      minLat = Math.min(minLat, value[1]);
      maxLat = Math.max(maxLat, value[1]);
      return;
    }
    for (const child of value) {
      visit(child);
    }
  };
  for (const feature of features) {
    visit(feature.geometry.coordinates);
  }
  if (!Number.isFinite(minLon)) {
    return { minLon: 0, minLat: 0, maxLon: 0, maxLat: 0 };
  }
  return { minLon, minLat, maxLon, maxLat };
}

function resolveOptions(
  geojson: CampusGeoJson,
  options: CampusGraphOptions,
): Required<CampusGraphOptions> {
  const bbox = geojson.bbox && geojson.bbox.length >= 4
    ? { minLon: geojson.bbox[0], minLat: geojson.bbox[1], maxLon: geojson.bbox[2], maxLat: geojson.bbox[3] }
    : bboxOfFeatures(geojson.features);
  const origin = options.origin ?? {
    lon: (bbox.minLon + bbox.maxLon) / 2,
    lat: (bbox.minLat + bbox.maxLat) / 2,
  };
  const elevatorWaitSec = Math.max(45, Math.min(90, options.elevatorWaitSec ?? 67.5));
  return {
    origin,
    walkSpeedMps: options.walkSpeedMps ?? 1.5,
    snapToleranceM: options.snapToleranceM ?? 1,
    floorHeightM: options.floorHeightM ?? 3.5,
    stairUpSecPerFloor: options.stairUpSecPerFloor ?? 18,
    stairDownSecPerFloor: options.stairDownSecPerFloor ?? 12,
    elevatorWaitSec,
    elevatorTravelSecPerFloor: options.elevatorTravelSecPerFloor ?? 5,
    portalDelaySec: options.portalDelaySec ?? 4,
    includeElevators: options.includeElevators ?? true,
    bridgeMaxDistanceM: Math.min(MAX_CONNECTOR_LENGTH_M, options.bridgeMaxDistanceM ?? MAX_CONNECTOR_LENGTH_M),
    bridgeTargetSharePct: options.bridgeTargetSharePct ?? 95.5,
  };
}

function addEdge(
  graphEdges: CampusGraphEdge[],
  adjacency: Map<string, CampusGraphEdge[]>,
  edge: CampusGraphEdge,
): void {
  graphEdges.push(edge);
  const outgoing = adjacency.get(edge.src);
  if (outgoing) {
    outgoing.push(edge);
  } else {
    adjacency.set(edge.src, [edge]);
  }
}

function addBidirectional(
  graphEdges: CampusGraphEdge[],
  adjacency: Map<string, CampusGraphEdge[]>,
  src: string,
  dst: string,
  costSec: number,
  lengthM: number,
  kind: string,
  layer: GraphLayer,
  exposed: boolean,
  extra: Partial<CampusGraphEdge> = {},
): void {
  addEdge(graphEdges, adjacency, {
    src,
    dst,
    costSec,
    lengthM,
    kind,
    layer,
    exposed,
    ...extra,
  });
  addEdge(graphEdges, adjacency, {
    src: dst,
    dst: src,
    costSec,
    lengthM,
    kind,
    layer,
    exposed,
    ...extra,
  });
}

function computeOutdoorConnectivity(
  outdoorNodeIds: Iterable<string>,
  outdoorEdges: { a: string; b: string; lengthM: number }[],
): OutdoorConnectivity {
  const nodes = new Set<string>(outdoorNodeIds);
  const adjacency = new Map<string, string[]>();
  const edgeLength = new Map<string, number>();
  for (const nodeId of nodes) {
    adjacency.set(nodeId, []);
  }
  for (const edge of outdoorEdges) {
    if (!nodes.has(edge.a) || !nodes.has(edge.b)) {
      continue;
    }
    adjacency.get(edge.a)!.push(edge.b);
    adjacency.get(edge.b)!.push(edge.a);
    const key = edge.a < edge.b ? `${edge.a}|${edge.b}` : `${edge.b}|${edge.a}`;
    edgeLength.set(key, (edgeLength.get(key) ?? 0) + edge.lengthM);
  }
  const seen = new Set<string>();
  const components: { nodes: number; lengthM: number }[] = [];
  for (const nodeId of nodes) {
    if (seen.has(nodeId)) {
      continue;
    }
    const stack = [nodeId];
    seen.add(nodeId);
    let nodeCount = 0;
    const memberIds: string[] = [];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      nodeCount += 1;
      memberIds.push(current);
      for (const next of adjacency.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    const memberSet = new Set(memberIds);
    let lengthM = 0;
    for (const [key, len] of edgeLength) {
      const [a, b] = key.split("|");
      if (memberSet.has(a) && memberSet.has(b)) {
        lengthM += len;
      }
    }
    components.push({ nodes: nodeCount, lengthM });
  }
  components.sort((a, b) => b.nodes - a.nodes || b.lengthM - a.lengthM);
  const totalNodes = nodes.size;
  const totalLength = components.reduce((sum, c) => sum + c.lengthM, 0);
  const largest = components[0] ?? { nodes: 0, lengthM: 0 };
  return {
    nodeCount: totalNodes,
    edgeCount: outdoorEdges.length,
    componentCount: components.length,
    largestComponentNodes: largest.nodes,
    largestComponentSharePct: totalNodes > 0 ? (largest.nodes / totalNodes) * 100 : 0,
    largestComponentLengthM: largest.lengthM,
    largestComponentLengthSharePct: totalLength > 0 ? (largest.lengthM / totalLength) * 100 : 0,
    totalLengthM: totalLength,
  };
}

function edgeCostWithFriction(edge: CampusGraphEdge, friction: FrictionConfig): number {
  let cost = edge.costSec;
  if (edge.exposed && friction.weather === "rain_snow") {
    // 雨雪湿滑：室外奔跑速度衰减 25% => 耗时 / 0.75
    cost /= 0.75;
  }
  if (edge.kind === "stair_up" || edge.kind === "stair_down") {
    cost *= friction.stairCongestionFactor;
    if (friction.weather === "rain_snow") {
      cost *= friction.stairSlipFactor;
    }
  }
  return cost;
}

export function campusEdgeCost(edge: CampusGraphEdge, friction: FrictionConfig = DEFAULT_FRICTION): number {
  return edgeCostWithFriction(edge, friction);
}

export function buildCampusGraph(
  geojson: CampusGeoJson,
  options: CampusGraphOptions = {},
): CampusGraph {
  const opts = resolveOptions(geojson, options);
  const projector = makeProjector(opts.origin);
  const nodes = new Map<string, CampusGraphNode>();
  const edges: CampusGraphEdge[] = [];
  const adjacency = new Map<string, CampusGraphEdge[]>();
  const addNode = (node: CampusGraphNode): void => {
    nodes.set(node.id, node);
    if (!adjacency.has(node.id)) {
      adjacency.set(node.id, []);
    }
  };

  const rawBuildings: RawBuilding[] = [];
  const rawRoads: RawRoad[] = [];
  const rawBarriers: Vec2[][] = [];
  const rawWaterRings: Vec2[][] = [];
  const rawLeisure: RawLeisure[] = [];
  const rawEntrances: RawEntrance[] = [];

  let buildingSeq = 0;
  let roadSeq = 0;
  let leisureSeq = 0;

  for (const feature of geojson.features) {
    const properties = feature.properties ?? {};
    const buildingTag = properties.building;
    if (typeof buildingTag === "string" && buildingTag !== "no") {
      const outerRings = polygonOuterRings(feature.geometry);
      if (outerRings.length === 0) {
        continue;
      }
      let bestRing: Vec2[] = [];
      let bestArea = -1;
      for (const ringLonLat of outerRings) {
        const ring = ringLonLat.map(([lon, lat]) => projector.toXY(lon, lat));
        const area = ringAreaM2(ring);
        if (area > bestArea) {
          bestArea = area;
          bestRing = ring;
        }
      }
      if (bestRing.length < 4) {
        continue;
      }
      const category = classifyBuilding(properties);
      const levels = readLevels(properties, category);
      const centroid = ringCentroid(bestRing);
      const osmId = properties.osm_id;
      const id = `b_${osmId ?? buildingSeq}`;
      buildingSeq += 1;
      const rawName = readString(properties.name).trim();
      rawBuildings.push({
        id,
        name: rawName || `建筑 ${buildingSeq}`,
        named: rawName.length > 0 && !isPlaceholderBuildingName(rawName),
        buildingTag: readString(properties.building).toLowerCase(),
        shortName: "",
        zoneName: "",
        isPrimaryLandmark: false,
        isAuxiliary: false,
        category,
        levels,
        footprint: bestRing,
        centroid,
        areaM2: bestArea,
      });
      continue;
    }

    const highway = readString(properties.highway);
    if (highway) {
      const lines = lineStringCoords(feature.geometry);
      for (const line of lines) {
        const points = line.map(([lon, lat]) => projector.toXY(lon, lat));
        if (points.length < 2) {
          continue;
        }
        const osmId = properties.osm_id;
        rawRoads.push({
          index: roadSeq,
          id: `way_${osmId ?? roadSeq}`,
          highway,
          name: readString(properties.name),
          points,
        });
        roadSeq += 1;
      }
      continue;
    }

    const barrier = readString(properties.barrier);
    if (barrier) {
      const lines = lineStringCoords(feature.geometry);
      for (const line of lines) {
        const points = line.map(([lon, lat]) => projector.toXY(lon, lat));
        if (points.length >= 2) {
          rawBarriers.push(points);
        }
      }
      if (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon") {
        for (const ringLonLat of polygonOuterRings(feature.geometry)) {
          const ring = ringLonLat.map(([lon, lat]) => projector.toXY(lon, lat));
          if (ring.length >= 4) {
            rawBarriers.push([...ring, ring[0]]);
          }
        }
      }
      continue;
    }

    if (properties.natural === "water") {
      for (const ringLonLat of polygonOuterRings(feature.geometry)) {
        const ring = ringLonLat.map(([lon, lat]) => projector.toXY(lon, lat));
        if (ring.length >= 4) {
          rawWaterRings.push(ring);
        }
      }
      continue;
    }

    const leisure = readString(properties.leisure);
    if (leisure) {
      const outerRings = polygonOuterRings(feature.geometry);
      if (outerRings.length > 0) {
        let bestRing: Vec2[] = [];
        let bestArea = -1;
        for (const ringLonLat of outerRings) {
          const ring = ringLonLat.map(([lon, lat]) => projector.toXY(lon, lat));
          const area = ringAreaM2(ring);
          if (area > bestArea) {
            bestArea = area;
            bestRing = ring;
          }
        }
        if (bestRing.length >= 4) {
          const centroid = ringCentroid(bestRing);
          const centroidLonLat = projector.toLonLat(centroid.x, centroid.y);
          const osmId = properties.osm_id !== undefined ? String(properties.osm_id) : undefined;
          const sport = readString(properties.sport);
          const givenName = readString(properties.name);
          rawLeisure.push({
            id: `leisure_${properties.osm_id ?? leisureSeq}`,
            name:
              givenName ||
              leisureZoneDisplayName({
                osmId,
                sport,
                category: leisure,
                areaM2: bestArea,
                lon: centroidLonLat.lon,
                lat: centroidLonLat.lat,
              }),
            category: leisure,
            ring: bestRing,
            centroid,
            areaM2: bestArea,
          });
          leisureSeq += 1;
        }
      }
      continue;
    }

    if (properties.entrance && feature.geometry.type === "Point") {
      const coord = asCoord(feature.geometry.coordinates);
      if (coord) {
        const [lon, lat] = coord;
        const xy = projector.toXY(lon, lat);
        rawEntrances.push({ lon, lat, x: xy.x, y: xy.y });
      }
    }
  }

  // 清洗占位名：为核心教学/宿舍/场馆补全分区中文名，标记地标与极小配楼。
  const identities = assignBuildingIdentities(
    rawBuildings.map((item) => ({
      id: item.id,
      name: item.name,
      named: item.named,
      category: item.category,
      levels: item.levels,
      areaM2: item.areaM2,
      centroid: item.centroid,
      buildingTag: item.buildingTag,
    })),
  );
  rawBuildings.forEach((item, index) => {
    const identity = identities[index];
    item.name = identity.name;
    item.shortName = identity.shortName;
    item.zoneName = identity.zoneName;
    item.isPrimaryLandmark = identity.isPrimaryLandmark;
    item.isAuxiliary = identity.isAuxiliary;
  });

  // ---------- 室外层：道路折线在交点 / 丁字口 / 水体边界切分 ----------
  const segments: RoadSegment[] = [];
  for (const road of rawRoads) {
    for (let i = 1; i < road.points.length; i += 1) {
      const a = road.points[i - 1];
      const b = road.points[i];
      if (distance(a, b) < 0.02) {
        continue;
      }
      segments.push({
        road,
        a,
        b,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
        ts: [0, 1],
      });
    }
  }

  const tol = opts.snapToleranceM;
  const barrierSegments: { a: Vec2; b: Vec2; minX: number; maxX: number; minY: number; maxY: number }[] =
    [];
  for (const barrier of rawBarriers) {
    for (let i = 1; i < barrier.length; i += 1) {
      const a = barrier[i - 1];
      const b = barrier[i];
      barrierSegments.push({
        a,
        b,
        minX: Math.min(a.x, b.x) - tol,
        maxX: Math.max(a.x, b.x) + tol,
        minY: Math.min(a.y, b.y) - tol,
        maxY: Math.max(a.y, b.y) + tol,
      });
    }
  }

  const waterSegments: { a: Vec2; b: Vec2; minX: number; maxX: number; minY: number; maxY: number }[] =
    [];
  for (const ring of rawWaterRings) {
    for (let i = 1; i < ring.length; i += 1) {
      const a = ring[i - 1];
      const b = ring[i];
      waterSegments.push({
        a,
        b,
        minX: Math.min(a.x, b.x) - tol,
        maxX: Math.max(a.x, b.x) + tol,
        minY: Math.min(a.y, b.y) - tol,
        maxY: Math.max(a.y, b.y) + tol,
      });
    }
  }

  // 道路-道路交点 / 丁字口
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    for (let j = i + 1; j < segments.length; j += 1) {
      const o = segments[j];
      if (
        s.maxX + tol < o.minX ||
        o.maxX + tol < s.minX ||
        s.maxY + tol < o.minY ||
        o.maxY + tol < s.minY
      ) {
        continue;
      }
      const hit = properIntersection(s.a, s.b, o.a, o.b);
      if (hit) {
        s.ts.push(hit.t);
        o.ts.push(hit.u);
        continue;
      }
      const candidates: [Vec2, RoadSegment, RoadSegment][] = [
        [s.a, s, o],
        [s.b, s, o],
        [o.a, o, s],
        [o.b, o, s],
      ];
      for (const [point, owner, other] of candidates) {
        void owner;
        const proj = pointToSegment(point, other.a, other.b);
        if (proj.dist <= tol && proj.t > 1e-6 && proj.t < 1 - 1e-6) {
          other.ts.push(proj.t);
        }
      }
    }
  }

  // 道路-水体边界交点（水体边界作为切分点，内部子段随后丢弃）
  for (const s of segments) {
    for (const w of waterSegments) {
      if (
        s.maxX + tol < w.minX ||
        w.maxX + tol < s.minX ||
        s.maxY + tol < w.minY ||
        w.maxY + tol < s.minY
      ) {
        continue;
      }
      const hit = properIntersection(s.a, s.b, w.a, w.b);
      if (hit && hit.t > 1e-6 && hit.t < 1 - 1e-6) {
        s.ts.push(hit.t);
      }
      for (const [point, owner] of [
        [w.a, s],
        [w.b, s],
      ] as [Vec2, RoadSegment][]) {
        void owner;
        const proj = pointToSegment(point, s.a, s.b);
        if (proj.dist <= tol && proj.t > 1e-6 && proj.t < 1 - 1e-6) {
          s.ts.push(proj.t);
        }
      }
    }
  }

  const crossesBarrier = (a: Vec2, b: Vec2): boolean => {
    const minX = Math.min(a.x, b.x) - tol;
    const maxX = Math.max(a.x, b.x) + tol;
    const minY = Math.min(a.y, b.y) - tol;
    const maxY = Math.max(a.y, b.y) + tol;
    for (const barrier of barrierSegments) {
      if (maxX < barrier.minX || barrier.maxX < minX || maxY < barrier.minY || barrier.maxY < minY) {
        continue;
      }
      if (properIntersection(a, b, barrier.a, barrier.b)) {
        return true;
      }
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pointToSegment(mid, barrier.a, barrier.b).dist <= tol * 0.5) {
        return true;
      }
    }
    return false;
  };

  const nodeIndex = new SpatialNodeIndex(tol, projector, "outdoor", "road");
  const outdoorEdges: { a: string; b: string; lengthM: number }[] = [];
  const outdoorEdgeGeometry: { aId: string; bId: string; a: Vec2; b: Vec2; highway: string }[] = [];
  const outdoorNodeIds = new Set<string>();

  for (const segment of segments) {
    const ts = [...segment.ts].sort((x, y) => x - y);
    const unique: number[] = [];
    for (const t of ts) {
      if (!unique.length || t - unique[unique.length - 1] > 1e-6) {
        unique.push(Math.max(0, Math.min(1, t)));
      }
    }
    for (let k = 0; k < unique.length - 1; k += 1) {
      const t0 = unique[k];
      const t1 = unique[k + 1];
      if (t1 - t0 < 1e-6) {
        continue;
      }
      const a = {
        x: segment.a.x + (segment.b.x - segment.a.x) * t0,
        y: segment.a.y + (segment.b.y - segment.a.y) * t0,
      };
      const b = {
        x: segment.a.x + (segment.b.x - segment.a.x) * t1,
        y: segment.a.y + (segment.b.y - segment.a.y) * t1,
      };
      const lengthM = distance(a, b);
      if (lengthM < 0.05) {
        continue;
      }
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (pointInAnyRing(mid, rawWaterRings)) {
        continue;
      }
      if (crossesBarrier(a, b)) {
        continue;
      }
      const aId = nodeIndex.getOrCreate(a);
      const bId = nodeIndex.getOrCreate(b);
      if (aId === bId) {
        continue;
      }
      outdoorNodeIds.add(aId);
      outdoorNodeIds.add(bId);
      const costSec = lengthM / opts.walkSpeedMps;
      addBidirectional(edges, adjacency, aId, bId, costSec, lengthM, segment.road.highway, "outdoor", true, {
        highway: segment.road.highway,
      });
      outdoorEdges.push({ a: aId, b: bId, lengthM });
      outdoorEdgeGeometry.push({ aId, bId, a, b, highway: segment.road.highway });
    }
  }

  // ---------- 合规近邻桥接：修补孤立连通分量（不穿越围墙 / 水体） ----------
  const coordinates = new Map<string, Vec2>();
  for (const entry of nodeIndex.all()) {
    coordinates.set(entry.id, { x: entry.x, y: entry.y });
  }
  const totalOutdoorNodes = outdoorNodeIds.size;
  const computeComponents = (): {
    compOf: Map<string, number>;
    compNodes: string[][];
  } => {
    const localAdj = new Map<string, string[]>();
    for (const id of outdoorNodeIds) {
      localAdj.set(id, []);
    }
    for (const edge of outdoorEdges) {
      localAdj.get(edge.a)?.push(edge.b);
      localAdj.get(edge.b)?.push(edge.a);
    }
    const compOf = new Map<string, number>();
    const compNodes: string[][] = [];
    const sortedIds = [...outdoorNodeIds].sort();
    for (const id of sortedIds) {
      if (compOf.has(id)) {
        continue;
      }
      const compId = compNodes.length;
      const members: string[] = [];
      const stack = [id];
      compOf.set(id, compId);
      while (stack.length > 0) {
        const current = stack.pop() as string;
        members.push(current);
        for (const next of localAdj.get(current) ?? []) {
          if (!compOf.has(next)) {
            compOf.set(next, compId);
            stack.push(next);
          }
        }
      }
      members.sort();
      compNodes.push(members);
    }
    return { compOf, compNodes };
  };
  const beforeComponents = computeComponents();
  const componentsBefore = beforeComponents.compNodes.length;

  const isCompliantBridge = (a: Vec2, b: Vec2): boolean => {
    if (pointInAnyRing(a, rawWaterRings) || pointInAnyRing(b, rawWaterRings)) {
      return false;
    }
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (pointInAnyRing(mid, rawWaterRings)) {
      return false;
    }
    const minX = Math.min(a.x, b.x) - tol;
    const maxX = Math.max(a.x, b.x) + tol;
    const minY = Math.min(a.y, b.y) - tol;
    const maxY = Math.max(a.y, b.y) + tol;
    for (const barrier of barrierSegments) {
      if (maxX < barrier.minX || barrier.maxX < minX || maxY < barrier.minY || barrier.maxY < minY) {
        continue;
      }
      if (properIntersection(a, b, barrier.a, barrier.b)) {
        return false;
      }
    }
    for (const water of waterSegments) {
      if (maxX < water.minX || water.maxX < minX || maxY < water.minY || water.maxY < minY) {
        continue;
      }
      if (properIntersection(a, b, water.a, water.b)) {
        return false;
      }
    }
    return true;
  };

  const bridgeLimitBase = Math.min(MAX_CONNECTOR_LENGTH_M, Math.max(0, opts.bridgeMaxDistanceM));
  const buildBridgeCandidates = (): {
    compA: number;
    compB: number;
    aId: string;
    bId: string;
    lengthM: number;
  }[] => {
    const bestByPair = new Map<string, { compA: number; compB: number; aId: string; bId: string; lengthM: number }>();
    const ids = [...outdoorNodeIds].sort();
    const maxSearch = bridgeLimitBase;
    for (let i = 0; i < ids.length; i += 1) {
      const aId = ids[i];
      const a = coordinates.get(aId);
      const ca = beforeComponents.compOf.get(aId);
      if (!a || ca === undefined) continue;
      for (let j = i + 1; j < ids.length; j += 1) {
        const bId = ids[j];
        const cb = beforeComponents.compOf.get(bId);
        if (cb === undefined || cb === ca) continue;
        const b = coordinates.get(bId);
        if (!b) continue;
        const dx = b.x - a.x;
        if (Math.abs(dx) > maxSearch) continue;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist > maxSearch || dist < 0.05) continue;
        const lo = Math.min(ca, cb);
        const hi = Math.max(ca, cb);
        const key = `${lo}|${hi}`;
        const prev = bestByPair.get(key);
        if (prev && dist >= prev.lengthM) continue;
        if (!isCompliantBridge(a, b)) continue;
        bestByPair.set(
          key,
          ca < cb
            ? { compA: ca, compB: cb, aId, bId, lengthM: dist }
            : { compA: cb, compB: ca, aId: bId, bId: aId, lengthM: dist },
        );
      }
    }
    return [...bestByPair.values()].sort(
      (x, y) =>
        x.lengthM - y.lengthM ||
        x.compA - y.compA ||
        x.compB - y.compB ||
        x.aId.localeCompare(y.aId) ||
        x.bId.localeCompare(y.bId),
    );
  };
  const bridgeCandidates = buildBridgeCandidates();
  const dsuParent = beforeComponents.compNodes.map((_, index) => index);
  const dsuSize = beforeComponents.compNodes.map((members) => members.length);
  const dsuFind = (x: number): number => {
    let root = x;
    while (dsuParent[root] !== root) root = dsuParent[root];
    let cursor = x;
    while (dsuParent[cursor] !== root) {
      const next = dsuParent[cursor];
      dsuParent[cursor] = root;
      cursor = next;
    }
    return root;
  };
  const mainComponentRoot = (): number => {
    let bestRoot = 0;
    let bestSize = -1;
    for (let i = 0; i < dsuParent.length; i += 1) {
      if (dsuFind(i) !== i) continue;
      if (dsuSize[i] > bestSize || (dsuSize[i] === bestSize && i < bestRoot)) {
        bestSize = dsuSize[i];
        bestRoot = i;
      }
    }
    return bestRoot;
  };
  const bridges: OutdoorBridgeRecord[] = [];
  const allBridgeEdges: CampusGraphEdge[] = [];
  const bridgeRelaxedFlags: boolean[] = [];
  const acceptBridge = (candidate: { aId: string; bId: string; lengthM: number }, relaxed: boolean): void => {
    const costSec = candidate.lengthM / opts.walkSpeedMps;
    addBidirectional(edges, adjacency, candidate.aId, candidate.bId, costSec, candidate.lengthM, "connector_footway", "outdoor", true, {
      highway: "footway",
    });
    outdoorEdges.push({ a: candidate.aId, b: candidate.bId, lengthM: candidate.lengthM });
    outdoorNodeIds.add(candidate.aId);
    outdoorNodeIds.add(candidate.bId);
    bridges.push({ src: candidate.aId, dst: candidate.bId, lengthM: candidate.lengthM, relaxed });
    bridgeRelaxedFlags.push(relaxed);
    allBridgeEdges.push(
      ...edges.slice(edges.length - 2),
    );
  };
  const targetSharePct = opts.bridgeTargetSharePct;
  let longestAccepted = 0;
  for (const candidate of bridgeCandidates) {
    if (candidate.lengthM > bridgeLimitBase + 1e-9) continue;
    const rootA = dsuFind(candidate.compA);
    const rootB = dsuFind(candidate.compB);
    if (rootA === rootB) continue;
    const main = mainComponentRoot();
    // 只合并“至少一端已在主分量”的分量，避免孤立分量之间形成脱离主网的闭环。
    if (rootA !== main && rootB !== main) continue;
    dsuParent[rootB] = rootA;
    dsuSize[rootA] += dsuSize[rootB];
    longestAccepted = Math.max(longestAccepted, candidate.lengthM);
    acceptBridge(candidate, false);
  }
  void allBridgeEdges;
  void bridgeRelaxedFlags;
  const afterComponents = computeComponents();
  const outdoorBridging: OutdoorBridgingStats = {
    componentsBefore,
    componentsAfter: afterComponents.compNodes.length,
    bridgeCount: bridges.length,
    bridgeEdgeCount: bridges.length * 2,
    bridgedComponentCount: Math.max(0, componentsBefore - afterComponents.compNodes.length),
    maxBridgeLimitM: bridgeLimitBase,
    maxBridgeLengthM: Number(longestAccepted.toFixed(2)),
    effectiveMaxBridgeLimitM: bridges.length ? Math.max(bridgeLimitBase, longestAccepted) : bridgeLimitBase,
    relaxedBridgeCount: bridges.filter((bridge) => bridge.relaxed).length,
    bridgeLengthTotalM: Number(bridges.reduce((sum, bridge) => sum + bridge.lengthM, 0).toFixed(2)),
    targetSharePct,
    bridges: bridges.map((bridge) => ({ ...bridge, lengthM: Number(bridge.lengthM.toFixed(2)) })),
  };

  const outdoorConnectivity = computeOutdoorConnectivity(outdoorNodeIds, outdoorEdges);
  // 最大连通分量外、35m 内又无合规桥接的边缘点：显式标记 osm_data_gap。
  const mainComponentNodes = new Set<string>();
  {
    const localAdj = new Map<string, string[]>();
    for (const id of outdoorNodeIds) localAdj.set(id, []);
    for (const edge of outdoorEdges) {
      localAdj.get(edge.a)?.push(edge.b);
      localAdj.get(edge.b)?.push(edge.a);
    }
    // 由最大连通分量的起点（最小 id）做 BFS。
    const sorted = [...outdoorNodeIds].sort();
    const compOf = new Map<string, number>();
    let largestMembers: string[] = [];
    for (const start of sorted) {
      if (compOf.has(start)) continue;
      const members: string[] = [];
      const stack = [start];
      compOf.set(start, members.length);
      while (stack.length) {
        const current = stack.pop() as string;
        members.push(current);
        for (const next of localAdj.get(current) ?? []) {
          if (!compOf.has(next)) {
            compOf.set(next, 0);
            stack.push(next);
          }
        }
      }
      if (members.length > largestMembers.length) largestMembers = members;
    }
    for (const id of largestMembers) mainComponentNodes.add(id);
  }

  // 室外节点写入节点表
  for (const entry of nodeIndex.all()) {
    if (!outdoorNodeIds.has(entry.id)) {
      continue;
    }
    addNode({
      id: entry.id,
      layer: "outdoor",
      x: entry.x,
      y: entry.y,
      z: 0,
      lon: entry.lon,
      lat: entry.lat,
      kind: "road_node",
      connectivityStatus: mainComponentNodes.has(entry.id) ? "connected" : "osm_data_gap",
    });
  }

  // ---------- 室内层 + 门户层 ----------
  const buildings: CompiledBuilding[] = [];
  const candidates: CampusAedCandidate[] = [];
  const candidateSeen = new Set<string>();
  const addCandidate = (candidate: CampusAedCandidate): void => {
    if (candidateSeen.has(candidate.nodeId)) {
      return;
    }
    candidateSeen.add(candidate.nodeId);
    candidates.push(candidate);
  };

  const nearestOutdoorEdge = (
    p: Vec2,
  ): { edge: { aId: string; bId: string; a: Vec2; b: Vec2; highway: string }; t: number; point: Vec2; dist: number } | null => {
    let best:
      | { edge: { aId: string; bId: string; a: Vec2; b: Vec2; highway: string }; t: number; point: Vec2; dist: number }
      | null = null;
    for (const edge of outdoorEdgeGeometry) {
      const proj = pointToSegment(p, edge.a, edge.b);
      if (!best || proj.dist < best.dist) {
        best = { edge, t: proj.t, point: proj.point, dist: proj.dist };
      }
    }
    return best;
  };

  // 先为每栋楼生成参数化骨架
  interface BuildingSkeleton {
    building: RawBuilding;
    axisA: Vec2;
    axisB: Vec2;
    axisMid: Vec2;
    halfCorridorM: number;
    groundNodeIds: { a: string; mid: string; b: string };
    floorNodeId(floor: number, slot: "a" | "mid" | "b" | "ca" | "cb"): string;
  }

  const skeletons: BuildingSkeleton[] = [];

  for (const building of rawBuildings) {
    const footprint = building.footprint;
    // PCA 主轴（确定多边形中轴线方向）
    let meanX = 0;
    let meanY = 0;
    for (const p of footprint) {
      meanX += p.x;
      meanY += p.y;
    }
    meanX /= footprint.length;
    meanY /= footprint.length;
    let covXX = 0;
    let covXY = 0;
    let covYY = 0;
    for (const p of footprint) {
      const dx = p.x - meanX;
      const dy = p.y - meanY;
      covXX += dx * dx;
      covXY += dx * dy;
      covYY += dy * dy;
    }
    const angle = 0.5 * Math.atan2(2 * covXY, covXX - covYY);
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const vx = -uy;
    const vy = ux;
    let tMin = Infinity;
    let tMax = -Infinity;
    let sMin = Infinity;
    let sMax = -Infinity;
    for (const p of footprint) {
      const t = p.x * ux + p.y * uy;
      const s = p.x * vx + p.y * vy;
      tMin = Math.min(tMin, t);
      tMax = Math.max(tMax, t);
      sMin = Math.min(sMin, s);
      sMax = Math.max(sMax, s);
    }
    const extent = Math.max(0, tMax - tMin);
    const margin = Math.min(Math.max(extent * 0.12, 0.5), Math.max(0, extent / 2 - 0.5));
    const sMid = (sMin + sMax) / 2;
    const tA = tMin + margin;
    const tB = tMax - margin;
    const toXY = (t: number, s: number): Vec2 => ({ x: t * ux + s * vx, y: t * uy + s * vy });
    const axisA = toXY(tA, sMid);
    const axisB = toXY(tB, sMid);
    const axisMid = { x: (axisA.x + axisB.x) / 2, y: (axisA.y + axisB.y) / 2 };
    const halfCorridorM = Math.max(0.2, distance(axisA, axisB) / 2);
    const floorNodeId = (floor: number, slot: "a" | "mid" | "b" | "ca" | "cb"): string =>
      `${building.id}_f${floor}_${slot}`;
    const levels = building.levels;

    for (let floor = 1; floor <= levels; floor += 1) {
      const z = (floor - 1) * opts.floorHeightM;
      const points: [string, Vec2, string][] = [
        [floorNodeId(floor, "a"), axisA, "corridor_end"],
        [floorNodeId(floor, "mid"), axisMid, "corridor_mid"],
        [floorNodeId(floor, "b"), axisB, "corridor_end"],
      ];
      for (const [nodeId, point, kind] of points) {
        const { lon, lat } = projector.toLonLat(point.x, point.y);
        addNode({
          id: nodeId,
          layer: "indoor",
          x: point.x,
          y: point.y,
          z,
          lon,
          lat,
          kind,
          buildingId: building.id,
          floor,
        });
      }
      const corridorCost = halfCorridorM / opts.walkSpeedMps;
      addBidirectional(
        edges,
        adjacency,
        floorNodeId(floor, "a"),
        floorNodeId(floor, "mid"),
        corridorCost,
        halfCorridorM,
        "corridor",
        "indoor",
        false,
        { buildingId: building.id, floor },
      );
      addBidirectional(
        edges,
        adjacency,
        floorNodeId(floor, "mid"),
        floorNodeId(floor, "b"),
        corridorCost,
        halfCorridorM,
        "corridor",
        "indoor",
        false,
        { buildingId: building.id, floor },
      );
    }

    // 两端楼梯井
    for (let floor = 1; floor < levels; floor += 1) {
      for (const slot of ["a", "b"] as const) {
        const lower = floorNodeId(floor, slot);
        const upper = floorNodeId(floor + 1, slot);
        addEdge(edges, adjacency, {
          src: lower,
          dst: upper,
          costSec: opts.stairUpSecPerFloor,
          lengthM: opts.floorHeightM,
          kind: "stair_up",
          layer: "vertical",
          exposed: false,
          buildingId: building.id,
          floor,
        });
        addEdge(edges, adjacency, {
          src: upper,
          dst: lower,
          costSec: opts.stairDownSecPerFloor,
          lengthM: opts.floorHeightM,
          kind: "stair_down",
          layer: "vertical",
          exposed: false,
          buildingId: building.id,
          floor,
        });
      }
    }

    // 楼层中部楼梯井（真实教学楼 / 宿舍每 30–60m 即有一处疏散楼梯）：
    // 升级前室内骨架只在建筑两端 `a/b` 设楼梯，导致“1F 大厅有 AED，2F 中部出发却要走完整栋楼长廊到端部楼梯再折返”，
    // 同楼 2F<->1F 往返被走廊长度重复放大到 240s+。这里在楼层中轴两侧 ±10% 建筑长度（约 8–12m，门厅旁常见楼梯井）
    // 补建中部楼梯井与连接走廊，小建筑保底 5m 避免零距离瞬移，使同楼垂直取机按实际“中部走廊到最近楼梯井”计权。
    // 新边标记 legacyExcluded，legacy_v1 历史对照数值保持不变。
    const axisLength = distance(axisA, axisB);
    const halfAxisM = axisLength / 2;
    if (halfAxisM > 0.1) {
      const maxCoreOffset = halfAxisM * 0.55;
      const coreOffset = Math.min(
        maxCoreOffset,
        Math.max(Math.min(5, maxCoreOffset), Math.min(axisLength * 0.1, maxCoreOffset)),
      );
      const coreRatio = coreOffset / halfAxisM;
      const coreSlots: { slot: "ca" | "cb"; point: Vec2 }[] = [
        {
          slot: "ca",
          point: {
            x: axisMid.x + (axisA.x - axisMid.x) * coreRatio,
            y: axisMid.y + (axisA.y - axisMid.y) * coreRatio,
          },
        },
        {
          slot: "cb",
          point: {
            x: axisMid.x + (axisB.x - axisMid.x) * coreRatio,
            y: axisMid.y + (axisB.y - axisMid.y) * coreRatio,
          },
        },
      ];
      for (let floor = 1; floor <= levels; floor += 1) {
        const z = (floor - 1) * opts.floorHeightM;
        for (const core of coreSlots) {
          const nodeId = floorNodeId(floor, core.slot);
          const { lon, lat } = projector.toLonLat(core.point.x, core.point.y);
          addNode({
            id: nodeId,
            layer: "indoor",
            x: core.point.x,
            y: core.point.y,
            z,
            lon,
            lat,
            kind: "corridor_core",
            buildingId: building.id,
            floor,
          });
          addBidirectional(
            edges,
            adjacency,
            floorNodeId(floor, "mid"),
            nodeId,
            coreOffset / opts.walkSpeedMps,
            coreOffset,
            "corridor",
            "indoor",
            false,
            { buildingId: building.id, floor, legacyExcluded: true },
          );
        }
      }
      for (let floor = 1; floor < levels; floor += 1) {
        for (const core of coreSlots) {
          const lower = floorNodeId(floor, core.slot);
          const upper = floorNodeId(floor + 1, core.slot);
          addEdge(edges, adjacency, {
            src: lower,
            dst: upper,
            costSec: opts.stairUpSecPerFloor,
            lengthM: opts.floorHeightM,
            kind: "stair_up",
            layer: "vertical",
            exposed: false,
            buildingId: building.id,
            floor,
            legacyExcluded: true,
          });
          addEdge(edges, adjacency, {
            src: upper,
            dst: lower,
            costSec: opts.stairDownSecPerFloor,
            lengthM: opts.floorHeightM,
            kind: "stair_down",
            layer: "vertical",
            exposed: false,
            buildingId: building.id,
            floor,
            legacyExcluded: true,
          });
        }
      }
    }

    // 电梯期望等待：任意两层之间一次等待 + 按层运行
    if (opts.includeElevators && levels >= 3) {
      for (let from = 1; from <= levels; from += 1) {
        for (let to = 1; to <= levels; to += 1) {
          if (from === to) {
            continue;
          }
          const delta = Math.abs(to - from);
          const cost = opts.elevatorWaitSec + opts.elevatorTravelSecPerFloor * delta;
          addEdge(edges, adjacency, {
            src: floorNodeId(from, "mid"),
            dst: floorNodeId(to, "mid"),
            costSec: cost,
            lengthM: opts.floorHeightM * delta,
            kind: "elevator",
            layer: "vertical",
            exposed: false,
            buildingId: building.id,
            floor: from,
          });
        }
      }
    }

    skeletons.push({
      building,
      axisA,
      axisB,
      axisMid,
      halfCorridorM,
      groundNodeIds: {
        a: floorNodeId(1, "a"),
        mid: floorNodeId(1, "mid"),
        b: floorNodeId(1, "b"),
      },
      floorNodeId,
    });
  }

  // 将 OSM entrance 映射到最近建筑（点落在轮廓内或距轮廓 <= 10m）
  const entranceByBuilding = new Map<string, RawEntrance>();
  for (const entrance of rawEntrances) {
    let bestBuilding: RawBuilding | null = null;
    let bestDist = Infinity;
    let bestInside = false;
    for (const building of rawBuildings) {
      const inside = pointInRing(entrance, building.footprint);
      let edgeDist = Infinity;
      if (!inside) {
        for (let i = 1; i < building.footprint.length; i += 1) {
          const proj = pointToSegment(
            entrance,
            building.footprint[i - 1],
            building.footprint[i],
          );
          edgeDist = Math.min(edgeDist, proj.dist);
        }
      }
      const dist = inside ? 0 : edgeDist;
      if (dist < bestDist && (inside || dist <= 10)) {
        bestDist = dist;
        bestBuilding = building;
        bestInside = inside;
      }
    }
    if (bestBuilding && (bestInside || bestDist <= 10)) {
      const prev = entranceByBuilding.get(bestBuilding.id);
      if (!prev) {
        entranceByBuilding.set(bestBuilding.id, entrance);
      }
    }
  }

  // 门户接驳 + 室内 AED 候选
  for (const skeleton of skeletons) {
    const building = skeleton.building;
    const centroid = building.centroid;
    const nearest = nearestOutdoorEdge(centroid);
    const entrance = entranceByBuilding.get(building.id);
    const anchorPoint = entrance ? { x: entrance.x, y: entrance.y } : centroid;
    const nearestForAnchor = entrance ? nearestOutdoorEdge(anchorPoint) : nearest;
    const roadProjection = nearestForAnchor ?? nearest;
    let portalNodeId = "";
    if (roadProjection) {
      const p = roadProjection.point;
      portalNodeId = `portal_${building.id}`;
      const { lon, lat } = projector.toLonLat(p.x, p.y);
      addNode({
        id: portalNodeId,
        layer: "portal",
        x: p.x,
        y: p.y,
        z: 0,
        lon,
        lat,
        kind: "building_portal",
        buildingId: building.id,
      });
      const edgeA = roadProjection.edge.a;
      const edgeB = roadProjection.edge.b;
      const dA = distance(p, edgeA);
      const dB = distance(p, edgeB);
      if (dA > 0.02) {
        addBidirectional(
          edges,
          adjacency,
          portalNodeId,
          roadProjection.edge.aId,
          dA / opts.walkSpeedMps,
          dA,
          "portal_sidewalk",
          "portal",
          true,
          { buildingId: building.id },
        );
      }
      if (dB > 0.02) {
        addBidirectional(
          edges,
          adjacency,
          portalNodeId,
          roadProjection.edge.bId,
          dB / opts.walkSpeedMps,
          dB,
          "portal_sidewalk",
          "portal",
          true,
          { buildingId: building.id },
        );
      }
    }

    // 选择最近的地面层室内节点作为入口接入点
    const groundCandidates: { nodeId: string; point: Vec2 }[] = [
      { nodeId: skeleton.groundNodeIds.a, point: skeleton.axisA },
      { nodeId: skeleton.groundNodeIds.mid, point: skeleton.axisMid },
      { nodeId: skeleton.groundNodeIds.b, point: skeleton.axisB },
    ];
    let groundAccess = groundCandidates[0];
    let bestGroundDist = Infinity;
    for (const item of groundCandidates) {
      const d = distance(anchorPoint, item.point);
      if (d < bestGroundDist) {
        bestGroundDist = d;
        groundAccess = item;
      }
    }
    const portalSource = portalNodeId
      ? nodes.get(portalNodeId)
      : { x: anchorPoint.x, y: anchorPoint.y };
    const connectorLength = distance(portalSource as Vec2, groundAccess.point);
    const connectorCost = connectorLength / opts.walkSpeedMps + opts.portalDelaySec;
    if (portalNodeId) {
      addBidirectional(
        edges,
        adjacency,
        portalNodeId,
        groundAccess.nodeId,
        connectorCost,
        connectorLength,
        "building_portal",
        "portal",
        true,
        { buildingId: building.id },
      );
    }

    const lobbyNodeId = skeleton.groundNodeIds.mid;
    buildings.push({
      id: building.id,
      name: building.name,
      shortName: building.shortName,
      zoneName: building.zoneName,
      isPrimaryLandmark: building.isPrimaryLandmark,
      isAuxiliary: building.isAuxiliary,
      category: building.category,
      levels: building.levels,
      footprint: building.footprint,
      centroid: {
        x: centroid.x,
        y: centroid.y,
        lon: projector.toLonLat(centroid.x, centroid.y).lon,
        lat: projector.toLonLat(centroid.x, centroid.y).lat,
      },
      areaM2: building.areaM2,
      entranceSource: entrance ? "osm" : "projected",
      portalNodeId,
      lobbyNodeId,
      groundAccessNodeId: groundAccess.nodeId,
    });

    if (
      ["teaching", "library", "canteen", "sports", "medical"].includes(building.category) &&
      building.areaM2 >= 200 &&
      lobbyNodeId
    ) {
      const lobbyNode = nodes.get(lobbyNodeId);
      if (lobbyNode) {
        addCandidate({
          nodeId: lobbyNodeId,
          kind: "indoor",
          facilityType: "indoor_public",
          label: `${building.name} · 1F 大厅`,
          buildingId: building.id,
          category: building.category,
          lon: lobbyNode.lon,
          lat: lobbyNode.lat,
        });
      }
    }
  }

  // 室外 24 小时立柱候选：运动场入口、宿舍群中心、食堂/教学区广场
  const nearestOutdoorNode = (p: Vec2): string | null => {
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const nodeId of outdoorNodeIds) {
      const node = nodes.get(nodeId);
      if (!node) {
        continue;
      }
      const d = Math.hypot(node.x - p.x, node.y - p.y);
      if (d < bestDist) {
        bestDist = d;
        bestId = nodeId;
      }
    }
    return bestId;
  };

  const leisureZones: CompiledLeisureZone[] = [];
  for (const leisure of rawLeisure) {
    const nodeId = nearestOutdoorNode(leisure.centroid);
    if (!nodeId) {
      continue;
    }
    const node = nodes.get(nodeId);
    if (!node) {
      continue;
    }
    leisureZones.push({
      id: leisure.id,
      name: leisure.name,
      category: leisure.category,
      centroid: {
        x: leisure.centroid.x,
        y: leisure.centroid.y,
        lon: projector.toLonLat(leisure.centroid.x, leisure.centroid.y).lon,
        lat: projector.toLonLat(leisure.centroid.x, leisure.centroid.y).lat,
      },
      areaM2: leisure.areaM2,
      nearestNodeId: nodeId,
      ring: leisure.ring.map((p) => ({ x: p.x, y: p.y })),
    });
    addCandidate({
      nodeId,
      kind: "outdoor",
      facilityType: "outdoor_24h_pillar",
      label: `24h 室外立柱 · ${leisure.name}${leisureEntranceSuffix(
        node.x - leisure.centroid.x,
        node.y - leisure.centroid.y,
      )}`,
      lon: node.lon,
      lat: node.lat,
    });
  }

  // 宿舍群按 400m 网格聚类，取每簇中心最近的室外节点；同时从宿舍一楼宿管值班室生成 24h 室内候选。
  const dormBuildings = buildings.filter((b) => b.category === "dormitory");
  const dormCells = new Map<string, { x: number; y: number; count: number; members: CompiledBuilding[] }>();
  for (const dorm of dormBuildings) {
    const cellX = Math.floor(dorm.centroid.x / 400);
    const cellY = Math.floor(dorm.centroid.y / 400);
    const key = `${cellX},${cellY}`;
    const prev = dormCells.get(key);
    if (prev) {
      prev.x += dorm.centroid.x;
      prev.y += dorm.centroid.y;
      prev.count += 1;
      prev.members.push(dorm);
    } else {
      dormCells.set(key, { x: dorm.centroid.x, y: dorm.centroid.y, count: 1, members: [dorm] });
    }
  }
  const dormClusters = [...dormCells.entries()]
    .map(([key, value]) => ({
      key,
      x: value.x / value.count,
      y: value.y / value.count,
      count: value.count,
      members: value.members,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  for (const cluster of dormClusters) {
    const clusterLon = cluster.members.reduce((sum, member) => sum + member.centroid.lon, 0) / cluster.members.length;
    const clusterLat = cluster.members.reduce((sum, member) => sum + member.centroid.lat, 0) / cluster.members.length;
    const areaName = dormClusterDisplayName({
      lon: clusterLon,
      lat: clusterLat,
      memberNames: cluster.members.map((member) => member.name),
    });
    const nodeId = nearestOutdoorNode({ x: cluster.x, y: cluster.y });
    const node = nodeId ? nodes.get(nodeId) : undefined;
    if (nodeId && node) {
      addCandidate({
        nodeId,
        kind: "outdoor",
        facilityType: "outdoor_24h_pillar",
        label: `24h 室外立柱 · ${areaName}中心广场`,
        lon: node.lon,
        lat: node.lat,
      });
    }
    const representative = [...cluster.members].sort(
      (a, b) =>
        Math.hypot(a.centroid.x - cluster.x, a.centroid.y - cluster.y) -
          Math.hypot(b.centroid.x - cluster.x, b.centroid.y - cluster.y) ||
        b.areaM2 - a.areaM2 ||
        a.id.localeCompare(b.id),
    )[0];
    const lobby = representative ? nodes.get(representative.lobbyNodeId) : undefined;
    if (representative && lobby && !candidateSeen.has(lobby.id)) {
      addCandidate({
        nodeId: lobby.id,
        kind: "indoor",
        facilityType: "indoor_24h_staffed",
        label: `24h 宿管值班室 · ${areaName}（${representative.shortName}）1F`,
        buildingId: representative.id,
        category: "dormitory",
        lon: lobby.lon,
        lat: lobby.lat,
      });
    }
  }

  const zoneGroups: { category: BuildingCategory; label: string }[] = [
    { category: "canteen", label: "食堂生活区主干道" },
    { category: "teaching", label: "教学区中心广场" },
    { category: "library", label: "图书馆前广场" },
  ];
  for (const group of zoneGroups) {
    const members = buildings.filter((b) => b.category === group.category);
    if (members.length === 0) {
      continue;
    }
    let sx = 0;
    let sy = 0;
    for (const member of members) {
      sx += member.centroid.x;
      sy += member.centroid.y;
    }
    const nodeId = nearestOutdoorNode({ x: sx / members.length, y: sy / members.length });
    if (!nodeId) {
      continue;
    }
    const node = nodes.get(nodeId);
    if (!node) {
      continue;
    }
    addCandidate({
      nodeId,
      kind: "outdoor",
      facilityType: "outdoor_24h_pillar",
      label: `24h 室外立柱 · ${group.label}`,
      lon: node.lon,
      lat: node.lat,
    });
  }

  // 校门岗亭 24h 壁挂：由校园路网四至边界端点自动生成（不伪造额外道路）。
  const connectedOutdoor = [...mainComponentNodes].sort();
  const gateSpecs: { key: string; label: string; score: (node: CampusGraphNode) => number }[] = [
    { key: "east", label: "东校门", score: (n) => n.x },
    { key: "west", label: "西校门", score: (n) => -n.x },
    { key: "north", label: "北校门", score: (n) => n.y },
    { key: "south", label: "南校门", score: (n) => -n.y },
  ];
  for (const gate of gateSpecs) {
    let best: CampusGraphNode | undefined;
    let bestScore = -Infinity;
    for (const id of connectedOutdoor) {
      const node = nodes.get(id);
      if (!node) continue;
      const score = gate.score(node);
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }
    if (!best || candidateSeen.has(best.id)) continue;
    addCandidate({
      nodeId: best.id,
      kind: "indoor",
      facilityType: "indoor_24h_staffed",
      label: `24h 校门岗亭 · ${gate.label}`,
      lon: best.lon,
      lat: best.lat,
    });
  }

  const graph: CampusGraph = {
    origin: opts.origin,
    nodes,
    edges,
    adjacency,
    buildings,
    candidates,
    leisureZones,
    entrances: rawEntrances,
    outdoorConnectivity,
    outdoorBridging,
    obstacles: {
      barriers: rawBarriers,
      waters: rawWaterRings,
    },
    options: opts,
    dijkstra(sourceId: string, costOf?: (edge: CampusGraphEdge) => number): Map<string, number> {
      return dijkstraCampus(graph, sourceId, costOf);
    },
  };
  return graph;
}

interface HeapEntry {
  nodeId: string;
  distance: number;
}

export function dijkstraCampus(
  graph: Pick<CampusGraph, "adjacency" | "nodes">,
  sourceId: string,
  costOf?: (edge: CampusGraphEdge) => number,
): Map<string, number> {
  const distances = new Map<string, number>();
  for (const nodeId of graph.nodes.keys()) {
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
    const outgoing = graph.adjacency.get(current.nodeId) ?? [];
    for (const edge of outgoing) {
      const cost = costOf ? costOf(edge) : edge.costSec;
      const nextDistance = current.distance + cost;
      const nextKnown = distances.get(edge.dst) ?? Infinity;
      if (nextDistance < nextKnown) {
        distances.set(edge.dst, nextDistance);
        heap.push({ nodeId: edge.dst, distance: nextDistance });
      }
    }
  }
  return distances;
}

export function edgeCostWithPeriod(
  edge: CampusGraphEdge,
  friction: FrictionConfig,
): number {
  return edgeCostWithFriction(edge, friction);
}

/**
 * 等电梯陷阱对比：给定楼层数，返回冲楼梯与等电梯的单程耗时。
 * 默认楼梯上行 18s/层，电梯等待 67.5s + 5s/层。
 */
export function compareElevatorVsStairs(
  levels: number,
  options: { stairUpSecPerFloor?: number; elevatorWaitSec?: number; elevatorTravelSecPerFloor?: number } = {},
): { floors: number; stairsUpSec: number; elevatorSec: number; stairsFaster: boolean; savedSec: number } {
  const floors = Math.max(1, Math.round(levels));
  const stairUp = options.stairUpSecPerFloor ?? 18;
  const wait = Math.max(45, Math.min(90, options.elevatorWaitSec ?? 67.5));
  const travel = options.elevatorTravelSecPerFloor ?? 5;
  const stairsUpSec = floors * stairUp;
  const elevatorSec = wait + floors * travel;
  return {
    floors,
    stairsUpSec,
    elevatorSec,
    stairsFaster: stairsUpSec < elevatorSec,
    savedSec: elevatorSec - stairsUpSec,
  };
}

