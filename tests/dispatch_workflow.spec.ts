import { describe, expect, it, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { buildCampusGraph, type CampusGeoJson, type CampusGraph } from "../src/kernel/campusGraph";
import {
  BASE_BUDGET_K,
  GOLDEN_SEC,
  MC_TRIALS,
  createDispatchWorkflow,
  type DispatchWorkflow,
} from "../src/app/dispatchWorkflow";

const root = path.resolve(__dirname, "..");

let graph: CampusGraph;
let workflow: DispatchWorkflow;
let teachingId: string;
let dormId: string;

beforeAll(() => {
  const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
  graph = buildCampusGraph(JSON.parse(raw) as CampusGeoJson);
  workflow = createDispatchWorkflow(graph);
  const teaching = graph.buildings
    .filter((b) => b.category === "teaching")
    .sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id))[0];
  const dorm = graph.buildings
    .filter((b) => b.category === "dormitory")
    .sort((a, b) => b.levels - a.levels || b.areaM2 - a.areaM2 || a.id.localeCompare(b.id))[0];
  teachingId = teaching.id;
  dormId = dorm.id;
});

describe("改造5：三步工作流数据层 · 查盲区", () => {
  it("全校楼宇可达状态完整，且往返/超时秒数自洽", () => {
    const rows = workflow.listBuildingReachability({ timeSlot: "evening_sport", weather: "clear" });
    expect(rows.length).toBe(graph.buildings.length);
    const valid = new Set(["reachable", "timeout", "locked"]);
    for (const row of rows) {
      expect(valid.has(row.status)).toBe(true);
      expect(row.limitSec).toBe(GOLDEN_SEC);
      if (row.status === "reachable") {
        expect(row.roundtripSec).not.toBeNull();
        expect(row.roundtripSec as number).toBeLessThanOrEqual(GOLDEN_SEC + 1e-6);
        expect(row.overtimeSec).toBe(0);
      }
      if (row.status === "timeout") {
        if (row.roundtripSec !== null) {
          expect(row.roundtripSec).toBeGreaterThan(GOLDEN_SEC);
          expect(row.overtimeSec).toBeCloseTo((row.roundtripSec as number) - GOLDEN_SEC, 1);
        }
      }
      if (row.bestSiteId) {
        expect(graph.nodes.has(row.bestSiteId)).toBe(true);
      }
    }
    expect(rows.some((row) => row.status === "reachable")).toBe(true);
  }, 60_000);

  it("深夜教学楼门禁锁闭不可达、宿舍高层仍可通过室外 24h 立柱评估", () => {
    const nightRows = workflow.listBuildingReachability({ timeSlot: "late_night", weather: "clear" });
    const teaching = nightRows.filter((row) => row.category === "teaching");
    expect(teaching.length).toBeGreaterThan(0);
    expect(teaching.every((row) => row.status === "locked")).toBe(true);
    expect(teaching.every((row) => row.roundtripSec === null && row.overtimeSec === null)).toBe(true);
    const dorm = nightRows.find((row) => row.buildingId === dormId);
    expect(dorm).toBeDefined();
    expect(dorm?.status).not.toBe("locked");
  });

  it("点击楼宇返回双线对照：直线碰撞点 + 真实 3D 逐段遥测", () => {
    const report = workflow.inspectBuilding({
      buildingId: teachingId,
      timeSlot: "morning_rush",
      weather: "clear",
      floor: Math.min(4, graph.buildings.find((b) => b.id === teachingId)!.levels),
    });
    expect(report.buildingId).toBe(teachingId);
    if (report.realPath.path.length > 0) {
      expect(report.straightLine.from.x).toBeCloseTo(report.realPath.path[0].x, 1);
      expect(report.straightLine.from.y).toBeCloseTo(report.realPath.path[0].y, 1);
    }
    expect(Number.isFinite(report.straightLine.from.lon)).toBe(true);
    expect(Number.isFinite(report.straightLine.to.lat)).toBe(true);
    for (const hit of report.straightLine.collisions) {
      expect(["barrier", "water", "locked_door"]).toContain(hit.kind);
      expect(hit.reason.length).toBeGreaterThan(0);
      expect(Number.isFinite(hit.x) && Number.isFinite(hit.y) && Number.isFinite(hit.lon) && Number.isFinite(hit.lat)).toBe(true);
      expect(hit.t).toBeGreaterThanOrEqual(0);
      expect(hit.t).toBeLessThanOrEqual(1);
    }
    const real = report.realPath;
    if (real.path.length > 1) {
      expect(real.segments.length).toBe(real.path.length - 1);
    }
    for (const segment of real.segments) {
      expect(Number.isFinite(segment.grade)).toBe(true);
      expect(segment.crowdSlowdownPct).toBeGreaterThanOrEqual(0);
      expect(segment.crowdSlowdownPct).toBeLessThanOrEqual(100);
      expect(typeof segment.crowdCapped).toBe("boolean");
      expect(segment.leg).toBe("outbound");
    }
    expect(real.totalElevationGainM).toBeGreaterThanOrEqual(0);
    expect(real.peakFatigueLoad).toBeGreaterThanOrEqual(0);
    if (report.roundtripSec !== null) {
      expect(report.roundtripSec).toBeCloseTo(real.outboundSec + real.grabSec + real.returnSec + real.deploySec, 1);
    }
  }, 60_000);

  it("深夜教学楼对照明确给出门禁锁门碰撞点与阻断原因", () => {
    const report = workflow.inspectBuilding({
      buildingId: teachingId,
      timeSlot: "late_night",
      weather: "clear",
      floor: 3,
    });
    expect(report.status).toBe("locked");
    expect(report.roundtripSec).toBeNull();
    expect(report.overtimeSec).toBeNull();
    expect(report.straightLine.blocked).toBe(true);
    const lockedHit = report.straightLine.collisions.find((hit) => hit.kind === "locked_door");
    expect(lockedHit).toBeDefined();
    expect(lockedHit?.reason).toBe("门禁锁门");
    expect(Number.isFinite((lockedHit as { x: number }).x)).toBe(true);
    expect(Number.isFinite((lockedHit as { lon: number }).lon)).toBe(true);
  });

  it("返回 3 个典型盲区快捷预设点（操场/宿舍高层/教学楼高层）", () => {
    const presets = workflow.getBlindSpotPresets();
    expect(presets).toHaveLength(3);
    expect(presets.map((p) => p.index)).toEqual([1, 2, 3]);
    expect(presets[0].title).toContain("操场");
    expect(presets[1].title).toContain("宿舍");
    expect(presets[2].title).toContain("教学楼");
    for (const preset of presets) {
      expect(graph.buildings.some((b) => b.id === preset.buildingId)).toBe(true);
      expect(preset.description.length).toBeGreaterThan(10);
      const report = workflow.inspectBuilding({
        buildingId: preset.buildingId,
        timeSlot: preset.timeSlot,
        weather: preset.weather,
        floor: preset.floor,
      });
      expect(report.buildingId).toBe(preset.buildingId);
    }
  }, 60_000);
});

describe("改造5：三步工作流数据层 · 定方案与导出", () => {
  it("relocate_only 维持预算 K=4", () => {
    const relocate = workflow.proposePlan({ mode: "relocate_only", addCount: 5, focus: "all_day" });
    expect(relocate.budgetK).toBe(BASE_BUDGET_K);
    expect(relocate.addCount).toBe(0);
    expect(relocate.actions).toHaveLength(BASE_BUDGET_K);
    expect(relocate.actions.every((a) => a.action !== "add")).toBe(true);
  }, 60_000);

  it("keep_and_add 按 addCount 扩容", () => {
    const expand = workflow.proposePlan({ mode: "keep_and_add", addCount: 3, focus: "evening_sport" });
    expect(expand.budgetK).toBe(BASE_BUDGET_K + 3);
    expect(expand.addCount).toBe(3);
    expect(expand.actions).toHaveLength(BASE_BUDGET_K + 3);
    expect(expand.actions.some((a) => a.action === "add")).toBe(true);
    expect(expand.procurementAdvice.length).toBeGreaterThan(10);
    expect(expand.procurementAdvice).toContain("K=");
    expect(expand.marginalCurve).toHaveLength(10);
    expect(expand.inflectionK).toBeGreaterThanOrEqual(1);
    expect(expand.inflectionK).toBeLessThanOrEqual(10);
    for (const action of expand.actions) {
      expect(["keep", "relocate", "add"]).toContain(action.action);
      expect(["indoor_wall", "outdoor_24h_pillar"]).toContain(action.installForm);
      expect(action.installFormLabel.length).toBeGreaterThan(0);
      expect(action.landmarkName.length).toBeGreaterThan(0);
      expect(Number.isFinite(action.coords.x) && Number.isFinite(action.coords.y)).toBe(true);
      expect(Number.isFinite(action.coords.lon) && Number.isFinite(action.coords.lat)).toBe(true);
    }
    expect(expand.after.compositeCoveragePct).toBeGreaterThanOrEqual(expand.before.compositeCoveragePct - 1e-6);
    expect(expand.after.nightCoveragePct).toBeGreaterThanOrEqual(expand.before.nightCoveragePct - 1e-6);
  }, 60_000);

  it("buildProposalReportData 输出结构化 Markdown 与关键指标", () => {
    const report = workflow.buildProposalReportData({
      mode: "keep_and_add",
      addCount: 2,
      focus: "late_night",
    });
    expect(report.title).toBe("校园 AED 布点改造建议单");
    expect(report.markdown).toContain("# 校园 AED 布点改造建议单");
    expect(report.markdown).toContain("体检结论");
    expect(report.markdown).toContain("方案对比");
    expect(report.markdown).toContain("推荐点位与安装形式");
    expect(report.markdown).toContain("采购建议摘要");
    expect(report.metrics.budgetK).toBe(BASE_BUDGET_K + 2);
    expect(report.metrics.keepCount + report.metrics.relocateCount + report.metrics.addCount).toBe(
      BASE_BUDGET_K + 2,
    );
    expect(report.metrics.blindSpotPresetCount).toBe(3);
    expect(report.metrics.afterCompositePct).toBeGreaterThanOrEqual(report.metrics.beforeCompositePct - 1e-6);
  }, 60_000);

  it("buildBuildingEmergencyCardData 输出白天最优路线、严禁等电梯警示与深夜室外立柱替代", () => {
    const card = workflow.buildBuildingEmergencyCardData(teachingId, {
      dayTimeSlot: "morning_rush",
      weather: "clear",
      floor: 3,
    });
    expect(card.title).toBe("黄金四分钟取机指引卡");
    expect(card.building.buildingId).toBe(teachingId);
    expect(card.building.floor).toBe(3);
    expect(Number.isFinite(card.day.seconds)).toBe(true);
    expect(card.day.site).toBeTruthy();
    expect(card.day.segments.length).toBeGreaterThan(0);
    expect(card.day.elevator.elevatorForbidden).toBe(true);
    expect(card.day.elevator.alert).toContain("严禁等电梯");
    expect(card.night.locked).toBe(true);
    expect(card.night.fallbackSite).toBeTruthy();
    const nightSite = graph.candidates.find((c) => c.nodeId === card.night.fallbackSite);
    expect(nightSite?.kind).toBe("outdoor");
    expect(card.night.fallbackSeconds).not.toBeNull();
    expect(card.night.fallbackSeconds as number).toBeGreaterThan(0);
    expect(card.night.path.length).toBeGreaterThan(1);
    expect(card.markdown).toContain("黄金四分钟取机指引卡");
    expect(card.markdown).toContain("严禁等电梯");
  });
});

describe("改造5：三步工作流数据层 · 高级验证", () => {
  it("统一收口 500 次蒙特卡洛、K=1..10 边际曲线、双口径对比与样板切换", () => {
    const advanced = workflow.getAdvancedVerification();
    expect(advanced.monteCarlo.trials).toBe(MC_TRIALS);
    expect(advanced.monteCarlo.indoorWall.trials).toBe(500);
    expect(advanced.monteCarlo.outdoor24h.trials).toBe(500);
    expect(advanced.monteCarlo.indoorWall.meanSec).toBeGreaterThan(0);
    expect(advanced.monteCarlo.indoorWall.p90Sec).toBeGreaterThanOrEqual(advanced.monteCarlo.indoorWall.p50Sec);
    expect(advanced.marginalCurve).toHaveLength(10);
    expect(advanced.marginalCurve.map((p) => p.k)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(advanced.profileComparison.physicsV2.profile).toBe("realistic_v2");
    expect(advanced.profileComparison.legacyV1.profile).toBe("legacy_v1");
    expect(
      advanced.profileComparison.physicsV2.robust.selectedNodeIds.join("|") !==
        advanced.profileComparison.legacyV1.robust.selectedNodeIds.join("|") ||
        Math.abs(advanced.profileComparison.delta.compositePp) > 1e-9,
    ).toBe(true);
    expect(advanced.samplePresets).toHaveLength(3);
    expect(advanced.samplePresets.map((p) => p.id)).toEqual(["preset1", "preset2", "preset3"]);
    for (const preset of advanced.samplePresets) {
      expect(preset.sites.length).toBeGreaterThan(0);
      expect(preset.labels.length).toBe(preset.sites.length);
    }
    const selected = workflow.selectSamplePreset(2);
    expect(selected.id).toBe("preset2");
    expect(workflow.selectSamplePreset(3).id).toBe("preset3");
  }, 60_000);

  it("自然语言约束入口支持解析、清零与非法输入拒绝", () => {
    const budget = workflow.parseNaturalLanguageConstraints("放3台");
    expect(budget.ok).toBe(true);
    expect(budget.effectiveBudgetK).toBe(3);
    expect(budget.constraints).not.toBeNull();

    const cleared = workflow.parseNaturalLanguageConstraints("   ");
    expect(cleared.ok).toBe(true);
    expect(cleared.cleared).toBe(true);

    const tooLong = workflow.parseNaturalLanguageConstraints("放".repeat(220));
    expect(tooLong.ok).toBe(false);
    expect(tooLong.constraints).toBeNull();
  });

  it("时段拥堵点位随 Fruin 模型输出且坐标有限", () => {
    const points = workflow.crowds("morning");
    expect(Array.isArray(points)).toBe(true);
    for (const point of points) {
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
    }
    expect(points.length).toBeGreaterThan(0);
  });
});
