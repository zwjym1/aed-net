import { describe, expect, it, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCampusGraph, type CampusGeoJson, type CampusGraph } from "../src/kernel/campusGraph";
import {
  getTerrainElevationAt,
  getTerrainElevationQuantiles,
  getTerrainElevationSpanM,
} from "../src/kernel/campusTerrain";
import { solveCampusSpatiotemporalMclp } from "../src/kernel/spatiotemporalMclp";
import {
  DEFAULT_SCHEDULING_CAMERA_CONFIG,
  isSchedulingFpvEnabled,
  applySchedulingOrbitPolicy,
  startFlyTo,
  type OrbitPolicyTarget,
} from "../src/scene/schedulingCamera";
import * as THREE from "three";

const root = path.resolve(__dirname, "..");

let graph: CampusGraph;
let artifact: {
  nodeCount: number;
  buildingCount: number;
  elevationSpanM: number;
  maxObservedGrade: number;
  flaggedSteepNonStepEdges: number;
  nodeElevationRel: Record<string, number>;
  buildingElevationRel: Record<string, number>;
  terrainGrid: { cellM: number; cols: number; rows: number; minX: number; minZ: number; values: number[] };
  quantiles: {
    before: { all: { p1: number; p5: number; p50: number; p95: number; p99: number; max: number } };
    after: { all: { p1: number; p5: number; p50: number; p95: number; p99: number; max: number } };
  };
  cleanup: { envelopeCapAbsM: number; softBandM: number };
};

beforeAll(() => {
  const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
  graph = buildCampusGraph(JSON.parse(raw) as CampusGeoJson);
  artifact = JSON.parse(
    readFileSync(path.join(root, "src", "data", "campusElevation.json"), "utf8"),
  );
});

describe("改造2：室外路网合规近邻桥接（35m 硬上限）", () => {
  it("35m 合规桥接后主连通率不低于 95.5%，超出上限的边缘点保持未连通", () => {
    const bridging = graph.outdoorBridging;
    expect(bridging.componentsBefore).toBeGreaterThanOrEqual(15);
    expect(graph.outdoorConnectivity.largestComponentSharePct).toBeGreaterThanOrEqual(95.5);
    expect(graph.outdoorConnectivity.componentCount).toBeLessThanOrEqual(10);
    expect(bridging.bridgeCount).toBeGreaterThan(0);
    expect(bridging.bridgeEdgeCount).toBe(bridging.bridgeCount * 2);
    expect(bridging.bridgedComponentCount).toBeGreaterThanOrEqual(10);
    expect(bridging.bridges.length).toBe(bridging.bridgeCount);
    expect(bridging.relaxedBridgeCount).toBe(0);
    expect(bridging.maxBridgeLimitM).toBeLessThanOrEqual(35);
  });

  it("桥接不改变室外节点数量且零超长伪边，未连通边缘点显式标记 osm_data_gap", () => {
    expect(graph.outdoorConnectivity.nodeCount).toBe(2049);
    expect(graph.outdoorBridging.effectiveMaxBridgeLimitM).toBe(35);
    expect(graph.outdoorBridging.maxBridgeLengthM).toBeLessThanOrEqual(35 + 1e-6);
    const bridgeEdges = graph.edges.filter((edge) => edge.kind === "connector_footway");
    expect(bridgeEdges.length).toBe(graph.outdoorBridging.bridgeEdgeCount);
    for (const edge of bridgeEdges) {
      expect(edge.layer).toBe("outdoor");
      expect(edge.exposed).toBe(true);
      expect(edge.lengthM).toBeLessThanOrEqual(35 + 1e-6);
    }
    const gapNodes = [...graph.nodes.values()].filter((node) => node.connectivityStatus === "osm_data_gap");
    const connectedNodes = [...graph.nodes.values()].filter((node) => node.connectivityStatus === "connected");
    expect(gapNodes.length).toBeGreaterThan(0);
    expect(connectedNodes.length).toBeGreaterThan(1800);
    for (const node of gapNodes) {
      expect(node.layer).toBe("outdoor");
      expect(node.id).toBeTruthy();
    }
  });

  it("桥接结果确定且统计可复现", () => {
    const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
    const again = buildCampusGraph(JSON.parse(raw) as CampusGeoJson);
    expect(again.outdoorBridging.bridgeCount).toBe(graph.outdoorBridging.bridgeCount);
    expect(again.outdoorBridging.bridges).toEqual(graph.outdoorBridging.bridges);
  });
});

describe("改造3：DEM 边界噪点清洗与平滑查询", () => {
  it("输出 P1/P5/P50/P95/P99/Max 分位数，极端高程被柔和压缩", () => {
    const q = getTerrainElevationQuantiles();
    expect(q.before?.all?.p99).toBeGreaterThan(q.after?.all?.p99 as number);
    const before = artifact.quantiles.before.all;
    const after = artifact.quantiles.after.all;
    expect(before.max).toBeGreaterThan(60);
    expect(after.max).toBeLessThan(before.p99 + artifact.cleanup.softBandM + 1);
    expect(after.p5).toBeGreaterThan(0);
    expect(after.p5).toBeLessThan(after.p50);
    expect(after.p50).toBeLessThan(after.p95);
    expect(after.p95).toBeLessThanOrEqual(after.p99);
    expect(after.max).toBeLessThanOrEqual(after.p99 + 0.05);
    expect(artifact.elevationSpanM).toBeGreaterThan(10);
    expect(artifact.elevationSpanM).toBeLessThan(40);
    expect(artifact.flaggedSteepNonStepEdges).toBe(0);
    expect(artifact.maxObservedGrade).toBeLessThanOrEqual(0.16 + 1e-3);
  });

  it("烘焙产物结构完整且 getTerrainElevationAt 平滑有界", () => {
    expect(artifact.nodeCount).toBe(2049);
    expect(artifact.buildingCount).toBe(169);
    expect(Object.keys(artifact.nodeElevationRel)).toHaveLength(2049);
    expect(Object.keys(artifact.buildingElevationRel)).toHaveLength(169);
    expect(artifact.terrainGrid.cols).toBeGreaterThan(10);
    expect(artifact.terrainGrid.rows).toBeGreaterThan(10);
    expect(artifact.terrainGrid.values).toHaveLength(artifact.terrainGrid.cols * artifact.terrainGrid.rows);
    expect(getTerrainElevationSpanM()).toBeCloseTo(artifact.elevationSpanM, 5);
    const grid = artifact.terrainGrid;
    const maxX = grid.minX + (grid.cols - 1) * grid.cellM;
    const maxZ = grid.minZ + (grid.rows - 1) * grid.cellM;
    let previous: number | null = null;
    let maxStep = 0;
    // 沿东西向 5m 步长连续采样，验证地面高程连续平滑且无畸形跳变。
    for (let row = 0; row <= 20; row += 1) {
      const z = grid.minZ + ((maxZ - grid.minZ) * row) / 20;
      previous = null;
      for (let x = grid.minX; x <= maxX; x += 5) {
        const value = getTerrainElevationAt(x, z);
        expect(Number.isFinite(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(-0.01);
        expect(value).toBeLessThanOrEqual(artifact.elevationSpanM + 0.01);
        if (previous !== null) maxStep = Math.max(maxStep, Math.abs(value - previous));
        previous = value;
      }
    }
    expect(maxStep).toBeLessThan(1.5);
    // 网格外坐标平滑截断、不产生 NaN
    expect(Number.isFinite(getTerrainElevationAt(grid.minX - 500, grid.minZ - 500))).toBe(true);
  });
});

describe("改造1 & 4：默认口径与调度相机策略", () => {
  it("spatiotemporalMclp 默认物理口径为 realistic_v2 且与显式口径一致", () => {
    const def = solveCampusSpatiotemporalMclp(graph, { weather: "clear", budgetK: 4, maxCurveK: 2 });
    const v2 = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      budgetK: 4,
      maxCurveK: 2,
      physicsProfile: "realistic_v2",
    });
    const legacy = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      budgetK: 4,
      maxCurveK: 2,
      physicsProfile: "legacy_v1",
    });
    expect(def.robustPlan.compositeCoveragePct).toBeCloseTo(v2.robustPlan.compositeCoveragePct, 9);
    expect(def.robustPlan.compositeCoveragePct).not.toBeCloseTo(legacy.robustPlan.compositeCoveragePct, 3);
  }, 60_000);

  it("OrbitControls 极角/阻尼/缩放约束与 FPV 默认关闭、flyTo 平滑插值", () => {
    expect(DEFAULT_SCHEDULING_CAMERA_CONFIG.minPolarAngleDeg).toBeCloseTo(25, 5);
    expect(DEFAULT_SCHEDULING_CAMERA_CONFIG.maxPolarAngleDeg).toBeCloseTo(78, 5);
    expect(DEFAULT_SCHEDULING_CAMERA_CONFIG.fpvEnabled).toBe(false);
    expect(isSchedulingFpvEnabled()).toBe(false);

    const controls: OrbitPolicyTarget = {
      minPolarAngle: 0,
      maxPolarAngle: Math.PI,
      enableDamping: false,
      dampingFactor: 0,
      minDistance: 0,
      maxDistance: Infinity,
      minZoom: 0.1,
      maxZoom: 100,
    };
    applySchedulingOrbitPolicy(controls);
    expect(controls.minPolarAngle).toBeCloseTo((25 * Math.PI) / 180, 6);
    expect(controls.maxPolarAngle).toBeCloseTo((78 * Math.PI) / 180, 6);
    expect(controls.enableDamping).toBe(true);
    expect(controls.dampingFactor).toBeGreaterThan(0);
    expect(controls.minDistance).toBeGreaterThan(0);
    expect(controls.maxDistance).toBeLessThan(Infinity);
    expect(controls.minZoom).toBeGreaterThan(0);
    expect(controls.maxZoom).toBeLessThan(Infinity);

    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 0, 0);
    const target = new THREE.Vector3(0, 0, 0);
    const endTarget = new THREE.Vector3(10, 0, 10);
    const flight = startFlyTo(
      camera,
      target,
      { target: endTarget, position: [20, 30, 40], durationMs: 1000 },
      0,
    );
    expect(flight.update(500)).toBe(true);
    expect(camera.position.x).toBeGreaterThan(0);
    expect(camera.position.x).toBeLessThan(20);
    expect(target.x).toBeGreaterThan(0);
    expect(target.x).toBeLessThan(10);
    expect(flight.update(1200)).toBe(false);
    expect(flight.done).toBe(true);
    expect(camera.position.distanceTo(new THREE.Vector3(20, 30, 40))).toBeLessThan(1e-6);
    expect(target.distanceTo(endTarget)).toBeLessThan(1e-6);
  });
});
