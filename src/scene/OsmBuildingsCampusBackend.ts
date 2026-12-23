import osmbScriptUrl from "@community-garden/osmbuildings/dist/OSMBuildings/OSMBuildings.js?url";
import type { PeriodId } from "../kernel/spatiotemporalMclp";
import type { Campus3DDistrict, Campus3DViewMode } from "./CampusRealScene3D";
import type { CampusMapBackend, CampusMapBackendContext } from "./campusMapBackend";
import {
  buildOsmBuildingsFeatureCollection,
  campusBbox,
  computeMapCamera,
  districtSpecById,
  unionBbox,
  type CampusBuildingFeatureCollection,
  type LonLatBBox,
} from "./campusMapLayers";

const SATELLITE_ATTRIBUTION =
  "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community";
const DATA_ATTRIBUTION = "建筑数据 © OpenStreetMap contributors · ODbL 1.0";

interface OSMBBuildingInstance {
  canvas: HTMLCanvasElement;
  container: HTMLDivElement;
  features: { items: unknown[] };
  basemapGrid?: { tiles: Record<string, { isReady?: boolean }> };
  on(type: string, fn: (event: unknown) => void): void;
  off(type: string, fn: (event: unknown) => void): void;
  setPosition(position: { latitude: number; longitude: number }): void;
  setZoom(zoom: number): void;
  setTilt(tilt: number): void;
  setRotation(rotation: number): void;
  setSize(width: number, height: number): void;
  addMapTiles(url: string, options?: Record<string, unknown>): unknown;
  addGeoJSON(data: unknown, options?: Record<string, unknown>): unknown;
  highlight(callback: (feature: { id?: string; properties: Record<string, unknown> }) => string | false | null | undefined): void;
  getZoom(): number;
  getTilt(): number;
  getRotation(): number;
  getPosition(): { latitude: number; longitude: number };
  destroy(): void;
}

type OSMBCtor = new (options: Record<string, unknown>) => OSMBBuildingInstance;

let scriptPromise: Promise<OSMBCtor> | null = null;

function loadOsmBuildings(): Promise<OSMBCtor> {
  const existing = (window as unknown as { OSMBuildings?: OSMBCtor }).OSMBuildings;
  if (existing) {
    return Promise.resolve(existing);
  }
  if (!scriptPromise) {
    scriptPromise = new Promise<OSMBCtor>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = osmbScriptUrl;
      script.async = true;
      script.dataset.campusBackend = "osmbuildings";
      script.onload = () => {
        const ctor = (window as unknown as { OSMBuildings?: OSMBCtor }).OSMBuildings;
        if (ctor) {
          resolve(ctor);
        } else {
          reject(new Error("OSMBuildings 脚本已加载但未暴露全局构造器"));
        }
      };
      script.onerror = () => reject(new Error("OSMBuildings 脚本加载失败"));
      document.head.append(script);
    });
  }
  return scriptPromise;
}

export class OsmBuildingsCampusBackend implements CampusMapBackend {
  readonly id = "osmbuildings" as const;
  canvas: HTMLCanvasElement | null = null;
  onBuildingPick: (buildingId: string | null) => void = () => {};

  private readonly host: HTMLElement;
  private readonly root: HTMLDivElement;
  private readonly attribution: HTMLDivElement;
  private readonly features: CampusBuildingFeatureCollection;
  private readonly campusBounds: LonLatBBox;
  private osmb: OSMBBuildingInstance | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private fpsProbe = 0;
  private readyTimer = 0;
  private disposed = false;
  private autoFit = true;
  private viewMode: Campus3DViewMode = "top";
  private district: Campus3DDistrict = "all";
  private periodId: PeriodId = "morning";
  private selectedBuildingId: string | null = null;
  private probeBuildingId: string | null = null;
  private currentFps = 0;
  private onFpsCallback?: (fps: number) => void;
  private onReadyCallback?: () => void;
  private ready = false;
  private pointerHandler?: (event: unknown) => void;

  constructor(context: CampusMapBackendContext) {
    const { host, graph, geojson, options } = context;
    this.host = host;
    this.onBuildingPick = options?.onPick ?? (() => {});
    this.onFpsCallback = options?.onFps;
    this.onReadyCallback = options?.onReady;
    this.campusBounds = campusBbox(geojson);
    this.features = buildOsmBuildingsFeatureCollection(graph, geojson, {
      heightScale: options?.heightScale ?? 1,
    });

    this.root = document.createElement("div");
    this.root.className = "campus-map-root osmb-campus-root";
    host.append(this.root);

    this.attribution = document.createElement("div");
    this.attribution.className = "crv-backend-attribution";
    this.attribution.innerHTML = `<span class="is-online-flag">离线本地瓦片</span> 卫星底图 ${SATELLITE_ATTRIBUTION} · ${DATA_ATTRIBUTION}`;
    host.append(this.attribution);
    host.dataset.backendMounted = "osmbuildings";

    void this.init();
  }

  private async init(): Promise<void> {
    try {
      const OSMBuildings = await loadOsmBuildings();
      if (this.disposed) {
        return;
      }
      const camera = this.computeCamera(this.viewMode, this.district);
      const osmb = new OSMBuildings({
        container: this.root,
        position: { latitude: camera.center[1], longitude: camera.center[0] },
        zoom: camera.zoom,
        minZoom: 12,
        maxZoom: 19,
        rotation: camera.bearing,
        tilt: camera.pitch,
        attribution: DATA_ATTRIBUTION,
        fastMode: false,
        state: false,
      });
      this.osmb = osmb;
      osmb.canvas.classList.add("campus-3d-canvas", "osmb-3d-canvas");
      osmb.canvas.dataset.backend = "osmbuildings";
      this.canvas = osmb.canvas;

      const base = import.meta.env.BASE_URL || "/";
      osmb.addMapTiles(`${base}tiles/satellite/{z}/{x}/{y}.jpg`);
      osmb.addGeoJSON(this.features, { minZoom: 12, maxZoom: 19 });

      this.pointerHandler = (event: unknown) => {
        const payload = event as { features?: { id?: string }[]; moved?: boolean; button?: number };
        if (payload.button !== undefined && payload.button !== 0) {
          return;
        }
        const features = payload.features;
        if (!features || features.length === 0) {
          this.onBuildingPick(null);
          return;
        }
        const id = features[0]?.id;
        this.onBuildingPick(typeof id === "string" && id ? id : null);
      };
      osmb.on("pointerup", this.pointerHandler);

      // 重新应用初始状态（构造器会读取 URL 查询参数）。
      this.applyStateToMap();

      this.resizeObserver = new ResizeObserver(() => {
        if (!this.osmb || this.disposed) {
          return;
        }
        this.osmb.setSize(this.host.clientWidth, this.host.clientHeight);
        if (this.autoFit) {
          this.applyCamera();
        }
      });
      this.resizeObserver.observe(this.host);

      this.fpsProbe = this.startFpsProbe();
      this.waitReady();
    } catch (error) {
      this.host.dataset.backendError = String(error);
      console.error(error);
      this.attribution.innerHTML = `<span class="is-online-flag is-error">OSMBuildings 后端加载失败</span> ${String(error)}`;
    }
  }

  private waitReady(): void {
    const started = performance.now();
    const poll = () => {
      if (this.disposed || !this.osmb) {
        return;
      }
      const osmb = this.osmb;
      const featureCount = osmb.features?.items?.length ?? 0;
      const tiles = osmb.basemapGrid?.tiles ?? {};
      const tileKeys = Object.keys(tiles);
      const readyTiles = tileKeys.filter((key) => tiles[key]?.isReady).length;
      const elapsed = performance.now() - started;
      const tilesDone = tileKeys.length > 0 && readyTiles >= tileKeys.length;
      if ((featureCount > 0 && tilesDone) || elapsed > 12_000) {
        this.ready = true;
        this.host.dataset.backendReady = "true";
        this.host.dataset.osmbFeatures = String(featureCount);
        this.host.dataset.osmbTiles = String(readyTiles);
        osmb.canvas.dataset.ready = "true";
        this.markCanvas();
        this.onReadyCallback?.();
        return;
      }
      this.readyTimer = window.setTimeout(poll, 100);
    };
    this.readyTimer = window.setTimeout(poll, 150);
  }

  private applyStateToMap(): void {
    if (!this.osmb) {
      return;
    }
    this.osmb.setPosition({
      latitude: this.computeCamera(this.viewMode, this.district).center[1],
      longitude: this.computeCamera(this.viewMode, this.district).center[0],
    });
    const camera = this.computeCamera(this.viewMode, this.district);
    this.osmb.setZoom(camera.zoom);
    this.osmb.setTilt(camera.pitch);
    this.osmb.setRotation(camera.bearing);
    this.osmb.setSize(this.host.clientWidth, this.host.clientHeight);
    this.applySelection();
    this.markCanvas();
  }

  private computeCamera(mode: Campus3DViewMode, district: Campus3DDistrict) {
    const width = Math.max(320, this.host.clientWidth || 1400);
    const height = Math.max(240, this.host.clientHeight || 900);
    const cameraMode = mode === "top" ? "top" : "oblique";
    const bbox =
      district === "all"
        ? this.campusBounds
        : (() => {
            const spec = districtSpecById(district);
            return spec ? unionBbox(spec.bboxes) : this.campusBounds;
          })();
    return computeMapCamera(bbox, width, height, cameraMode);
  }

  private applyCamera(): void {
    if (!this.osmb || this.disposed) {
      return;
    }
    const camera = this.computeCamera(this.viewMode, this.district);
    this.osmb.setPosition({ latitude: camera.center[1], longitude: camera.center[0] });
    this.osmb.setZoom(camera.zoom);
    this.osmb.setTilt(camera.pitch);
    this.osmb.setRotation(camera.bearing);
  }

  private applySelection(): void {
    if (!this.osmb) {
      return;
    }
    const selectedId = this.selectedBuildingId;
    this.osmb.highlight((feature) =>
      selectedId !== null && feature.id === selectedId ? "#ffd43b" : false,
    );
  }

  private markCanvas(): void {
    const canvas = this.canvas;
    if (!canvas) {
      return;
    }
    canvas.dataset.period = this.periodId;
    canvas.dataset.viewMode = this.viewMode;
    canvas.dataset.district = this.district;
    canvas.dataset.selectedBuilding = this.selectedBuildingId ?? "";
    canvas.dataset.probeBuilding = this.probeBuildingId ?? "";
  }

  setViewMode(mode: Campus3DViewMode): void {
    if (mode === "ground") {
      return;
    }
    this.viewMode = mode;
    this.autoFit = true;
    this.applyCamera();
    this.markCanvas();
  }

  setDistrict(district: Campus3DDistrict): void {
    this.district = district;
    this.autoFit = true;
    this.applyCamera();
    this.markCanvas();
  }

  setPeriod(periodId: PeriodId): void {
    this.periodId = periodId;
    this.markCanvas();
  }

  setHeatVisible(visible: boolean): void {
    this.root.dataset.heatVisible = String(visible);
  }

  setSelectedBuilding(buildingId: string | null): void {
    this.selectedBuildingId = buildingId;
    this.applySelection();
    this.markCanvas();
  }

  setProbeBuilding(buildingId: string | null): void {
    this.probeBuildingId = buildingId;
    this.markCanvas();
  }

  setRouteProgress(_progress: number, _pause = false): void {
    // OSMBuildings 后端不渲染贴地路线。
  }

  getCameraInfo(): Record<string, unknown> {
    if (!this.osmb) {
      return { backend: this.id, mounted: false };
    }
    const position = this.osmb.getPosition();
    return {
      backend: this.id,
      center: [Number(position.longitude.toFixed(6)), Number(position.latitude.toFixed(6))],
      zoom: Number(this.osmb.getZoom().toFixed(2)),
      pitch: Number(this.osmb.getTilt().toFixed(1)),
      bearing: Number(this.osmb.getRotation().toFixed(1)),
      features: this.osmb.features?.items?.length ?? 0,
    };
  }

  private startFpsProbe(): number {
    let frames = 0;
    let start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      if (this.disposed) {
        return;
      }
      frames += 1;
      const elapsed = now - start;
      if (elapsed >= 500) {
        this.currentFps = (frames * 1000) / elapsed;
        this.host.dataset.fps = this.currentFps.toFixed(1);
        this.onFpsCallback?.(this.currentFps);
        frames = 0;
        start = now;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return raf;
  }

  getFps(): number {
    return this.currentFps;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.fpsProbe);
    window.clearTimeout(this.readyTimer);
    this.resizeObserver?.disconnect();
    if (this.osmb && this.pointerHandler) {
      this.osmb.off("pointerup", this.pointerHandler);
    }
    this.osmb?.destroy();
    this.osmb = null;
    this.root.remove();
    this.attribution.remove();
    delete this.host.dataset.backendMounted;
    delete this.host.dataset.backendReady;
    delete this.host.dataset.osmbFeatures;
    delete this.host.dataset.osmbTiles;
    delete this.host.dataset.fps;
  }
}
