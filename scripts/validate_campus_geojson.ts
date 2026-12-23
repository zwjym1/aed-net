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
console.log("--- 三层耦合图概览 ---");
console.log(`建筑总层数(参数化骨架): ${levels}`);
console.log(`OSM 入口门户: ${portalFromOsm} / 投影默认正门: ${portalProjected}`);
console.log(`AED 候选点: 室内 ${indoorCandidates} + 室外 24h 立柱 ${outdoorCandidates} = ${graph.candidates.length}`);

const gateOk =
  connectivity.componentCount <= 30 && connectivity.largestComponentSharePct >= 60;
console.log(`连通性门禁: ${gateOk ? "PASS" : "FAIL"}（阈值: 连通分量 ≤ 30 且最大分量 ≥ 60%）`);
if (!gateOk) {
  process.exitCode = 1;
}
