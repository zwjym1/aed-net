import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changqingCampus } from "../src/data/changqingCampus";
import {
  BUILDING_COVERAGE_CALIBERS,
  createDispatchWorkflow,
} from "../src/app/dispatchWorkflow";

const raw = readFileSync(path.resolve(__dirname, "..", "data", "campus_qilu_changqing.geojson"), "utf8");
const { graph } = changqingCampus(raw);
const workflow = createDispatchWorkflow(graph);

describe("覆盖栋数两套口径（物理内核参数不变）", () => {
  it("现状早八：至少一层可达 5 栋 vs 2 楼/大厅起算可取回 4 栋，差值来自 1#公共教学楼仅低层可达", () => {
    const base = workflow.base;
    const active = workflow.selectableBuildings();
    const table = workflow.getReachabilityTable("morning_rush", "clear");

    const floorIds = active
      .filter((b) => base.some((id) => (table.candidates.get(id)?.buildingMaxFloor[b.id] ?? 0) > 0))
      .map((b) => b.id);
    const retrievableIds = active
      .filter((b) => workflow.row(b.id, "morning", base).seconds <= 240)
      .map((b) => b.id);

    expect(workflow.floorReachableBuildingCount("morning_rush", base)).toBe(5);
    expect(workflow.retrievableBuildingCount("morning", base)).toBe(4);
    expect(floorIds).toHaveLength(5);
    expect(retrievableIds).toHaveLength(4);
    expect(retrievableIds.every((id) => floorIds.includes(id))).toBe(true);

    const onlyFloor = floorIds.filter((id) => !retrievableIds.includes(id));
    expect(onlyFloor).toHaveLength(1);
    const building = active.find((b) => b.id === onlyFloor[0])!;
    expect(building.name).toBe("1#公共教学楼");
    const maxFloor = Math.max(
      ...base.map((id) => table.candidates.get(id)?.buildingMaxFloor[building.id] ?? 0),
    );
    expect(maxFloor).toBe(2);
    expect(building.levels).toBe(5);
    expect(maxFloor).toBeLessThan(building.levels);
    expect(workflow.row(building.id, "morning", base).seconds).toBeGreaterThan(240);
  });

  it("目标 85% 早八方案：至少一层可达 5→22 栋，2 楼/大厅起算可取回 4→9 栋", () => {
    const goal = workflow.planByGoalSeek(85, "morning_rush");
    expect(goal.before.coveredBuildings).toBe(5);
    expect(goal.after.coveredBuildings).toBe(22);

    const ops = [...goal.phase1Relocations, ...goal.phase2Procurement];
    const sites = [...new Set(ops.map((o) => o.nodeId))];
    expect(workflow.floorReachableBuildingCount("morning_rush", workflow.base)).toBe(5);
    expect(workflow.floorReachableBuildingCount("morning_rush", sites)).toBe(22);
    expect(workflow.retrievableBuildingCount("morning", workflow.base)).toBe(4);
    expect(workflow.retrievableBuildingCount("morning", sites)).toBe(9);

    const active = workflow.selectableBuildings();
    const table = workflow.getReachabilityTable("morning_rush", "clear");
    const floorIds = new Set(
      active
        .filter((b) => sites.some((id) => (table.candidates.get(id)?.buildingMaxFloor[b.id] ?? 0) > 0))
        .map((b) => b.id),
    );
    const retrievableIds = active
      .filter((b) => workflow.row(b.id, "morning", sites).seconds <= 240)
      .map((b) => b.id);
    expect(retrievableIds).toHaveLength(9);
    expect(retrievableIds.every((id) => floorIds.has(id))).toBe(true);
  }, 120_000);

  it("展示口径用不同人话标签锁定，建议单不再出现裸“覆盖栋数”", () => {
    const { floorReachable, anchorRetrievable } = BUILDING_COVERAGE_CALIBERS;
    expect(floorReachable.label).toContain("至少一层");
    expect(floorReachable.label).not.toContain("可取回");
    expect(anchorRetrievable.label).toContain("2 楼");
    expect(anchorRetrievable.label).toContain("大厅");
    expect(anchorRetrievable.label).toContain("可取回");
    expect(floorReachable.label).not.toBe(anchorRetrievable.label);
    expect(floorReachable.note).toContain("不代表整栋楼");
    expect(anchorRetrievable.note).toContain("2 楼中点");

    const report = workflow.buildProposalReportData({
      mode: "relocate_only",
      addCount: 0,
      focus: "morning_rush",
    });
    expect(report.markdown).not.toContain("| 覆盖栋数 |");
    expect(report.markdown).toContain(floorReachable.label);
    expect(report.markdown).toContain(anchorRetrievable.label);
  });
});
