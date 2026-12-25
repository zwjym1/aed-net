import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  buildCampusGraph,
  campusEdgeCost,
  compareElevatorVsStairs,
  type CampusGeoJson,
  type CampusGraph,
} from "../src/kernel/campusGraph";
import {
  buildDemandPoints,
  isCandidateAvailable,
  solveCampusSpatiotemporalMclp,
} from "../src/kernel/spatiotemporalMclp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const geojson = JSON.parse(
  readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8"),
) as CampusGeoJson;
const graph: CampusGraph = buildCampusGraph(geojson);

describe("campusGraph 真实校园三层耦合图", () => {
  it("长清校区真实 OSM 数据规模与路网连通性", () => {
    expect(graph.buildings.length).toBe(169);
    expect(graph.outdoorConnectivity.nodeCount).toBeGreaterThan(1800);
    expect(graph.outdoorConnectivity.componentCount).toBeLessThanOrEqual(30);
    expect(graph.outdoorConnectivity.largestComponentSharePct).toBeGreaterThan(90);
    expect(graph.outdoorConnectivity.largestComponentLengthSharePct).toBeGreaterThan(90);
  });

  it("门户层优先 OSM entrance，缺失时垂足投影；室内层生成多层骨架与电梯", () => {
    const osm = graph.buildings.filter((b) => b.entranceSource === "osm").length;
    const projected = graph.buildings.filter((b) => b.entranceSource === "projected").length;
    expect(osm).toBe(9);
    expect(projected).toBe(160);
    expect(graph.buildings.reduce((sum, b) => sum + b.levels, 0)).toBe(590);
    const elevators = graph.edges.filter((e) => e.kind === "elevator");
    expect(elevators.length).toBeGreaterThan(0);
    expect(graph.candidates.filter((c) => c.kind === "indoor").length).toBe(52);
    expect(graph.candidates.filter((c) => c.kind === "outdoor").length).toBe(20);
    expect(graph.candidates.filter((c) => c.facilityType === "indoor_public").length).toBe(40);
    expect(graph.candidates.filter((c) => c.facilityType === "indoor_24h_staffed").length).toBe(12);
    expect(graph.candidates.filter((c) => c.facilityType === "outdoor_24h_pillar").length).toBe(20);
  });

  it("雨雪与台阶折损开关作用于室外边与楼梯边", () => {
    const outdoor = graph.edges.find((e) => e.layer === "outdoor" && e.exposed);
    const stair = graph.edges.find((e) => e.kind === "stair_up");
    expect(outdoor).toBeDefined();
    expect(stair).toBeDefined();
    if (!outdoor || !stair) {
      return;
    }
    const clearOutdoor = campusEdgeCost(outdoor, {
      weather: "clear",
      stairCongestionFactor: 1,
      stairSlipFactor: 1,
    });
    const rainOutdoor = campusEdgeCost(outdoor, {
      weather: "rain_snow",
      stairCongestionFactor: 1,
      stairSlipFactor: 1.15,
    });
    expect(rainOutdoor / clearOutdoor).toBeCloseTo(1 / 0.75, 5);

    const morningStair = campusEdgeCost(stair, {
      weather: "clear",
      stairCongestionFactor: 1.2,
      stairSlipFactor: 1,
    });
    const rainStair = campusEdgeCost(stair, {
      weather: "rain_snow",
      stairCongestionFactor: 1.2,
      stairSlipFactor: 1.15,
    });
    expect(morningStair / stair.costSec).toBeCloseTo(1.2, 5);
    expect(rainStair / morningStair).toBeCloseTo(1.15, 5);
  });

  it("等电梯陷阱：3–5 层冲楼梯更快，6 层电梯才反超", () => {
    const three = compareElevatorVsStairs(3);
    const five = compareElevatorVsStairs(5);
    const six = compareElevatorVsStairs(6);
    expect(three.stairsFaster).toBe(true);
    expect(five.stairsFaster).toBe(true);
    expect(six.stairsFaster).toBe(false);
    // 电梯等待被钳制在 45–90 秒
    expect(compareElevatorVsStairs(3, { elevatorWaitSec: 10 }).elevatorSec).toBeGreaterThanOrEqual(45);
    expect(compareElevatorVsStairs(3, { elevatorWaitSec: 200 }).elevatorSec).toBeLessThanOrEqual(
      90 + 3 * 5,
    );
  });
});

describe("spatiotemporalMclp 四时段风险加权鲁棒 MCLP", () => {
  it("深夜仅 indoor_public 归零：室内公共壁挂锁门，宿管站/岗亭与室外 24h 立柱全天可用", () => {
    const indoorPublic = graph.candidates.find((c) => c.facilityType === "indoor_public");
    const staffed = graph.candidates.find((c) => c.facilityType === "indoor_24h_staffed");
    const outdoor = graph.candidates.find((c) => c.facilityType === "outdoor_24h_pillar");
    expect(indoorPublic).toBeDefined();
    expect(staffed).toBeDefined();
    expect(outdoor).toBeDefined();
    if (!indoorPublic || !staffed || !outdoor) {
      return;
    }
    expect(isCandidateAvailable(indoorPublic, "night")).toBe(false);
    expect(isCandidateAvailable(indoorPublic, "morning")).toBe(true);
    expect(isCandidateAvailable(staffed, "night")).toBe(true);
    expect(isCandidateAvailable(outdoor, "night")).toBe(true);
  });

  it("两个反常识结论：教学楼 4 台深夜归零，2 室内 + 2 室外立柱全天兜住", () => {
    const demands = buildDemandPoints(graph);
    expect(demands.length).toBe(61);
    // 旧基线口径断言：显式声明走 legacy_v1（默认已切到 realistic_v2）。
    const analysis = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      physicsProfile: "legacy_v1",
    });

    const traditionalNight = analysis.traditionalPlan.periodCoverage.find(
      (p) => p.periodId === "night",
    );
    const robustNight = analysis.robustPlan.periodCoverage.find((p) => p.periodId === "night");
    expect(traditionalNight?.coveragePct).toBe(0);
    expect(analysis.traditionalPlan.indoorCount).toBe(4);
    expect(analysis.traditionalPlan.outdoorCount).toBe(0);

    expect(analysis.robustPlan.indoorCount).toBe(2);
    expect(analysis.robustPlan.outdoorCount).toBe(2);
    expect(robustNight?.coveragePct).toBeGreaterThan(30);
    expect(analysis.robustPlan.compositeCoveragePct).toBeGreaterThan(
      analysis.traditionalPlan.compositeCoveragePct,
    );
    for (const period of analysis.robustPlan.periodCoverage) {
      expect(period.coveragePct).toBeGreaterThan(0);
    }
  });

  it("输出 K=1→10 边际收益曲线且夜间覆盖率随预算抬升", () => {
    const analysis = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      physicsProfile: "legacy_v1",
    });
    expect(analysis.marginalCurve).toHaveLength(10);
    expect(analysis.marginalCurve.map((p) => p.k)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (let i = 1; i < analysis.marginalCurve.length; i += 1) {
      expect(analysis.marginalCurve[i].compositeCoveragePct).toBeGreaterThanOrEqual(
        analysis.marginalCurve[i - 1].compositeCoveragePct,
      );
    }
    expect(analysis.marginalCurve[0].nightCoveragePct).toBe(0);
    expect(analysis.marginalCurve[9].nightCoveragePct).toBeGreaterThan(
      analysis.marginalCurve[3].nightCoveragePct,
    );
  });
});
