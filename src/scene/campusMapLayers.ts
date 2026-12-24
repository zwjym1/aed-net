import type {
  BuildingCategory,
  CampusGeoFeature,
  CampusGeoJson,
  CampusGraph,
} from "../kernel/campusGraph";
import { campusDistricts as CAMPUS_DISTRICTS } from "../data/changqingCampus";
import {
  buildBuildingDetailMeta,
  defaultFloorHeightM,
  partitionBuildings,
  type CampusDistrictSpec,
  type LonLatBBox,
} from "../kernel/campusDistricts";

export type { LonLatBBox };

/**
 * 给 MapLibre / OSMBuildings 两个可选渲染后端复用的 GeoJSON 适配层。
 * 只读取现有内核数据，不修改 campusGraph / campusRealModel 的任何语义。
 */

export const BUILDING_CATEGORY_COLORS: Record<BuildingCategory, string> = {
  teaching: "#8fb8d8",
  dormitory: "#d9b48a",
  canteen: "#d98f74",
  sports: "#8fbf8f",
  library: "#b9a6c9",
  medical: "#d99a9a",
  other: "#b8b2a4",
};

export interface CampusMapFeatureProps {
  kind: "building" | "road" | "water" | "green";
  [key: string]: unknown;
}

export interface CampusMapFeature {
  type: "Feature";
  id?: string | number;
  properties: CampusMapFeatureProps;
  geometry: { type: string; coordinates: unknown };
}

export interface CampusMapFeatureCollection {
  type: "FeatureCollection";
  features: CampusMapFeature[];
}

function isBuildingFeature(feature: CampusGeoFeature): boolean {
  const building = feature.properties.building;
  return (
    typeof building === "string" &&
    building !== "no" &&
    (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon")
  );
}

function ringCenter(feature: CampusGeoFeature): [number, number] | null {
  const coords = feature.geometry.coordinates;
  const ring: unknown =
    feature.geometry.type === "Polygon"
      ? Array.isArray(coords) ? coords[0] : null
      : feature.geometry.type === "MultiPolygon" && Array.isArray(coords)
        ? Array.isArray(coords[0]) ? coords[0][0] : null
        : null;
  if (!Array.isArray(ring) || ring.length === 0) {
    return null;
  }
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const point of ring) {
    if (!Array.isArray(point) || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
      continue;
    }
    minLon = Math.min(minLon, point[0]);
    maxLon = Math.max(maxLon, point[0]);
    minLat = Math.min(minLat, point[1]);
    maxLat = Math.max(maxLat, point[1]);
  }
  if (!Number.isFinite(minLon)) {
    return null;
  }
  return [(minLon + maxLon) / 2, (minLat + maxLat) / 2];
}

export interface CampusMapFeaturesOptions {
  /** 视觉高度倍率；1 = 真实层高（米），不放大。 */
  heightScale?: number;
}

/**
 * 生成 MapLibre 用的 FeatureCollection：
 * - 校内建筑：真实 OSM 轮廓 + 内核的真实层数 × 层高（米）
 * - 道路 / 水面 / 绿地：来自同一份 OSM GeoJSON，仅作底图叠加
 */
export function buildCampusMapFeatures(
  graph: CampusGraph,
  geojson: CampusGeoJson,
  options: CampusMapFeaturesOptions = {},
): CampusMapFeatureCollection {
  const heightScale = options.heightScale ?? 1;
  const detailMeta = buildBuildingDetailMeta(graph, geojson);
  const partition = partitionBuildings(graph);
  const buildingById = new Map(graph.buildings.map((building) => [building.id, building]));
  const features: CampusMapFeature[] = [];

  for (const feature of geojson.features) {
    const properties = feature.properties ?? {};
    if (isBuildingFeature(feature)) {
      const osmId = properties.osm_id;
      const buildingId = typeof osmId === "number" || typeof osmId === "string" ? `b_${osmId}` : null;
      const compiled = buildingId ? buildingById.get(buildingId) : undefined;
      const category = (compiled?.category ?? "other") as BuildingCategory;
      const levels = compiled?.levels ?? Math.max(1, Number(properties["building:levels"]) || 4);
      const floorHeightM =
        (buildingId ? detailMeta.get(buildingId)?.floorHeightM : undefined) ??
        defaultFloorHeightM(category);
      const heightM = Math.round(levels * floorHeightM * 100) / 100;
      const district = buildingId ? (partition.byId.get(buildingId) ?? "none") : "none";
      features.push({
        type: "Feature",
        id: buildingId ?? undefined,
        properties: {
          kind: "building",
          osm_id: osmId,
          building_id: buildingId,
          name: typeof properties.name === "string" ? properties.name : "",
          category,
          levels,
          height_m: heightM,
          height: heightM * heightScale,
          district,
          enterable: district !== "none",
          color: BUILDING_CATEGORY_COLORS[category],
          roofShape:
            typeof properties["roof:shape"] === "string"
              ? String(properties["roof:shape"]).toLowerCase()
              : "flat",
          center: ringCenter(feature),
        },
        geometry: feature.geometry,
      });
      continue;
    }
    if (typeof properties.highway === "string") {
      if (feature.geometry.type === "LineString" || feature.geometry.type === "MultiLineString") {
        features.push({
          type: "Feature",
          properties: {
            kind: "road",
            highway: properties.highway,
            name: typeof properties.name === "string" ? properties.name : "",
          },
          geometry: feature.geometry,
        });
      }
      continue;
    }
    if (properties.natural === "water" || properties.water === "pond" || properties.water === "lake") {
      if (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon") {
        features.push({
          type: "Feature",
          properties: { kind: "water" },
          geometry: feature.geometry,
        });
      }
      continue;
    }
    if (typeof properties.leisure === "string" || properties.landuse === "grass" || properties.landuse === "forest") {
      if (feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon") {
        features.push({
          type: "Feature",
          properties: {
            kind: "green",
            leisure: properties.leisure ?? properties.landuse,
            sport: properties.sport ?? "",
          },
          geometry: feature.geometry,
        });
      }
    }
  }
  return { type: "FeatureCollection", features };
}

export interface CampusBuildingFeatureCollection {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    id?: string;
    properties: Record<string, unknown>;
    geometry: { type: string; coordinates: unknown };
  }[];
}

/**
 * OSMBuildings 4.x 直接吃 properties.height（米）与 wallColor / roofColor / roofShape / levels。
 * 这里只输出建筑面，避免把道路线也塞进体块三角化 worker。
 */
export function buildOsmBuildingsFeatureCollection(
  graph: CampusGraph,
  geojson: CampusGeoJson,
  options: CampusMapFeaturesOptions = {},
): CampusBuildingFeatureCollection {
  const heightScale = options.heightScale ?? 1;
  const base = buildCampusMapFeatures(graph, geojson, { heightScale: 1 });
  const features = base.features
    .filter((feature) => feature.properties.kind === "building")
    .map((feature) => {
      const p = feature.properties;
      const category = p.category as BuildingCategory;
      const height = Number(p.height_m) * heightScale;
      return {
        type: "Feature" as const,
        id: typeof p.building_id === "string" ? p.building_id : undefined,
        properties: {
          kind: "building",
          osm_id: p.osm_id,
          building_id: p.building_id,
          name: p.name,
          category,
          district: p.district,
          levels: p.levels,
          height,
          wallColor: BUILDING_CATEGORY_COLORS[category],
          roofColor: shadeHex(BUILDING_CATEGORY_COLORS[category], -18),
          roofShape: p.roofShape === "flat" ? undefined : p.roofShape,
        },
        geometry: feature.geometry,
      };
    });
  return { type: "FeatureCollection", features };
}

function shadeHex(hex: string, delta: number): string {
  const value = Number.parseInt(hex.replace("#", ""), 16);
  const clamp = (channel: number) => Math.max(0, Math.min(255, channel + delta));
  const r = clamp((value >> 16) & 0xff);
  const g = clamp((value >> 8) & 0xff);
  const b = clamp(value & 0xff);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export function districtSpecById(id: string): CampusDistrictSpec | undefined {
  return CAMPUS_DISTRICTS.find((district) => district.id === id);
}

export function unionBbox(bboxes: LonLatBBox[]): LonLatBBox {
  return {
    minLon: Math.min(...bboxes.map((bbox) => bbox.minLon)),
    minLat: Math.min(...bboxes.map((bbox) => bbox.minLat)),
    maxLon: Math.max(...bboxes.map((bbox) => bbox.maxLon)),
    maxLat: Math.max(...bboxes.map((bbox) => bbox.maxLat)),
  };
}

export function campusBbox(geojson: CampusGeoJson): LonLatBBox {
  if (Array.isArray(geojson.bbox) && geojson.bbox.length >= 4) {
    return {
      minLon: geojson.bbox[0],
      minLat: geojson.bbox[1],
      maxLon: geojson.bbox[2],
      maxLat: geojson.bbox[3],
    };
  }
  throw new Error("campus geojson bbox missing");
}

export interface MapCameraState {
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
}

function mercatorX(lon: number): number {
  return (lon + 180) / 360;
}

function mercatorY(lat: number): number {
  const rad = (lat * Math.PI) / 180;
  return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
}

/**
 * 以 256px 瓦片为基准，把经纬度 bbox 拟合进 width×height 视口，输出 MapLibre 相机参数。
 * top: 俯视（pitch 0）；oblique: 自南向北 50° 倾斜，与自建 Three.js 斜 45° 机位方向一致。
 */
export function computeMapCamera(
  bbox: LonLatBBox,
  width: number,
  height: number,
  mode: "top" | "oblique",
): MapCameraState {
  const x0 = mercatorX(bbox.minLon);
  const x1 = mercatorX(bbox.maxLon);
  const y0 = mercatorY(bbox.maxLat);
  const y1 = mercatorY(bbox.minLat);
  const spanX = Math.max(1e-9, x1 - x0);
  const spanY = Math.max(1e-9, y1 - y0);
  // oblique 时建筑挤出与倾斜会吃掉纵向空间，预留更多边距。
  const fill = mode === "top" ? 0.88 : 0.78;
  const usableW = width * fill;
  const usableH = height * (mode === "top" ? fill : 0.62);
  const scale = Math.min(usableW / spanX, usableH / spanY);
  const zoom = Math.log2(scale / 256);
  const centerLon = (bbox.minLon + bbox.maxLon) / 2;
  const centerLat = (bbox.minLat + bbox.maxLat) / 2;
  return {
    center: [centerLon, centerLat],
    zoom: Math.max(11, Math.min(19, zoom)),
    pitch: mode === "top" ? 0 : 50,
    bearing: 0,
  };
}
