import { Map as MapLibreMap, setWorkerUrl, type GeoJSONSource } from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import type { PeriodId } from "../kernel/spatiotemporalMclp";
import type { Campus3DDistrict, Campus3DViewMode } from "./CampusRealScene3D";
import type { CampusMapBackend, CampusMapBackendContext } from "./campusMapBackend";
import {
  buildCampusMapFeatures,
  campusBbox,
  computeMapCamera,
  districtSpecById,
  unionBbox,
  type CampusMapFeatureCollection,
  type LonLatBBox,
} from "./campusMapLayers";

// Vite 预打包会把 maplibre-gl 入口挪到 .vite/deps，必须显式指定同目录 worker 的 URL。
setWorkerUrl(maplibreWorkerUrl);

const SATELLITE_ATTRIBUTION =
  "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community";
const DATA_ATTRIBUTION = "建筑数据 © OpenStreetMap contributors · ODbL 1.0";

const BUILDING_LAYER = "campus-buildings-3d";
const BUILDING_OUTLINE_LAYER = "campus-buildings-outline";
const SELECTED_LAYER = "campus-building-selected";
const SELECTED_OUTLINE_LAYER = "campus-building-selected-outline";

/**
 * 与自建版保持同一语义：169 栋始终全部渲染，片区切换只移动机位，不隐藏其他楼宇。
 */
function buildingFilter(): unknown {
  return ["==", ["get", "kind"], "building"];
}

export class MapLibreCampusBackend implements CampusMapBackend {
  readonly id = "maplibre" as const;
  readonly canvas: HTMLCanvasElement | null;
  onBuildingPick: (buildingId: string | null) => void = () => {};
  onFpsCallback?: (fps: number) => void;

  private readonly host: HTMLElement;
  private readonly root: HTMLDivElement;
  private readonly attribution: HTMLDivElement;
  private readonly map: MapLibreMap;
  private readonly features: CampusMapFeatureCollection;
  private readonly campusBounds: LonLatBBox;
  private readonly resizeObserver: ResizeObserver;
  private readonly fpsProbe: number;
  private viewMode: Campus3DViewMode = "top";
  private district: Campus3DDistrict = "all";
  private periodId: PeriodId = "morning";
  private selectedBuildingId: string | null = null;
  private probeBuildingId: string | null = null;
  private currentFps = 0;
  private disposed = false;
  private autoFit = true;
  private mapLoaded = false;

  constructor(context: CampusMapBackendContext) {
    const { host, graph, geojson, options } = context;
    this.host = host;
    this.onBuildingPick = options?.onPick ?? (() => {});
    this.onFpsCallback = options?.onFps;
    this.campusBounds = campusBbox(geojson);
    this.features = buildCampusMapFeatures(graph, geojson, {
      heightScale: options?.heightScale ?? 1,
    });

    this.root = document.createElement("div");
    this.root.className = "campus-map-root maplibre-campus-root";
    host.append(this.root);

    this.attribution = document.createElement("div");
    this.attribution.className = "crv-backend-attribution";
    this.attribution.innerHTML = `<span class="is-online-flag">离线本地瓦片</span> 卫星底图 ${SATELLITE_ATTRIBUTION} · ${DATA_ATTRIBUTION}`;
    host.append(this.attribution);

    const base = import.meta.env.BASE_URL || "/";
    const style = {
      version: 8,
      name: "campus-satellite-extrusion",
      sources: {
        satellite: {
          type: "raster",
          tiles: [`${base}tiles/satellite/{z}/{x}/{y}.jpg`],
          tileSize: 256,
          minzoom: 13,
          maxzoom: 18,
          attribution: SATELLITE_ATTRIBUTION,
        },
        campus: {
          type: "geojson",
          data: this.features as never,
        },
        selected: {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        },
      },
      layers: [
        { id: "campus-bg", type: "background", paint: { "background-color": "#dfe8ea" } },
        {
          id: "campus-satellite",
          type: "raster",
          source: "satellite",
          paint: { "raster-opacity": 1, "raster-fade-duration": 0 },
        },
        {
          id: "campus-green",
          type: "fill",
          source: "campus",
          filter: ["==", ["get", "kind"], "green"],
          paint: { "fill-color": "#5f8f5a", "fill-opacity": 0.2 },
        },
        {
          id: "campus-water",
          type: "fill",
          source: "campus",
          filter: ["==", ["get", "kind"], "water"],
          paint: { "fill-color": "#3a86a8", "fill-opacity": 0.36 },
        },
        {
          id: "campus-roads",
          type: "line",
          source: "campus",
          filter: ["==", ["get", "kind"], "road"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#fff8e7",
            "line-opacity": 0.5,
            "line-width": [
              "match",
              ["get", "highway"],
              ["primary", "secondary", "tertiary"],
              2.2,
              ["residential", "service", "unclassified"],
              1.4,
              0.9,
            ],
          },
        },
        {
          id: BUILDING_LAYER,
          type: "fill-extrusion",
          source: "campus",
          filter: buildingFilter() as never,
          paint: {
            "fill-extrusion-color": ["get", "color"],
            "fill-extrusion-height": ["get", "height"],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.94,
            "fill-extrusion-vertical-gradient": true,
          },
        },
        {
          id: BUILDING_OUTLINE_LAYER,
          type: "line",
          source: "campus",
          filter: buildingFilter() as never,
          paint: {
            "line-color": "#ffffff",
            "line-opacity": 0.55,
            "line-width": 0.7,
          },
        },
        {
          id: SELECTED_LAYER,
          type: "fill-extrusion",
          source: "selected",
          paint: {
            "fill-extrusion-color": "#ffd43b",
            "fill-extrusion-height": ["get", "height"],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 1,
            "fill-extrusion-vertical-gradient": true,
          },
        },
        {
          id: SELECTED_OUTLINE_LAYER,
          type: "line",
          source: "selected",
          paint: { "line-color": "#fff3bf", "line-width": 2, "line-opacity": 0.95 },
        },
      ],
    };

    const initialCamera = computeMapCamera(this.campusBounds, 1400, 900, "top");
    this.map = new MapLibreMap({
      container: this.root,
      style: style as never,
      center: initialCamera.center,
      zoom: initialCamera.zoom,
      pitch: initialCamera.pitch,
      bearing: initialCamera.bearing,
      attributionControl: false,
      maxPitch: 72,
      minZoom: 12,
      maxZoom: 19,
    });
    this.map.dragRotate.disable();
    this.map.touchZoomRotate.disableRotation();

    const mapCanvas = this.map.getCanvas();
    mapCanvas.classList.add("campus-3d-canvas", "maplibre-3d-canvas");
    mapCanvas.dataset.backend = "maplibre";
    this.canvas = mapCanvas;

    this.map.on("load", () => {
      this.mapLoaded = true;
      this.map.resize();
      this.applyDistrictFilter();
      this.applyCamera();
      this.applySelection();
    });
    this.map.once("idle", () => {
      if (this.disposed) {
        return;
      }
      mapCanvas.dataset.ready = "true";
      host.dataset.backendReady = "true";
      options?.onReady?.();
    });
    this.map.on("dragstart", () => {
      this.autoFit = false;
    });
    this.map.on("click", (event) => {
      const hits = this.map.queryRenderedFeatures(event.point, { layers: [BUILDING_LAYER] });
      const buildingId = hits[0]?.properties?.building_id;
      this.onBuildingPick(typeof buildingId === "string" && buildingId ? buildingId : null);
    });

    this.resizeObserver = new ResizeObserver(() => {
      this.map.resize();
      if (this.autoFit && !this.disposed) {
        this.applyCamera();
      }
    });
    this.resizeObserver.observe(host);

    this.fpsProbe = this.startFpsProbe();
  }

  private computeCamera(mode: Campus3DViewMode, district: Campus3DDistrict) {
    const width = Math.max(320, this.host.clientWidth || this.root.clientWidth || 1400);
    const height = Math.max(240, this.host.clientHeight || this.root.clientHeight || 900);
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

  private applyDistrictFilter(): void {
    if (!this.mapLoaded) {
      return;
    }
    const filter = buildingFilter() as never;
    this.map.setFilter(BUILDING_LAYER, filter);
    this.map.setFilter(BUILDING_OUTLINE_LAYER, filter);
  }

  private applySelection(): void {
    if (!this.mapLoaded) {
      return;
    }
    const source = this.map.getSource("selected") as GeoJSONSource | undefined;
    if (!source) {
      return;
    }
    const features =
      this.selectedBuildingId === null
        ? []
        : this.features.features.filter(
            (item) =>
              item.properties.kind === "building" &&
              item.properties.building_id === this.selectedBuildingId,
          );
    source.setData({
      type: "FeatureCollection",
      features,
    } as never);
  }

  private applyCamera(): void {
    if (this.disposed) {
      return;
    }
    const camera = this.computeCamera(this.viewMode, this.district);
    this.map.jumpTo({
      center: camera.center,
      zoom: camera.zoom,
      pitch: camera.pitch,
      bearing: camera.bearing,
    });
  }

  setViewMode(mode: Campus3DViewMode): void {
    if (mode === "ground") {
      // 贴地跟跑/室内路线仅自建 Three.js 后端支持；地图后端保持当前机位。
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
    this.applyDistrictFilter();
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
  }

  setRouteProgress(_progress: number, _pause = false): void {
    // 地图后端不渲染贴地路线。
  }

  getCameraInfo(): Record<string, unknown> {
    const center = this.map.getCenter();
    return {
      backend: this.id,
      center: [Number(center.lng.toFixed(6)), Number(center.lat.toFixed(6))],
      zoom: Number(this.map.getZoom().toFixed(2)),
      pitch: Number(this.map.getPitch().toFixed(1)),
      bearing: Number(this.map.getBearing().toFixed(1)),
    };
  }

  private markCanvas(): void {
    if (!this.canvas) {
      return;
    }
    this.canvas.dataset.period = this.periodId;
    this.canvas.dataset.viewMode = this.viewMode;
    this.canvas.dataset.district = this.district;
    this.canvas.dataset.selectedBuilding = this.selectedBuildingId ?? "";
    this.canvas.dataset.probeBuilding = this.probeBuildingId ?? "";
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
      // 与自建 Three.js 的常驻渲染循环对齐：每帧主动触发重绘，比较真实渲染帧率。
      this.map.triggerRepaint();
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
    this.resizeObserver.disconnect();
    this.map.remove();
    this.root.remove();
    this.attribution.remove();
    delete this.host.dataset.backendReady;
    delete this.host.dataset.fps;
  }
}
