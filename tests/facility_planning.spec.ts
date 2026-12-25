import { describe, expect, it, beforeAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildCampusGraph, type CampusGeoJson, type CampusGraph } from "../src/kernel/campusGraph";
import {
  FACILITY_COST_WAN,
  RELOCATE_COST_WAN,
  facilityTypeOf,
  getRelocationCostWan,
} from "../src/kernel/spatiotemporalMclp";
import { Dispatch, createDispatchWorkflow, facilityActionLabel, type DispatchWorkflow } from "../src/app/dispatchWorkflow";
import { changqingCampus } from "../src/data/changqingCampus";
import { FIELD_EXTRA_OBSERVATIONS, FIELD_VALIDATION_RECORDS } from "../src/data/fieldValidation";

const root = path.resolve(__dirname, "..");

let graph: CampusGraph;
let workflow: DispatchWorkflow;

beforeAll(() => {
  const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
  graph = buildCampusGraph(JSON.parse(raw) as CampusGeoJson);
  workflow = createDispatchWorkflow(graph);
});

describe("三类高校真实设施与造价模型", () => {
  it("候选点区分 indoor_public / indoor_24h_staffed / outdoor_24h_pillar，造价与深夜可用性正确", () => {
    const byType = (type: string) => graph.candidates.filter((c) => facilityTypeOf(c) === type);
    expect(byType("indoor_public").length).toBeGreaterThan(0);
    expect(byType("indoor_24h_staffed").length).toBeGreaterThanOrEqual(8);
    expect(byType("outdoor_24h_pillar").length).toBeGreaterThan(0);
    const staffed = byType("indoor_24h_staffed");
    expect(staffed.some((c) => /宿管值班室/.test(c.label))).toBe(true);
    expect(staffed.some((c) => /校门岗亭/.test(c.label))).toBe(true);
    expect(FACILITY_COST_WAN.indoor_public).toBe(1.8);
    expect(FACILITY_COST_WAN.indoor_24h_staffed).toBe(1.8);
    expect(FACILITY_COST_WAN.outdoor_24h_pillar).toBe(3.2);
    expect(RELOCATE_COST_WAN).toBe(0);
  });

  it("迁移差价：室内→宿管站 0 元，室内→室外立柱 +1.4 万，室外→室内 0 元", () => {
    expect(getRelocationCostWan("indoor_public", "indoor_24h_staffed")).toBe(0);
    expect(getRelocationCostWan("indoor_public", "outdoor_24h_pillar")).toBe(1.4);
    expect(getRelocationCostWan("indoor_24h_staffed", "outdoor_24h_pillar")).toBe(1.4);
    expect(getRelocationCostWan("outdoor_24h_pillar", "indoor_public")).toBe(0);
    expect(getRelocationCostWan("outdoor_24h_pillar", "indoor_24h_staffed")).toBe(0);
    expect(getRelocationCostWan("indoor_public", "indoor_public")).toBe(0);
  });

  it("实地秒表复核仅统计同路由四条记录，路线 3 作为独立观察不参与误差统计", () => {
    expect(FIELD_VALIDATION_RECORDS).toHaveLength(4);
    expect(
      FIELD_VALIDATION_RECORDS.map((r) => [r.measuredSec, r.predictedSec]),
    ).toEqual([
      [88.24, 78.71],
      [112.43, 99.16],
      [145.37, 213.31],
      [183.93, 233.36],
    ]);
    // 逐条绑定校验：预测值必须由对应模型路线重算得出，不能与 2# 教学楼 5F 等其他路线混用
    const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
    const main = changqingCampus(raw).graph;
    const mainWorkflow = createDispatchWorkflow(main);
    const teaching = main.buildings.find((b) => b.name === "2#教学楼")!;
    const staffed = main.candidates.find((c) => c.facilityType === "indoor_24h_staffed" && /13号楼/.test(c.label))!;
    const expected = [
      [teaching.id, 2, "evening_sport", [staffed.nodeId]],
      [teaching.id, 2, "morning_rush", [staffed.nodeId]],
      [staffed.buildingId!, 6, "evening_sport", [staffed.nodeId]],
      [staffed.buildingId!, 6, "morning_rush", [staffed.nodeId]],
    ] as const;
    FIELD_VALIDATION_RECORDS.forEach((record, i) => {
      const [buildingId, floor, timeSlot, sitePool] = expected[i];
      const report = mainWorkflow.inspectBuilding({
        buildingId,
        floor,
        timeSlot,
        weather: "clear",
        sitePool: record.id.startsWith("route1") ? undefined : sitePool,
      });
      expect(report.roundtripSec).toBeCloseTo(record.predictedSec, 2);
    });
    // 5F 是另一条路线，不能再与 6F 宿舍记录相同
    const fiveFloor = mainWorkflow.inspectBuilding({ buildingId: teaching.id, floor: 5, timeSlot: "evening_sport", weather: "clear" });
    expect(fiveFloor.roundtripSec).toBeCloseTo(174.33, 2);
    expect(FIELD_VALIDATION_RECORDS[2].predictedSec).not.toBe(fiveFloor.roundtripSec);
    // 宿管值班室为 24h 可用，深夜仍可取机（门禁条件与记录备注一致）
    const night = mainWorkflow.inspectBuilding({ buildingId: staffed.buildingId!, floor: 6, timeSlot: "late_night", weather: "clear", sitePool: [staffed.nodeId] });
    expect(night.roundtripSec).not.toBeNull();
    expect(FIELD_VALIDATION_RECORDS.some((r) => r.routeLabel.includes("操场跑道内侧"))).toBe(false);
    const route2 = FIELD_VALIDATION_RECORDS.filter((r) => r.routeLabel.includes("宿管值班室"));
    expect(route2.every((r) => r.note.includes("宿管值班室有人值守、门半锁（夜间需值班员开门）"))).toBe(true);
    expect(FIELD_VALIDATION_RECORDS.every((r) => r.note.includes("测试者有长跑习惯，数值偏快，属体力上限区间"))).toBe(true);
    expect(FIELD_EXTRA_OBSERVATIONS).toHaveLength(1);
    const observation = FIELD_EXTRA_OBSERVATIONS[0];
    expect(observation.label).toBe("操场跑道内侧绕东门至最近教学楼折返");
    expect(observation.regularMeasuredSec).toBe(187.45);
    expect(observation.morningMeasuredSec).toBe(255.11);
    expect(observation.morningMeasuredSec).toBeGreaterThan(240);
    expect(observation.note).toContain("不参与系统预测误差统计");
    expect(observation.note).toContain("绕围墙导致的超时");
    const absErrors = FIELD_VALIDATION_RECORDS.map((r) => Math.abs(r.measuredSec - r.predictedSec));
    const mae = absErrors.reduce((sum, value) => sum + value, 0) / FIELD_VALIDATION_RECORDS.length;
    const mape =
      FIELD_VALIDATION_RECORDS.reduce(
        (sum, r) => sum + (Math.abs(r.measuredSec - r.predictedSec) / r.measuredSec) * 100,
        0,
      ) / FIELD_VALIDATION_RECORDS.length;
    expect(mae).toBeCloseTo(35.0425, 3);
    expect(mape).toBeCloseTo(24.0533, 3);
  });

  it("财务动作标签与四类成本口径一致", () => {
    expect(facilityActionLabel("relocate", "indoor_24h_staffed", 0)).toBe("迁移 0万");
    expect(facilityActionLabel("keep", "indoor_public", 0)).toBe("保留");
    expect(facilityActionLabel("upgrade", "outdoor_24h_pillar", 1.4)).toBe("升级室外柱 +1.4万");
    expect(facilityActionLabel("buy", "indoor_24h_staffed", 1.8)).toBe("新购宿管站 1.8万");
    expect(facilityActionLabel("buy", "outdoor_24h_pillar", 3.2)).toBe("新购室外柱 3.2万");
  });
});

describe("自定义现有台账与实时 KPI", () => {
  it("吸附不修改台账，落位保持编号、数量和深夜预览结果，拒绝占用点", () => {
    const d = new Dispatch(graph);
    const before = [...d.base];
    const target = graph.candidates.find(c => facilityTypeOf(c) === "indoor_24h_staffed")!;
    const preview = d.evaluateLivePlacement(before, 1, target.nodeId, { periodId: "night" });
    d.moveExistingAed(before[1], before[0]);
    expect(d.base).toEqual(before);
    d.moveExistingAed(before[1], target.nodeId);
    expect(d.base).toEqual([before[0], target.nodeId, ...before.slice(2)]);
    expect(d.getExistingInventory()[1].facilityType).toBe("indoor_24h_staffed");
    const after = d.evaluateLivePlacement(d.base, -1, null, { periodId: "night" });
    expect(after.coveredPeople).toBe(preview.coveredPeople);
    expect(after.dotMask).toEqual(preview.dotMask);
    expect(after.buildings).toEqual(preview.buildings);
  });
  it("默认示范 4 台；增删与重置实时重算盲区与夜间 KPI", () => {
    const initial = workflow.getExistingInventory();
    expect(initial).toHaveLength(4);
    expect(workflow.base).toHaveLength(4);
    const nightBefore = workflow.getKpi("night");
    expect(nightBefore.existingCount).toBe(4);
    expect(nightBefore.nightReachableCount).toBe(0);
    expect(nightBefore.activeBuildings).toBeLessThan(nightBefore.totalBuildings);

    const staffed = graph.candidates.find((c) => facilityTypeOf(c) === "indoor_24h_staffed")!;
    const added = workflow.addExistingAed(staffed.nodeId);
    expect(added).toHaveLength(5);
    expect(workflow.base).toContain(staffed.nodeId);
    const nightAfter = workflow.getKpi("night");
    expect(nightAfter.existingCount).toBe(5);
    expect(nightAfter.nightReachableCount).toBeGreaterThan(0);
    expect(nightAfter.nightCoveragePct).toBeGreaterThanOrEqual(nightBefore.nightCoveragePct);
    expect(nightAfter.blindSpotIds.length).toBe(nightAfter.activeBuildings - nightAfter.reachableCount);

    const removed = workflow.removeExistingAed(staffed.nodeId);
    expect(removed).toHaveLength(4);
    expect(workflow.base).not.toContain(staffed.nodeId);
    const reset = workflow.resetToDemoInventory();
    expect(reset.map((item) => item.nodeId)).toEqual(initial.map((item) => item.nodeId));
    expect(workflow.getKpi("night").existingCount).toBe(4);
  }, 60_000);
});

describe("预算制与目标覆盖率反推双模式", () => {
  it("预算 0 万即纯零元同档迁移：花费严格为 0 且无零成本室外立柱迁移；预算约束下组合升级与新购", () => {
    const zero = workflow.planByBudget(0, "all_day");
    expect(zero.mode).toBe("budget");
    expect(zero.spendWan).toBe(0);
    expect(zero.remainingWan).toBe(0);
    expect(zero.operations.length).toBe(4);
    expect(
      zero.operations.every(
        (op) => op.costWan === 0 && (op.action === "relocate" || op.action === "keep"),
      ),
    ).toBe(true);
    expect(zero.operations.every((op) => op.facilityType !== "outdoor_24h_pillar")).toBe(true);
    expect(zero.purchases).toHaveLength(0);
    expect(zero.after.compositeCoveragePct).toBeGreaterThanOrEqual(zero.before.compositeCoveragePct);

    const budget = 5;
    const plan = workflow.planByBudget(budget, "all_day");
    expect(plan.spendWan).toBeLessThanOrEqual(budget + 1e-9);
    expect(plan.remainingWan).toBeGreaterThanOrEqual(0);
    for (const purchase of plan.purchases) {
      expect(purchase.action).toBe("buy");
      expect(purchase.costWan).toBe(FACILITY_COST_WAN[purchase.facilityType]);
    }
    for (const op of plan.operations) {
      if (op.action === "upgrade") {
        expect(op.facilityType).toBe("outdoor_24h_pillar");
        expect(op.costWan).toBe(1.4);
      }
      if (op.action === "relocate" || op.action === "keep") {
        expect(op.costWan).toBe(0);
      }
      expect(op.facilityType === "outdoor_24h_pillar" && op.costWan === 0).toBe(false);
    }
    expect(plan.after.compositeCoveragePct).toBeGreaterThanOrEqual(zero.after.compositeCoveragePct);
    const recomputed = plan.operations.reduce((sum, op) => sum + op.costWan, 0);
    expect(recomputed).toBeCloseTo(plan.spendWan, 6);
  }, 120_000);

  it("目标覆盖率反推总台数与总预算，一期仅 0 元同档迁移，二期升级与新购统一性价比排序", () => {
    const goal75 = workflow.planByGoalSeek(75, "all_day");
    expect(goal75.mode).toBe("goal_seek");
    expect(goal75.achievable).toBe(true);
    expect(goal75.achievedCoveragePct).toBeGreaterThanOrEqual(75);
    expect(goal75.totalDevices).toBeGreaterThan(4);
    expect(goal75.phase1Relocations.length).toBeLessThanOrEqual(4);
    expect(
      goal75.phase1Relocations.every(
        (op) => op.costWan === 0 && (op.action === "relocate" || op.action === "keep"),
      ),
    ).toBe(true);
    expect(goal75.phase1Relocations.some((op) => op.facilityType === "indoor_24h_staffed")).toBe(true);
    const upgrades = goal75.phase2Procurement.filter((item) => item.action === "upgrade");
    const purchases = goal75.phase2Procurement.filter((item) => item.action === "buy");
    expect(upgrades.length).toBeGreaterThan(0);
    expect(purchases.length).toBe(goal75.totalDevices - 4);
    expect(goal75.phase2Procurement.length).toBe(upgrades.length + purchases.length);
    expect(goal75.totalBudgetWan).toBeCloseTo(
      goal75.phase2Procurement.reduce((sum, item) => sum + item.costWan, 0),
      6,
    );
    for (let i = 1; i < goal75.phase2Procurement.length; i += 1) {
      expect(goal75.phase2Procurement[i].gainPerWanPp).toBeLessThanOrEqual(
        goal75.phase2Procurement[i - 1].gainPerWanPp + 1e-9,
      );
    }
    expect(goal75.phase2Procurement.map((item) => item.batch)).toEqual(
      goal75.phase2Procurement.map((_, index) => index + 1),
    );
    for (const item of goal75.phase2Procurement) {
      expect(item.facilityTypeLabel.length).toBeGreaterThan(0);
      expect(item.gainPerWanPp).toBeGreaterThanOrEqual(0);
      expect(item.gainPerWanPeople).toBeGreaterThanOrEqual(0);
      if (item.action === "upgrade") {
        expect(item.facilityType).toBe("outdoor_24h_pillar");
        expect(item.costWan).toBe(1.4);
        expect(item.actionLabel).toBe("升级室外柱 +1.4万");
        expect(item.fromNodeId).toBeTruthy();
      } else {
        expect(item.costWan).toBe(FACILITY_COST_WAN[item.facilityType]);
        expect(item.actionLabel.startsWith("新购")).toBe(true);
      }
    }

    const goal90 = workflow.planByGoalSeek(90, "all_day");
    expect(goal90.achievable).toBe(true);
    expect(goal90.achievedCoveragePct).toBeGreaterThanOrEqual(90);
    expect(goal90.totalDevices).toBeGreaterThanOrEqual(goal75.totalDevices);
    expect(goal90.totalBudgetWan).toBeGreaterThanOrEqual(goal75.totalBudgetWan);
    expect(workflow.solvePracticalPlan({ mode: "budget", budgetWan: 0 }).mode).toBe("budget");
    expect(workflow.solvePracticalPlan({ mode: "goal_seek", targetCoveragePct: 75 }).mode).toBe("goal_seek");
  }, 120_000);
});

describe("唯一服务层合并、包络清理与建筑命名清洗", () => {
  it("dispatchFacade 与立体包络半成品已移除，Dispatch 从唯一服务层导出", () => {
    expect(existsSync(path.join(root, "src", "app", "dispatchFacade.ts"))).toBe(false);
    expect(existsSync(path.join(root, "src", "render", "AedEnvelope.ts"))).toBe(false);
    expect(existsSync(path.join(root, "tests", "aed_envelope.spec.ts"))).toBe(false);
    expect(typeof Dispatch).toBe("function");
    const merged = createDispatchWorkflow(graph);
    expect(merged.base).toHaveLength(4);
    expect(typeof merged.row).toBe("function");
    expect(typeof merged.curve).toBe("function");
    expect(typeof merged.optimize).toBe("function");
    expect(typeof merged.close).toBe("function");
    expect(typeof merged.stress).toBe("function");
  });

  it("全校零“建筑 XX”占位名，12–16 栋主地标带短中文名，极小配楼标记 isAuxiliary 并移出前台池", () => {
    const placeholder = /^建筑\s*\d+$/;
    for (const building of graph.buildings) {
      expect(placeholder.test(building.name)).toBe(false);
      expect(building.name.length).toBeGreaterThan(0);
      expect(building.shortName.length).toBeGreaterThan(0);
    }
    const landmarks = graph.buildings.filter((b) => b.isPrimaryLandmark);
    expect(landmarks.length).toBeGreaterThanOrEqual(12);
    expect(landmarks.length).toBeLessThanOrEqual(16);
    for (const landmark of landmarks) {
      expect(landmark.shortName.length).toBeLessThanOrEqual(landmark.name.length);
      expect(landmark.isAuxiliary).toBe(false);
    }
    const auxiliary = graph.buildings.filter((b) => b.isAuxiliary);
    expect(auxiliary.length).toBeGreaterThan(0);
    for (const item of auxiliary) {
      expect(item.category === "other" || item.category === "teaching").toBe(true);
      expect(placeholder.test(item.name)).toBe(false);
    }
    const front = workflow.selectableBuildings();
    expect(front.length).toBe(graph.buildings.length - auxiliary.length);
    expect(front.some((b) => b.isAuxiliary)).toBe(false);
    for (const candidate of graph.candidates) {
      expect(placeholder.test(candidate.label)).toBe(false);
    }
  });

  it("全量 72 点与主口径 38 点候选点、楼宇、建议单与取机卡均无机械拼接占位名", () => {
    const forbidden = /(运动场地\s*\d+|宿舍群\s*\d+|建筑\s*\d+)/;
    const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
    const main = changqingCampus(raw).graph;
    expect(graph.candidates.length).toBe(72);
    expect(main.candidates.length).toBe(38);
    for (const targetGraph of [graph, main]) {
      for (const candidate of targetGraph.candidates) {
        expect(candidate.label).not.toMatch(forbidden);
      }
      for (const building of targetGraph.buildings) {
        expect(building.name).not.toMatch(forbidden);
        expect(building.shortName).not.toMatch(forbidden);
      }
    }
    for (const targetWorkflow of [workflow, createDispatchWorkflow(main)]) {
      const report = targetWorkflow.buildProposalReportData({
        mode: "keep_and_add",
        addCount: 2,
        focus: "all_day",
      });
      expect(report.markdown).not.toMatch(forbidden);
      const target =
        targetWorkflow.selectableBuildings().find((b) => b.category === "dormitory") ??
        targetWorkflow.selectableBuildings()[0];
      const card = targetWorkflow.buildBuildingEmergencyCardData(target.id);
      expect(JSON.stringify(card)).not.toMatch(forbidden);
    }
  }, 60_000);
});

describe("Playwright 端口隔离", () => {
  it("固定独立端口 4179 且禁用 reuseExistingServer", () => {
    const config = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    expect(config).toContain("4179");
    expect(config).not.toContain("4173");
    expect(config).toContain("reuseExistingServer: false");
  });
});
