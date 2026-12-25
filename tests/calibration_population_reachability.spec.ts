import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changqingCampus } from "../src/data/changqingCampus";
import { createDispatchWorkflow } from "../src/app/dispatchWorkflow";
import { getCampusPopulationModel } from "../src/kernel/campusPopulation";

const root = path.resolve(__dirname, "..");
const raw = readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8");
const { graph } = changqingCampus(raw);
const workflow = createDispatchWorkflow(graph);

function pointInRing(p: { x: number; y: number }, ring: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

describe("AED 物理标定红线（生活常识门禁）", () => {
  const b2 = graph.buildings.find((b) => b.name === "2#教学楼")!;

  it("同楼 2F <-> 1F 大厅 AED：常规 65–105s，早八 85–135s，严禁被走廊/电梯拉爆", () => {
    const evening = workflow.inspectBuilding({ buildingId: b2.id, timeSlot: "evening_sport", weather: "clear", floor: 2 });
    const morning = workflow.inspectBuilding({ buildingId: b2.id, timeSlot: "morning_rush", weather: "clear", floor: 2 });
    expect(evening.roundtripSec).not.toBeNull();
    expect(morning.roundtripSec).not.toBeNull();
    expect(evening.roundtripSec!).toBeGreaterThanOrEqual(65);
    expect(evening.roundtripSec!).toBeLessThanOrEqual(105);
    expect(morning.roundtripSec!).toBeGreaterThanOrEqual(85);
    expect(morning.roundtripSec!).toBeLessThanOrEqual(135);
    // row() 与 inspectBuilding() 双入口一致，且都远低于 240s 黄金窗
    const rowEvening = workflow.row(b2.id, "evening");
    const rowMorning = workflow.row(b2.id, "morning");
    expect(rowEvening.seconds).toBeGreaterThanOrEqual(65);
    expect(rowEvening.seconds).toBeLessThanOrEqual(105);
    expect(rowMorning.seconds).toBeGreaterThanOrEqual(85);
    expect(rowMorning.seconds).toBeLessThanOrEqual(135);
    expect(rowEvening.seconds).toBeLessThan(240);
    expect(rowMorning.seconds).toBeLessThan(240);
    // 同楼路径不允许绕出建筑 portal / 室外边
    expect(rowEvening.path.every((node) => node.id.startsWith(b2.id))).toBe(true);
    // 早八楼梯拥堵必须真实作用在楼梯段，且不重复叠加开箱时间
    expect(morning.realPath.segments.some((s) => s.edgeKind.startsWith("stair_") && s.crowdCapped)).toBe(true);
    expect(morning.realPath.fruinCapped).toBe(true);
  }, 60_000);

  it("同楼 5F/6F <-> 1F 大厅 AED：高层常规 135–195s，早八逼近 240s 红线", () => {
    const fiveEvening = workflow.inspectBuilding({ buildingId: b2.id, timeSlot: "evening_sport", weather: "clear", floor: 5 });
    const fiveMorning = workflow.inspectBuilding({ buildingId: b2.id, timeSlot: "morning_rush", weather: "clear", floor: 5 });
    expect(fiveEvening.roundtripSec!).toBeGreaterThanOrEqual(135);
    expect(fiveEvening.roundtripSec!).toBeLessThanOrEqual(195);
    expect(fiveMorning.roundtripSec!).toBeGreaterThan(fiveEvening.roundtripSec!);
    expect(fiveMorning.roundtripSec!).toBeGreaterThanOrEqual(200);
    // 早八高层路径必须触发拥堵降速
    expect(fiveMorning.realPath.crowdSlowdownPct).toBeGreaterThan(20);
    const sixFloorDorm = graph.buildings.find(
      (b) => b.category === "dormitory" && b.levels >= 6 && graph.candidates.some((c) => c.nodeId === `${b.id}_f1_mid`),
    );
    expect(sixFloorDorm).toBeDefined();
    const sixEvening = workflow.inspectBuilding({
      buildingId: sixFloorDorm!.id,
      timeSlot: "evening_sport",
      weather: "clear",
      floor: 6,
    });
    const sixMorning = workflow.inspectBuilding({
      buildingId: sixFloorDorm!.id,
      timeSlot: "morning_rush",
      weather: "clear",
      floor: 6,
    });
    expect(sixEvening.roundtripSec!).toBeGreaterThan(fiveEvening.roundtripSec!);
    expect(sixMorning.roundtripSec!).toBeGreaterThanOrEqual(220);
    expect(sixMorning.roundtripSec!).toBeGreaterThan(sixEvening.roundtripSec!);
  }, 60_000);

  it("跨楼平地 120–160m 往返落入 180–235s；围墙/水域绕行则自然超 240s", () => {
    const candNodes = new Set(graph.candidates.map((c) => c.nodeId));
    const active = graph.buildings.filter((b) => !b.isAuxiliary);
    const matched: { name: string; distance: number; roundtrip: number }[] = [];
    for (const building of active) {
      if (candNodes.has(`${building.id}_f1_mid`)) continue;
      const report = workflow.inspectBuilding({
        buildingId: building.id,
        timeSlot: "evening_sport",
        weather: "clear",
        floor: 1,
      });
      if (report.straightLine.distanceM < 120 || report.straightLine.distanceM > 160) continue;
      if (report.roundtripSec === null) continue;
      matched.push({ name: building.name, distance: report.straightLine.distanceM, roundtrip: report.roundtripSec });
    }
    expect(matched.length).toBeGreaterThan(0);
    const typical = matched.filter((m) => m.roundtrip >= 180 && m.roundtrip <= 235);
    expect(typical.length).toBeGreaterThan(0);

    // 遇围墙/水域绕行、远端配楼或跨高层则自然超 240s；深夜教学楼门禁锁闭不可达
    const eveningRows = workflow.listBuildingReachability({ timeSlot: "evening_sport", weather: "clear" });
    const overtime = eveningRows.filter(
      (row) => row.status === "timeout" || (row.roundtripSec !== null && row.roundtripSec > 240),
    );
    expect(overtime.length).toBeGreaterThan(0);
    const nightTeaching = workflow.listBuildingReachability({ timeSlot: "late_night", weather: "clear" })
      .filter((row) => row.buildingName.includes("教学楼"));
    expect(nightTeaching.length).toBeGreaterThan(0);
    expect(nightTeaching.every((row) => row.roundtripSec === null)).toBe(true);
  }, 60_000);
});

describe("四时段校园人口分布模型（确定性、守恒、光点）", () => {
  const model = getCampusPopulationModel(graph);
  const slots = ["morning_rush", "noon_peak", "evening_sport", "late_night"] as const;

  it("四时段总人数守恒 14,000，光点数量 300–450 且每颗 40 人", () => {
    expect(model.baselinePeople).toBeGreaterThanOrEqual(12_000);
    expect(model.baselinePeople).toBeLessThanOrEqual(16_000);
    expect(model.baselinePeople).toBe(14_000);
    for (const slot of slots) {
      const entry = model.byTimeSlot[slot];
      expect(entry.totalPeople).toBe(model.baselinePeople);
      expect(entry.dotCount).toBeGreaterThanOrEqual(300);
      expect(entry.dotCount).toBeLessThanOrEqual(450);
      expect(entry.dots).toHaveLength(entry.dotCount);
      expect(entry.dots.every((dot) => dot.peopleRepresented === 40)).toBe(true);
      const dotPeople = entry.dots.reduce((sum, dot) => sum + dot.peopleRepresented, 0);
      expect(dotPeople).toBe(entry.totalPeople);
      const floorSum = entry.floorPopulations.reduce((sum, floor) => sum + floor.headcount, 0);
      const fieldSum = entry.fieldPopulations.reduce((sum, field) => sum + field.headcount, 0);
      expect(floorSum + fieldSum).toBe(model.baselinePeople);
      expect(Object.values(entry.floorHeadcount).reduce((sum, arr) => sum + arr.reduce((a, b) => a + b, 0), 0) + fieldSum).toBe(model.baselinePeople);
      // 每栋现役建筑每层都有确定性整数 headcount（可为 0），每颗光点绑定真实图节点
      const expectedFloors = graph.buildings
        .filter((b) => !b.isAuxiliary)
        .reduce((sum, b) => sum + b.levels, 0);
      expect(entry.floorPopulations).toHaveLength(expectedFloors);
      for (const dot of entry.dots) {
        expect(graph.nodes.has(dot.nodeId)).toBe(true);
        expect(Number.isFinite(dot.y)).toBe(true);
        expect(Number.isFinite(dot.x) && Number.isFinite(dot.z)).toBe(true);
        if (dot.buildingId) {
          const building = graph.buildings.find((b) => b.id === dot.buildingId)!;
          expect(dot.floor).toBeGreaterThanOrEqual(1);
          expect(dot.floor).toBeLessThanOrEqual(building.levels);
          expect(pointInRing({ x: dot.x, y: dot.z }, building.footprint)).toBe(true);
        } else {
          expect(dot.floor).toBe(0);
          expect(dot.nodeId.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("潮汐特征清晰：早八教学楼/图书馆、午间食堂/宿舍、傍晚操场/体育馆/宿舍、深夜 95%+ 宿舍", () => {
    const morning = model.byTimeSlot.morning_rush.categorySharePct;
    expect(morning.teaching + morning.library).toBeGreaterThan(75);
    const noon = model.byTimeSlot.noon_peak.categorySharePct;
    expect(noon.canteen + noon.dormitory).toBeGreaterThan(65);
    const evening = model.byTimeSlot.evening_sport.categorySharePct;
    expect(evening.sports + evening.sports_field + evening.dormitory).toBeGreaterThan(70);
    const night = model.byTimeSlot.late_night.categorySharePct;
    expect(night.dormitory).toBeGreaterThanOrEqual(95);
    // 室外运动场地傍晚人数明显高于早八
    const fieldEvening = model.byTimeSlot.evening_sport.fieldPopulations.reduce((s, f) => s + f.headcount, 0);
    const fieldMorning = model.byTimeSlot.morning_rush.fieldPopulations.reduce((s, f) => s + f.headcount, 0);
    expect(fieldEvening).toBeGreaterThan(fieldMorning * 5);
  });

  it("同种子确定性可复现", async () => {
    const { buildCampusPopulationModel } = await import("../src/kernel/campusPopulation");
    const a = buildCampusPopulationModel(graph);
    const b = buildCampusPopulationModel(graph);
    expect(a.byTimeSlot.morning_rush.dots.slice(0, 40)).toEqual(b.byTimeSlot.morning_rush.dots.slice(0, 40));
    expect(a.byTimeSlot.late_night.dots.slice(-40)).toEqual(b.byTimeSlot.late_night.dots.slice(-40));
  });
});

describe("稀疏可达预计算表与 <1ms 实时拖拽评估", () => {
  it("全候选点预计算表构建耗时 <= 100ms，且候选数据自洽", () => {
    workflow.getPopulationModel();
    const table = workflow.precomputeReachability("morning_rush", "clear");
    expect(table.computeMs).toBeLessThanOrEqual(100);
    expect(table.candidates.size).toBe(graph.candidates.length);
    expect(table.candidates.size).toBeGreaterThanOrEqual(38);
    expect(table.candidates.size).toBeLessThanOrEqual(72);
    expect(table.totalActivePeople).toBe(14_000);
    expect(Object.keys(table.buildingLevels)).toHaveLength(table.totalBuildings);
    let anyCovered = false;
    for (const entry of table.candidates.values()) {
      expect(Object.keys(entry.buildingMaxFloor)).toHaveLength(table.totalBuildings);
      expect(entry.coveredDotIndices.length * 40).toBe(entry.coveredPeople);
      if (entry.coveredPeople > 0) anyCovered = true;
      for (const edge of entry.reachableOutdoorEdges) {
        expect(edge.roundTripSec).toBeLessThanOrEqual(240);
        expect(edge.edgeIndex).toBeGreaterThanOrEqual(0);
      }
    }
    expect(anyCovered).toBe(true);
    // 深夜室内公共点位锁闭：不可用候选覆盖为 0
    const night = workflow.precomputeReachability("late_night", "clear");
    const indoor = [...night.candidates.values()].filter((c) => c.facilityType === "indoor_public");
    expect(indoor.length).toBeGreaterThan(0);
    expect(indoor.every((c) => !c.available && c.coveredPeople === 0)).toBe(true);
    expect(night.computeMs).toBeLessThanOrEqual(100);
  }, 60_000);

  it("实时拖拽/悬停评估 < 2ms，净增/重叠人数精确一致，指标随时段联动", () => {
    workflow.setTimeSlot("morning_rush");
    workflow.precomputeReachability("morning_rush", "clear");
    workflow.precomputeReachability("late_night", "clear");
    const active = workflow.getExistingInventory().map((item) => item.nodeId);
    const preview = graph.candidates.find((c) => c.kind === "outdoor" && !active.includes(c.nodeId))!;
    // 预热一次并计时
    const warm = workflow.evaluateLivePlacement(active, 0, preview.nodeId);
    const started = performance.now();
    const loops = 100;
    let last = warm;
    for (let i = 0; i < loops; i += 1) {
      last = workflow.evaluateLivePlacement(active, 0, preview.nodeId);
    }
    const avgMs = (performance.now() - started) / loops;
    expect(avgMs).toBeLessThan(2);

    const dots = workflow.getPopulationModel().byTimeSlot.morning_rush.dots;
    expect(last.dotMask).toHaveLength(dots.length);
    expect(last.totalActivePeople).toBe(14_000);
    expect(last.coveredPeople).toBe(dots.reduce((sum, dot, idx) => sum + (last.dotMask[idx] ? dot.peopleRepresented : 0), 0));
    expect(last.coveredPeoplePct).toBeCloseTo((last.coveredPeople / last.totalActivePeople) * 100, 6);
    expect(last.totalBuildings).toBe(tableBuildings());
    expect(Object.keys(last.buildings)).toHaveLength(last.totalBuildings);
    expect(last.coveredBuildings).toBe(Object.values(last.buildings).filter((b) => b.maxFloor > 0).length);
    for (const waterline of Object.values(last.buildings)) {
      expect(waterline.ratio).toBeCloseTo(waterline.maxFloor / waterline.totalFloors, 6);
      expect(waterline.maxFloor).toBeGreaterThanOrEqual(0);
      expect(waterline.maxFloor).toBeLessThanOrEqual(waterline.totalFloors);
    }
    // 净增 + 重叠 === 自身覆盖，且合并覆盖 === 其他点位覆盖 + 净增
    const focus = last.focusMetrics!;
    expect(focus).toBeDefined();
    expect(focus.facilityType).toBe("outdoor_24h_pillar");
    expect(focus.netAddedPeople + focus.overlapPeople).toBe(focus.ownCoveredPeople);
    expect(focus.netAddedPeople).toBeGreaterThanOrEqual(0);
    expect(focus.overlapPeople).toBeGreaterThanOrEqual(0);
    expect(focus.overlapPct).toBeCloseTo(focus.ownCoveredPeople > 0 ? (focus.overlapPeople / focus.ownCoveredPeople) * 100 : 0, 6);
    const others = active.filter((_, idx) => idx !== 0);
    const othersOnly = workflow.evaluateLivePlacement(others, -1, null);
    expect(last.coveredPeople).toBe(othersOnly.coveredPeople + focus.netAddedPeople);
    // 边分类：只包含三类状态，且与焦点覆盖集合一致
    expect(last.edges.length).toBeGreaterThan(0);
    for (const edge of last.edges) {
      expect(["other_only", "focus_unique", "focus_overlap"]).toContain(edge.status);
      expect(edge.roundTripSec).toBeGreaterThanOrEqual(0);
      expect(edge.roundTripSec).toBeLessThanOrEqual(240);
    }
    const overlapsInEdges = last.edges.filter((e) => e.status === "focus_overlap").length;
    const focusUnique = last.edges.filter((e) => e.status === "focus_unique").length;
    expect(overlapsInEdges + focusUnique).toBeGreaterThan(0);
    // 深夜覆盖人数与“同一合并点位集合在 late_night 时段评估”严格一致
    const mergedPlacements = [preview.nodeId, ...others];
    const nightEval = workflow.evaluateLivePlacement(mergedPlacements, -1, null, { timeSlot: "late_night" });
    expect(last.lateNightCoveredPeople).toBe(nightEval.coveredPeople);
    // preview 为空时保持原位
    const keep = workflow.evaluateLivePlacement(active, 0, null);
    expect(keep.focusMetrics?.candidateLabel).toBe(workflow.getExistingInventory()[0].label);
  }, 60_000);
});

function tableBuildings(): number {
  return graph.buildings.filter((b) => !b.isAuxiliary).length;
}

describe("盲区样例与现状台账口径 + 四档优先照顾", () => {
  it("盲区样例严格基于当前现状台账：操场真实命中水域/围墙阻断，早八教学楼降速非零", () => {
    const presets = workflow.getBlindSpotPresets();
    expect(presets).toHaveLength(3);
    const sports = presets.find((p) => p.id === "blind_sports_wall")!;
    expect(sports.title).toContain("操场");
    expect(sports.description).toMatch(/水域|围墙/);
    expect(sports.description).toMatch(/阻断/);
    const morning = presets.find((p) => p.id === "blind_teaching_morning_rush")!;
    const match = morning.description.match(/拥堵降速\s*([\d.]+)%/);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThan(0);
    const night = presets.find((p) => p.id === "blind_dorm_late_night")!;
    expect(night.title).toContain("宿舍");
    expect(night.description).toMatch(/不可达|锁闭/);
  }, 60_000);

  it("planByBudget / planByGoalSeek / 建议单返回覆盖人数与深夜跃升，并支持 morning_rush 档位", () => {
    const budget = workflow.planByBudget(0, "morning_rush");
    expect(budget.before.totalActivePeople).toBe(14_000);
    expect(budget.after.totalActivePeople).toBe(14_000);
    expect(budget.before.byTimeSlot).toHaveLength(4);
    expect(budget.after.byTimeSlot).toHaveLength(4);
    expect(budget.improvement.coveredPeopleNet).toBe(budget.after.coveredPeople - budget.before.coveredPeople);
    expect(budget.improvement.lateNightCoveredPeopleNet).toBe(
      budget.after.lateNightCoveredPeople - budget.before.lateNightCoveredPeople,
    );
    expect(budget.after.lateNightCoveredPeople).toBeGreaterThan(budget.before.lateNightCoveredPeople);
    expect(budget.summary).toContain("覆盖人数");
    expect(budget.summary).toContain("深夜覆盖人数");

    const goal = workflow.planByGoalSeek(85, "morning_rush");
    expect(goal.before.coveredPeople % 40).toBe(0);
    expect(goal.after.coveredPeople % 40).toBe(0);
    expect(goal.improvement.coveredPeopleNet).toBe(goal.after.coveredPeople - goal.before.coveredPeople);
    expect(goal.after.coveredBuildings).toBeGreaterThanOrEqual(goal.before.coveredBuildings);

    const proposal = workflow.proposePlan({ mode: "relocate_only", addCount: 0, focus: "morning_rush" });
    expect(proposal.actions).toHaveLength(4);

    const report = workflow.buildProposalReportData({ mode: "relocate_only", addCount: 0, focus: "morning_rush" });
    expect(report.metrics.beforeCoveredPeople).toBe(proposal.before.coveredPeople);
    expect(report.metrics.afterCoveredPeople).toBe(proposal.after.coveredPeople);
    expect(report.metrics.netAddedPeople).toBe(proposal.after.coveredPeople - proposal.before.coveredPeople);
    expect(report.metrics.nightAddedPeople).toBe(
      proposal.after.lateNightCoveredPeople - proposal.before.lateNightCoveredPeople,
    );
    expect(report.metrics.nightAddedPeople).toBeGreaterThan(0);
    expect(report.metrics.candidateCount).toBe(38);
    expect(report.metrics.totalBuildingsActive).toBe(50);
    expect(report.metrics.dataCaliber).toContain("现役 50 栋");
    expect(report.metrics.dataCaliber).toContain("候选 38 个");
    expect(report.markdown).toContain("覆盖人数");
    expect(report.markdown).toContain("数据口径（唯一主口径）");
    expect(report.markdown).toContain("深夜覆盖人数");
    expect(report.markdown).toContain("早八教学区");
  }, 120_000);
});
