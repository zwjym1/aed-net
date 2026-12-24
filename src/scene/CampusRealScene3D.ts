import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { applySchedulingOrbitPolicy, startFlyTo, type FlyToParams, type SmoothCameraFlight } from "./schedulingCamera";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { campusGate, cabinets, entrance } from "../render/CampusFixtures";
import { CampusEnvironment } from "../render/CampusEnvironment";
import { DispatchLayer, type Barrier } from "../render/DispatchLayer";
import { CampusFacadeFactory, type BuildingVisualMeta } from "../render/materials/CampusFacadeFactory";
import type { BuildingCategory, CampusGeoJson, CampusGraph, CampusGraphNode } from "../kernel/campusGraph";
import {
  buildCampusRouteScenario,
  computeBuildingDoor,
  type CampusDoorPoint,
  type CampusRealModel,
  type CampusRouteScenario,
} from "../kernel/campusRealModel";
import { campusDistricts as CAMPUS_DISTRICTS, campusBounds } from "../data/changqingCampus";
import {
  buildBuildingDetailMeta,
  computeDetailedDoor,
  districtById,
  partitionBuildings,
  type BuildingDetailMeta,
  type CampusDistrictId,
  type DetailedDoorPoint,
} from "../kernel/campusDistricts";
import type { PeriodId } from "../kernel/spatiotemporalMclp";
import { buildCampusTerrain, type CampusTerrain } from "../kernel/campusTerrain";
import { appendDetailedBuilding, createBucketBuffers, type ScenePoint } from "./DetailedCampusBuilder";

export type Campus3DViewMode = "top" | "oblique" | "ground";
export type Campus3DDistrict = "all" | CampusDistrictId;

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
  levels: number;
  height: number;
  baseY: number;
  roofY: number;
  ringXZ: SceneXZ[];
  centerX: number;
  centerZ: number;
  door: (CampusDoorPoint & { source?: string }) | null;
  district: CampusDistrictId | null;
  floorHeightM: number;
  enterable: boolean;
}

const BASE_Y = 0.15;
/** 真实尺度：1 单位 = 1 米，便于贴地进楼与室内楼梯比例正确。 */
const VERTICAL_SCALE = 1.0;
const DEG_TO_M_LAT = 110540;
const DEG_TO_M_LON = 111320;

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
  private readonly terrain: CampusTerrain;
  private readonly factory = new CampusFacadeFactory();
  private readonly buildingMeshes = this.factory.picks;
  private readonly environment: CampusEnvironment;
  private readonly dispatch: DispatchLayer;
  private readonly indoorMaterial = new THREE.MeshBasicMaterial({ color: 0x10b981, toneMapped: false, fog: false });
  private readonly danger: THREE.InstancedMesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private heroId = "";
  private exploded = false;
  private plan = false;
  private dive?: { start: number; from: THREE.Vector3; to: THREE.Vector3 };
  private readonly buildingInfos = new Map<string, BuildingInfo>();
  private readonly detailMeta: Map<string, BuildingDetailMeta>;
  private readonly districtByBuilding: Map<string, CampusDistrictId>;
  private routeInterior?: THREE.Mesh;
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
  private lastWayfindingProgress = -Infinity;
  private wayfindingText = "";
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
  private resolutionScale = 0.85;
  private overview = new THREE.FramebufferTexture(1, 1);
  private alternate = new THREE.FramebufferTexture(1, 1);
  private cachedMode = 0;
  private alternateReady = false;
  private warmAfter = 0;
  private scanStart = -Infinity;
  private readonly cachedCamera = new THREE.Matrix4();
  private readonly screen = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      uniforms: {
        frame: { value: this.overview },
        other: { value: this.overview },
        blend: { value: 0 },
        pulse: { value: 1 },
        extent: { value: 1 },
        radar: { value: 0 },
        angle: { value: new THREE.Vector2() },
        inverseVP: { value: new THREE.Matrix4() },
        origin: { value: new THREE.Vector3() },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `varying vec2 st; varying vec3 ray; uniform mat4 inverseVP; uniform vec3 origin;
      void main(){ st=uv; gl_Position=vec4(position.xy,0.,1.); vec4 p=inverseVP*gl_Position; ray=p.xyz/p.w-origin; }`,
      fragmentShader: `varying vec2 st; varying vec3 ray; uniform sampler2D frame; uniform vec3 origin;
      uniform vec2 angle; uniform float radar,blend,pulse,extent; uniform sampler2D other;
      void main(){
        gl_FragColor=texture2D(frame,st);
        if(blend>0.) gl_FragColor=mix(gl_FragColor,texture2D(other,st),blend);
        if((radar>0. || pulse<1.) && ray.y<0.){
          vec2 p=origin.xz-ray.xz*(origin.y/ray.y);
          float r=length(p);
          if(pulse<1.){
            float ring=abs(r/extent-pulse*(2.-pulse)*1.12);
            gl_FragColor.rgb+=vec3(.14,.68,.82)*(1.-smoothstep(.002,.025,ring))*sin(pulse*3.14159);
          }
          float glow=pow(max(0.,dot(p/max(1.,r),angle)),80.)*(1.-smoothstep(400.,1400.,r));
          gl_FragColor.rgb+=vec3(.015,.15,.18)*glow*radar;
        }
      }`,
    }),
  );
  private sceneDirty = true;
  private qualityStart = 0;
  private routeDots: THREE.InstancedMesh | null = null;
  private readonly routeDotMax = 30;
  private routeDotStride = 1;
  private routeDotLodTime = 0;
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
    this.terrain = buildCampusTerrain(this.graph, (x, y) => this.toScene(x, y));

    this.renderer = new THREE.WebGLRenderer({
      antialias: false,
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
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25) * this.resolutionScale);
    this.qualityStart = performance.now();
    this.camera = new THREE.PerspectiveCamera(45, 1, 50, 12000);
    this.controls = new OrbitControls(this.camera, this.canvas);
    // 调度安全区间：极角 25°~78°、阻尼与缩放/距离上下限防穿地。
    applySchedulingOrbitPolicy(this.controls);
    this.controls.enablePan = true;

    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "campus-3d-labels";
    this.host.append(this.labelLayer);

    this.danger = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(6, 8, 60, 8),
      new THREE.MeshBasicMaterial({
        color: 0xef4444,
        fog: false,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
      this.graph.buildings.length,
    );
    const metas = this.buildBuildings();
    this.screen.material.uniforms.extent.value =
      Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) / 2;
    this.environment = new CampusEnvironment(
      this.scene,
      this.renderer,
      geojson,
      (lon, lat) => {
        const p = this.projectLonLat(lon, lat);
        const { x, z } = this.toScene(p.x, p.y);
        return [x, z];
      },
      metas.map((m) => m.footprint),
      Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) / 2,
      this.terrain.sampler,
    );
    this.scene.add(this.factory.build(metas), this.danger);
    this.buildNamePlates();
    this.setVisualMode("realistic", true);
    this.buildDistrictOverlay();
    this.buildHeatMeshes();
    this.buildCandidates();
    {
      const point = this.projectLonLat(116.8054, 36.558);
      const { x, z } = this.toScene(point.x, point.y);
      const el = document.createElement("span");
      el.textContent = "长清校区";
      el.className = "campus-3d-label campus-place";
      this.labelLayer.append(el);
      this.labels.push({ el, world: new THREE.Vector3(x, 36, z) });
    }
    for (const info of this.buildingInfos.values()) {
      if (
        !/^(齐鲁工业大学图书馆|艺体中心|行政楼|第三食堂|校医院|第二食堂|工程训练中心|1#教学楼)$/.test(
          info.name,
        )
      )
        continue;
      const el = document.createElement("span");
      el.className = "campus-landmark";
      el.textContent = info.name.replace("齐鲁工业大学", "");
      this.labelLayer.append(el);
      this.labels.push({ el, world: new THREE.Vector3(info.centerX, info.roofY + 3, info.centerZ) });
    }
    const barriers: Barrier[] = [];
    for (const { properties, geometry } of geojson.features) {
      const water = properties.natural === "water";
      if (!water && !properties.barrier) continue;
      for (const line of [...lineCoords(geometry), ...outerRings(geometry)]) {
        barriers.push({ kind: water ? "水域" : "围墙", points: line.map(([lon, lat]) => {
          const p = this.projectLonLat(lon, lat);
          return this.toScene(p.x, p.y);
        }) });
      }
    }
    this.renderer.info.autoReset = false;
    this.dispatch = new DispatchLayer(this.host, this.graph, this.model.analysis.robustPlan.selectedNodeIds,
      (x, y) => this.toScene(x, y), (x, z) => this.groundY(x, z), node => this.floorYFromNode(node), id => {
        const door = this.buildingInfos.get(id)?.door;
        return door ? this.toScene(door.x, door.y) : undefined;
      }, barriers);
    this.scene.add(this.highlightGroup);
    this.scene.add(this.routeGroup);
    this.scene.add(this.districtOverlayGroup);
    this.routeGroup.visible = false;
    this.host.dataset.district = "all";
    this.host.dataset.detailBuildings = String(this.detailMeta.size);
    this.host.dataset.blockBuildings = String(this.graph.buildings.length - this.detailMeta.size);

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

  private groundY(x: number, z: number): number {
    return BASE_Y + this.terrain.sampler(x, z);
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

  private buildNamePlates(): void {
    const wanted = [
      "齐鲁工业大学图书馆",
      "艺体中心",
      "行政楼",
      "第三食堂",
      "校医院",
      "第二食堂",
      "工程训练中心",
      "1#教学楼",
    ];
    const targets: BuildingInfo[] = [];
    for (const name of wanted) {
      for (const info of this.buildingInfos.values()) {
        if (info.name === name) targets.push(info);
      }
    }
    if (!targets.length) return;
    const canvas = document.createElement("canvas");
    canvas.width = 1024;
    canvas.height = targets.length * 128;
    const ctx = canvas.getContext("2d")!;
    targets.forEach((info, i) => {
      const y = i * 128;
      const grad = ctx.createLinearGradient(0, y, 0, y + 128);
      grad.addColorStop(0, "#d8b478");
      grad.addColorStop(0.52, "#c59a55");
      grad.addColorStop(1, "#a87b3c");
      ctx.fillStyle = grad;
      ctx.fillRect(0, y, 1024, 128);
      ctx.strokeStyle = "#6b481d";
      ctx.lineWidth = 6;
      ctx.strokeRect(6, y + 6, 1012, 116);
      ctx.fillStyle = "#39230f";
      ctx.font = 'bold 74px "KaiTi", serif';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(info.name.replace("齐鲁工业大学", ""), 512, y + 68, 930);
    });
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const positions: number[] = [];
    const uvs: number[] = [];
    targets.forEach((info, cell) => {
      if (!info.door) return;
      const door = this.toScene(info.door.x, info.door.y);
      const nx = door.x - info.centerX,
        nz = door.z - info.centerZ;
      const len = Math.hypot(nx, nz) || 1;
      const ox = nx / len,
        oz = nz / len;
      const tx = -oz,
        tz = ox;
      const cx = door.x + ox * 0.09,
        cz = door.z + oz * 0.09;
      const half = 1.62;
      const y0 = info.baseY + 3.02,
        y1 = y0 + 0.5;
      const v1 = 1 - cell / targets.length,
        v0 = 1 - (cell + 1) / targets.length;
      const corner = (s: number, y: number) => [cx + tx * half * s, y, cz + tz * half * s];
      const [a0, a1, a2, a3] = [corner(-1, y0), corner(1, y0), corner(1, y1), corner(-1, y1)];
      for (const [p, u, v] of [
        [a0, 0, v0],
        [a1, 1, v0],
        [a2, 1, v1],
        [a0, 0, v0],
        [a2, 1, v1],
        [a3, 0, v1],
      ] as const) {
        positions.push(p[0], p[1], p[2]);
        uvs.push(u, v);
      }
    });
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    this.scene.add(
      new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide, toneMapped: false }),
      ),
    );
  }

  private buildBuildings(): BuildingVisualMeta[] {
    const landmarks = new Set(
      [...this.graph.buildings]
        .sort((a, b) => b.areaM2 - a.areaM2)
        .slice(0, 15)
        .map((b) => b.id),
    );
    this.heroId = buildCampusRouteScenario(this.graph, this.model)?.targetBuildingId ?? [...landmarks][0];
    const metas: BuildingVisualMeta[] = [];
    for (const building of this.graph.buildings) {
      const ring = cleanRing(building.footprint);
      if (ring.length < 3) {
        continue;
      }
      const ringXZ = ring.map((point) => this.toScene(point.x, point.y));
      const center = this.toScene(building.centroid.x, building.centroid.y);
      const detail = this.detailMeta.get(building.id) ?? null;
      const district = this.districtByBuilding.get(building.id) ?? null;
      const floorHeightM = detail?.floorHeightM ?? (building.category === "dormitory" ? 3.1 : 3.6);
      const levels = building.levels;
      const height = levels * floorHeightM * VERTICAL_SCALE;
      const baseElevation = this.terrain.buildingBaseRel(building.id);
      const baseY = BASE_Y + baseElevation;
      const roofY = baseY + height;
      const detailDoor: DetailedDoorPoint | null = detail ? computeDetailedDoor(this.graph, building) : null;
      const door: (CampusDoorPoint & { source?: string }) | null = detail
        ? detailDoor
        : computeBuildingDoor(this.graph, building);
      const info: BuildingInfo = {
        id: building.id,
        name: building.name,
        category: building.category,
        levels,
        height,
        baseY,
        roofY,
        ringXZ,
        centerX: center.x,
        centerZ: center.z,
        door,
        district,
        floorHeightM,
        enterable: detail !== null,
      };
      this.buildingInfos.set(building.id, info);
      const entry = door && this.toScene(door.x, door.y);
      const stadium = building.category === "sports" || /体育馆|艺体中心|礼堂/.test(building.name);
      metas.push({
        id: building.id,
        footprint: ringXZ.map((p) => [p.x, p.z]),
        levels,
        floorHeight: floorHeightM,
        isHero: building.id === this.heroId,
        isLandmark: !!detail || landmarks.has(building.id),
        foundationDepth: Math.max(2.5, ...ringXZ.map(({ x, z }) => baseY - this.terrain.sampler(x, z) + 1)),
        door: entry ? [entry.x, entry.z] : undefined,
        hasNightGateLock: building.category === 'teaching' || building.category === 'sports' || this.model.cardsByPeriod.night.get(building.id)?.nightLocked,
        baseElevation,
        facadeTheme: stadium
          ? "stadium_arc"
          : building.category === "dormitory"
            ? "dorm_balcony"
            : building.category === "library" || /图书馆|重点实验室/.test(building.name)
              ? "glass_library"
              : building.category === "teaching" || building.id.charCodeAt(building.id.length - 1) % 2
                ? "red_brick"
                : "modern_teaching",
        roofType: stadium ? "arch_stadium" : "flat_parapet",
      });
    }
    return metas;
  }

  private updateInteriorVisibility(): void {
    if (this.routeInterior) this.routeInterior.visible = this.viewMode === "ground";
    if (this.viewMode !== "ground" || this.routeInterior || !this.routeScenario) return;
    const buffers = createBucketBuffers();
    const ids = new Set(this.routeScenario.nodes.map((n) => n.buildingId));
    for (const building of this.graph.buildings) {
      if (!ids.has(building.id)) continue;
      const info = this.buildingInfos.get(building.id);
      const detail = this.detailMeta.get(building.id);
      if (!info || !detail) continue;
      const { ringXZ, centerX, centerZ, door } = info;
      const detailDoor = computeDetailedDoor(this.graph, building);
      const nodeA = this.graph.nodes.get(`${building.id}_f1_a`);
      const nodeB = this.graph.nodes.get(`${building.id}_f1_b`);
      const nodeMid = this.graph.nodes.get(`${building.id}_f1_mid`);
      if (nodeA && nodeB && nodeMid) {
        const doorScene: ScenePoint | null = door ? this.toScene(door.x, door.y) : null;
        appendDetailedBuilding(
          buffers,
          [],
          this.graph,
          {
            building,
            detail,
            ringXZ,
            centerX,
            centerZ,
            door: detailDoor,
            doorEdgeIndex: -1,
            doorT: 0,
            baseY: info.baseY,
            axisA: this.toScene(nodeA.x, nodeA.y),
            axisB: this.toScene(nodeB.x, nodeB.y),
            axisMid: this.toScene(nodeMid.x, nodeMid.y),
            doorScene,
          },
          true,
        );
      }
    }
    const data = buffers.interior;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(data.positions, 3));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(data.colors, 3));
    geometry.computeVertexNormals();
    this.routeInterior = new THREE.Mesh(
      geometry,
      // 室内改为受光材质：踏步、墙裙与扶手产生明暗层次，不再是纯平白块
      new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, emissive: 0x8b8578 }),
    );
    this.routeGroup.add(this.routeInterior);
  }

  setVisualMode(mode: "realistic" | "tactical", immediate = false): void {
    document.documentElement.dataset.visualMode = this.host.dataset.visualMode = mode;
    this.scanStart = immediate ? -Infinity : performance.now();
    this.environment.setVisualMode(mode, immediate);
    if (immediate) this.applyMix(mode === "tactical" ? 1 : 0);
  }

  private applyMix(mix: number): void {
    const value = mix.toFixed(3);
    if (this.host.dataset.mix === value) return;
    this.host.dataset.mix = value;
    this.factory.setTacticalMix(mix);
    this.danger.visible = mix > 0;
    this.danger.material.opacity = mix * 0.72;
  }

  toggleExplode(): void {
    const hero = this.buildingInfos.get(this.heroId);
    if (!hero || this.viewMode === "ground") return;
    this.exploded = !this.exploded;
    this.factory.setExplodeFactor(this.exploded ? 2.6 : 1);
    this.host.dataset.exploded = String(this.exploded);
    this.sceneDirty = true;
    this.renderer.shadowMap.needsUpdate = true;
    if (this.exploded) {
      this.dive = undefined;
      this.plan = false;
      this.controls.enableRotate = true;
      this.controls.target.set(hero.centerX, hero.height / 2, hero.centerZ);
      const span = Math.max(
        65,
        ...hero.ringXZ.map((p) => Math.hypot(p.x - hero.centerX, p.z - hero.centerZ)),
      );
      this.camera.position.copy(this.controls.target).add(new THREE.Vector3(span, span * 1.3, span * 2.4));
      this.controls.update();
    } else this.focusDistrictCamera(this.viewMode);
  }

  togglePlan(): void {
    if (this.viewMode === "ground") this.setViewMode("oblique");
    if (this.exploded) this.toggleExplode();
    this.plan = !this.plan;
    this.controls.enableRotate = !this.plan;
    const { distance, cx, cz } = this.fitMetrics();
    this.controls.target.set(cx, 0, cz);
    this.dive = {
      start: performance.now(),
      from: this.camera.position.clone(),
      to: this.plan
        ? new THREE.Vector3(cx, distance, cz + 0.01)
        : new THREE.Vector3(cx, distance * 0.58, cz + distance * 0.58),
    };
    this.viewMode = this.plan ? "top" : "oblique";
    if (!this.plan && this.activeDistrict === "all") {
      const frame = this.campusFrame("oblique");
      this.controls.target.copy(frame.target);
      this.dive.to.copy(frame.position);
    }
    this.host.dataset.viewMode = this.viewMode;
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
          return new THREE.Vector3(scene.x, this.terrain.sampler(scene.x, scene.z) + 0.52, scene.z);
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
      (typeof this.model.heatByPeriod)[PeriodId],
    ][]) {
      const positions: number[] = [];
      const colors: number[] = [];
      const uvs: number[] = [];
      for (const point of points) {
        const world = this.projectLonLat(point.lon, point.lat);
        const scene = this.toScene(world.x, world.y);
        const radius = 85 + 240 * Math.sqrt(Math.max(0, Math.min(1, point.normalized)));
        const color = heatColor(point.normalized);
        const corners: [number, number, number, number][] = [
          [scene.x - radius, scene.z - radius, 0, 0],
          [scene.x + radius, scene.z - radius, 1, 0],
          [scene.x + radius, scene.z + radius, 1, 1],
          [scene.x - radius, scene.z - radius, 0, 0],
          [scene.x + radius, scene.z + radius, 1, 1],
          [scene.x - radius, scene.z + radius, 0, 1],
        ];
        for (const [x, z, u, v] of corners) {
          positions.push(x, this.terrain.sampler(x, z) + 0.19, z);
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
            float falloff = 1.0 - smoothstep(0.05, 1.0, d);
            gl_FragColor = vec4(vColor, falloff * 0.22);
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

  private readonly markers = new THREE.Group();
  private readonly gate = new THREE.Vector3();
  private cabinet?: THREE.Vector3;

  focusFixture(kind: "gate" | "aed" | "people"): void {
    if (kind === "people") {
      const { eye, target } = this.dispatch.pedestrianView;
      this.controls.minDistance = 1;
      this.controls.target.copy(target);
      this.camera.position.copy(eye);
      this.controls.update();
      this.sceneDirty = true;
      return;
    }
    const target = kind === "gate" ? this.gate : this.cabinet;
    if (!target) return;
    this.controls.minDistance = 1;
    this.controls.target.copy(target);
    this.controls.target.y += kind === "gate" ? 3.7 : 0.93;
    this.camera.position
      .copy(target)
      .add(kind === "gate" ? new THREE.Vector3(3, 4.3, 26) : new THREE.Vector3(0.94, 1.32, 2.95));
    this.controls.update();
    this.sceneDirty = true;
  }

  private buildCandidates(): void {
    const p = this.projectLonLat(...entrance);
    const gate = this.toScene(p.x, p.y);
    this.gate.set(gate.x, this.terrain.sampler(gate.x, gate.z), gate.z);
    this.scene.add(campusGate(this.gate), this.markers);
    const positions: THREE.Vector3[] = [];
    const indoorCandidates = this.graph.candidates.filter((c) => c.kind === "indoor");
    const outdoorCandidates = this.graph.candidates.filter((c) => c.kind === "outdoor");

    if (indoorCandidates.length > 0) {
      const geometry = new THREE.OctahedronGeometry(6, 0);
      geometry.scale(1, 1.5, 1);
      const mesh = new THREE.InstancedMesh(geometry, this.indoorMaterial, indoorCandidates.length);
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
      this.markers.add(mesh);
    }

    if (outdoorCandidates.length > 0) {
      const pillarGeometry = new THREE.CylinderGeometry(1.3, 1.8, 13, 8);
      const pillarMaterial = new THREE.MeshBasicMaterial({ color: 0x0f8a68 });
      const pillars = new THREE.InstancedMesh(pillarGeometry, pillarMaterial, outdoorCandidates.length);
      const capGeometry = new THREE.OctahedronGeometry(6, 0);
      const capMaterial = new THREE.MeshBasicMaterial({ color: 0x10b981, toneMapped: false, fog: false });
      const caps = new THREE.InstancedMesh(capGeometry, capMaterial, outdoorCandidates.length);
      const matrix = new THREE.Matrix4();
      outdoorCandidates.forEach((candidate, index) => {
        const node = this.graph.nodes.get(candidate.nodeId);
        if (!node) {
          return;
        }
        const scene = this.toScene(node.x, node.y);
        const ground = this.groundY(scene.x, scene.z);
        matrix.makeTranslation(scene.x, ground + 6.5, scene.z);
        pillars.setMatrixAt(index, matrix);
        matrix.makeTranslation(scene.x, ground + 15, scene.z);
        caps.setMatrixAt(index, matrix);
      });
      pillars.instanceMatrix.needsUpdate = true;
      caps.instanceMatrix.needsUpdate = true;
      pillars.frustumCulled = false;
      caps.frustumCulled = false;
      this.markers.add(pillars, caps);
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
        candidate.kind === "indoor"
          ? (info?.roofY ?? 18) + 6
          : this.groundY(scene.x, scene.z) + 15;
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(7, 1.0, 8, 28),
        new THREE.MeshBasicMaterial({
          color: 0x10b981,
          transparent: true,
          opacity: 0.95,
          depthTest: false,
          toneMapped: false,
        }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(scene.x, y, scene.z);
      ring.renderOrder = 9;
      ring.userData.indoor = candidate.kind === "indoor";
      this.markers.add(ring);
      const base =
        candidate.kind === "outdoor"
          ? this.environment.roadside(scene.x, scene.z)
          : new THREE.Vector3(scene.x, this.floorYFromNode(node), scene.z);
      positions.push(base);
      if (!this.cabinet || candidate.kind === "outdoor") this.cabinet = base;

      const label = document.createElement("span");
      label.className = "campus-3d-label";
      label.textContent = candidate.label.replace("24h 室外立柱 · ", "24h立柱 · ");
      this.labelLayer.append(label);
      this.labels.push({
        el: label,
        world: new THREE.Vector3(scene.x, y + 9, scene.z),
      });
    }
    if (positions.length) this.scene.add(cabinets(positions));
  }

  private floorYFromNode(node: CampusGraphNode): number {
    if (node.buildingId && node.floor) {
      const meta = this.buildingInfos.get(node.buildingId);
      if (meta) {
        return meta.baseY + (node.floor - 1) * meta.floorHeightM;
      }
    }
    const scene = this.toScene(node.x, node.y);
    return this.groundY(scene.x, scene.z) + node.z * VERTICAL_SCALE;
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
    for (const part of this.runner.children) {
      if (part instanceof THREE.Mesh) {
        part.geometry.dispose();
        (part.material as THREE.Material).dispose();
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
    const nodePoint = (node: CampusGraphNode): { x: number; y: number; z: number; indoor: boolean } => {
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
          this.pushRoutePoint(points, indoor, doorScene.x, info.baseY + 0.14, doorScene.z, true);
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
    this.routeInterior = undefined;
    this.clearRouteGroup();
    const district = this.activeDistrict;
    const primary =
      district === "all"
        ? buildCampusRouteScenario(this.graph, this.model, this.activePeriod === "evening" ? { targetBuildingNames: ["建筑 18"] } : {})
        : buildCampusRouteScenario(this.graph, this.model, {
            targetBuildingNames: districtById(district).targetBuildingNames,
          });
    const scenario = primary ?? buildCampusRouteScenario(this.graph, this.model);
    this.dispatch.setRoute(scenario);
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

    const ribbon: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];
      const side = new THREE.Vector3(b.z - a.z, 0, a.x - b.x)
        .normalize()
        .multiplyScalar(waypoints.indoor[i] ? 0.065 : 0.135);
      for (const [p, sign] of [
        [a, -1],
        [a, 1],
        [b, 1],
        [a, -1],
        [b, 1],
        [b, -1],
      ] as const)
        ribbon.push(p.x + side.x * sign, p.y + 0.018, p.z + side.z * sign);
    }
    const pathGeometry = new THREE.BufferGeometry();
    pathGeometry.setAttribute("position", new THREE.Float32BufferAttribute(ribbon, 3));
    const line = new THREE.Mesh(
      pathGeometry,
      new THREE.MeshBasicMaterial({
        color: 0xffab52,
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    line.renderOrder = 4;
    this.routeGroup.add(line);

    // 沿真实路径的发光面包屑：只显示跑动者前方的路段，避免近景大色块
    const dots = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.32, 0.84, 3).rotateX(Math.PI / 2).scale(1, 0.12, 1),
      new THREE.MeshBasicMaterial({ color: 0xffe1a8, toneMapped: false }),
      this.routeDotMax,
    );
    dots.frustumCulled = false;
    dots.renderOrder = 4;
    this.routeDots = dots;
    this.routeGroup.add(dots);

    const basic = (color: number) => new THREE.MeshBasicMaterial({ color, toneMapped: false });
    const paint = (g: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const attr = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
      for (let i = 0; i < attr.count; i += 1) attr.setXYZ(i, c.r, c.g, c.b);
      g.setAttribute("color", attr);
      return g;
    };
    const limbMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const bodyMat = basic(0xff7a1a);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.2, 0.69, 10), bodyMat);
    body.position.y = 0.96;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.185, 12, 8), basic(0xfff2d0));
    head.position.y = 1.48;
    this.runner.add(body, head);
    for (const side of [-1, 1]) {
      // 裤腿与跑鞋合并为单个顶点色网格，保持每帧绘制次数不变
      const leg = new THREE.Mesh(
        mergeGeometries([
          paint(new THREE.BoxGeometry(0.135, 0.64, 0.16), 0x263c4c),
          paint(new THREE.BoxGeometry(0.155, 0.075, 0.27).translate(0, -0.3, 0.055), 0x141d24),
        ]),
        limbMat,
      );
      leg.position.set(side * 0.115, 0.32, 0);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.54, 0.16), bodyMat);
      arm.position.set(side * 0.285, 0.965, 0);
      this.runner.add(leg, arm);
    }
    // 急救包、医疗十字、头盔与反光背心合并为一次绘制
    const gear = mergeGeometries([
      paint(new THREE.BoxGeometry(0.4, 0.47, 0.17).translate(0, 1, -0.24), 0xb72729),
      paint(new THREE.BoxGeometry(0.23, 0.065, 0.015).translate(0, 1, -0.34), 0xfff2d0),
      paint(new THREE.BoxGeometry(0.065, 0.23, 0.015).translate(0, 1, -0.34), 0xfff2d0),
      paint(
        new THREE.SphereGeometry(0.205, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.56).translate(0, 1.49, 0),
        0xffd23f,
      ),
      paint(new THREE.CylinderGeometry(0.235, 0.235, 0.035, 14, 1, true).translate(0, 1.5, 0), 0xe8b021),
      paint(new THREE.CylinderGeometry(0.268, 0.218, 0.3, 10, 1, true).translate(0, 1.11, 0), 0xf6f8f2),
    ]);
    this.runner.add(
      new THREE.Mesh(
        gear,
        new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }),
      ),
    );
    this.routeGroup.add(this.runner);
    this.updateRouteVisual();
  }

  setDistrict(district: Campus3DDistrict): void {
    if (district !== "all" && !CAMPUS_DISTRICTS.some((item) => item.id === district)) {
      return;
    }
    this.sceneDirty = true;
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
    const y0 = info.baseY + 0.3;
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
    let low = 1;
    let high = this.routeCumulative.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.routeCumulative[middle] < clamped) low = middle + 1;
      else high = middle;
    }
    const index = low;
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
    return {
      point,
      direction,
      indoor: (this.routeIndoor[index - 1] ?? false) || (this.routeIndoor[index] ?? false),
    };
  }

  private updateGroundCamera(): void {
    if (this.routePoints.length < 2) {
      return;
    }
    const distance = this.routeProgress * this.routeTotalLength;
    const current = this.sampleRouteAt(distance);
    const inside = current.indoor;
    if (!inside) this.wayfindingText = "";
    else if (this.routeScenario && Math.abs(this.routeProgress - this.lastWayfindingProgress) > 0.003) {
      this.lastWayfindingProgress = this.routeProgress;
      let nearest = Infinity;
      for (const node of this.routeScenario.nodes) {
        if (!node.buildingId || node.layer !== "indoor") continue;
        const p = this.toScene(node.x, node.y);
        const dist = (current.point.x - p.x) ** 2 + (current.point.z - p.z) ** 2;
        const info = this.buildingInfos.get(node.buildingId);
        if (!info || dist >= nearest) continue;
        nearest = dist;
        const level = (current.point.y - info.baseY - 0.14) / info.floorHeightM + 1;
        const floor = THREE.MathUtils.clamp(Math.round(level), 1, info.levels);
        const climbing = Math.abs(current.direction.y) > 0.1 && info.levels > 1;
        const lower = THREE.MathUtils.clamp(Math.floor(level + 0.0001), 1, info.levels - 1);
        const text = climbing
          ? current.direction.y > 0
            ? `${lower}F → ${lower + 1}F`
            : `${lower + 1}F → ${lower}F`
          : `${floor}F`;
        this.wayfindingText = `${info.name} · ${text}`;
      }
    }
    if (this.host.dataset.wayfinding !== this.wayfindingText) this.host.dataset.wayfinding = this.wayfindingText;
    if (this.routeInterior) {
      const interiorVisible =
        inside ||
        this.sampleRouteAt(Math.min(distance + 30, this.routeTotalLength)).indoor ||
        this.sampleRouteAt(Math.max(distance - 12, 0)).indoor;
      if (this.routeInterior.visible !== interiorVisible) this.routeInterior.visible = interiorVisible;
    }
    const backDistance = inside ? 0.35 : 10;
    const aheadDistance = inside ? 2.4 : 19;
    const back = this.sampleRouteAt(Math.max(0, distance - backDistance));
    const ahead = this.sampleRouteAt(Math.min(this.routeTotalLength, distance + aheadDistance));
    this.runner.position.copy(current.point);
    this.runner.position.y += Math.abs(Math.sin(distance * 3.6)) * 0.055;
    this.runner.visible = !inside && distance > 2;
    const stride = Math.sin(distance * 3.6);
    this.environment.setRunnerShadow(this.runner.visible ? current.point : null, stride);
    for (let i = 2; i < 6; i++) {
      const limb = this.runner.children[i];
      const arm = i === 3 || i === 5;
      limb.position.z = (i === 2 || i === 5 ? 1 : -1) * stride * (arm ? 0.2 : 0.155);
      limb.rotation.x = -limb.position.z * (arm ? 2.1 : 2.6);
    }
    this.runner.rotation.y = Math.atan2(current.direction.x, current.direction.z);
    const fov = inside ? 72 : 68;
    if (this.camera.fov !== fov || this.camera.near !== 0.08 || this.camera.far !== 450) {
      this.camera.fov = fov;
      this.camera.near = 0.08;
      this.camera.far = 450;
      this.camera.updateProjectionMatrix();
    }
    this.camera.up.set(0, 1, 0);
    this.camera.position.set(back.point.x, back.point.y + (inside ? 1.66 : 1.78), back.point.z);
    const targetY = inside
      ? back.point.y + 1.38 + THREE.MathUtils.clamp(ahead.point.y - back.point.y, -1.4, 1.4)
      : ahead.point.y + 1.12;
    this.camera.lookAt(ahead.point.x, targetY, ahead.point.z);

    if (this.routeDots) {
      const matrix = new THREE.Matrix4();
      const startDistance = distance + 2;
      if (this.routeDotLodTime < performance.now() && !this.routePaused) {
        this.routeDotStride = this.currentFps < 25 ? 3 : this.currentFps < 32 ? 2 : 1;
        this.routeDotLodTime = performance.now() + 500;
      }
      let dotDirty = false;
      for (let i = 0; i < this.routeDotMax; i += 1) {
        const dotDistance = startDistance + i * 4.5;
        if (i % this.routeDotStride !== 0) {
          if (this.routeDots.instanceMatrix.array[i * 16] !== 0) {
            matrix.makeScale(0, 0, 0);
            this.routeDots.setMatrixAt(i, matrix);
            dotDirty = true;
          }
          continue;
        }
        dotDirty = true;
        if (dotDistance > this.routeTotalLength) {
          matrix.makeScale(0, 0, 0);
        } else {
          const sample = this.sampleRouteAt(dotDistance);
          matrix.makeRotationFromEuler(
            new THREE.Euler(
              -Math.asin(sample.direction.y),
              Math.atan2(sample.direction.x, sample.direction.z),
              0,
              "YXZ",
            ),
          );
          if (sample.indoor) matrix.scale(new THREE.Vector3(0.48, 0.48, 0.48));
          matrix.setPosition(sample.point.x, sample.point.y + 0.08, sample.point.z);
        }
        this.routeDots.setMatrixAt(i, matrix);
      }
      if (dotDirty) this.routeDots.instanceMatrix.needsUpdate = true;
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
    const occupied: { x: number; y: number; half: number }[] = [];
    for (const label of this.labels) {
      const projected = label.world.clone().project(this.camera);
      if (
        projected.z < -1 ||
        projected.z > 1 ||
        (label.el.classList.contains("campus-place") &&
          (this.camera.position.y < 650 || this.activeDistrict !== "all"))
      ) {
        label.el.style.display = "none";
        continue;
      }
      const x = (projected.x + 1) * 0.5 * width;
      const y = (1 - projected.y) * 0.5 * height;
      if (x < -40 || x > width + 40 || y < -20 || y > height + 40) {
        label.el.style.display = "none";
        continue;
      }
      const landmark = label.el.classList.contains("campus-landmark");
      const half = (label.el.textContent?.length ?? 0) * 6 + 16;
      if (
        landmark &&
        (this.camera.position.y < 90 ||
          y < 92 ||
          y > height - 78 ||
          x < half ||
          x > width - half ||
          occupied.some((p) => Math.abs(p.y - y) < 42 && Math.abs(p.x - x) < p.half + half))
      ) {
        label.el.style.display = "none";
        continue;
      }
      occupied.push({ x, y, half });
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
            const lon = this.graph.origin.lon + (info.centerX + this.centerX) / (DEG_TO_M_LON * this.cosLat);
            const lat = this.graph.origin.lat + (this.centerY - info.centerZ) / DEG_TO_M_LAT;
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
      const sw = this.projectLonLat(campusBounds.minLon, campusBounds.minLat);
      const ne = this.projectLonLat(campusBounds.maxLon, campusBounds.maxLat);
      ({ x: minX, z: maxZ } = this.toScene(sw.x, sw.y));
      ({ x: maxX, z: minZ } = this.toScene(ne.x, ne.y));
    }
    if (!Number.isFinite(minX)) {
      return { distance: 1600, cx: 0, cz: 0 };
    }
    const spanX = Math.max(120, maxX - minX);
    const spanZ = Math.max(120, maxZ - minZ);
    const fitWidth = spanX / (2 * Math.tan(hFov / 2));
    const fitHeight = spanZ / (2 * Math.tan(vFov / 2));
    return {
      distance: Math.max(fitWidth, fitHeight) * (district === "all" ? 1.23 : 1.02),
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
    };
  }

  private campusFrame(mode: "top" | "oblique") {
    const aspect = this.camera.aspect;
    const pitch = THREE.MathUtils.degToRad(mode === "top" ? 86 : 45);
    const yaw = aspect < 1 ? 0 : THREE.MathUtils.degToRad(mode === "top" ? -90 : -87);
    const back = new THREE.Vector3().setFromSphericalCoords(1, Math.PI / 2 - pitch, yaw);
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const up = back.clone().cross(right);
    const tan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const fx = tan * aspect * .91;
    const fy = tan * (1 - Math.min(.44, 188 / this.host.clientHeight));
    // 对每个校界点解 |x - cx| <= fx * (distance - depth)，纵向同理。
    let l = -Infinity, r = -Infinity, t = -Infinity, b = -Infinity;
    for (const p of this.environment.boundaryProfile) {
      const x = p.dot(right) / fx, y = p.dot(up) / fy, depth = p.dot(back);
      l = Math.max(l, depth - x);
      r = Math.max(r, depth + x);
      t = Math.max(t, depth + y);
      b = Math.max(b, depth - y);
    }
    const distance = Math.max(l + r, t + b) / 2;
    const target = right.multiplyScalar(fx * (r - l) / 2).addScaledVector(up, fy * (t - b) / 2);
    const position = target.clone().addScaledVector(back, distance);
    target.addScaledVector(back, -target.y / back.y);
    this.controls.maxDistance = Math.max(6500, position.distanceTo(target) + 10);
    return { position, target };
  }

  private focusDistrictCamera(mode: "top" | "oblique"): void {
    this.camera.fov = 45;
    this.camera.near = 12;
    this.camera.far = 12000;
    this.camera.up.set(0, 1, 0);
    this.camera.updateProjectionMatrix();
    if (this.activeDistrict === "all") {
      const { position, target } = this.campusFrame(mode);
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.update();
      return;
    }
    const { distance, cx, cz } = this.fitMetrics();
    if (mode === "top") {
      this.camera.position.set(cx, distance, cz + distance * 0.08);
    } else {
      const obliqueDistance = distance * 0.68 * Math.SQRT1_2;
      this.camera.position.set(cx, obliqueDistance, cz + obliqueDistance);
    }
    this.controls.target.set(cx, 0, cz);
    this.controls.update();
  }

  private resize(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.sceneDirty = true;
    this.renderer.setSize(width, height, false);
    const refit = this.activeDistrict === "all" && this.camera.aspect !== width / height &&
      this.controls.getDistance() > 900 && !this.dive && !this.exploded;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    if (this.viewMode === "ground") {
      this.updateGroundCamera();
    } else if (refit) {
      this.focusDistrictCamera(this.viewMode);
    } else {
      this.controls.update();
      this.updateLabels();
    }
  }

  private flight?: SmoothCameraFlight;

  /** 调度视角平滑运镜：flyTo({ target, position, durationMs })。 */
  flyTo(params: FlyToParams): void {
    this.dive = undefined;
    this.flight?.cancel();
    this.flight = startFlyTo(this.camera, this.controls.target, params);
  }

  private render(now: number): void {
    if (this.disposed) {
      return;
    }
    if (this.flight) {
      if (!this.flight.update(now)) this.flight = undefined;
      this.controls.update();
    }
    this.renderer.info.reset();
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

    if (this.dive) {
      const t = THREE.MathUtils.clamp((now - this.dive.start) / 700, 0, 1);
      this.camera.position.lerpVectors(this.dive.from, this.dive.to, t * t * (3 - 2 * t));
      this.controls.update();
      if (t === 1) this.dive = undefined;
    }
    if (this.viewMode !== "ground") {
      this.camera.near = Math.max(0.2, Math.min(this.controls.getDistance(), this.camera.position.y) * 0.25);
      this.camera.updateProjectionMatrix();
    }
    this.markers.visible = this.camera.position.y > 35 && this.viewMode !== "ground";
    this.labelLayer.style.display = this.markers.visible ? "" : "none";
    const mix = this.environment.update(now);
    this.applyMix(mix);
    // 静止镜头预烘焙另一态；镜头、尺寸、数据或楼层变化时两张底图同时失效。
    if (this.sceneDirty || !this.cachedCamera.equals(this.camera.matrixWorld)) this.alternateReady = false;
    const settled = mix === 0 || mix === 1;
    const cache =
      !this.dive && (settled || this.alternateReady);
    const refresh =
      !cache ||
      this.sceneDirty ||
      !this.cachedCamera.equals(this.camera.matrixWorld) ||
      (!this.alternateReady && mix !== this.cachedMode);
    if (refresh) {
      this.renderer.render(this.scene, this.camera);
      if (cache) {
        if (
          this.overview.image.width !== this.canvas.width ||
          this.overview.image.height !== this.canvas.height
        ) {
          this.overview.dispose();
          this.overview = new THREE.FramebufferTexture(this.canvas.width, this.canvas.height);
          this.alternate.dispose();
          this.alternate = new THREE.FramebufferTexture(this.canvas.width, this.canvas.height);
          this.screen.material.uniforms.frame.value = this.overview;
        }
        this.cachedMode = mix;
        this.warmAfter = now + 450;
        this.renderer.copyFramebufferToTexture(this.overview);
        this.cachedCamera.copy(this.camera.matrixWorld);
      }
      this.sceneDirty = !cache;
    }
    if (cache) {
      if (!refresh && !this.alternateReady && settled && now > this.warmAfter) {
        this.environment.setVisualMode(mix ? "realistic" : "tactical", true);
        this.applyMix(1 - mix);
        this.renderer.render(this.scene, this.camera);
        this.renderer.copyFramebufferToTexture(this.alternate);
        this.host.dataset.alternateCalls = String(this.renderer.info.render.calls);
        this.environment.setVisualMode(mix ? "tactical" : "realistic", true);
        this.applyMix(mix);
        this.alternateReady = true;
      }
      const u = this.screen.material.uniforms;
      u.other.value = this.alternateReady ? this.alternate : this.overview;
      u.blend.value = this.alternateReady ? Math.abs(mix - this.cachedMode) : 0;
      u.pulse.value = THREE.MathUtils.clamp((now - this.scanStart) / 700, 0, 1);
      u.inverseVP.value.multiplyMatrices(this.camera.matrixWorld, this.camera.projectionMatrixInverse);
      u.origin.value.copy(this.camera.position);
      u.angle.value.set(Math.cos(now * 0.00085), Math.sin(now * 0.00085));
      u.radar.value = mix;
      this.screen.frustumCulled = false;
      this.renderer.render(this.screen, this.camera);
    }
    this.dispatch.render(this.renderer, this.camera, now, this.viewMode === "ground", this.routeProgress);
    this.host.dataset.drawCalls = String(this.renderer.info.render.calls);
    this.host.dataset.triangles = String(this.renderer.info.render.triangles);
    if (!this.host.dataset.firstFrameMs) {
      this.host.dataset.firstFrameMs = performance.now().toFixed(1);
      requestAnimationFrame(() => {
        this.host.dataset.nextFrameMs = performance.now().toFixed(1);
      });
    }
    if (!this.shadowFrozen) {
      this.shadowFrozen = true;
      this.renderer.shadowMap.autoUpdate = false;
    }
    this.host.dataset.cached = String(!refresh);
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
      if (this.viewMode === "ground" && !this.routePaused && now - this.qualityStart > 1200) {
        let nextScale = this.resolutionScale;
        if (this.currentFps < 30) nextScale = Math.max(0.26, this.resolutionScale - 0.02);
        else if (this.currentFps > 34) nextScale = Math.min(0.38, this.resolutionScale + 0.02);
        if (Math.abs(nextScale - this.resolutionScale) > 0.01) {
          this.resolutionScale = nextScale;
          this.applyResolution();
        }
        this.qualityStart = now;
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
    this.sceneDirty = true;
    const night = periodId === "night";
    if (night || this.activePeriod === "night") this.setVisualMode(night ? "tactical" : "realistic");
    this.activePeriod = periodId;
    this.indoorMaterial.color.setHex(night ? 0x77808c : 0x10b981);
    for (const marker of this.markers.children) if (marker.userData.indoor) marker.visible = !night;
    this.dispatch.setPeriod(periodId);
    this.buildRoute();
    if (this.viewMode === "ground") this.updateGroundCamera();
    let count = 0;
    const matrix = new THREE.Matrix4();
    for (const card of this.model.cardsByPeriod[periodId].values()) {
      const info = this.buildingInfos.get(card.buildingId);
      if (info && card.responseSec > 240)
        this.danger.setMatrixAt(count++, matrix.makeTranslation(info.centerX, info.roofY + 30, info.centerZ));
    }
    this.host.dataset.dangerCount = String(count);
    this.danger.count = count;
    this.danger.instanceMatrix.needsUpdate = true;
    this.danger.computeBoundingSphere();
    for (const [id, mesh] of this.heatMeshes) {
      mesh.visible = this.viewMode !== "ground" && this.heatVisible && id === periodId;
    }
    this.host.dataset.period = periodId;
  }

  setHeatVisible(visible: boolean): void {
    this.sceneDirty = true;
    this.heatVisible = visible;
    this.host.dataset.heatVisible = String(visible);
    for (const [id, mesh] of this.heatMeshes) {
      mesh.visible = this.viewMode !== "ground" && visible && id === this.activePeriod;
    }
  }

  setViewMode(mode: Campus3DViewMode): void {
    this.dive = undefined;
    if (this.exploded) this.toggleExplode();
    this.plan = false;
    this.controls.enableRotate = true;
    this.controls.minDistance = 25;
    this.viewMode = mode;
    if (mode !== "ground") {
      this.factory.updateCloseView(null);
      this.environment.setStreetView(null);
      this.environment.setRunnerShadow(null);
    }
    this.sceneDirty = true;
    this.fpsFrames = 0;
    this.qualityStart = this.fpsStart = performance.now();
    this.resolutionScale = mode === "ground" ? 0.36 : 0.85;
    this.applyResolution();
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
      if (!this.routePaused && this.viewMode === "ground") {
        this.resolutionScale = 0.9;
        this.applyResolution();
      }
      this.routePaused = true;
    }
    if (this.viewMode === "ground") {
      this.updateGroundCamera();
    }
    this.updateRouteVisual();
  }

  setSelectedBuilding(buildingId: string | null): void {
    this.sceneDirty = true;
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
    this.dispatch.dispose();
    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => material.dispose());
      }
    });
    this.overview.dispose();
    this.alternate.dispose();
    this.screen.geometry.dispose();
    this.screen.material.dispose();
    delete document.documentElement.dataset.visualMode;
    this.renderer.dispose();
    this.canvas.remove();
    this.labelLayer.remove();
  }
}

export { formatSeconds };
