import type {
  BuildingCategory,
  CampusGraph,
  CompiledBuilding,
} from "./campusGraph";
import { computeBuildingDoor } from "./campusRealModel";

/**
 * 分级精度校园的三个重点片区（真实经纬度范围）：
 * - 全校 169 栋始终保留；片区内的楼做高精度（立面/门洞/室内走廊/楼梯），其余仅外观体块。
 * - 片区归属按真实经纬度 bbox + 建筑用途判定，数据全部由现有 campusGraph 内核提供。
 */

export type CampusDistrictId = "teaching" | "living" | "sports";

export interface LonLatBBox {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface CampusDistrictSpec {
  id: CampusDistrictId;
  name: string;
  subtitle: string;
  bboxes: LonLatBBox[];
  color: number;
  /** 该片区贴地跟跑优先目标楼名（按顺序匹配）。 */
  targetBuildingNames: string[];
}

export const CAMPUS_DISTRICTS: readonly CampusDistrictSpec[] = [
  {
    id: "teaching",
    name: "主教学区",
    subtitle: "国家重点实验室 · 实验楼 · 主教学楼一带",
    bboxes: [{ minLon: 116.799, minLat: 36.553, maxLon: 116.813, maxLat: 36.5605 }],
    color: 0x1c7ed6,
    targetBuildingNames: ["实验楼", "3#教学楼", "国家重点实验室", "1#公共教学楼"],
  },
  {
    id: "living",
    name: "生活区",
    subtitle: "宿舍群 · 第一/第二/第三食堂",
    bboxes: [{ minLon: 116.8, minLat: 36.5595, maxLon: 116.812, maxLat: 36.566 }],
    color: 0xe08a1e,
    targetBuildingNames: ["第二食堂", "15号楼", "九号楼", "八号楼", "第三食堂"],
  },
  {
    id: "sports",
    name: "体育运动区",
    subtitle: "田径场 · 艺体中心 · 球场",
    bboxes: [
      { minLon: 116.808, minLat: 36.5575, maxLon: 116.8115, maxLat: 36.56 },
      { minLon: 116.8245, minLat: 36.5515, maxLon: 116.8325, maxLat: 36.5575 },
    ],
    color: 0x2f9e44,
    targetBuildingNames: ["艺体中心", "教学楼"],
  },
];

export function districtById(id: CampusDistrictId): CampusDistrictSpec {
  const district = CAMPUS_DISTRICTS.find((item) => item.id === id);
  if (!district) {
    throw new Error(`Unknown campus district: ${id}`);
  }
  return district;
}

function bboxContains(bbox: LonLatBBox, lon: number, lat: number): boolean {
  return lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat;
}

export function districtContainsPoint(
  districtId: CampusDistrictId,
  lon: number,
  lat: number,
): boolean {
  return districtById(districtId).bboxes.some((bbox) => bboxContains(bbox, lon, lat));
}

function buildingInDistrictRaw(building: CompiledBuilding, district: CampusDistrictSpec): boolean {
  return district.bboxes.some((bbox) =>
    bboxContains(bbox, building.centroid.lon, building.centroid.lat),
  );
}

/**
 * 将一栋楼归入唯一重点片区；用途优先避免宿舍被算进主教学区：
 * 体育建筑优先体育区，宿舍/食堂优先生活区，其余按主教学区 -> 体育区 -> 生活区。
 */
export function districtForBuilding(building: CompiledBuilding): CampusDistrictId | null {
  const sports = districtById("sports");
  const living = districtById("living");
  const teaching = districtById("teaching");
  if (building.category === "sports" && buildingInDistrictRaw(building, sports)) {
    return "sports";
  }
  if (
    (building.category === "dormitory" || building.category === "canteen") &&
    buildingInDistrictRaw(building, living)
  ) {
    return "living";
  }
  if (buildingInDistrictRaw(building, teaching)) {
    return "teaching";
  }
  if (buildingInDistrictRaw(building, sports)) {
    return "sports";
  }
  if (buildingInDistrictRaw(building, living)) {
    return "living";
  }
  return null;
}

export interface DistrictBuildingLists {
  teaching: CompiledBuilding[];
  living: CompiledBuilding[];
  sports: CompiledBuilding[];
  detail: CompiledBuilding[];
  block: CompiledBuilding[];
  byId: Map<string, CampusDistrictId>;
}

export function partitionBuildings(graph: CampusGraph): DistrictBuildingLists {
  const teaching: CompiledBuilding[] = [];
  const living: CompiledBuilding[] = [];
  const sports: CompiledBuilding[] = [];
  const detail: CompiledBuilding[] = [];
  const block: CompiledBuilding[] = [];
  const byId = new Map<string, CampusDistrictId>();
  for (const building of graph.buildings) {
    const district = districtForBuilding(building);
    if (!district) {
      block.push(building);
      continue;
    }
    byId.set(building.id, district);
    detail.push(building);
    if (district === "teaching") {
      teaching.push(building);
    } else if (district === "living") {
      living.push(building);
    } else {
      sports.push(building);
    }
  }
  return { teaching, living, sports, detail, block, byId };
}

/** 片区真实经纬度总范围（用于报告/相机）。 */
export function districtBounds(district: CampusDistrictSpec): LonLatBBox {
  return {
    minLon: Math.min(...district.bboxes.map((bbox) => bbox.minLon)),
    minLat: Math.min(...district.bboxes.map((bbox) => bbox.minLat)),
    maxLon: Math.max(...district.bboxes.map((bbox) => bbox.maxLon)),
    maxLat: Math.max(...district.bboxes.map((bbox) => bbox.maxLat)),
  };
}

const DEFAULT_FLOOR_HEIGHT_M: Record<BuildingCategory, number> = {
  teaching: 3.9,
  library: 4.2,
  dormitory: 3.2,
  canteen: 4.5,
  sports: 6.5,
  medical: 3.6,
  other: 3.5,
};

export function defaultFloorHeightM(category: BuildingCategory): number {
  return DEFAULT_FLOOR_HEIGHT_M[category];
}

/** 真实层高：优先 height/building:height ÷ building:levels，缺失时按用途默认。 */
export function readFloorHeightM(
  properties: Record<string, unknown> | undefined,
  category: BuildingCategory,
  levels: number,
): number {
  const fallback = defaultFloorHeightM(category);
  if (!properties) {
    return fallback;
  }
  const raw = properties.height ?? properties["building:height"];
  const height = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (Number.isFinite(height) && height > 0 && levels > 0) {
    const perFloor = height / levels;
    if (perFloor >= 2.6 && perFloor <= 8.5) {
      return Math.round(perFloor * 100) / 100;
    }
  }
  return fallback;
}

export interface BuildingDetailMeta {
  district: CampusDistrictId;
  floorHeightM: number;
  levels: number;
}

export function buildBuildingDetailMeta(
  graph: CampusGraph,
  geojson: { features: { properties?: Record<string, unknown> }[] },
): Map<string, BuildingDetailMeta> {
  const propsByOsm = new Map<string, Record<string, unknown>>();
  for (const feature of geojson.features) {
    const properties = feature.properties ?? {};
    const buildingTag = properties.building;
    if (typeof buildingTag === "string" && buildingTag !== "no" && properties.osm_id !== undefined) {
      propsByOsm.set(`b_${String(properties.osm_id)}`, properties);
    }
  }
  const partition = partitionBuildings(graph);
  const meta = new Map<string, BuildingDetailMeta>();
  for (const building of graph.buildings) {
    const district = partition.byId.get(building.id);
    if (!district) {
      continue;
    }
    const properties = propsByOsm.get(building.id);
    meta.set(building.id, {
      district,
      levels: building.levels,
      floorHeightM: readFloorHeightM(properties, building.category, building.levels),
    });
  }
  return meta;
}

export interface DetailedDoorPoint {
  x: number;
  y: number;
  edgeIndex: number;
  t: number;
  source: "osm" | "projected";
}

function nearestPointOnRing(
  ring: { x: number; y: number }[],
  point: { x: number; y: number },
): { x: number; y: number; edgeIndex: number; t: number; dist: number } {
  let best = { x: 0, y: 0, edgeIndex: 0, t: 0, dist: Infinity };
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-9) {
      continue;
    }
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2));
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const dist = Math.hypot(point.x - px, point.y - py);
    if (dist < best.dist) {
      best = { x: px, y: py, edgeIndex: i, t, dist };
    }
  }
  return best;
}

/**
 * 门洞位置：
 * - 有 OSM entrance 时，取离建筑最近且落在 25m 内的 entrance 在轮廓上的垂足；
 * - 缺失时，取轮廓上离最近人行道/门户最近的那条边上的最近点（不是一律正面）。
 */
export function computeDetailedDoor(
  graph: CampusGraph,
  building: CompiledBuilding,
): DetailedDoorPoint | null {
  const ring = building.footprint;
  if (ring.length < 3) {
    return null;
  }
  if (building.entranceSource === "osm" && graph.entrances.length > 0) {
    let bestEntrance: { x: number; y: number; dist: number } | null = null;
    for (const entrance of graph.entrances) {
      const proj = nearestPointOnRing(ring, entrance);
      if (proj.dist <= 25 && (!bestEntrance || proj.dist < bestEntrance.dist)) {
        bestEntrance = { x: proj.x, y: proj.y, dist: proj.dist };
      }
    }
    if (bestEntrance) {
      const proj = nearestPointOnRing(ring, bestEntrance);
      const t = Math.max(0.08, Math.min(0.92, proj.t));
      const a = ring[proj.edgeIndex];
      const b = ring[(proj.edgeIndex + 1) % ring.length];
      return {
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        edgeIndex: proj.edgeIndex,
        t,
        source: "osm",
      };
    }
  }
  const projected = computeBuildingDoor(graph, building);
  if (projected) {
    return { ...projected, source: "projected" };
  }
  const portal = graph.nodes.get(building.portalNodeId);
  if (portal) {
    const proj = nearestPointOnRing(ring, portal);
    const t = Math.max(0.08, Math.min(0.92, proj.t));
    const a = ring[proj.edgeIndex];
    const b = ring[(proj.edgeIndex + 1) % ring.length];
    return {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      edgeIndex: proj.edgeIndex,
      t,
      source: "projected",
    };
  }
  return null;
}
