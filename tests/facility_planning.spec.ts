import { describe, expect, it, beforeAll } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { buildCampusGraph, type CampusGeoJson, type CampusGraph } from "../src/kernel/campusGraph";
import {
  FACILITY_COST_WAN,
  RELOCATE_COST_WAN,
  facilityTypeOf,
} from "../src/kernel/spatiotemporalMclp";
import { Dispatch, createDispatchWorkflow, type DispatchWorkflow } from "../src/app/dispatchWorkflow";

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
  it("预算 0 万即纯零元挪机：全部 relocate 且花费 0；预算约束下组合新购", () => {
    const zero = workflow.planByBudget(0, "all_day");
    expect(zero.mode).toBe("budget");
    expect(zero.spendWan).toBe(0);
    expect(zero.remainingWan).toBe(0);
    expect(zero.operations.length).toBe(4);
    expect(zero.operations.every((op) => op.action === "relocate" && op.costWan === 0)).toBe(true);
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
    expect(plan.after.compositeCoveragePct).toBeGreaterThanOrEqual(zero.after.compositeCoveragePct);
    const recomputed = plan.operations.reduce((sum, op) => sum + op.costWan, 0);
    expect(recomputed).toBeCloseTo(plan.spendWan, 6);
  }, 120_000);

  it("目标覆盖率反推总台数与总预算，拆分一期 0 元挪机与二期性价比排序新购", () => {
    const goal75 = workflow.planByGoalSeek(75, "all_day");
    expect(goal75.mode).toBe("goal_seek");
    expect(goal75.achievable).toBe(true);
    expect(goal75.achievedCoveragePct).toBeGreaterThanOrEqual(75);
    expect(goal75.totalDevices).toBeGreaterThan(4);
    expect(goal75.phase1Relocations).toHaveLength(4);
    expect(goal75.phase1Relocations.every((op) => op.costWan === 0 && op.action !== "buy")).toBe(true);
    expect(goal75.phase1Relocations.some((op) => op.facilityType === "indoor_24h_staffed")).toBe(true);
    expect(goal75.phase2Procurement.length).toBe(goal75.totalDevices - 4);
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
      expect(item.costWan).toBe(FACILITY_COST_WAN[item.facilityType]);
      expect(item.facilityTypeLabel.length).toBeGreaterThan(0);
      expect(item.gainPerWanPp).toBeGreaterThanOrEqual(0);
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
});

describe("Playwright 端口隔离", () => {
  it("固定独立端口 4179 且禁用 reuseExistingServer", () => {
    const config = readFileSync(path.join(root, "playwright.config.ts"), "utf8");
    expect(config).toContain("4179");
    expect(config).not.toContain("4173");
    expect(config).toContain("reuseExistingServer: false");
  });
});
