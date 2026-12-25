import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildCampusGraph, type CampusGeoJson } from "../src/kernel/campusGraph";
import {
  buildCampusRouteScenario,
  createCampusRealModel,
} from "../src/kernel/campusRealModel";
import {
  CAMPUS_DISTRICTS,
  buildBuildingDetailMeta,
  computeDetailedDoor,
  defaultFloorHeightM,
  districtBounds,
  districtContainsPoint,
  districtForBuilding,
  partitionBuildings,
  readFloorHeightM,
} from "../src/kernel/campusDistricts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const geojson = JSON.parse(
  readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8"),
) as CampusGeoJson;
const graph = buildCampusGraph(geojson);
const model = createCampusRealModel(graph);
const meta = buildBuildingDetailMeta(graph, geojson);
const partition = partitionBuildings(graph);

function distanceToRing(point: { x: number; y: number }, ring: { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-9 ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t)));
  }
  return best;
}

describe("分级精度校园：三个重点片区", () => {
  it("真实经纬度范围与楼栋划分：169 栋全保留，102 栋高精度可进入，67 栋仅外观", () => {
    expect(graph.buildings.length).toBe(169);
    expect(partition.teaching.length).toBe(40);
    expect(partition.living.length).toBe(56);
    expect(partition.sports.length).toBe(6);
    expect(partition.detail.length).toBe(102);
    expect(partition.block.length).toBe(67);
    expect(meta.size).toBe(102);

    const teachingNames = new Set(partition.teaching.map((b) => b.name));
    expect(teachingNames.has("国家重点实验室")).toBe(true);
    expect(teachingNames.has("实验楼")).toBe(true);
    expect(teachingNames.has("3#教学楼")).toBe(true);
    expect(teachingNames.has("1#公共教学楼")).toBe(true);

    const livingNames = new Set(partition.living.map((b) => b.name));
    expect(livingNames.has("第三食堂")).toBe(true);
    expect(livingNames.has("15号楼")).toBe(true);
    expect(livingNames.has("九号楼")).toBe(true);

    const sportsNames = new Set(partition.sports.map((b) => b.name));
    expect(sportsNames.has("艺体中心")).toBe(true);
    expect(sportsNames.has("教学楼")).toBe(true);

    for (const district of CAMPUS_DISTRICTS) {
      const bounds = districtBounds(district);
      expect(bounds.maxLon).toBeGreaterThan(bounds.minLon);
      expect(bounds.maxLat).toBeGreaterThan(bounds.minLat);
      expect(bounds.minLon).toBeGreaterThanOrEqual(116.79);
      expect(bounds.maxLon).toBeLessThanOrEqual(116.84);
      expect(bounds.minLat).toBeGreaterThanOrEqual(36.54);
      expect(bounds.maxLat).toBeLessThanOrEqual(36.57);
    }

    for (const building of graph.buildings) {
      const district = districtForBuilding(building);
      if (district) {
        expect(partition.byId.get(building.id)).toBe(district);
        expect(districtContainsPoint(district, building.centroid.lon, building.centroid.lat)).toBe(true);
      } else {
        expect(partition.byId.has(building.id)).toBe(false);
      }
    }
  });

  it("真实层数与层高：height 标签按层均分，缺失按用途默认", () => {
    expect(defaultFloorHeightM("teaching")).toBe(3.9);
    expect(defaultFloorHeightM("dormitory")).toBe(3.2);
    expect(defaultFloorHeightM("canteen")).toBe(4.5);
    expect(defaultFloorHeightM("sports")).toBe(6.5);
    expect(readFloorHeightM({ height: "20" }, "teaching", 5)).toBe(4);
    expect(readFloorHeightM({ "building:height": 19.5 }, "teaching", 5)).toBe(3.9);
    expect(readFloorHeightM({ height: 200 }, "teaching", 5)).toBe(3.9);
    expect(readFloorHeightM(undefined, "dormitory", 6)).toBe(3.2);
    for (const building of partition.detail) {
      const detail = meta.get(building.id);
      expect(detail?.levels).toBe(building.levels);
      expect(detail?.floorHeightM).toBeGreaterThanOrEqual(2.6);
      expect(detail?.floorHeightM).toBeLessThanOrEqual(8.5);
    }
  });

  it("门洞真实开洞：有 entrance 用 entrance，缺失按最近人行道边推算，且不是一律正面", () => {
    const osmEntranceBuildings = graph.buildings.filter((b) => b.entranceSource === "osm");
    expect(osmEntranceBuildings.length).toBeGreaterThan(0);
    for (const building of osmEntranceBuildings) {
      const door = computeDetailedDoor(graph, building);
      expect(door).not.toBeNull();
      expect(door?.source).toBe("osm");
      expect(distanceToRing({ x: door!.x, y: door!.y }, building.footprint)).toBeLessThan(0.2);
    }

    const lab = graph.buildings.find((b) => b.name === "实验楼");
    expect(lab).toBeDefined();
    const labDoor = computeDetailedDoor(graph, lab!);
    expect(labDoor?.source).toBe("projected");
    expect(distanceToRing({ x: labDoor!.x, y: labDoor!.y }, lab!.footprint)).toBeLessThan(0.2);
    const portal = graph.nodes.get(lab!.portalNodeId);
    expect(portal).toBeDefined();
    // 门洞位于朝向最近人行道门户的边上
    const doorToPortal = Math.hypot(labDoor!.x - portal!.x, labDoor!.y - portal!.y);
    expect(doorToPortal).toBeLessThan(45);

    const signatures = new Set<string>();
    for (const building of partition.detail) {
      const door = computeDetailedDoor(graph, building);
      expect(door).not.toBeNull();
      expect(distanceToRing({ x: door!.x, y: door!.y }, building.footprint)).toBeLessThan(0.25);
      signatures.add(`${door!.edgeIndex}:${Math.round(door!.t * 20)}`);
    }
    expect(signatures.size).toBeGreaterThan(25);
  });

  it("每层走廊中轴线与两端楼梯井齐全，层数与真实层数一致", () => {
    for (const building of partition.detail) {
      const detail = meta.get(building.id)!;
      for (let floor = 1; floor <= building.levels; floor += 1) {
        for (const suffix of ["a", "mid", "b"] as const) {
          const node = graph.nodes.get(`${building.id}_f${floor}_${suffix}`);
          expect(node, `${building.name} F${floor} ${suffix}`).toBeDefined();
          expect(node?.floor).toBe(floor);
          expect(node?.buildingId).toBe(building.id);
        }
        const a = graph.nodes.get(`${building.id}_f${floor}_a`)!;
        const b = graph.nodes.get(`${building.id}_f${floor}_b`)!;
        expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.5);
      }
      expect(detail.levels).toBe(building.levels);
      expect(detail.floorHeightM).toBeGreaterThan(2.5);
    }
  });

  it("三个重点片区的贴地跟跑路线都经过真实道路、门洞、走廊与楼梯", () => {
    for (const district of CAMPUS_DISTRICTS) {
      const scenario = buildCampusRouteScenario(graph, model, {
        targetBuildingNames: district.targetBuildingNames,
      });
      expect(scenario, district.id).not.toBeNull();
      if (!scenario) {
        continue;
      }
      expect(scenario.targetBuildingName).toBe(district.targetBuildingNames[0]);
      expect(scenario.outdoorEdgeCount).toBeGreaterThanOrEqual(3);
      expect(scenario.portalEdgeCount).toBeGreaterThanOrEqual(1);
      expect(scenario.stairEdgeCount).toBeGreaterThanOrEqual(1);
      expect(scenario.door).not.toBeNull();
      const target = graph.buildings.find((b) => b.id === scenario.targetBuildingId)!;
      expect(meta.get(target.id)?.district).toBe(district.id);
      const kinds = new Set(scenario.edges.map((edge) => edge.kind));
      expect(kinds.has("corridor")).toBe(true);
      expect(kinds.has("stair_up") || kinds.has("stair_down")).toBe(true);
    }
  });

  it("三个重点片区的候选点、四时段热力与应急卡都由现有 kernel 完整计算", () => {
    for (const district of CAMPUS_DISTRICTS) {
      const ids = new Set(partition[district.id].map((b) => b.id));
      const indoor = graph.candidates.filter(
        (c) => c.kind === "indoor" && c.buildingId && ids.has(c.buildingId),
      );
      const outdoor = graph.candidates.filter(
        (c) => c.kind === "outdoor" && districtContainsPoint(district.id, c.lon, c.lat),
      );
      expect(indoor.length, `${district.id} indoor`).toBeGreaterThan(0);
      expect(outdoor.length, `${district.id} outdoor`).toBeGreaterThan(0);
      for (const period of ["morning", "meal", "evening", "night"] as const) {
        const heat = model.heatByPeriod[period].filter((p) =>
          districtContainsPoint(district.id, p.lon, p.lat),
        );
        expect(heat.length, `${district.id} ${period} heat`).toBeGreaterThan(0);
        for (const building of partition[district.id]) {
          expect(model.cardsByPeriod[period].get(building.id), `${building.name} ${period}`).toBeDefined();
        }
      }
    }
  });
});
