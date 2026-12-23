import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type {
  BuildingCategory,
  CampusGeoJson,
  CampusGraph,
  CampusGraphNode,
} from "../kernel/campusGraph";
import {
  buildCampusRouteScenario,
  computeBuildingDoor,
  type CampusDoorPoint,
  type CampusRealModel,
  type CampusRouteScenario,
} from "../kernel/campusRealModel";
import {
  CAMPUS_DISTRICTS,
  buildBuildingDetailMeta,
  computeDetailedDoor,
  districtById,
  partitionBuildings,
  type BuildingDetailMeta,
  type CampusDistrictId,
  type DetailedDoorPoint,
} from "../kernel/campusDistricts";
import type { PeriodId } from "../kernel/spatiotemporalMclp";
import {
  appendDetailedBuilding,
  createBucketBuffers,
  pushVertex as pushBufferVertex,
  pushVerticalQuad,
  visualCategoryOf,
  type BuildingPickRange,
  type BucketBuffers,
  type ScenePoint,
} from "./DetailedCampusBuilder";

export type Campus3DViewMode = "top" | "oblique" | "ground";
export type Campus3DDistrict = "all" | CampusDistrictId;

type VisualCategory = "teaching" | "dormitory" | "canteen" | "sports" | "other";

interface XY {
  x: number;
  y: number;
}

interface SceneXZ {
  x: number;
  z: number;
}

interface BuildingInfo {
  id: string;
  name: string;
  category: BuildingCategory;
  visual: VisualCategory;
  levels: number;
  height: number;
  roofY: number;
  ring: XY[];
  ringXZ: SceneXZ[];
  centerX: number;
  centerZ: number;
  door: (CampusDoorPoint & { source?: string }) | null;
  doorEdgeIndex: number;
  doorT: number;
  district: CampusDistrictId | null;
  floorHeightM: number;
  enterable: boolean;
}

interface PickRange {
  startFace: number;
  endFace: number;
  buildingId: string;
}

interface BuildingMeshEntry {
  mesh: THREE.Mesh;
  ranges: PickRange[];
}

const BASE_Y = 0.15;
/** 真实尺度：1 单位 = 1 米，便于贴地进楼与室内楼梯比例正确。 */
const VERTICAL_SCALE = 1.0;
const DEG_TO_M_LAT = 110540;
const DEG_TO_M_LON = 111320;

const CATEGORY_STYLE: Record<
  VisualCategory,
  { wall: number; roof: number; window: number; label: string }
> = {
  teaching: { wall: 0xe4eef7, roof: 0x9fbdd8, window: 0x6d8aa4, label: "教学楼" },
  dormitory: { wall: 0xf7e8d2, roof: 0xd2b18a, window: 0xa88660, label: "宿舍" },
  canteen: { wall: 0xf7d7c8, roof: 0xe0a58e, window: 0xb97c64, label: "食堂" },
  sports: { wall: 0xdcefda, roof: 0x9ac7a3, window: 0x7ca487, label: "体育馆" },
  other: { wall: 0xe6e3da, roof: 0xc4c0b4, window: 0x9b978c, label: "其他" },
};

const ROAD_STYLE: Record<string, { width: number; color: number; y: number; casing?: number }> = {
  primary: { width: 12, color: 0xe0a154, y: 0.24, casing: 0xc08a47 },
  secondary: { width: 9.5, color: 0xe8bf76, y: 0.21, casing: 0xcea45f },
  tertiary: { width: 7.5, color: 0xf0d79f, y: 0.18, casing: 0xd8bc7c },
  residential: { width: 5.5, color: 0xf3e7cf, y: 0.15, casing: 0xdccbaa },
  unclassified: { width: 5.5, color: 0xf3e7cf, y: 0.15, casing: 0xdccbaa },
  service: { width: 4, color: 0xf8f2e5, y: 0.12, casing: 0xdfd3bc },
  pedestrian: { width: 4.5, color: 0xfdfbf5, y: 0.13, casing: 0xd6c9b1 },
  footway: { width: 2.4, color: 0xfdfbf5, y: 0.11, casing: 0xd6c9b1 },
  path: { width: 1.8, color: 0xe0cfb5, y: 0.09 },
  cycleway: { width: 2.2, color: 0xb6d9c1, y: 0.09 },
  steps: { width: 2.2, color: 0xc4b69e, y: 0.09 },
};

function visualCategory(category: BuildingCategory): VisualCategory {
  if (category === "teaching" || category === "library") {
    return "teaching";
  }
  if (category === "dormitory") {
    return "dormitory";
  }
  if (category === "canteen") {
    return "canteen";
  }
  if (category === "sports") {
    return "sports";
  }
  return "other";
}

function cleanRing(points: XY[]): XY[] {
  const out: XY[] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(point.x - last.x, point.y - last.y) > 1e-4) {
      out.push(point);
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) {
      out.pop();
    }
  }
  return out;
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

function lineCoords(geometry: { type: string; coordinates: unknown }): [number, number][][] {
  const coords = geometry.coordinates;
  if (geometry.type === "LineString") {
    return Array.isArray(coords)
      ? [coords.map(asCoord).filter((p): p is [number, number] => p !== null)]
      : [];
  }
  if (geometry.type === "MultiLineString" && Array.isArray(coords)) {
    return coords.map((line) =>
      Array.isArray(line) ? line.map(asCoord).filter((p): p is [number, number] => p !== null) : [],
    );
  }
  return [];
}

function outerRings(geometry: { type: string; coordinates: unknown }): [number, number][][] {
  const coords = geometry.coordinates;
  if (geometry.type === "Polygon" && Array.isArray(coords) && Array.isArray(coords[0])) {
    const ring = (coords[0] as unknown[]).map(asCoord).filter((p): p is [number, number] => p !== null);
    return ring.length >= 4 ? [ring] : [];
  }
  if (geometry.type === "MultiPolygon" && Array.isArray(coords)) {
    const rings: [number, number][][] = [];
    for (const polygon of coords) {
      if (!Array.isArray(polygon) || !Array.isArray(polygon[0])) {
        continue;
      }
      const ring = (polygon[0] as unknown[]).map(asCoord).filter((p): p is [number, number] => p !== null);
      if (ring.length >= 4) {
        rings.push(ring);
      }
    }
    return rings;
  }
  return [];
}

function heatColor(normalized: number): THREE.Color {
  const low = new THREE.Color(0xf7d365);
  const mid = new THREE.Color(0xf59e42);
  const high = new THREE.Color(0xd6452b);
  if (normalized <= 0.5) {
    return low.lerp(mid, normalized / 0.5);
  }
  return mid.lerp(high, (normalized - 0.5) / 0.5);
}

function pushVertex(
  positions: number[],
  normals: number[],
  colors: number[],
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  color: THREE.Color,
): void {
  const shade = 0.58 + 0.48 * Math.max(0, nx * 0.487 + ny * 0.779 + nz * 0.379);
  positions.push(x, y, z);
  normals.push(nx, ny, nz);
  colors.push(color.r * shade, color.g * shade, color.b * shade);
}

function pushQuad(
  positions: number[],
  normals: number[],
  colors: number[],
  a: SceneXZ,
  b: SceneXZ,
  y0: number,
  y1: number,
  nx: number,
  ny: number,
  nz: number,
  color: THREE.Color,
): void {
  pushVertex(positions, normals, colors, a.x, y0, a.z, nx, ny, nz, color);
  pushVertex(positions, normals, colors, b.x, y0, b.z, nx, ny, nz, color);
  pushVertex(positions, normals, colors, b.x, y1, b.z, nx, ny, nz, color);
  pushVertex(positions, normals, colors, a.x, y0, a.z, nx, ny, nz, color);
  pushVertex(positions, normals, colors, b.x, y1, b.z, nx, ny, nz, color);
  pushVertex(positions, normals, colors, a.x, y1, a.z, nx, ny, nz, color);
}

function pushFlatQuad(
  positions: number[],
  normals: number[],
  colors: number[],
  a: SceneXZ,
  b: SceneXZ,
  y: number,
  width: number,
  color: THREE.Color,
): void {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const len = Math.hypot(dx, dz);
  if (len < 0.02) {
    return;
  }
  const ux = dx / len;
  const uz = dz / len;
  const extend = width * 0.4;
  const ax = a.x - ux * extend;
  const az = a.z - uz * extend;
  const bx = b.x + ux * extend;
  const bz = b.z + uz * extend;
  const nx = -uz;
  const nz = ux;
  const hw = width / 2;
  const p0: SceneXZ = { x: ax + nx * hw, z: az + nz * hw };
  const p1: SceneXZ = { x: ax - nx * hw, z: az - nz * hw };
  const p2: SceneXZ = { x: bx - nx * hw, z: bz - nz * hw };
  const p3: SceneXZ = { x: bx + nx * hw, z: bz + nz * hw };
  pushVertex(positions, normals, colors, p0.x, y, p0.z, 0, 1, 0, color);
  pushVertex(positions, normals, colors, p1.x, y, p1.z, 0, 1, 0, color);
  pushVertex(positions, normals, colors, p2.x, y, p2.z, 0, 1, 0, color);
  pushVertex(positions, normals, colors, p0.x, y, p0.z, 0, 1, 0, color);
  pushVertex(positions, normals, colors, p2.x, y, p2.z, 0, 1, 0, color);
  pushVertex(positions, normals, colors, p3.x, y, p3.z, 0, 1, 0, color);
}

function triangulateRing(ringXZ: SceneXZ[]): [number, number, number][] {
  const contour = ringXZ.map((point) => new THREE.Vector2(point.x, point.z));
  let faces = THREE.ShapeUtils.triangulateShape(contour, []) as [number, number, number][];
  if (faces.length === 0) {
    faces = [];
    for (let i = 1; i < ringXZ.length - 1; i += 1) {
      faces.push([0, i, i + 1]);
    }
  }
  // 统一为从 +Y 方向看的逆时针绕序，保证屋顶正面朝上（FrontSide 可见且可拾取）。
  return faces.map((face) => {
    const [ia, ib, ic] = face;
    const a = ringXZ[ia];
    const b = ringXZ[ib];
    const c = ringXZ[ic];
    const crossY = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
    return crossY >= 0 ? face : ([ia, ic, ib] as [number, number, number]);
  });
}

function nearestEdgeToPoint(
  ring: XY[],
  point: XY,
): { edgeIndex: number; t: number; dist: number } {
  let best = { edgeIndex: 0, t: 0, dist: Infinity };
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
      best = { edgeIndex: i, t, dist };
    }
  }
  return best;
}

function floorYFromNode(node: CampusGraphNode): number {
  return BASE_Y + node.z * VERTICAL_SCALE;
}

function formatSeconds(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)}s` : "不可达";
}

export class CampusRealScene3D {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly centerX: number;
  private readonly centerY: number;
  private readonly cosLat: number;
  private readonly buildingMeshes: BuildingMeshEntry[] = [];
  private readonly buildingInfos = new Map<string, BuildingInfo>();
  private readonly detailMeta: Map<string, BuildingDetailMeta>;
  private readonly districtByBuilding: Map<string, CampusDistrictId>;
  private readonly districtInteriorMeshes = new Map<CampusDistrictId, THREE.Mesh>();
  private readonly districtSolidMeshes = new Map<CampusDistrictId, THREE.Mesh>();
  private readonly districtGlassMeshes = new Map<CampusDistrictId, THREE.Mesh>();
  private blockSolidMesh: THREE.Mesh | null = null;
  private readonly districtOverlayGroup = new THREE.Group();
  private readonly districtOverlays = new Map<CampusDistrictId, THREE.LineLoop[]>();
  private activeDistrict: Campus3DDistrict = "all";
  private heatVisible = true;
  private shadowFrozen = false;
  private readonly heatMeshes = new Map<PeriodId, THREE.Mesh>();
  private readonly labelLayer: HTMLDivElement;
  private readonly labels: { el: HTMLSpanElement; world: THREE.Vector3 }[] = [];
  private readonly highlightGroup = new THREE.Group();
  private readonly routeGroup = new THREE.Group();
  private readonly routePoints: THREE.Vector3[] = [];
  private readonly routeIndoor: boolean[] = [];
  private readonly routeCumulative: number[] = [];
  private readonly runner = new THREE.Group();
  private routeScenario: CampusRouteScenario | null = null;
  private routeTotalLength = 0;
  private routeProgress = 0;
  private routePaused = false;
  private viewMode: Campus3DViewMode = "top";
  private activePeriod: PeriodId = "morning";
  private selectedBuildingId: string | null = null;
  private probeBuildingId: string | null = null;
  private readonly observer: ResizeObserver;
  private lastTime = 0;
  private fpsFrames = 0;
  private fpsStart = 0;
  private currentFps = 0;
  private resolutionScale = 0.8;
  private qualityStart = 0;
  private routeDots: THREE.InstancedMesh | null = null;
  private readonly routeDotMax = 40;
  private disposed = false;
  private readonly onRouteProgress?: (progress: number) => void;
  private readonly onFps?: (fps: number) => void;
  onBuildingPick: (buildingId: string | null) => void = () => {};
  private readonly canvas: HTMLCanvasElement;

  constructor(
    private readonly host: HTMLElement,
    private readonly graph: CampusGraph,
    private readonly model: CampusRealModel,
    geojson: CampusGeoJson,
    options: {
      onRouteProgress?: (progress: number) => void;
      onFps?: (fps: number) => void;
    } = {},
  ) {
    this.onRouteProgress = options.onRouteProgress;
    this.onFps = options.onFps;
    this.host.classList.add("campus-3d-host");
    this.cosLat = Math.cos((graph.origin.lat * Math.PI) / 180);
    this.detailMeta = buildBuildingDetailMeta(graph, geojson);
    this.districtByBuilding = partitionBuildings(graph).byId;
    const bounds = this.computeWorldBounds(geojson);
    this.centerX = (bounds.minX + bounds.maxX) / 2;
    this.centerY = (bounds.minY + bounds.maxY) / 2;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.canvas = this.renderer.domElement;
    this.canvas.className = "campus-3d-canvas";
    this.canvas.setAttribute(
      "aria-label",
      "齐鲁工业大学长清校区三维校园：真实建筑体块、道路、围墙、水面与 AED 候选点",
    );
    this.canvas.tabIndex = 0;
    this.host.append(this.canvas);
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, 1.25) * this.resolutionScale,
    );
    this.renderer.shadowMap.enabled = false;
    this.qualityStart = performance.now();
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.scene.background = new THREE.Color(0xd2dfe3);
    this.scene.fog = new THREE.Fog(0xd2dfe3, 5200, 12000);

    this.camera = new THREE.PerspectiveCamera(45, 1, 50, 12000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 25;
    this.controls.maxDistance = 6500;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.enablePan = true;

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "campus-3d-labels";
    this.host.append(this.labelLayer);

    this.addLights();
    this.buildGround(geojson);
    this.buildBuildings(geojson);
    this.buildRoads(geojson);
    this.buildDistrictOverlay();
    this.buildHeatMeshes();
    this.buildCandidates();
    this.buildRoute();
    this.scene.add(this.highlightGroup);
    this.scene.add(this.routeGroup);
    this.scene.add(this.districtOverlayGroup);
    this.routeGroup.visible = false;
    this.host.dataset.district = "all";
    this.host.dataset.detailBuildings = String(this.detailMeta.size);
    this.host.dataset.blockBuildings = String(
      this.graph.buildings.length - this.detailMeta.size,
    );

    this.bindPicking();
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host);
    this.resize();
    this.setViewMode("top");
    this.setPeriod("morning");
    this.renderer.setAnimationLoop((now) => this.render(now));
    this.lastTime = performance.now();
    this.fpsStart = this.lastTime;
    (window as unknown as { __campusScene?: CampusRealScene3D }).__campusScene = this;
  }

  private projectLonLat(lon: number, lat: number): XY {
    return {
      x: (lon - this.graph.origin.lon) * DEG_TO_M_LON * this.cosLat,
      y: (lat - this.graph.origin.lat) * DEG_TO_M_LAT,
    };
  }

  private toScene(x: number, y: number): SceneXZ {
    return { x: x - this.centerX, z: -(y - this.centerY) };
  }

  private computeWorldBounds(geojson: CampusGeoJson): {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const expand = (point: XY): void => {
      minX = Math.min(minX, point.x);
      maxX = Math.max(maxX, point.x);
      minY = Math.min(minY, point.y);
      maxY = Math.max(maxY, point.y);
    };
    for (const building of this.graph.buildings) {
      for (const point of building.footprint) {
        expand(point);
      }
    }
    for (const feature of geojson.features) {
      const properties = feature.properties ?? {};
      const highway = typeof properties.highway === "string" ? properties.highway : "";
      if (highway) {
        for (const line of lineCoords(feature.geometry)) {
          for (const [lon, lat] of line) {
            expand(this.projectLonLat(lon, lat));
          }
        }
      }
      if (
        typeof properties.barrier === "string" ||
        properties.natural === "water" ||
        typeof properties.leisure === "string"
      ) {
        for (const ring of outerRings(feature.geometry)) {
          for (const [lon, lat] of ring) {
            expand(this.projectLonLat(lon, lat));
          }
        }
        for (const line of lineCoords(feature.geometry)) {
          for (const [lon, lat] of line) {
            expand(this.projectLonLat(lon, lat));
          }
        }
      }
    }
    if (!Number.isFinite(minX)) {
      return { minX: -1500, maxX: 1500, minY: -1200, maxY: 1200 };
    }
    return { minX, maxX, minY, maxY };
  }

  private addLights(): void {
    // 光照已预烘焙进顶点色（MeshBasicMaterial），零逐帧光照开销。
  }

  private buildGround(geojson: CampusGeoJson): void {
    const bounds = this.computeWorldBounds(geojson);
    const size = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * 2.2 + 600;
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xdad5c6 }),
    );
    ground.position.y = 0;
    this.scene.add(ground);

    const waterGeometries: THREE.BufferGeometry[] = [];
    const leisureByColor = new Map<number, THREE.BufferGeometry[]>();
    const barrierPositions: number[] = [];
    const barrierNormals: number[] = [];
    const barrierColors: number[] = [];
    const barrierWall = new THREE.Color(0x7e6e5c);
    const barrierTop = new THREE.Color(0x968673);

    for (const feature of geojson.features) {
      const properties = feature.properties ?? {};
      if (properties.natural === "water") {
        for (const ring of outerRings(feature.geometry)) {
          const shape = new THREE.Shape(
            ring.map(([lon, lat]) => {
              const p = this.projectLonLat(lon, lat);
              return new THREE.Vector2(p.x - this.centerX, p.y - this.centerY);
            }),
          );
          const geometry = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, 0.05, 0);
          waterGeometries.push(geometry);
        }
      }
      const leisure = typeof properties.leisure === "string" ? properties.leisure : "";
      if (leisure) {
        const color = leisure === "stadium" || leisure === "track" ? 0xd98f78 : leisure === "pitch" ? 0x7db87f : 0x9ec99a;
        for (const ring of outerRings(feature.geometry)) {
          const shape = new THREE.Shape(
            ring.map(([lon, lat]) => {
              const p = this.projectLonLat(lon, lat);
              return new THREE.Vector2(p.x - this.centerX, p.y - this.centerY);
            }),
          );
          const geometry = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, 0.07, 0);
          const bucket = leisureByColor.get(color) ?? [];
          bucket.push(geometry);
          leisureByColor.set(color, bucket);
        }
      }
      const barrier = typeof properties.barrier === "string" ? properties.barrier : "";
      if (barrier) {
        const height = barrier === "fence" ? 3.2 : 4.4;
        const lines: XY[][] = [];
        for (const line of lineCoords(feature.geometry)) {
          lines.push(line.map(([lon, lat]) => this.projectLonLat(lon, lat)));
        }
        for (const ring of outerRings(feature.geometry)) {
          lines.push(ring.map(([lon, lat]) => this.projectLonLat(lon, lat)));
        }
        for (const line of lines) {
          for (let i = 1; i < line.length; i += 1) {
            const a = this.toScene(line[i - 1].x, line[i - 1].y);
            const b = this.toScene(line[i].x, line[i].y);
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const len = Math.hypot(dx, dz);
            if (len < 0.05) {
              continue;
            }
            const nx = -dz / len;
            const nz = dx / len;
            pushVertex(barrierPositions, barrierNormals, barrierColors, a.x, 0.12, a.z, nx, 0, nz, barrierWall);
            pushVertex(barrierPositions, barrierNormals, barrierColors, b.x, 0.12, b.z, nx, 0, nz, barrierWall);
            pushVertex(barrierPositions, barrierNormals, barrierColors, b.x, height, b.z, nx, 0, nz, barrierWall);
            pushVertex(barrierPositions, barrierNormals, barrierColors, a.x, 0.12, a.z, nx, 0, nz, barrierWall);
            pushVertex(barrierPositions, barrierNormals, barrierColors, b.x, height, b.z, nx, 0, nz, barrierWall);
            pushVertex(barrierPositions, barrierNormals, barrierColors, a.x, height, a.z, nx, 0, nz, barrierWall);
            pushFlatQuad(barrierPositions, barrierNormals, barrierColors, a, b, height + 0.02, 0.9, barrierTop);
          }
        }
      }
    }

    if (waterGeometries.length > 0) {
      const merged = mergeGeometries(waterGeometries);
      waterGeometries.forEach((geometry) => geometry.dispose());
      if (merged) {
        const water = new THREE.Mesh(
          merged,
          new THREE.MeshBasicMaterial({
            color: 0x6cb8cc,
            transparent: true,
            opacity: 0.88,
          }),
        );
        this.scene.add(water);
      }
    }

    for (const [color, geometries] of leisureByColor) {
      const merged = mergeGeometries(geometries);
      geometries.forEach((geometry) => geometry.dispose());
      if (!merged) {
        continue;
      }
      const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ color }));
      this.scene.add(mesh);
    }

    if (barrierPositions.length > 0) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(barrierPositions, 3));
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(barrierNormals, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(barrierColors, 3));
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
        }),
      );
      this.scene.add(mesh);
    }

    // 建筑基底环境光遮蔽（AO）贴片：用一圈略扩大的深色轮廓替代实时阴影，零逐帧开销。
    const aoPositions: number[] = [];
    const aoNormals: number[] = [];
    const aoColors: number[] = [];
    const aoColor = new THREE.Color(0x4a463c);
    for (const building of this.graph.buildings) {
      const ring = cleanRing(building.footprint);
      if (ring.length < 3) {
        continue;
      }
      const ringXZ = ring.map((point) => this.toScene(point.x, point.y));
      const center = this.toScene(building.centroid.x, building.centroid.y);
      const expanded = ringXZ.map((point) => ({
        x: center.x + (point.x - center.x) * 1.035,
        z: center.z + (point.z - center.z) * 1.035,
      }));
      for (const face of triangulateRing(expanded)) {
        for (const index of face) {
          const point = expanded[index];
          aoPositions.push(point.x, 0.035, point.z);
          aoNormals.push(0, 1, 0);
          aoColors.push(aoColor.r, aoColor.g, aoColor.b);
        }
      }
    }
    if (aoPositions.length > 0) {
      const aoGeometry = new THREE.BufferGeometry();
      aoGeometry.setAttribute("position", new THREE.Float32BufferAttribute(aoPositions, 3));
      aoGeometry.setAttribute("normal", new THREE.Float32BufferAttribute(aoNormals, 3));
      aoGeometry.setAttribute("color", new THREE.Float32BufferAttribute(aoColors, 3));
      const aoMesh = new THREE.Mesh(
        aoGeometry,
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
        }),
      );
      aoMesh.renderOrder = 0;
      this.scene.add(aoMesh);
    }
  }

  private buildBuildings(geojson: CampusGeoJson): void {
    const districtBuffers = new Map<CampusDistrictId, BucketBuffers>();
    const districtRanges = new Map<CampusDistrictId, BuildingPickRange[]>();
    for (const district of CAMPUS_DISTRICTS) {
      districtBuffers.set(district.id, createBucketBuffers());
      districtRanges.set(district.id, []);
    }
    const blockBuffers: BucketBuffers = createBucketBuffers();
    const blockRanges: BuildingPickRange[] = [];
    const wallColors = new Map<VisualCategory, THREE.Color>();
    const roofColors = new Map<VisualCategory, THREE.Color>();
    const windowColors = new Map<VisualCategory, THREE.Color>();
    for (const category of Object.keys(CATEGORY_STYLE) as VisualCategory[]) {
      wallColors.set(category, new THREE.Color(CATEGORY_STYLE[category].wall));
      roofColors.set(category, new THREE.Color(CATEGORY_STYLE[category].roof));
      windowColors.set(category, new THREE.Color(CATEGORY_STYLE[category].window));
    }
    void geojson;
    void visualCategoryOf;
    void pushBufferVertex;

    for (const building of this.graph.buildings) {
      const visual = visualCategory(building.category);
      const ring = cleanRing(building.footprint);
      if (ring.length < 3) {
        continue;
      }
      const ringXZ = ring.map((point) => this.toScene(point.x, point.y));
      const center = this.toScene(building.centroid.x, building.centroid.y);
      const detail = this.detailMeta.get(building.id) ?? null;
      const district = this.districtByBuilding.get(building.id) ?? null;
      const floorHeightM = detail?.floorHeightM ?? this.graph.options.floorHeightM;
      const levels = building.levels;
      const height = levels * floorHeightM * VERTICAL_SCALE;
      const roofY = BASE_Y + height;
      const detailDoor: DetailedDoorPoint | null = detail
        ? computeDetailedDoor(this.graph, building)
        : null;
      const door: (CampusDoorPoint & { source?: string }) | null = detail
        ? detailDoor
        : computeBuildingDoor(this.graph, building);
      let doorEdgeIndex = -1;
      let doorT = 0;
      if (door) {
        const nearest = nearestEdgeToPoint(ring, { x: door.x, y: door.y });
        doorEdgeIndex = nearest.edgeIndex;
        doorT = nearest.t;
      }
      const info: BuildingInfo = {
        id: building.id,
        name: building.name,
        category: building.category,
        visual,
        levels,
        height,
        roofY,
        ring,
        ringXZ,
        centerX: center.x,
        centerZ: center.z,
        door,
        doorEdgeIndex,
        doorT,
        district,
        floorHeightM,
        enterable: detail !== null,
      };
      this.buildingInfos.set(building.id, info);

      if (detail) {
        const nodeA = this.graph.nodes.get(`${building.id}_f1_a`);
        const nodeB = this.graph.nodes.get(`${building.id}_f1_b`);
        const nodeMid = this.graph.nodes.get(`${building.id}_f1_mid`);
        if (nodeA && nodeB && nodeMid) {
          const doorScene: ScenePoint | null = door
            ? this.toScene(door.x, door.y)
            : null;
          appendDetailedBuilding(
            districtBuffers.get(detail.district)!,
            districtRanges.get(detail.district)!,
            this.graph,
            {
            building,
            detail,
            ringXZ,
            centerX: center.x,
            centerZ: center.z,
            door: detailDoor,
            doorEdgeIndex,
            doorT,
            baseY: BASE_Y,
            axisA: this.toScene(nodeA.x, nodeA.y),
            axisB: this.toScene(nodeB.x, nodeB.y),
            axisMid: this.toScene(nodeMid.x, nodeMid.y),
            doorScene,
          },
          );
          continue;
        }
      }

      // 其余楼宇：仅外观体块（不建室内，界面标注“仅外观”）。
      const solid = blockBuffers.solid;
      const wallColor = wallColors.get(visual)!;
      const roofColor = roofColors.get(visual)!;
      const windowColor = windowColors.get(visual)!;
      const startFace = solid.positions.length / 9;
      const doorHeight = Math.min(3.2, height * 0.55);
      const floorVisualHeight = floorHeightM * VERTICAL_SCALE;
      const doorFrameColor = new THREE.Color(0x6b5b4b);
      for (let i = 0; i < ringXZ.length; i += 1) {
        const a = ringXZ[i];
        const b = ringXZ[(i + 1) % ringXZ.length];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz);
        if (len < 0.05) {
          continue;
        }
        let nx = -dz / len;
        let nz = dx / len;
        const midX = (a.x + b.x) / 2;
        const midZ = (a.z + b.z) / 2;
        if (nx * (midX - center.x) + nz * (midZ - center.z) < 0) {
          nx = -nx;
          nz = -nz;
        }
        const addWindows = (from: SceneXZ, to: SceneXZ, skipGroundFloor: boolean): void => {
          const edgeLen = Math.hypot(to.x - from.x, to.z - from.z);
          if (edgeLen < 4.5) {
            return;
          }
          const offset = 0.09;
          const windowFrom: SceneXZ = {
            x: from.x + (to.x - from.x) * 0.16 + nx * offset,
            z: from.z + (to.z - from.z) * 0.16 + nz * offset,
          };
          const windowTo: SceneXZ = {
            x: from.x + (to.x - from.x) * 0.84 + nx * offset,
            z: from.z + (to.z - from.z) * 0.84 + nz * offset,
          };
          for (let floor = skipGroundFloor ? 1 : 0; floor < levels; floor += 1) {
            const y0 = BASE_Y + floor * floorVisualHeight + floorVisualHeight * 0.3;
            const y1 = BASE_Y + floor * floorVisualHeight + floorVisualHeight * 0.68;
            pushQuad(
              solid.positions,
              solid.normals,
              solid.colors,
              windowFrom,
              windowTo,
              y0,
              y1,
              nx,
              0,
              nz,
              windowColor,
            );
          }
        };
        if (i === doorEdgeIndex) {
          const gapHalf = Math.min(0.42, 1.4 / Math.max(0.1, len));
          const t0 = Math.max(0, doorT - gapHalf);
          const t1 = Math.min(1, doorT + gapHalf);
          const at = (t: number): SceneXZ => ({
            x: a.x + dx * t,
            z: a.z + dz * t,
          });
          if (t0 > 0.001) {
            pushQuad(solid.positions, solid.normals, solid.colors, a, at(t0), BASE_Y, roofY, nx, 0, nz, wallColor);
          }
          if (t1 < 0.999) {
            pushQuad(solid.positions, solid.normals, solid.colors, at(t1), b, BASE_Y, roofY, nx, 0, nz, wallColor);
          }
          if (roofY > BASE_Y + doorHeight + 0.05) {
            pushQuad(
              solid.positions,
              solid.normals,
              solid.colors,
              at(t0),
              at(t1),
              BASE_Y + doorHeight,
              roofY,
              nx,
              0,
              nz,
              wallColor,
            );
          }
          const frameOffset = 0.12;
          const frameNx = nx * frameOffset;
          const frameNz = nz * frameOffset;
          const framePoint = (t: number): SceneXZ => ({
            x: a.x + dx * t + frameNx,
            z: a.z + dz * t + frameNz,
          });
          const postT = 0.38 / Math.max(0.1, len);
          const frameTop = BASE_Y + doorHeight + 0.34;
          pushQuad(
            solid.positions,
            solid.normals,
            solid.colors,
            framePoint(Math.max(0, t0 - postT)),
            framePoint(t0),
            BASE_Y,
            frameTop,
            nx,
            0,
            nz,
            doorFrameColor,
          );
          pushQuad(
            solid.positions,
            solid.normals,
            solid.colors,
            framePoint(t1),
            framePoint(Math.min(1, t1 + postT)),
            BASE_Y,
            frameTop,
            nx,
            0,
            nz,
            doorFrameColor,
          );
          pushQuad(
            solid.positions,
            solid.normals,
            solid.colors,
            framePoint(t0),
            framePoint(t1),
            BASE_Y + doorHeight,
            frameTop,
            nx,
            0,
            nz,
            doorFrameColor,
          );
          addWindows(a, b, true);
        } else {
          pushQuad(solid.positions, solid.normals, solid.colors, a, b, BASE_Y, roofY, nx, 0, nz, wallColor);
          addWindows(a, b, false);
        }
      }
      for (const face of triangulateRing(ringXZ)) {
        for (const index of face) {
          const point = ringXZ[index];
          pushVertex(
            solid.positions,
            solid.normals,
            solid.colors,
            point.x,
            roofY + 0.06,
            point.z,
            0,
            1,
            0,
            roofColor,
          );
        }
      }
      const endFace = solid.positions.length / 9;
      blockRanges.push({ bucket: "solid", startFace, endFace, buildingId: building.id });
    }

    const materialFor = (bucket: "solid" | "glass" | "interior"): THREE.Material =>
      bucket === "glass"
        ? new THREE.MeshBasicMaterial({
            vertexColors: true,
          })
        : bucket === "interior"
          ? new THREE.MeshBasicMaterial({
              vertexColors: true,
              side: THREE.DoubleSide,
            })
          : new THREE.MeshBasicMaterial({
              vertexColors: true,
            });

    const addBucketMesh = (
      name: string,
      buffer: BucketBuffers,
      bucket: "solid" | "glass" | "interior",
      ranges: BuildingPickRange[],
    ): THREE.Mesh | null => {
      const data = buffer[bucket];
      if (data.positions.length === 0) {
        return null;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
      geometry.setAttribute("normal", new THREE.Float32BufferAttribute(data.normals, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(data.colors, 3));
      geometry.computeBoundingSphere();
      const mesh = new THREE.Mesh(geometry, materialFor(bucket));
      mesh.name = name;
      this.scene.add(mesh);
      const pickRanges: PickRange[] = ranges
        .filter((range) => range.bucket === bucket)
        .map((range) => ({
          startFace: range.startFace,
          endFace: range.endFace,
          buildingId: range.buildingId,
        }));
      this.buildingMeshes.push({ mesh, ranges: pickRanges });
      return mesh;
    };

    for (const district of CAMPUS_DISTRICTS) {
      const buffers = districtBuffers.get(district.id)!;
      const ranges = districtRanges.get(district.id)!;
      const solidMesh = addBucketMesh(`buildings-${district.id}-solid`, buffers, "solid", ranges);
      if (solidMesh) {
        this.districtSolidMeshes.set(district.id, solidMesh);
      }
      const glassMesh = addBucketMesh(`buildings-${district.id}-glass`, buffers, "glass", ranges);
      if (glassMesh) {
        this.districtGlassMeshes.set(district.id, glassMesh);
      }
      const interiorMesh = addBucketMesh(
        `buildings-${district.id}-interior`,
        buffers,
        "interior",
        ranges,
      );
      if (interiorMesh) {
        interiorMesh.visible = false;
        this.districtInteriorMeshes.set(district.id, interiorMesh);
      }
    }
    this.blockSolidMesh = addBucketMesh(
      "buildings-block-solid",
      blockBuffers,
      "solid",
      blockRanges,
    );
  }

  private updateInteriorVisibility(): void {
    const ground = this.viewMode === "ground";
    let visibleDistrict: CampusDistrictId | null = null;
    if (ground) {
      if (this.activeDistrict !== "all") {
        visibleDistrict = this.activeDistrict;
      } else {
        const targetId = this.routeScenario?.targetBuildingId;
        visibleDistrict = targetId ? (this.districtByBuilding.get(targetId) ?? "teaching") : "teaching";
      }
    }
    for (const district of CAMPUS_DISTRICTS) {
      const id = district.id;
      const solid = this.districtSolidMeshes.get(id);
      const glass = this.districtGlassMeshes.get(id);
      const interior = this.districtInteriorMeshes.get(id);
      if (solid) {
        solid.visible = !ground || id === visibleDistrict;
      }
      if (glass) {
        glass.visible = !ground || id === visibleDistrict;
      }
      if (interior) {
        interior.visible = ground && id === visibleDistrict;
      }
    }
    if (this.blockSolidMesh) {
      this.blockSolidMesh.visible = !ground;
    }
  }

  private buildRoads(geojson: CampusGeoJson): void {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    for (const feature of geojson.features) {
      const properties = feature.properties ?? {};
      const highway = typeof properties.highway === "string" ? properties.highway : "";
      if (!highway) {
        continue;
      }
      const style = ROAD_STYLE[highway] ?? ROAD_STYLE.unclassified;
      const color = new THREE.Color(style.color);
      const casing = style.casing !== undefined ? new THREE.Color(style.casing) : null;
      for (const line of lineCoords(feature.geometry)) {
        if (line.length < 2) {
          continue;
        }
        const projected = line.map(([lon, lat]) => {
          const p = this.projectLonLat(lon, lat);
          return this.toScene(p.x, p.y);
        });
        for (let i = 1; i < projected.length; i += 1) {
          const a = projected[i - 1];
          const b = projected[i];
          if (casing) {
            pushFlatQuad(positions, normals, colors, a, b, style.y - 0.015, style.width + 2.4, casing);
          }
          pushFlatQuad(positions, normals, colors, a, b, style.y, style.width, color);
        }
      }
    }
    if (positions.length === 0) {
      return;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
      }),
    );
    this.scene.add(mesh);
  }

  private buildDistrictOverlay(): void {
    this.districtOverlayGroup.clear();
    this.districtOverlays.clear();
    for (const district of CAMPUS_DISTRICTS) {
      for (const bbox of district.bboxes) {
        const corners = [
          this.projectLonLat(bbox.minLon, bbox.minLat),
          this.projectLonLat(bbox.maxLon, bbox.minLat),
          this.projectLonLat(bbox.maxLon, bbox.maxLat),
          this.projectLonLat(bbox.minLon, bbox.maxLat),
        ].map((point) => {
          const scene = this.toScene(point.x, point.y);
          return new THREE.Vector3(scene.x, 0.52, scene.z);
        });
        const geometry = new THREE.BufferGeometry().setFromPoints(corners);
        const line = new THREE.LineLoop(
          geometry,
          new THREE.LineBasicMaterial({
            color: district.color,
            transparent: true,
            opacity: 0.75,
            toneMapped: false,
          }),
        );
        line.visible = false;
        line.renderOrder = 6;
        this.districtOverlayGroup.add(line);
        const bucket = this.districtOverlays.get(district.id) ?? [];
        bucket.push(line);
        this.districtOverlays.set(district.id, bucket);
      }
    }
  }

  private updateDistrictOverlay(): void {
    for (const [id, lines] of this.districtOverlays) {
      for (const line of lines) {
        line.visible = this.activeDistrict === id;
      }
    }
  }

  private buildHeatMeshes(): void {
    for (const [periodId, points] of Object.entries(this.model.heatByPeriod) as [
      PeriodId,
      typeof this.model.heatByPeriod[PeriodId],
    ][]) {
      const positions: number[] = [];
      const colors: number[] = [];
      const uvs: number[] = [];
      for (const point of points) {
        const world = this.projectLonLat(point.lon, point.lat);
        const scene = this.toScene(world.x, world.y);
        const radius = 85 + 240 * Math.sqrt(Math.max(0, Math.min(1, point.normalized)));
        const color = heatColor(point.normalized);
        const y = 0.19;
        const corners: [number, number, number, number][] = [
          [scene.x - radius, scene.z - radius, 0, 0],
          [scene.x + radius, scene.z - radius, 1, 0],
          [scene.x + radius, scene.z + radius, 1, 1],
          [scene.x - radius, scene.z - radius, 0, 0],
          [scene.x + radius, scene.z + radius, 1, 1],
          [scene.x - radius, scene.z + radius, 0, 1],
        ];
        for (const [x, z, u, v] of corners) {
          positions.push(x, y, z);
          colors.push(color.r, color.g, color.b);
          uvs.push(u, v);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("aColor", new THREE.Float32BufferAttribute(colors, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      const material = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
        vertexShader: `
          attribute vec3 aColor;
          varying vec3 vColor;
          varying vec2 vUv;
          void main() {
            vColor = aColor;
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          varying vec3 vColor;
          varying vec2 vUv;
          void main() {
            float d = length(vUv - 0.5) * 2.0;
            float falloff = smoothstep(1.0, 0.05, d);
            gl_FragColor = vec4(vColor, falloff * 0.62);
          }
        `,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = 1;
      mesh.visible = periodId === this.activePeriod;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.heatMeshes.set(periodId, mesh);
    }
  }

  private buildCandidates(): void {
    const indoorCandidates = this.graph.candidates.filter((c) => c.kind === "indoor");
    const outdoorCandidates = this.graph.candidates.filter((c) => c.kind === "outdoor");

    if (indoorCandidates.length > 0) {
      const geometry = new THREE.OctahedronGeometry(3.4, 0);
      geometry.scale(1, 1.5, 1);
      const material = new THREE.MeshBasicMaterial({ color: 0x2f6fa8 });
      const mesh = new THREE.InstancedMesh(geometry, material, indoorCandidates.length);
      const matrix = new THREE.Matrix4();
      indoorCandidates.forEach((candidate, index) => {
        const node = this.graph.nodes.get(candidate.nodeId);
        if (!node) {
          return;
        }
        const scene = this.toScene(node.x, node.y);
        const info = candidate.buildingId ? this.buildingInfos.get(candidate.buildingId) : undefined;
        const y = (info?.roofY ?? 18) + 6;
        matrix.makeTranslation(scene.x, y, scene.z);
        mesh.setMatrixAt(index, matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
    }

    if (outdoorCandidates.length > 0) {
      const pillarGeometry = new THREE.CylinderGeometry(1.3, 1.8, 13, 8);
      const pillarMaterial = new THREE.MeshBasicMaterial({ color: 0x0f8a68 });
      const pillars = new THREE.InstancedMesh(pillarGeometry, pillarMaterial, outdoorCandidates.length);
      const capGeometry = new THREE.OctahedronGeometry(3.2, 0);
      const capMaterial = new THREE.MeshBasicMaterial({ color: 0x18a67c });
      const caps = new THREE.InstancedMesh(capGeometry, capMaterial, outdoorCandidates.length);
      const matrix = new THREE.Matrix4();
      outdoorCandidates.forEach((candidate, index) => {
        const node = this.graph.nodes.get(candidate.nodeId);
        if (!node) {
          return;
        }
        const scene = this.toScene(node.x, node.y);
        matrix.makeTranslation(scene.x, BASE_Y + 6.5, scene.z);
        pillars.setMatrixAt(index, matrix);
        matrix.makeTranslation(scene.x, BASE_Y + 15, scene.z);
        caps.setMatrixAt(index, matrix);
      });
      pillars.instanceMatrix.needsUpdate = true;
      caps.instanceMatrix.needsUpdate = true;
      pillars.frustumCulled = false;
      caps.frustumCulled = false;
      this.scene.add(pillars, caps);
    }

    const robustIds = new Set(this.model.analysis.robustPlan.selectedNodeIds);
    for (const candidate of this.graph.candidates) {
      if (!robustIds.has(candidate.nodeId)) {
        continue;
      }
      const node = this.graph.nodes.get(candidate.nodeId);
      if (!node) {
        continue;
      }
      const scene = this.toScene(node.x, node.y);
      const info = candidate.buildingId ? this.buildingInfos.get(candidate.buildingId) : undefined;
      const y =
        candidate.kind === "indoor" ? (info?.roofY ?? 18) + 6 : BASE_Y + 15;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(7, 1.0, 8, 28),
        new THREE.MeshBasicMaterial({
          color: 0xffb020,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
          toneMapped: false,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(scene.x, y, scene.z);
      ring.renderOrder = 9;
      this.scene.add(ring);

      const label = document.createElement("span");
      label.className = "campus-3d-label";
      label.textContent = candidate.label.replace("24h 室外立柱 · ", "24h立柱 · ");
      this.labelLayer.append(label);
      this.labels.push({
        el: label,
        world: new THREE.Vector3(scene.x, y + 9, scene.z),
      });
    }
  }

  private floorYFromNode(node: CampusGraphNode): number {
    if (node.buildingId && node.floor) {
      const meta = this.detailMeta.get(node.buildingId);
      if (meta) {
        return BASE_Y + (node.floor - 1) * meta.floorHeightM;
      }
    }
    return BASE_Y + node.z * VERTICAL_SCALE;
  }

  private clearRouteGroup(): void {
    for (const child of [...this.routeGroup.children]) {
      this.routeGroup.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments) {
        child.geometry.dispose();
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        materials.forEach((material) => material.dispose());
      }
    }
    this.runner.clear();
    this.routeDots = null;
    this.routePoints.length = 0;
    this.routeIndoor.length = 0;
    this.routeCumulative.length = 0;
    this.routeTotalLength = 0;
  }

  private pushRoutePoint(
    points: THREE.Vector3[],
    indoor: boolean[],
    x: number,
    y: number,
    z: number,
    isIndoor: boolean,
  ): void {
    const last = points[points.length - 1];
    if (last && Math.hypot(last.x - x, last.y - y, last.z - z) < 0.04) {
      return;
    }
    points.push(new THREE.Vector3(x, y, z));
    indoor.push(isIndoor);
  }

  private buildRouteWaypoints(scenario: CampusRouteScenario): {
    points: THREE.Vector3[];
    indoor: boolean[];
  } {
    const points: THREE.Vector3[] = [];
    const indoor: boolean[] = [];
    const nodePoint = (
      node: CampusGraphNode,
    ): { x: number; y: number; z: number; indoor: boolean } => {
      const scene = this.toScene(node.x, node.y);
      return {
        x: scene.x,
        y: this.floorYFromNode(node) + 0.14,
        z: scene.z,
        indoor: node.layer === "indoor",
      };
    };
    const first = scenario.nodes[0];
    if (!first) {
      return { points, indoor };
    }
    const firstPoint = nodePoint(first);
    this.pushRoutePoint(points, indoor, firstPoint.x, firstPoint.y, firstPoint.z, firstPoint.indoor);
    for (let i = 0; i < scenario.edges.length; i += 1) {
      const edge = scenario.edges[i];
      const src = scenario.nodes[i];
      const dst = scenario.nodes[i + 1];
      if (!src || !dst) {
        continue;
      }
      const srcPoint = nodePoint(src);
      const dstPoint = nodePoint(dst);
      // 门洞：让贴地镜头真正从开洞位置穿墙进入/离开建筑
      if (edge.kind === "building_portal" && (src.layer === "portal") !== (dst.layer === "portal")) {
        const buildingId = edge.buildingId;
        const info = buildingId ? this.buildingInfos.get(buildingId) : undefined;
        if (info?.door) {
          const doorScene = this.toScene(info.door.x, info.door.y);
          this.pushRoutePoint(points, indoor, doorScene.x, BASE_Y + 0.14, doorScene.z, true);
        }
      }
      if (edge.kind.startsWith("stair") && src.buildingId && dst.buildingId) {
        const nodeA = this.graph.nodes.get(`${src.buildingId}_f1_a`);
        const nodeB = this.graph.nodes.get(`${src.buildingId}_f1_b`);
        if (nodeA && nodeB) {
          const sceneA = this.toScene(nodeA.x, nodeA.y);
          const sceneB = this.toScene(nodeB.x, nodeB.y);
          const axisDx = sceneB.x - sceneA.x;
          const axisDz = sceneB.z - sceneA.z;
          const axisLen = Math.hypot(axisDx, axisDz);
          if (axisLen > 0.6) {
            const ux = axisDx / axisLen;
            const uz = axisDz / axisLen;
            const slot = src.id.endsWith("_a") ? "a" : "b";
            const dirX = slot === "a" ? ux : -ux;
            const dirZ = slot === "a" ? uz : -uz;
            const halfU = Math.min(1.9, Math.max(0.7, axisLen * 0.12));
            const outer = { x: srcPoint.x - dirX * halfU, z: srcPoint.z - dirZ * halfU };
            const inner = { x: srcPoint.x + dirX * halfU, z: srcPoint.z + dirZ * halfU };
            if (srcPoint.y <= dstPoint.y) {
              this.pushRoutePoint(points, indoor, outer.x, srcPoint.y, outer.z, true);
              this.pushRoutePoint(points, indoor, inner.x, dstPoint.y, inner.z, true);
            } else {
              this.pushRoutePoint(points, indoor, inner.x, srcPoint.y, inner.z, true);
              this.pushRoutePoint(points, indoor, outer.x, dstPoint.y, outer.z, true);
            }
          }
        }
      }
      this.pushRoutePoint(points, indoor, dstPoint.x, dstPoint.y, dstPoint.z, dstPoint.indoor);
    }
    return { points, indoor };
  }

  private buildRoute(): void {
    this.clearRouteGroup();
    const district = this.activeDistrict;
    const primary =
      district === "all"
        ? buildCampusRouteScenario(this.graph, this.model)
        : buildCampusRouteScenario(this.graph, this.model, {
            targetBuildingNames: districtById(district).targetBuildingNames,
          });
    const scenario = primary ?? buildCampusRouteScenario(this.graph, this.model);
    this.routeScenario = scenario;
    this.routeProgress = 0;
    if (!scenario) {
      this.updateRouteVisual();
      return;
    }
    const waypoints = this.buildRouteWaypoints(scenario);
    const points = waypoints.points;
    if (points.length < 2) {
      this.updateRouteVisual();
      return;
    }
    this.routePoints.push(...points);
    this.routeIndoor.push(...waypoints.indoor);
    let total = 0;
    this.routeCumulative.push(0);
    for (let i = 1; i < points.length; i += 1) {
      total += points[i].distanceTo(points[i - 1]);
      this.routeCumulative.push(total);
    }
    this.routeTotalLength = total;

    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({ color: 0xff7a1a, toneMapped: false }),
    );
    line.renderOrder = 4;
    this.routeGroup.add(line);

    // 沿真实路径的发光面包屑：只显示跑动者前方的路段，避免近景大色块
    const dots = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.16, 6, 5),
      new THREE.MeshBasicMaterial({ color: 0xff8a24, toneMapped: false }),
      this.routeDotMax,
    );
    dots.frustumCulled = false;
    dots.renderOrder = 4;
    this.routeDots = dots;
    this.routeGroup.add(dots);

    const bodyMat = new THREE.MeshBasicMaterial({ color: 0xff7a1a, toneMapped: false });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfff2d0, toneMapped: false });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.85, 4, 8), bodyMat);
    body.position.y = 0.82;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.23, 10, 8), headMat);
    head.position.y = 1.52;
    this.runner.add(body, head);
    this.routeGroup.add(this.runner);
    this.updateRouteVisual();
  }

  setDistrict(district: Campus3DDistrict): void {
    if (district !== "all" && !CAMPUS_DISTRICTS.some((item) => item.id === district)) {
      return;
    }
    this.activeDistrict = district;
    this.host.dataset.district = district;
    this.updateDistrictOverlay();
    this.buildRoute();
    this.updateInteriorVisibility();
    if (this.viewMode === "ground") {
      if (this.routeScenario && this.routePoints.length >= 2) {
        this.controls.enabled = false;
        this.routeGroup.visible = true;
        this.routePaused = false;
        this.labelLayer.style.display = "none";
        for (const mesh of this.heatMeshes.values()) {
          mesh.visible = false;
        }
        this.updateGroundCamera();
      }
      this.updateRouteVisual();
    } else {
      this.focusDistrictCamera(this.viewMode === "top" ? "top" : "oblique");
      this.updateLabels();
    }
  }

  getActiveDistrict(): Campus3DDistrict {
    return this.activeDistrict;
  }

  private buildHighlight(buildingId: string | null): void {
    this.highlightGroup.clear();
    if (!buildingId) {
      return;
    }
    const info = this.buildingInfos.get(buildingId);
    if (!info || info.ringXZ.length < 3) {
      return;
    }
    const points: THREE.Vector3[] = [];
    const y0 = BASE_Y + 0.3;
    const y1 = info.roofY + 0.5;
    for (let i = 0; i < info.ringXZ.length; i += 1) {
      const a = info.ringXZ[i];
      const b = info.ringXZ[(i + 1) % info.ringXZ.length];
      points.push(new THREE.Vector3(a.x, y0, a.z), new THREE.Vector3(b.x, y0, b.z));
      points.push(new THREE.Vector3(a.x, y1, a.z), new THREE.Vector3(b.x, y1, b.z));
      points.push(new THREE.Vector3(a.x, y0, a.z), new THREE.Vector3(a.x, y1, a.z));
    }
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({
      color: 0x00c2ff,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      toneMapped: false,
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.renderOrder = 10;
    this.highlightGroup.add(lines);

    const roofPositions: number[] = [];
    const roofNormals: number[] = [];
    for (const face of triangulateRing(info.ringXZ)) {
      for (const index of face) {
        const point = info.ringXZ[index];
        roofPositions.push(point.x, info.roofY + 0.14, point.z);
        roofNormals.push(0, 1, 0);
      }
    }
    const roofGeometry = new THREE.BufferGeometry();
    roofGeometry.setAttribute("position", new THREE.Float32BufferAttribute(roofPositions, 3));
    roofGeometry.setAttribute("normal", new THREE.Float32BufferAttribute(roofNormals, 3));
    const roofMesh = new THREE.Mesh(
      roofGeometry,
      new THREE.MeshBasicMaterial({
        color: 0x00c2ff,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    roofMesh.renderOrder = 8;
    this.highlightGroup.add(roofMesh);

    const beaconHeight = 56;
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(1.4, 1.4, beaconHeight, 6),
      new THREE.MeshBasicMaterial({
        color: 0x00c2ff,
        transparent: true,
        opacity: 0.78,
        depthTest: false,
        toneMapped: false,
      }),
    );
    beacon.position.set(info.centerX, info.roofY + beaconHeight / 2, info.centerZ);
    beacon.renderOrder = 9;
    const beaconRing = new THREE.Mesh(
      new THREE.TorusGeometry(14, 1.5, 8, 26),
      new THREE.MeshBasicMaterial({
        color: 0x00c2ff,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        toneMapped: false,
      }),
    );
    beaconRing.rotation.x = Math.PI / 2;
    beaconRing.position.set(info.centerX, info.roofY + beaconHeight, info.centerZ);
    beaconRing.renderOrder = 9;
    this.highlightGroup.add(beacon, beaconRing);
  }

  private bindPicking(): void {
    let downX = 0;
    let downY = 0;
    let downButton = 0;
    this.canvas.addEventListener("pointerdown", (event) => {
      downX = event.clientX;
      downY = event.clientY;
      downButton = event.button;
    });
    this.canvas.addEventListener("pointerup", (event) => {
      if (downButton !== 0) {
        return;
      }
      if (Math.hypot(event.clientX - downX, event.clientY - downY) > 5) {
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const hits = this.raycaster.intersectObjects(
        this.buildingMeshes.map((entry) => entry.mesh),
        false,
      );
      for (const hit of hits) {
        if (hit.faceIndex === undefined) {
          continue;
        }
        const entry = this.buildingMeshes.find((item) => item.mesh === hit.object);
        if (!entry) {
          continue;
        }
        const range = entry.ranges.find(
          (item) => hit.faceIndex! >= item.startFace && hit.faceIndex! < item.endFace,
        );
        if (range) {
          this.onBuildingPick(range.buildingId);
          return;
        }
      }
      this.onBuildingPick(null);
    });
    this.canvas.addEventListener("pointermove", (event) => {
      if (event.buttons !== 0 || this.viewMode === "ground") {
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.camera);
      const hits = this.raycaster.intersectObjects(
        this.buildingMeshes.map((entry) => entry.mesh),
        false,
      );
      this.canvas.style.cursor = hits.length > 0 ? "pointer" : "";
    });
  }

  private sampleRouteAt(distance: number): {
    point: THREE.Vector3;
    direction: THREE.Vector3;
    indoor: boolean;
  } {
    if (this.routePoints.length === 0) {
      return { point: new THREE.Vector3(), direction: new THREE.Vector3(0, 0, -1), indoor: false };
    }
    if (this.routePoints.length === 1 || this.routeTotalLength <= 0) {
      return {
        point: this.routePoints[0].clone(),
        direction: new THREE.Vector3(0, 0, -1),
        indoor: this.routeIndoor[0] ?? false,
      };
    }
    const clamped = Math.max(0, Math.min(this.routeTotalLength, distance));
    let index = 1;
    while (index < this.routeCumulative.length - 1 && this.routeCumulative[index] < clamped) {
      index += 1;
    }
    const startDist = this.routeCumulative[index - 1];
    const endDist = this.routeCumulative[index];
    const span = Math.max(1e-6, endDist - startDist);
    const t = (clamped - startDist) / span;
    const a = this.routePoints[index - 1];
    const b = this.routePoints[index];
    const point = a.clone().lerp(b, t);
    const direction = b.clone().sub(a);
    if (direction.lengthSq() < 1e-6) {
      direction.set(0, 0, -1);
    } else {
      direction.normalize();
    }
    return { point, direction, indoor: (this.routeIndoor[index - 1] ?? false) || (this.routeIndoor[index] ?? false) };
  }

  private updateGroundCamera(): void {
    if (this.routePoints.length < 2) {
      return;
    }
    const distance = this.routeProgress * this.routeTotalLength;
    const current = this.sampleRouteAt(distance);
    const inside = current.indoor;
    const backDistance = inside ? 4.6 : 18;
    const aheadDistance = inside ? 9.5 : 32;
    const back = this.sampleRouteAt(Math.max(0, distance - backDistance));
    const ahead = this.sampleRouteAt(Math.min(this.routeTotalLength, distance + aheadDistance));
    this.runner.position.copy(current.point);
    this.camera.fov = inside ? 72 : 68;
    this.camera.near = 0.08;
    this.camera.far = 4000;
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(back.point.x, back.point.y + (inside ? 1.66 : 1.78), back.point.z);
    this.camera.lookAt(ahead.point.x, ahead.point.y + (inside ? 1.05 : 1.12), ahead.point.z);
    this.camera.updateProjectionMatrix();

    if (this.routeDots) {
      const matrix = new THREE.Matrix4();
      const startDistance = distance + 2;
      for (let i = 0; i < this.routeDotMax; i += 1) {
        const dotDistance = startDistance + i * 4.5;
        if (dotDistance > this.routeTotalLength) {
          matrix.makeScale(0, 0, 0);
        } else {
          const sample = this.sampleRouteAt(dotDistance);
          matrix.makeTranslation(sample.point.x, sample.point.y + 0.05, sample.point.z);
        }
        this.routeDots.setMatrixAt(i, matrix);
      }
      this.routeDots.instanceMatrix.needsUpdate = true;
    }
  }

  private updateRouteVisual(): void {
    if (this.routePoints.length === 0) {
      return;
    }
    this.host.dataset.routeProgress = this.routeProgress.toFixed(3);
    this.onRouteProgress?.(this.routeProgress);
  }

  private updateLabels(): void {
    if (this.viewMode === "ground") {
      return;
    }
    const width = this.host.clientWidth;
    const height = this.host.clientHeight;
    for (const label of this.labels) {
      const projected = label.world.clone().project(this.camera);
      if (projected.z < -1 || projected.z > 1) {
        label.el.style.display = "none";
        continue;
      }
      const x = (projected.x + 1) * 0.5 * width;
      const y = (1 - projected.y) * 0.5 * height;
      if (x < -40 || x > width + 40 || y < -20 || y > height + 40) {
        label.el.style.display = "none";
        continue;
      }
      label.el.style.display = "";
      label.el.style.left = `${x}px`;
      label.el.style.top = `${y}px`;
    }
  }

  private fitMetrics(): { distance: number; cx: number; cz: number } {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    const aspect = width / height;
    const vFov = (45 * Math.PI) / 180;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const district = this.activeDistrict;
    if (district !== "all") {
      const spec = districtById(district);
      // 多簇片区（体育区：东田径场 + 西艺体中心）取楼栋更多的主簇作为相机焦点。
      let chosen = spec.bboxes[0];
      if (spec.bboxes.length > 1) {
        let bestCount = -1;
        for (const bbox of spec.bboxes) {
          let count = 0;
          for (const info of this.buildingInfos.values()) {
            if (info.district !== district) {
              continue;
            }
            const lon =
              this.graph.origin.lon + (info.centerX + this.centerX) / (DEG_TO_M_LON * this.cosLat);
            const lat =
              this.graph.origin.lat + (this.centerY - info.centerZ) / DEG_TO_M_LAT;
            if (lon >= bbox.minLon && lon <= bbox.maxLon && lat >= bbox.minLat && lat <= bbox.maxLat) {
              count += 1;
            }
          }
          if (count > bestCount) {
            bestCount = count;
            chosen = bbox;
          }
        }
      }
      const corners = [
        this.projectLonLat(chosen.minLon, chosen.minLat),
        this.projectLonLat(chosen.maxLon, chosen.maxLat),
      ].map((point) => this.toScene(point.x, point.y));
      minX = Math.min(corners[0].x, corners[1].x);
      maxX = Math.max(corners[0].x, corners[1].x);
      minZ = Math.min(corners[0].z, corners[1].z);
      maxZ = Math.max(corners[0].z, corners[1].z);
    } else {
      for (const info of this.buildingInfos.values()) {
        for (const point of info.ringXZ) {
          minX = Math.min(minX, point.x);
          maxX = Math.max(maxX, point.x);
          minZ = Math.min(minZ, point.z);
          maxZ = Math.max(maxZ, point.z);
        }
      }
    }
    if (!Number.isFinite(minX)) {
      return { distance: 1600, cx: 0, cz: 0 };
    }
    const spanX = Math.max(120, maxX - minX);
    const spanZ = Math.max(120, maxZ - minZ);
    const fitWidth = spanX / (2 * Math.tan(hFov / 2));
    const fitHeight = spanZ / (2 * Math.tan(vFov / 2));
    return {
      distance: Math.max(fitWidth, fitHeight) * (district === "all" ? 1.12 : 1.02),
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
    };
  }

  private focusDistrictCamera(mode: "top" | "oblique"): void {
    this.camera.fov = 45;
    this.camera.near = 12;
    this.camera.far = 12000;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
    const { distance, cx, cz } = this.fitMetrics();
    if (mode === "top") {
      this.camera.position.set(cx, distance, cz + distance * 0.08);
    } else {
      const obliqueDistance = distance * (this.activeDistrict === "all" ? 0.82 : 0.68);
      this.camera.position.set(
        cx,
        obliqueDistance * Math.SQRT1_2,
        cz + obliqueDistance * Math.SQRT1_2,
      );
    }
    this.controls.target.set(cx, 0, cz);
    this.controls.update();
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.viewMode === "ground") {
      this.updateGroundCamera();
    } else {
      this.controls.update();
      this.updateLabels();
    }
  }

  private render(now: number): void {
    if (this.disposed) {
      return;
    }
    const dt = Math.min(0.1, Math.max(0, (now - this.lastTime) / 1000));
    this.lastTime = now;

    if (this.viewMode === "ground" && this.routeScenario) {
      if (!this.routePaused && this.routeTotalLength > 0) {
        this.routeProgress = (this.routeProgress + dt / 16) % 1;
        this.updateRouteVisual();
      }
      this.updateGroundCamera();
    } else {
      this.controls.update();
      this.updateLabels();
    }

    this.renderer.render(this.scene, this.camera);
    if (!this.shadowFrozen) {
      this.shadowFrozen = true;
      this.renderer.shadowMap.autoUpdate = false;
    }
    const renderInfo = this.renderer.info.render;
    this.host.dataset.drawCalls = String(renderInfo.calls);
    this.host.dataset.triangles = String(renderInfo.triangles);
    this.host.dataset.resolutionScale = this.resolutionScale.toFixed(2);
    this.updateProbeDataset();

    this.fpsFrames += 1;
    const elapsed = now - this.fpsStart;
    if (elapsed >= 500) {
      this.currentFps = (this.fpsFrames * 1000) / elapsed;
      this.host.dataset.fps = this.currentFps.toFixed(1);
      this.onFps?.(this.currentFps);
      this.fpsFrames = 0;
      this.fpsStart = now;
      if (now - this.qualityStart > 600) {
        let nextScale = this.resolutionScale;
        if (this.currentFps < 45) {
          nextScale = Math.max(0.32, this.resolutionScale - 0.08);
        } else if (this.currentFps > 58) {
          nextScale = Math.min(0.9, this.resolutionScale + 0.05);
        }
        if (Math.abs(nextScale - this.resolutionScale) > 0.01) {
          this.resolutionScale = nextScale;
          this.applyResolution();
        }
      }
    }
  }

  private applyResolution(): void {
    const base = Math.min(window.devicePixelRatio || 1, 1.25);
    this.renderer.setPixelRatio(base * this.resolutionScale);
    this.resize();
  }

  getFps(): number {
    return this.currentFps;
  }

  /** 切到可选渲染后端时暂停自建 Three.js 的常驻渲染循环，避免后台占 GPU。 */
  suspend(): void {
    if (this.disposed) {
      return;
    }
    this.renderer.setAnimationLoop(null);
  }

  /** 从可选渲染后端切回自建 Three.js。 */
  resume(): void {
    if (this.disposed) {
      return;
    }
    this.lastTime = performance.now();
    this.fpsFrames = 0;
    this.fpsStart = this.lastTime;
    this.renderer.setAnimationLoop((now) => this.render(now));
  }

  getRouteScenario(): CampusRouteScenario | null {
    return this.routeScenario;
  }

  setPeriod(periodId: PeriodId): void {
    this.activePeriod = periodId;
    for (const [id, mesh] of this.heatMeshes) {
      mesh.visible = this.viewMode !== "ground" && this.heatVisible && id === periodId;
    }
    this.host.dataset.period = periodId;
  }

  setHeatVisible(visible: boolean): void {
    this.heatVisible = visible;
    this.host.dataset.heatVisible = String(visible);
    for (const [id, mesh] of this.heatMeshes) {
      mesh.visible = this.viewMode !== "ground" && visible && id === this.activePeriod;
    }
  }

  setViewMode(mode: Campus3DViewMode): void {
    this.viewMode = mode;
    this.host.dataset.viewMode = mode;
    this.updateInteriorVisibility();
    if (mode === "ground" && this.routeScenario && this.routePoints.length >= 2) {
      this.controls.enabled = false;
      this.routeGroup.visible = true;
      this.routePaused = false;
      this.labelLayer.style.display = "none";
      for (const mesh of this.heatMeshes.values()) {
        mesh.visible = false;
      }
      this.camera.up.set(0, 1, 0);
      this.updateGroundCamera();
      this.updateRouteVisual();
    } else {
      this.routeGroup.visible = false;
      this.labelLayer.style.display = "";
      this.controls.enabled = true;
      for (const [id, mesh] of this.heatMeshes) {
        mesh.visible = this.heatVisible && id === this.activePeriod;
      }
      this.focusDistrictCamera(mode === "top" ? "top" : "oblique");
      this.updateLabels();
    }
  }

  setRouteProgress(progress: number, pause = false): void {
    this.routeProgress = Math.max(0, Math.min(1, progress));
    if (pause) {
      this.routePaused = true;
    }
    if (this.viewMode === "ground") {
      this.updateGroundCamera();
    }
    this.updateRouteVisual();
  }

  setSelectedBuilding(buildingId: string | null): void {
    this.selectedBuildingId = buildingId;
    this.buildHighlight(buildingId);
    this.host.dataset.selectedBuilding = buildingId ?? "";
  }

  getSelectedBuildingId(): string | null {
    return this.selectedBuildingId;
  }

  getBuildingName(buildingId: string): string {
    return this.buildingInfos.get(buildingId)?.name ?? buildingId;
  }

  getBuildingDetail(buildingId: string): {
    district: CampusDistrictId | null;
    enterable: boolean;
    levels: number;
    floorHeightM: number;
  } | null {
    const info = this.buildingInfos.get(buildingId);
    if (!info) {
      return null;
    }
    return {
      district: info.district,
      enterable: info.enterable,
      levels: info.levels,
      floorHeightM: info.floorHeightM,
    };
  }

  setProbeBuilding(buildingId: string | null): void {
    this.probeBuildingId = buildingId;
    this.host.dataset.probeBuilding = buildingId ?? "";
  }

  private updateProbeDataset(): void {
    if (!this.probeBuildingId) {
      return;
    }
    const point = this.getBuildingScreenPoint(this.probeBuildingId);
    if (!point) {
      return;
    }
    this.host.dataset.probeX = point.x.toFixed(1);
    this.host.dataset.probeY = point.y.toFixed(1);
  }

  /** 测试与截图用：返回某栋楼屋顶中心在画布上的 CSS 像素坐标。 */
  getBuildingScreenPoint(buildingId: string): { x: number; y: number } | null {
    const info = this.buildingInfos.get(buildingId);
    if (!info) {
      return null;
    }
    const point = new THREE.Vector3(info.centerX, info.roofY + 0.4, info.centerZ);
    point.project(this.camera);
    return {
      x: (point.x + 1) * 0.5 * this.host.clientWidth,
      y: (1 - point.y) * 0.5 * this.host.clientHeight,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.renderer.setAnimationLoop(null);
    this.observer.disconnect();
    this.controls.dispose();
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      }
    });
    this.renderer.dispose();
    this.canvas.remove();
    this.labelLayer.remove();
  }
}

export { formatSeconds };
