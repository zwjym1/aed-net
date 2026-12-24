import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildCampusGraph, type CampusGeoJson, type CampusGraph } from "../src/kernel/campusGraph";
import {
  buildCampusRouteScenario,
  createCampusRealModel,
  type CampusPeriodHeatPoint,
  type CampusRealModel,
} from "../src/kernel/campusRealModel";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const geojson = JSON.parse(
  readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8"),
) as CampusGeoJson;
const graph: CampusGraph = buildCampusGraph(geojson);
// 旧基线口径断言：显式声明走 legacy_v1（默认已切到 realistic_v2）。
const model: CampusRealModel = createCampusRealModel(graph, {
  physicsProfile: "legacy_v1",
});

function topHeat(points: CampusPeriodHeatPoint[]): CampusPeriodHeatPoint {
  return [...points].sort((a, b) => b.weight - a.weight)[0];
}

describe("真实校园实景模型与 500 次蒙特卡洛", () => {
  it("500 次随机倒地按真实校园人口权重确定性复现，传统 403 次来不及 / 鲁棒 368 次", () => {
    const mc = model.monteCarlo;
    expect(mc.trials).toBe(500);
    expect(mc.seed).toBe(20260401);
    expect(mc.tGoldenSec).toBe(240);
    expect(mc.traditionalCoveredTrials + mc.traditionalMissedTrials).toBe(500);
    expect(mc.robustCoveredTrials + mc.robustMissedTrials).toBe(500);
    expect(mc.traditionalMissedTrials).toBe(403);
    expect(mc.robustMissedTrials).toBe(368);
    expect(mc.traditionalCoveredTrials).toBe(97);
    expect(mc.robustCoveredTrials).toBe(132);
    expect(mc.robustCoveredTrials).toBeGreaterThan(mc.traditionalCoveredTrials);
    expect(mc.periodBreakdown.reduce((sum, row) => sum + row.trials, 0)).toBe(500);
    const night = mc.periodBreakdown.find((row) => row.periodId === "night");
    expect(night?.traditionalCovered).toBe(0);
    expect(night?.robustCovered).toBeGreaterThan(0);
  });

  it("四时段热力地面染色随人口潮汐切换：早八教学、傍晚运动、深夜宿舍", () => {
    const morning = model.heatByPeriod.morning;
    const meal = model.heatByPeriod.meal;
    const evening = model.heatByPeriod.evening;
    const night = model.heatByPeriod.night;

    expect(morning.length).toBeGreaterThan(40);
    expect(topHeat(morning).category).toBe("teaching");
    expect(topHeat(night).category).toBe("dormitory");
    expect(evening.some((point) => point.category === "sports_field" && point.normalized > 0.8)).toBe(
      true,
    );

    const canteenMorning = morning
      .filter((point) => point.category === "canteen")
      .reduce((sum, point) => sum + point.weight, 0);
    const canteenMeal = meal
      .filter((point) => point.category === "canteen")
      .reduce((sum, point) => sum + point.weight, 0);
    expect(canteenMeal).toBeGreaterThan(canteenMorning);

    const dormMorning = morning
      .filter((point) => point.category === "dormitory")
      .reduce((sum, point) => sum + point.weight, 0);
    const dormNight = night
      .filter((point) => point.category === "dormitory")
      .reduce((sum, point) => sum + point.weight, 0);
    expect(dormNight).toBeGreaterThan(dormMorning);
  });

  it("建筑应急卡给出推荐楼梯、严禁等电梯判断、往返秒数与夜间室外替代", () => {
    const morningCards = model.cardsByPeriod.morning;
    const nightCards = model.cardsByPeriod.night;
    expect(morningCards.size).toBe(169);

    const lab = graph.buildings.find((building) => building.name === "国家重点实验室");
    expect(lab).toBeDefined();
    const morningCard = morningCards.get(lab!.id);
    expect(morningCard).toBeDefined();
    expect(morningCard!.stairLabel).toMatch(/楼梯/);
    expect(morningCard!.stairTimeSec).toBeGreaterThan(0);
    expect(morningCard!.elevatorForbidden).toBe(true);
    expect(morningCard!.aedKind).toBe("indoor");
    expect(morningCard!.responseSec).toBeCloseTo(175, 0);
    expect(morningCard!.nightFallbackLabel).toContain("室外立柱");
    expect(morningCard!.nightFallbackFromRobustPlan).toBe(true);

    const nightCard = nightCards.get(lab!.id);
    expect(nightCard).toBeDefined();
    expect(nightCard!.aedKind).toBe("outdoor");
    expect(nightCard!.aedLabel).toContain("室外立柱");
    expect(nightCard!.nightNote).toContain("22:30");
    let finiteNight = 0;
    for (const card of nightCards.values()) {
      if (Number.isFinite(card.responseSec)) {
        finiteNight += 1;
        expect(card.aedKind).toBe("outdoor");
        expect(card.aedLabel).toContain("室外立柱");
      }
    }
    expect(finiteNight).toBeGreaterThan(140);
  });

  it("贴地跑动路线沿真实道路、从门洞进楼、在楼梯井上下楼", () => {
    const scenario = buildCampusRouteScenario(graph, model);
    expect(scenario).not.toBeNull();
    if (!scenario) {
      return;
    }
    expect(scenario.outdoorEdgeCount).toBeGreaterThanOrEqual(3);
    expect(scenario.portalEdgeCount).toBeGreaterThanOrEqual(1);
    expect(scenario.stairEdgeCount).toBeGreaterThanOrEqual(1);
    expect(scenario.edges.some((edge) => edge.kind === "stair_up" || edge.kind === "stair_down")).toBe(
      true,
    );
    expect(scenario.stairLabel).toMatch(/楼梯/);
    expect(scenario.door).not.toBeNull();

    // 路径边首尾相接，且起点是鲁棒方案候选点、终点是目标楼典型楼层
    expect(scenario.edges[0].src).toBe(scenario.fromCandidateId);
    for (let i = 0; i < scenario.edges.length; i += 1) {
      expect(scenario.edges[i].src).toBe(scenario.nodes[i].id);
      expect(scenario.edges[i].dst).toBe(scenario.nodes[i + 1].id);
    }
    expect(scenario.nodes[scenario.nodes.length - 1].id).toBe(scenario.anchorNodeId);

    // 门洞点必须落在目标建筑轮廓边界上
    const target = graph.buildings.find((building) => building.id === scenario.targetBuildingId);
    expect(target).toBeDefined();
    const ring = target!.footprint;
    let minDistance = Infinity;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len2 = dx * dx + dy * dy;
      if (len2 < 1e-9) {
        continue;
      }
      const t = Math.max(
        0,
        Math.min(1, ((scenario.door!.x - a.x) * dx + (scenario.door!.y - a.y) * dy) / len2),
      );
      const px = a.x + dx * t;
      const py = a.y + dy * t;
      minDistance = Math.min(minDistance, Math.hypot(scenario.door!.x - px, scenario.door!.y - py));
    }
    expect(minDistance).toBeLessThan(0.5);
  });
});
