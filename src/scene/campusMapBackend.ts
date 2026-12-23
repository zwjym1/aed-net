import type { CampusGeoJson, CampusGraph } from "../kernel/campusGraph";
import type { CampusRealModel } from "../kernel/campusRealModel";
import type { PeriodId } from "../kernel/spatiotemporalMclp";
import type { Campus3DDistrict, Campus3DViewMode } from "./CampusRealScene3D";

export type CampusRenderBackendId = "three" | "maplibre" | "osmbuildings";
export type CampusMapBackendId = Exclude<CampusRenderBackendId, "three">;

export interface CampusMapBackendOptions {
  onFps?: (fps: number) => void;
  onReady?: () => void;
  onPick?: (buildingId: string | null) => void;
  heightScale?: number;
}

export interface CampusMapBackendContext {
  host: HTMLElement;
  graph: CampusGraph;
  model: CampusRealModel;
  geojson: CampusGeoJson;
  options?: CampusMapBackendOptions;
}

/**
 * 可选地图渲染后端（MapLibre / OSMBuildings）统一接口。
 * 现有自建 Three.js 后端不实现该接口，保持原样。
 */
export interface CampusMapBackend {
  readonly id: CampusMapBackendId;
  readonly canvas: HTMLCanvasElement | null;
  onBuildingPick: (buildingId: string | null) => void;
  setViewMode(mode: Campus3DViewMode): void;
  setDistrict(district: Campus3DDistrict): void;
  setPeriod(periodId: PeriodId): void;
  setHeatVisible(visible: boolean): void;
  setSelectedBuilding(buildingId: string | null): void;
  setProbeBuilding(buildingId: string | null): void;
  setRouteProgress(progress: number, pause?: boolean): void;
  getFps(): number;
  getCameraInfo(): Record<string, unknown>;
  dispose(): void;
}
