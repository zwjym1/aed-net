import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildCampusGraph, type CampusGeoJson } from "../src/kernel/campusGraph";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const inputArg = process.argv[2] ?? "data/campus_qilu_changqing.geojson";
const inputPath = path.isAbsolute(inputArg) ? inputArg : path.join(root, inputArg);

const geojson = JSON.parse(readFileSync(inputPath, "utf8")) as CampusGeoJson;
const features = geojson.features ?? [];

const buildings = features.filter(
  (f) => typeof f.properties.building === "string" && f.properties.building !== "no",
);
const roads = features.filter(
  (f) => typeof f.properties.highway === "string" && f.geometry.type === "LineString",
);
const barriers = features.filter((f) => typeof f.properties.barrier === "string");
const waters = features.filter((f) => f.properties.natural === "water");
const leisure = features.filter((f) => typeof f.properties.leisure === "string");
const entrances = features.filter((f) => f.properties.entrance);

const highwayStats: Record<string, number> = {};
for (const road of roads) {
  const highway = String(road.properties.highway);
  highwayStats[highway] = (highwayStats[highway] ?? 0) + 1;
}
const sortedHighwayStats = Object.fromEntries(
  Object.entries(highwayStats).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
);

const graph = buildCampusGraph(geojson);
const connectivity = graph.outdoorConnectivity;
const bridging = graph.outdoorBridging;
const elevationArtifact = JSON.parse(
  readFileSync(path.join(root, "src", "data", "campusElevation.json"), "utf8"),
) as {
  nodeElevationRel: Record<string, number>;
  buildingElevationRel: Record<string, number>;
  elevationSpanM: number;
  datumElevationM: number;
  quantiles?: Record<string, { p1: number; p5: number; p50: number; p95: number; p99: number; max: number }>;
};
const portalFromOsm = graph.buildings.filter((b) => b.entranceSource === "osm").length;
const portalProjected = graph.buildings.length - portalFromOsm;
const indoorCandidates = graph.candidates.filter((c) => c.kind === "indoor").length;
const outdoorCandidates = graph.candidates.filter((c) => c.kind === "outdoor").length;
const levels = graph.buildings.reduce((sum, b) => sum + b.levels, 0);

console.log("=== 长清校区真实 OSM 数据校验 ===");
console.log(`数据文件: ${path.relative(root, inputPath).replace(/\\/g, "/")}`);
console.log(`建筑数: ${buildings.length}`);
console.log(`道路数: ${roads.length}`);
console.log(`highway 分类统计: ${JSON.stringify(sortedHighwayStats)}`);
console.log(`barrier 数量: ${barriers.length}`);
console.log(`natural=water 数量: ${waters.length}`);
console.log(`leisure 场地数量: ${leisure.length}`);
console.log(`entrance 节点数量: ${entrances.length}`);
console.log("--- 室外路网连通性 ---");
console.log(`路网节点数: ${connectivity.nodeCount}`);
console.log(`路网边数: ${connectivity.edgeCount}`);
console.log(`路网连通分量数: ${connectivity.componentCount}`);
console.log(
  `最大连通分量占比: ${connectivity.largestComponentSharePct.toFixed(2)}% (${connectivity.largestComponentNodes}/${connectivity.nodeCount} 节点)`,
);
console.log(
  `最大连通分量里程占比: ${connectivity.largestComponentLengthSharePct.toFixed(2)}% (${connectivity.largestComponentLengthM.toFixed(0)}/${connectivity.totalLengthM.toFixed(0)} m)`,
);
console.log("--- 合规近邻桥接统计 ---");
console.log(
  `桥接前/后连通分量: ${bridging.componentsBefore} → ${bridging.componentsAfter}`,
);
console.log(
  `新增 connector_footway: ${bridging.bridgeCount} 条无向 / ${bridging.bridgeEdgeCount} 条有向 | 桥接总长 ${bridging.bridgeLengthTotalM.toFixed(1)} m | 最长单桥 ${bridging.maxBridgeLengthM.toFixed(1)} m`,
);
console.log(
  `主口径上限 ${bridging.maxBridgeLimitM} m | 放宽桥接 ${bridging.relaxedBridgeCount} 条 | 实际生效上限 ${bridging.effectiveMaxBridgeLimitM.toFixed(1)} m | 目标占比 ≥ ${bridging.targetSharePct}%`,
);
console.log("--- 三层耦合图概览 ---");
console.log(`建筑总层数(参数化骨架): ${levels}`);
console.log(`OSM 入口门户: ${portalFromOsm} / 投影默认正门: ${portalProjected}`);
const staffedCandidates = graph.candidates.filter((c) => c.facilityType === "indoor_24h_staffed").length;
const publicCandidates = graph.candidates.filter((c) => c.facilityType === "indoor_public").length;
console.log(`AED 候选点: 室内公共壁挂 ${publicCandidates} + 室内 24h 值守点 ${staffedCandidates} + 室外 24h 立柱 ${outdoorCandidates} = ${graph.candidates.length}`);
console.log("--- DEM 高程分布 ---");
const quantile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};
const elevValues = [
  ...Object.values(elevationArtifact.nodeElevationRel ?? {}),
  ...Object.values(elevationArtifact.buildingElevationRel ?? {}),
];
console.log(
  `${elevationArtifact.quantiles ? "烘焙产物记录" : "即时计算"} 分位数（n=${elevValues.length}）: ` +
    `P1=${(elevationArtifact.quantiles?.all?.p1 ?? quantile(elevValues, 0.01)).toFixed(2)}m · ` +
    `P5=${(elevationArtifact.quantiles?.all?.p5 ?? quantile(elevValues, 0.05)).toFixed(2)}m · ` +
    `P50=${(elevationArtifact.quantiles?.all?.p50 ?? quantile(elevValues, 0.5)).toFixed(2)}m · ` +
    `P95=${(elevationArtifact.quantiles?.all?.p95 ?? quantile(elevValues, 0.95)).toFixed(2)}m · ` +
    `P99=${(elevationArtifact.quantiles?.all?.p99 ?? quantile(elevValues, 0.99)).toFixed(2)}m · ` +
    `Max=${(elevationArtifact.quantiles?.all?.max ?? quantile(elevValues, 1)).toFixed(2)}m`,
);
console.log(
  `高程基准 ${elevationArtifact.datumElevationM.toFixed(2)} m | 清洗后高差跨度 ${elevationArtifact.elevationSpanM.toFixed(2)} m`,
);

const connectorEdges = graph.edges.filter((edge) => edge.kind === "connector_footway");
const overlongEdges = connectorEdges.filter((edge) => edge.lengthM > 35 + 1e-6);
const gapNodes = [...graph.nodes.values()].filter((node) => node.connectivityStatus === "osm_data_gap").length;
console.log(
  `--- 桥接硬上限与数据缺口 ---\n主连通率 ${connectivity.largestComponentSharePct.toFixed(2)}% | connector_footway ${connectorEdges.length} 条有向 | 超 35m 伪边 ${overlongEdges.length} 条 | osm_data_gap 边缘点 ${gapNodes} 个`,
);

const gateOk =
  connectivity.nodeCount >= 1800 &&
  connectivity.largestComponentSharePct >= 95.5 &&
  overlongEdges.length === 0 &&
  connectorEdges.every((edge) => edge.lengthM <= 35 + 1e-6);
console.log(`连通性门禁: ${gateOk ? "PASS" : "FAIL"}（阈值: 主连通率 ≥ 95.5% 且零超长伪边）`);
if (!gateOk) {
  process.exitCode = 1;
}
