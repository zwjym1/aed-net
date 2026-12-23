import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { AedPresetPayload } from "../src/types/aed";
import {
  formatStoryPct,
  humanNodeLabel,
  presetDisplay,
} from "../src/ui/humanLabels";
import {
  applyStoryDeployment,
  computeStoryArrival,
  createStoryModel,
  formatStoryTime,
  sameStoryPlan,
  STORY_DEFAULT_POINT,
  STORY_VERDICT_LATE,
  STORY_VERDICT_OK,
  verdictForSeconds,
} from "../src/ui/storyModel";
import { aedCoverageSummary, buildWorklistText } from "../src/ui/worklist";

const payload = JSON.parse(
  readFileSync(new URL("../data/aed_net_presets_payload.json", import.meta.url), "utf8"),
) as AedPresetPayload;
const preset1 = payload.presets[0];
const model = createStoryModel(preset1, payload.physicsConfig);

describe("首屏故事模型：真实内核数值与拖动重算", () => {
  it("默认落点（教学楼东出口通道）为 4 分 12 秒，已超过黄金四分钟", () => {
    const arrival = computeStoryArrival(model, STORY_DEFAULT_POINT);
    expect(arrival.rawSeconds).toBeCloseTo(252, 1);
    expect(arrival.seconds).toBe(252);
    expect(arrival.timeText).toBe("4 分 12 秒");
    expect(arrival.covered).toBe(false);
    expect(arrival.tone).toBe("late");
    expect(arrival.verdict).toBe(STORY_VERDICT_LATE);
    expect(arrival.nearestAedId).toBe("TB_F1_X0");
    expect(arrival.route[0]).toEqual({ x: 0, y: 0 });
    const end = arrival.route[arrival.route.length - 1];
    expect(end.x).toBeCloseTo(150, 6);
    expect(end.y).toBeCloseTo(11.71, 2);
  });

  it("拖到走廊 x=60 为 1 分 50 秒，来得及", () => {
    const arrival = computeStoryArrival(model, { x: 60, y: 0 });
    expect(arrival.rawSeconds).toBeCloseTo(110, 3);
    expect(arrival.seconds).toBe(110);
    expect(arrival.timeText).toBe("1 分 50 秒");
    expect(arrival.covered).toBe(true);
    expect(arrival.verdict).toBe(STORY_VERDICT_OK);
    expect(arrival.nearestAedId).toBe("TB_F1_X0");
    // 路线沿走廊经过 TB_F1_X25 / TB_F1_X50 再到落点
    expect(arrival.route).toEqual([
      { x: 0, y: 0 },
      { x: 25, y: 0 },
      { x: 50, y: 0 },
      { x: 60, y: 0 },
    ]);
  });

  it("拖到操场北侧通道为 5 分钟整，判为来不及", () => {
    const arrival = computeStoryArrival(model, { x: 150, y: 37.3 });
    expect(arrival.seconds).toBe(300);
    expect(arrival.timeText).toBe("5 分 00 秒");
    expect(arrival.covered).toBe(false);
    expect(arrival.verdict).toBe(STORY_VERDICT_LATE);
    // 路线从 AED 沿走廊到东端，再沿操场通道向北到落点
    expect(arrival.route[0]).toEqual({ x: 0, y: 0 });
    expect(arrival.route).toContainEqual({ x: 150, y: 0 });
    const end = arrival.route[arrival.route.length - 1];
    expect(end.x).toBeCloseTo(150, 6);
    expect(end.y).toBeCloseTo(37.3, 6);
  });

  it("拖到 AED 所在位置为 30 秒，来得及", () => {
    const arrival = computeStoryArrival(model, { x: 0, y: 0 });
    expect(arrival.seconds).toBe(30);
    expect(arrival.timeText).toBe("30 秒");
    expect(arrival.covered).toBe(true);
    expect(arrival.verdict).toBe(STORY_VERDICT_OK);
  });

  it("节点处的秒数与内核 evaluatePlan 的 T_3D 完全一致", () => {
    for (const node of preset1.nodes.filter((item) => item.z === 1)) {
      const kernel = model.evaluation.stateByNode.get(node.nodeId)?.responseSec;
      expect(kernel).toBeDefined();
      const arrival = computeStoryArrival(model, { x: node.x, y: node.y });
      expect(arrival.seconds).toBe(Math.round(kernel as number));
    }
    expect(model.evaluation.mode).toBe("3d");
  });

  it("房间内落点投影到最近走廊边并取边端点插值", () => {
    const arrival = computeStoryArrival(model, { x: 75, y: -12 });
    expect(arrival.target).toEqual({ x: 75, y: 0 });
    expect(arrival.seconds).toBe(130);
    expect(arrival.timeText).toBe("2 分 10 秒");
  });

  it("越界拖动被限制在平面范围内", () => {
    const arrival = computeStoryArrival(model, { x: -9999, y: 9999 });
    expect(arrival.target.x).toBeGreaterThanOrEqual(model.worldBounds.minX - 1e-6);
    expect(arrival.target.y).toBeLessThanOrEqual(model.worldBounds.maxY + 1e-6);
    expect(Number.isFinite(arrival.seconds)).toBe(true);
  });

  it("时间格式与 240s 判词阈值", () => {
    expect(formatStoryTime(252)).toBe("4 分 12 秒");
    expect(formatStoryTime(110)).toBe("1 分 50 秒");
    expect(formatStoryTime(60)).toBe("1 分 00 秒");
    expect(formatStoryTime(30)).toBe("30 秒");
    expect(formatStoryTime(Number.POSITIVE_INFINITY)).toBe("无法到达");
    expect(verdictForSeconds(240, 240)).toBe(STORY_VERDICT_OK);
    expect(verdictForSeconds(241, 240)).toBe(STORY_VERDICT_LATE);
  });

  it("默认落点的分段来自内核真实路径，分段之和严格等于 252 秒", () => {
    const arrival = computeStoryArrival(model, STORY_DEFAULT_POINT);
    const sum = arrival.segments.reduce((acc, seg) => acc + seg.seconds, 0);
    expect(sum).toBe(arrival.seconds);
    expect(arrival.segments.map((seg) => seg.label)).toEqual([
      "绕墙 11s",
      "奔跑 100s",
      "开箱 30s",
      "返回 100s",
      "绕墙 11s",
    ]);
    const prep = arrival.segments.find((seg) => seg.leg === "prep");
    expect(prep?.rawSeconds).toBeCloseTo(payload.physicsConfig.tPrepSec, 6);
    expect(prep?.label).toBe("开箱 30s");
    // 去程与回程的几何耗时同样来自内核边权（不硬编码）
    const rawSum = arrival.segments.reduce((acc, seg) => acc + seg.rawSeconds, 0);
    expect(rawSum).toBeCloseTo(252, 2);
    expect(arrival.outboundPath[0]).toEqual({ x: 150, y: 11.71 });
    expect(arrival.outboundPath[arrival.outboundPath.length - 1]).toEqual({ x: 0, y: 0 });
    expect(arrival.returnPath[0]).toEqual({ x: 0, y: 0 });
  });

  it("不同落点的分段之和始终等于该落点的到达秒数", () => {
    for (const point of [
      { x: 150, y: 37.3 },
      { x: 60, y: 0 },
      { x: 0, y: 0 },
      { x: 75, y: -12 },
    ]) {
      const arrival = computeStoryArrival(model, point);
      const sum = arrival.segments.reduce((acc, seg) => acc + seg.seconds, 0);
      expect(sum).toBe(arrival.seconds);
    }
    const arrival300 = computeStoryArrival(model, { x: 150, y: 37.3 });
    expect(arrival300.segments.map((seg) => seg.label)).toEqual([
      "绕墙 35s",
      "奔跑 100s",
      "开箱 30s",
      "返回 100s",
      "绕墙 35s",
    ]);
  });
});

describe("首屏场景：跨楼层动线、重排结果与文案人话", () => {
  const preset2 = payload.presets[1];
  const preset3 = payload.presets[2];

  it("重排到最优两处后：86.24%、多救 191 次，默认落点变为 1 分 52 秒且分段含上下楼", () => {
    const optimalIds = model.runtime.optimal.selectedNodeIds;
    expect(optimalIds).toEqual(["TB_F3_X150", "PG_X60_Y55"]);
    const optimized = applyStoryDeployment(model, optimalIds);
    expect(optimized.evaluation.coverage.coveragePct).toBeCloseTo(86.24, 2);
    expect(optimized.currentMonteCarlo.baselineCoveredTrials).toBe(432);
    expect(optimized.baselineMonteCarlo.baselineCoveredTrials).toBe(241);
    expect(
      optimized.baselineMonteCarlo.trials - optimized.baselineMonteCarlo.baselineCoveredTrials,
    ).toBe(259);
    expect(
      optimized.baselineMonteCarlo.optimizedCoveredTrials -
        optimized.baselineMonteCarlo.baselineCoveredTrials,
    ).toBe(191);
    expect(sameStoryPlan(optimized.deployedAedIds, optimalIds)).toBe(true);

    const arrival = computeStoryArrival(optimized, STORY_DEFAULT_POINT);
    expect(arrival.seconds).toBe(112);
    expect(arrival.timeText).toBe("1 分 52 秒");
    expect(arrival.covered).toBe(true);
    expect(arrival.verdict).toBe(STORY_VERDICT_OK);
    expect(arrival.nearestAedId).toBe("TB_F3_X150");
    expect(arrival.offFloorAed).toBe(true);
    expect(arrival.aedFloor).toBe(3);
    expect(arrival.segments.reduce((acc, seg) => acc + seg.seconds, 0)).toBe(112);
    expect(arrival.segments.map((seg) => seg.label)).toEqual([
      "绕墙 11s",
      "上楼 36s",
      "开箱 30s",
      "下楼 24s",
      "绕墙 11s",
    ]);
  });

  it("只拖一台 AED 到操场入口也能实时改变真实覆盖率与来不及次数", () => {
    const partial = applyStoryDeployment(model, ["TB_F6_X75", "PG_X60_Y55"]);
    expect(partial.evaluation.coverage.coveragePct).toBeCloseTo(65.76, 2);
    expect(partial.currentMonteCarlo.baselineCoveredTrials).toBe(343);
    const missed = partial.currentMonteCarlo.trials - partial.currentMonteCarlo.baselineCoveredTrials;
    expect(missed).toBe(157);
  });

  it("无电梯老小区：默认 2 分 30 秒，基线 64.65% / 模拟 149 次来不及，最优 80.36% 多救 49 次", () => {
    const model2 = createStoryModel(preset2, payload.physicsConfig);
    expect(model2.floor).toBe(1);
    const arrival = computeStoryArrival(model2, { x: 90, y: 0 });
    expect(arrival.seconds).toBe(150);
    expect(arrival.timeText).toBe("2 分 30 秒");
    expect(model2.evaluation.coverage.coveragePct).toBeCloseTo(64.65, 2);
    expect(model2.baselineMonteCarlo.trials - model2.baselineMonteCarlo.baselineCoveredTrials).toBe(149);
    expect(model2.optimal.coveragePct).toBeCloseTo(80.36, 2);
    expect(
      model2.baselineMonteCarlo.optimizedCoveredTrials -
        model2.baselineMonteCarlo.baselineCoveredTrials,
    ).toBe(49);
    expect(humanNodeLabel(preset2, "GATE")).toBe("小区大门");
    expect(humanNodeLabel(preset2, "B1_F1_U1")).toBe("1 号楼 1 层中部");
  });

  it("晚间锁门综合体展示 2 层：基线 6 分 20 秒，重排后 3 分 40 秒，分段含下楼/爬楼", () => {
    const model3 = createStoryModel(preset3, payload.physicsConfig);
    expect(model3.floor).toBe(2);
    const arrival = computeStoryArrival(model3, { x: 0, y: 0 });
    expect(arrival.seconds).toBe(380);
    expect(arrival.timeText).toBe("6 分 20 秒");
    expect(arrival.verdict).toBe(STORY_VERDICT_LATE);
    expect(arrival.offFloorAed).toBe(true);
    expect(arrival.aedFloor).toBe(1);
    expect(arrival.segments.reduce((acc, seg) => acc + seg.seconds, 0)).toBe(380);
    const labels = arrival.segments.map((seg) => seg.label);
    expect(labels).toContain("下楼 12s");
    expect(labels).toContain("开箱 30s");
    expect(labels).toContain("爬楼 18s");
    // 跨楼层时当前楼层路径在楼梯口折返
    expect(arrival.outboundPath[arrival.outboundPath.length - 1]).toEqual({ x: 120, y: 0 });
    expect(arrival.returnPath[0]).toEqual({ x: 120, y: 0 });

    expect(model3.evaluation.coverage.coveragePct).toBeCloseTo(53.85, 2);
    expect(model3.baselineMonteCarlo.trials - model3.baselineMonteCarlo.baselineCoveredTrials).toBe(234);
    expect(model3.optimal.coveragePct).toBeCloseTo(100, 2);
    expect(
      model3.baselineMonteCarlo.optimizedCoveredTrials -
        model3.baselineMonteCarlo.baselineCoveredTrials,
    ).toBe(220);
    const optimized = applyStoryDeployment(model3, model3.runtime.optimal.selectedNodeIds);
    const arrivalOpt = computeStoryArrival(optimized, { x: 0, y: 0 });
    expect(arrivalOpt.seconds).toBe(220);
    expect(arrivalOpt.timeText).toBe("3 分 40 秒");
    expect(arrivalOpt.covered).toBe(true);
  });

  it("节点 ID 翻译成人话，预设名用三句人话 + 灰色原副标", () => {
    expect(humanNodeLabel(preset1, "TB_F3_X150")).toBe("教学楼 3 层楼梯口");
    expect(humanNodeLabel(preset1, "PG_X60_Y55")).toBe("操场入口");
    expect(humanNodeLabel(preset1, "TB_F6_X75")).toBe("教学楼 6 层中部");
    expect(humanNodeLabel(preset1, "TB_F1_X0")).toBe("教学楼 1 层西侧楼梯口");
    expect(presetDisplay(preset1)).toEqual({ title: "围墙校园", subtitle: "教学楼+围墙操场" });
    expect(presetDisplay(preset2)).toEqual({ title: "无电梯老小区", subtitle: "无电梯老旧社区" });
    expect(presetDisplay(preset3)).toEqual({ title: "晚间锁门综合体", subtitle: "晚间门禁综合体" });
    expect(formatStoryPct(100)).toBe("100%");
    expect(formatStoryPct(51.529)).toBe("51.53%");
    expect(formatStoryPct(86.235)).toBe("86.24%");
  });

  it("后勤点位改造单写清 A→B、理由与改完前后数字", () => {
    const text = buildWorklistText(model.runtime, preset1.baselineAeds, payload.kernel);
    expect(text).toContain("围墙校园");
    expect(text).toContain("不加设备，仍用 2 台");
    expect(text).toContain("平面地图显示 100.00%");
    expect(text).toContain("51.53%");
    expect(text).toContain("259 次来不及");
    expect(text).toContain("把 A1 从 教学楼 6 层中部（TB_F6_X75 · F6）移到 教学楼 3 层楼梯口（TB_F3_X150 · F3）");
    expect(text).toContain("把 A2 从 教学楼 1 层西侧楼梯口（TB_F1_X0 · F1）移到 操场入口（PG_X60_Y55 · F1）");
    expect(text).toContain("4 分钟内可覆盖");
    expect(text).toContain("从 51.53% 变成 86.24%");
    expect(text).toContain("多救下 191 次");
    const summary = aedCoverageSummary(model.runtime, "TB_F3_X150");
    expect(summary.count).toBeGreaterThan(0);
    expect(summary.weight).toBeGreaterThan(0);
    expect(summary.floors.length).toBeGreaterThan(0);
  });
});
