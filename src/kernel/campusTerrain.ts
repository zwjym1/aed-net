import elevationArtifactRaw from "../data/campusElevation.json";
import type { CampusGraph } from "./campusGraph";

/**
 * 离线 DEM 地表采样器（仅运行时读取静态资产，不联网）：
 * - 2049 路网节点 + 169 建筑质心做反距离加权（IDW）插值；
 * - 供 CampusEnvironment 地表网格顶点与建筑基底共用，保证地表/楼脚一致。
 */

export interface ElevationQuantileSummary {
  count: number;
  p1: number;
  p5: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export interface TerrainGridArtifact {
  cellM: number;
  cols: number;
  rows: number;
  /** 网格第一列对应的校园局部 X（米，向东为正）。 */
  minX: number;
  /** 网格第一行对应的校园局部 Z（米，向北为正，等价于 CampusGraphNode.y）。 */
  minZ: number;
  /** 行优先（row * cols + col）的平滑相对高程（米，基准面为 0）。 */
  values: number[];
}

interface ElevationArtifact {
  nodeElevationRel: Record<string, number>;
  buildingElevationRel: Record<string, number>;
  elevationSpanM?: number;
  quantiles?: {
    before?: { all?: ElevationQuantileSummary; nodes?: ElevationQuantileSummary; buildings?: ElevationQuantileSummary };
    after?: { all?: ElevationQuantileSummary; nodes?: ElevationQuantileSummary; buildings?: ElevationQuantileSummary };
  };
  terrainGrid?: TerrainGridArtifact;
}

const artifact = elevationArtifactRaw as unknown as ElevationArtifact;
const CELL_SIZE = 64;

export interface TerrainPoint {
  x: number;
  z: number;
  elevation: number;
}

export function createTerrainSampler(points: readonly TerrainPoint[]): (x: number, z: number) => number {
  const grid = new Map<string, number[]>();
  const cells = new Map<number, { x: number; z: number; elevation: number }>();
  points.forEach((point, index) => {
    cells.set(index, point);
    const key = `${Math.floor(point.x / CELL_SIZE)},${Math.floor(point.z / CELL_SIZE)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(index);
    else grid.set(key, [index]);
  });
  if (points.length === 0) return () => 0;

  return (x: number, z: number): number => {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    let sumW = 0;
    let sumZ = 0;
    let found = 0;
    for (let ring = 0; ring <= 2 && found < 6; ring += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        for (let dz = -ring; dz <= ring; dz += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
          const bucket = grid.get(`${cx + dx},${cz + dz}`);
          if (!bucket) continue;
          for (const index of bucket) {
            const point = cells.get(index) as TerrainPoint;
            const d2 = (point.x - x) ** 2 + (point.z - z) ** 2;
            const w = 1 / (d2 + 1e-4);
            sumW += w;
            sumZ += w * point.elevation;
            found += 1;
          }
        }
      }
    }
    return sumW > 0 ? sumZ / sumW : 0;
  };
}

export interface CampusTerrain {
  sampler: (x: number, z: number) => number;
  buildingBaseRel: (buildingId: string) => number;
}

type SceneMap = (x: number, y: number) => { x: number; z: number };

export function buildCampusTerrain(graph: CampusGraph, mapToScene: SceneMap): CampusTerrain {
  const points: TerrainPoint[] = [];
  const nodeElev = artifact.nodeElevationRel ?? {};
  const buildingElev = artifact.buildingElevationRel ?? {};
  for (const node of graph.nodes.values()) {
    if (node.layer !== "outdoor") continue;
    const scene = mapToScene(node.x, node.y);
    points.push({ x: scene.x, z: scene.z, elevation: nodeElev[node.id] ?? 0 });
  }
  for (const building of graph.buildings) {
    const scene = mapToScene(building.centroid.x, building.centroid.y);
    points.push({
      x: scene.x,
      z: scene.z,
      elevation: buildingElev[building.id] ?? 0,
    });
  }
  return {
    sampler: createTerrainSampler(points),
    buildingBaseRel: (buildingId: string) => buildingElev[buildingId] ?? 0,
  };
}

export function hasBakedElevation(): boolean {
  return Object.keys(artifact.nodeElevationRel ?? {}).length > 0;
}

/**
 * 按校园局部坐标 (x, z) 查询清洗后的平滑地面相对高程（米，基准面为 0）。
 * 约定：x 向东为正，z 向北为正（与 CampusGraphNode.x / CampusGraphNode.y 同坐标系）。
 * 纯函数、零副作用、不依赖 three / DOM，供 3D 地形顶点与建筑落地贴合直接调用。
 */
export function getTerrainElevationAt(x: number, z: number): number {
  const grid = artifact.terrainGrid;
  if (!grid || grid.cols < 1 || grid.rows < 1 || grid.values.length < grid.cols * grid.rows) {
    return 0;
  }
  const rawCol = (x - grid.minX) / grid.cellM;
  const rawRow = (z - grid.minZ) / grid.cellM;
  const col = Math.max(0, Math.min(grid.cols - 1, rawCol));
  const row = Math.max(0, Math.min(grid.rows - 1, rawRow));
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  const c1 = Math.min(grid.cols - 1, c0 + 1);
  const r1 = Math.min(grid.rows - 1, r0 + 1);
  const tx = col - c0;
  const tz = row - r0;
  const v00 = grid.values[r0 * grid.cols + c0];
  const v10 = grid.values[r0 * grid.cols + c1];
  const v01 = grid.values[r1 * grid.cols + c0];
  const v11 = grid.values[r1 * grid.cols + c1];
  const top = v00 + (v10 - v00) * tx;
  const bottom = v01 + (v11 - v01) * tx;
  return top + (bottom - top) * tz;
}

/** 读取烘焙产物中清洗前后的高程分位数（P1/P5/P50/P95/P99/Max）。 */
export function getTerrainElevationQuantiles(): {
  before?: { all?: ElevationQuantileSummary; nodes?: ElevationQuantileSummary; buildings?: ElevationQuantileSummary };
  after?: { all?: ElevationQuantileSummary; nodes?: ElevationQuantileSummary; buildings?: ElevationQuantileSummary };
} {
  return artifact.quantiles ?? {};
}

/** 清洗后的高差跨度（米）。 */
export function getTerrainElevationSpanM(): number {
  return artifact.elevationSpanM ?? 0;
}
