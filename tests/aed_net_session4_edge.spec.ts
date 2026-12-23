import { describe, expect, it } from "vitest";

import payloadJson from "../data/aed_net_presets_payload.json";
import {
  compileConstraintsLocal,
  detectConstraintIntents,
  hasRecognizedConstraintIntent,
} from "../src/ai/constraintCompiler";
import {
  MAX_CONSTRAINT_INPUT_CHARS,
  finalizeCompiledConstraints,
  validateConstraintDraft,
} from "../src/ai/constraintValidation";
import { runMonteCarlo500, solveMclpGreedy2Opt } from "../src/core/mclpSolver";
import { allPairsRoundtripToCandidates, buildSpatialGraph } from "../src/core/spatialGraph";
import { buildSiteLayout } from "../src/ui/blueprintLayout";
import { evaluatePlan3D, preparePresetRuntime } from "../src/ui/coverageEngine";
import { designTokens } from "../src/ui/designTokens";
import {
  armDrag,
  cancelDrag,
  createDragState,
  moveDrag,
  releaseDrag,
} from "../src/ui/dragMachine";
import { pickSnapCandidate } from "../src/ui/viewport";
import type { AedPreset, AedPresetPayload } from "../src/types/aed";

const payload = payloadJson as unknown as AedPresetPayload;
const physics = payload.physicsConfig;
const preset1 = payload.presets.find((preset) => preset.presetId === "preset_1") as AedPreset;

describe("aed-net session 4 edge cases", () => {
  it("约束异常输入：空/0台/99台/乱码/超长均有明确处理", () => {
    // 空输入：合法清除路径
    expect(validateConstraintDraft("   ")).toMatchObject({ ok: true, text: "" });

    // 乱码：不命中任何意图
    expect(hasRecognizedConstraintIntent("!!!??? 火星文乱码")).toBe(false);
    expect(detectConstraintIntents("封锁东侧楼梯").stairBlock).toBe(true);
    expect(detectConstraintIntents("放三台").budget).toBe(true);
    const garbled = validateConstraintDraft("!!!??? 火星文乱码");
    expect(garbled.ok).toBe(false);
    expect(garbled.message).toContain("未识别到约束规则");

    // 超长：给出字数与上限
    const longText = "乱码".repeat(120);
    const longDraft = validateConstraintDraft(longText);
    expect(longDraft.ok).toBe(false);
    expect(longDraft.message).toContain(`上限 ${MAX_CONSTRAINT_INPUT_CHARS} 字`);
    expect(longDraft.message).toContain(`${longText.length} 字`);

    // 放0台：拒绝且不改 K
    const zero = finalizeCompiledConstraints(
      "放0台",
      compileConstraintsLocal("放0台", { preset: preset1 }),
      preset1,
    );
    expect(zero.kind).toBe("rejected");
    expect(zero.constraints).toBeNull();
    expect(zero.message).toContain("K 必须 ≥ 1");
    expect(zero.inputInvalid).toBe(true);

    // 放99台：截断到候选点数 48，并明确回报
    const over = finalizeCompiledConstraints(
      "放99台",
      compileConstraintsLocal("放99台", { preset: preset1 }),
      preset1,
    );
    expect(over.kind).toBe("applied");
    expect(over.budgetAdjusted).toBe(true);
    expect(over.requestedBudgetK).toBe(99);
    expect(over.effectiveBudgetK).toBe(preset1.candidateNodeIds.length);
    expect(over.constraints?.budgetK).toBe(preset1.candidateNodeIds.length);
    expect(over.message).toContain("K 99→48");
    expect(over.message).toContain("候选上限");

    // 正常约束：K=1 与封锁全部楼梯
    const one = finalizeCompiledConstraints(
      "K=1",
      compileConstraintsLocal("K=1", { preset: preset1 }),
      preset1,
    );
    expect(one.kind).toBe("applied");
    expect(one.constraints?.budgetK).toBe(1);
    expect(one.budgetAdjusted).toBe(false);

    const allStairs = finalizeCompiledConstraints(
      "楼梯不可用",
      compileConstraintsLocal("楼梯不可用", { preset: preset1 }),
      preset1,
    );
    expect(allStairs.kind).toBe("applied");
    expect(allStairs.constraints?.lockedEdges).toHaveLength(20);
    expect(allStairs.message).toContain("封锁20边");
  });

  it("几何极端：封锁全部楼梯后跨楼层不可达，覆盖率与可达性一致", () => {
    const compiled = compileConstraintsLocal("楼梯不可用", { preset: preset1 });
    const lockedIds = new Set(compiled.lockedEdges.map((rule) => rule.edgeId));
    const edges = preset1.edges.filter(
      (edge) => !lockedIds.has(`${edge.src}->${edge.dst}:${edge.kind}`),
    );
    const isolated: AedPreset = { ...preset1, edges };

    const graph = buildSpatialGraph(isolated);
    const matrix = allPairsRoundtripToCandidates(
      graph,
      isolated.candidateNodeIds,
      physics.tPrepSec,
    );
    const runtime = preparePresetRuntime(isolated, physics);

    // 2 台 AED 分别在 F6 / F1，其他楼层不可达 → 基线仅 14.82%
    expect(runtime.baseline3D.coveragePct).toBeCloseTo(14.82, 2);
    expect(runtime.optimal.coveragePct).toBeCloseTo(51.76, 2);
    expect(runtime.optimal.selectedNodeIds).toEqual(["PG_X90_Y55", "TB_F2_X0"]);
    expect(runtime.optimalNetGainPct).toBeCloseTo(36.94, 2);
    const mc = runMonteCarlo500(
      isolated,
      isolated.baselineAeds,
      runtime.optimal.selectedNodeIds,
      matrix,
      physics,
    );
    expect(mc.baselineCoveredTrials).toBe(80);
    expect(mc.optimizedCoveredTrials).toBe(258);
    expect(mc.baselineCoverageRatePct).toBeCloseTo(16.0, 2);
    expect(mc.optimizedCoverageRatePct).toBeCloseTo(51.6, 2);

    // 可达性呈现：本层可达为有限秒数（1 档），跨楼层不可达为 ∞（4 档且未覆盖）
    const evaluation = evaluatePlan3D(runtime, isolated.baselineAeds);
    const reachable = evaluation.stateByNode.get("TB_F1_X0");
    const unreachable = evaluation.stateByNode.get("TB_F2_X0");
    expect(evaluation.responseByNode.get("TB_F1_X0")).toBe(30);
    expect(reachable).toMatchObject({ tier: 1, covered: true });
    expect(evaluation.responseByNode.get("TB_F2_X0")).toBe(Number.POSITIVE_INFINITY);
    expect(unreachable).toMatchObject({ tier: 4, covered: false });

    // 求解器在不可达场景下仍返回合法结果，无 NaN
    const solution = solveMclpGreedy2Opt(isolated, matrix, physics.tGoldenSec);
    expect(Number.isFinite(solution.coveragePct)).toBe(true);
    expect(solution.selectedNodeIds).toHaveLength(2);
  });

  it("数据边界：K=1 与 K 大于候选点数均稳定收敛", () => {
    // K=1：仅保留 A1（TB_F6_X75）
    const runtimeK1 = preparePresetRuntime({ ...preset1, budgetK: 1 }, physics);
    const planK1 = evaluatePlan3D(runtimeK1, [preset1.baselineAeds[0]]);
    expect(planK1.coverage.coveragePct).toBeCloseTo(25.76, 2);
    expect(runtimeK1.optimal.selectedNodeIds).toHaveLength(1);

    // K 大于候选点数：求解器按候选数截断，结果 100% 且无 NaN
    const runtimeOver = preparePresetRuntime(
      { ...preset1, budgetK: preset1.candidateNodeIds.length + 51 },
      physics,
    );
    expect(runtimeOver.optimal.selectedNodeIds).toHaveLength(preset1.candidateNodeIds.length);
    expect(runtimeOver.optimal.coveragePct).toBeCloseTo(100, 2);
    expect(runtimeOver.monteCarlo.optimizedCoveredTrials).toBe(500);
  });

  it("拖拽边界：不可放置节点不磁吸，取消后仍可重新拖拽落位", () => {
    const layout = buildSiteLayout(preset1);
    const nodes = layout.floorLayouts.get(1)?.nodes ?? [];
    const nonPlaceable = nodes.find((node) => node.nodeId === "PG_X0_Y100");
    expect(nonPlaceable?.canPlace).toBe(false);
    // 4 px/m 下 30m 最近候选点距离 120px，远超 28px 磁吸半径
    expect(
      pickSnapCandidate({ x: 0, y: 100 }, nodes, 4, designTokens.canvas.snapRadiusPx),
    ).toBeNull();

    const working = [...preset1.baselineAeds];
    let state = armDrag(
      createDragState(),
      { kind: "placed", nodeId: "TB_F6_X75" },
      1,
      { x: 10, y: 10 },
      working,
    );
    state = moveDrag(
      state,
      {
        client: { x: 10, y: 200 },
        overCanvas: true,
        snapTargetId: null,
        workingAeds: working,
        budgetK: 2,
      },
      4,
    );
    expect(state.phase).toBe("dragging");
    expect(state.snapTargetId).toBeNull();
    expect(state.previewAedIds).toEqual(working);

    const cancelled = releaseDrag(state, {
      client: { x: 10, y: 200 },
      overCanvas: true,
      snapTargetId: null,
      workingAeds: working,
      budgetK: 2,
    });
    expect(cancelled.event.type).toBe("cancel");
    expect(cancelled.state.phase).toBe("idle");

    // Esc 取消后重新拖拽仍可正常提交
    const afterEsc = cancelDrag(
      moveDrag(
        armDrag(createDragState(), { kind: "placed", nodeId: "TB_F6_X75" }, 2, { x: 0, y: 0 }, working),
        {
          client: { x: 100, y: 100 },
          overCanvas: true,
          snapTargetId: "PG_X60_Y55",
          workingAeds: working,
          budgetK: 2,
        },
        4,
      ),
    );
    expect(afterEsc.state.phase).toBe("idle");

    let retry = armDrag(
      createDragState(),
      { kind: "placed", nodeId: "TB_F6_X75" },
      3,
      { x: 0, y: 0 },
      working,
    );
    retry = moveDrag(
      retry,
      {
        client: { x: 120, y: 120 },
        overCanvas: true,
        snapTargetId: "PG_X60_Y55",
        workingAeds: working,
        budgetK: 2,
      },
      4,
    );
    const committed = releaseDrag(retry, {
      client: { x: 120, y: 120 },
      overCanvas: true,
      snapTargetId: "PG_X60_Y55",
      workingAeds: working,
      budgetK: 2,
    });
    expect(committed.event.type).toBe("commit");
    if (committed.event.type === "commit") {
      expect(committed.event.previewAedIds).toEqual(["PG_X60_Y55", "TB_F1_X0"]);
    }
  });
});
