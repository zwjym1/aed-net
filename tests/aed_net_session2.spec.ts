import { describe, expect, it } from "vitest";

import payloadJson from "../data/aed_net_presets_payload.json";
import { buildSiteLayout } from "../src/ui/blueprintLayout";
import {
  evaluatePlan2D,
  evaluatePlan3D,
  preparePresetRuntime,
  recomputeOptimal,
  tierForResponse,
} from "../src/ui/coverageEngine";
import { designTokens } from "../src/ui/designTokens";
import {
  armDrag,
  cancelDrag,
  computeDragPreview,
  createDragState,
  moveDrag,
  releaseDrag,
} from "../src/ui/dragMachine";
import {
  clientToScreen,
  clientToWorld,
  computeCanvasMetrics,
  fitTransform,
  pickNearestCandidate,
  pickNearestNode,
  pickSnapCandidate,
  screenToWorld,
  worldToClient,
  worldToScreen,
  zoomAt,
} from "../src/ui/viewport";
import type { AedPreset, AedPresetPayload } from "../src/types/aed";

const payload = payloadJson as unknown as AedPresetPayload;
const physics = payload.physicsConfig;
const preset1 = payload.presets.find((preset) => preset.presetId === "preset_1") as AedPreset;

describe("aed-net session 2", () => {
  it("高分屏 DPR 与缩放平移后 clientX/Y ↔ world 双向精确", () => {
    const metrics = computeCanvasMetrics(1280, 720, 2);
    expect(metrics.backingWidth).toBe(2560);
    expect(metrics.backingHeight).toBe(1440);

    const rect = { left: 37.5, top: 21.25, width: 1280, height: 720 };
    let transform = fitTransform(
      { minX: -38, minY: -38, maxX: 188, maxY: 183 },
      1280,
      720,
      designTokens.canvas.fitPaddingPx,
    );
    transform = zoomAt(
      transform,
      { x: 640, y: 360 },
      1.2,
      designTokens.canvas.zoomMin,
      designTokens.canvas.zoomMax,
    );
    expect(transform.scale).toBeLessThanOrEqual(designTokens.canvas.zoomMax);
    transform = { ...transform, panX: transform.panX + 123.25, panY: transform.panY - 47.5 };

    const client = { x: 512.75, y: 333.5 };
    const world = clientToWorld(
      client.x,
      client.y,
      rect,
      metrics.cssWidth,
      metrics.cssHeight,
      transform,
    );
    const back = worldToClient(
      world,
      rect,
      metrics.cssWidth,
      metrics.cssHeight,
      transform,
    );
    expect(back.x).toBeCloseTo(client.x, 9);
    expect(back.y).toBeCloseTo(client.y, 9);

    const screen = worldToScreen(world, transform);
    const roundtripWorld = screenToWorld(screen, transform);
    expect(roundtripWorld.x).toBeCloseTo(world.x, 9);
    expect(roundtripWorld.y).toBeCloseTo(world.y, 9);

    // CSS 缩放后的 client 映射仍应精确
    const scaledRect = { left: 10, top: 10, width: 640, height: 360 };
    const scaledScreen = clientToScreen(100, 100, scaledRect, 1280, 720);
    expect(scaledScreen.x).toBeCloseTo(180, 9);
    expect(scaledScreen.y).toBeCloseTo(180, 9);
  });

  it("拖拽落点吸附到最近 canPlace 节点并受预算约束", () => {
    const runtime = preparePresetRuntime(preset1, physics);
    const layout = buildSiteLayout(preset1);
    const floor1 = layout.floorLayouts.get(1);
    expect(floor1).toBeTruthy();
    const nodes = floor1?.nodes ?? [];
    const candidate = pickNearestCandidate({ x: 58, y: 54 }, nodes);
    expect(candidate?.nodeId).toBe("PG_X60_Y55");
    expect(candidate?.canPlace).toBe(true);

    const picked = pickNearestNode({ x: 0, y: 0 }, nodes, 3, 15);
    expect(picked?.nodeId).toBe("TB_F1_X0");
  });

  it("拖拽状态机：armed → dragging → commit / cancel / click", () => {
    const working = ["TB_F6_X75", "TB_F1_X0"];
    let state = createDragState();
    state = armDrag(
      state,
      { kind: "new", originNodeId: null },
      1,
      { x: 10, y: 10 },
      working,
    );
    expect(state.phase).toBe("armed");

    state = moveDrag(
      state,
      {
        client: { x: 12, y: 10 },
        overCanvas: true,
        snapTargetId: "PG_X60_Y55",
        workingAeds: working,
        budgetK: 2,
      },
      4,
    );
    expect(state.phase).toBe("armed");

    state = moveDrag(
      state,
      {
        client: { x: 120, y: 80 },
        overCanvas: true,
        snapTargetId: "PG_X60_Y55",
        workingAeds: working,
        budgetK: 2,
      },
      4,
    );
    expect(state.phase).toBe("dragging");
    // 满额 K=2 时替换最早部署的 0 号槽位（A1），其余槽位保持不变
    expect(state.previewAedIds).toEqual(["PG_X60_Y55", "TB_F1_X0"]);
    expect(evaluatePlan3D(preparePresetRuntime(preset1, physics), state.previewAedIds).coverage.coveragePct).toBeGreaterThan(51.53);

    const commit = releaseDrag(state, {
      client: { x: 120, y: 80 },
      overCanvas: true,
      snapTargetId: "PG_X60_Y55",
      workingAeds: working,
      budgetK: 2,
    });
    expect(commit.event.type).toBe("commit");
    if (commit.event.type === "commit") {
      expect(commit.event.targetNodeId).toBe("PG_X60_Y55");
      expect(commit.event.previewAedIds).toEqual(["PG_X60_Y55", "TB_F1_X0"]);
    }
    expect(commit.state.phase).toBe("idle");

    const placedState = armDrag(
      createDragState(),
      { kind: "placed", nodeId: "TB_F1_X0" },
      2,
      { x: 0, y: 0 },
      working,
    );
    const moved = moveDrag(
      placedState,
      {
        client: { x: 40, y: 0 },
        overCanvas: true,
        snapTargetId: "TB_F1_X25",
        workingAeds: working,
        budgetK: 2,
      },
      4,
    );
    expect(moved.previewAedIds).toEqual(["TB_F6_X75", "TB_F1_X25"]);
    // 拖到已有 AED 的节点时互换
    expect(computeDragPreview(working, { kind: "placed", nodeId: "TB_F1_X0" }, "TB_F6_X75", 2)).toEqual([
      "TB_F1_X0",
      "TB_F6_X75",
    ]);

    const cancelled = cancelDrag(moved);
    expect(cancelled.event.type).toBe("cancel");
    expect(cancelled.state.phase).toBe("idle");

    const clickState = armDrag(
      createDragState(),
      { kind: "new", originNodeId: "TB_F1_X0" },
      3,
      { x: 0, y: 0 },
      working,
    );
    const click = releaseDrag(clickState, {
      client: { x: 0, y: 0 },
      overCanvas: false,
      snapTargetId: null,
      workingAeds: working,
      budgetK: 2,
    });
    expect(click.event.type).toBe("click");
  });

  it("蓝图布局按 z 分层且楼梯保留上行/下行不对称耗时", () => {
    const layout = buildSiteLayout(preset1);
    expect(layout.floors).toEqual([1, 2, 3, 4, 5, 6]);
    expect(layout.floorLayouts.get(1)?.playgrounds.length).toBe(1);
    expect(layout.floorLayouts.get(1)?.buildings.length).toBe(1);
    expect(layout.floorLayouts.get(2)?.playgrounds.length).toBe(0);
    expect(layout.floorLayouts.get(1)?.walls.length).toBeGreaterThan(0);

    const stairFloor2 = layout.floorLayouts.get(2)?.stairs ?? [];
    expect(stairFloor2.length).toBe(2);
    for (const stair of stairFloor2) {
      expect(stair.up?.costSec).toBe(physics.tStairUpSec);
      expect(stair.down?.costSec).toBe(physics.tStairDownSec);
      expect(stair.up?.costSec).not.toBe(stair.down?.costSec);
    }
    const topStairs = layout.floorLayouts.get(6)?.stairs ?? [];
    expect(topStairs.every((stair) => stair.up === null && stair.down !== null)).toBe(true);
  });

  it("实时评估与内核口径一致，松手重算保持最优对照真实值", () => {
    const runtime = preparePresetRuntime(preset1, physics);
    const baselineEval = evaluatePlan3D(runtime, preset1.baselineAeds);
    expect(baselineEval.coverage.coveragePct).toBeCloseTo(51.53, 2);
    expect(runtime.baseline2D.coveragePct).toBeCloseTo(100, 2);
    expect(runtime.optimal.coveragePct).toBeCloseTo(86.24, 2);
    expect(runtime.optimalNetGainPct).toBeCloseTo(34.71, 2);
    expect(runtime.monteCarlo.baselineCoverageRatePct).toBeCloseTo(48.2, 2);
    expect(runtime.monteCarlo.optimizedCoverageRatePct).toBeCloseTo(86.4, 2);

    const reOptimal = recomputeOptimal(runtime);
    expect(reOptimal.coveragePct).toBeCloseTo(86.24, 2);
    expect(runtime.monteCarlo.optimizedCoverageRatePct).toBeCloseTo(86.4, 2);

    // 3D 评估必须区分楼层：同坐标不同楼层的节点响应时间不同
    const responseF1 = baselineEval.responseByNode.get("TB_F1_X75");
    const responseF6 = baselineEval.responseByNode.get("TB_F6_X75");
    expect(responseF1).toBeDefined();
    expect(responseF6).toBeDefined();
    expect(responseF1).not.toBe(responseF6);
  });

  it("4 档离散覆盖色阶：120/180/240s 边界与 2D/3D 展示口径", () => {
    expect(tierForResponse(120, 240)).toBe(1);
    expect(tierForResponse(120.01, 240)).toBe(2);
    expect(tierForResponse(180, 240)).toBe(2);
    expect(tierForResponse(180.01, 240)).toBe(3);
    expect(tierForResponse(240, 240)).toBe(3);
    expect(tierForResponse(240.01, 240)).toBe(4);
    expect(tierForResponse(Number.POSITIVE_INFINITY, 240)).toBe(4);

    const runtime = preparePresetRuntime(preset1, physics);
    const eval3d = evaluatePlan3D(runtime, preset1.baselineAeds);
    expect(eval3d.mode).toBe("3d");
    const tiers = new Set<number>();
    for (const node of preset1.nodes) {
      const state = eval3d.stateByNode.get(node.nodeId);
      expect(state).toBeTruthy();
      if (!state) {
        continue;
      }
      expect(state.tier).toBeGreaterThanOrEqual(1);
      expect(state.tier).toBeLessThanOrEqual(4);
      expect(state.bandIndex).toBe(state.tier - 1);
      expect(state.covered).toBe(state.tier <= 3);
      tiers.add(state.tier);
    }
    // 预设 1 基线同时存在覆盖档与超时档
    expect(tiers.has(4)).toBe(true);
    expect([...tiers].some((tier) => tier <= 3)).toBe(true);
    expect(eval3d.stateByNode.get("TB_F1_X0")?.tier).toBe(1);

    const eval2d = evaluatePlan2D(runtime, preset1.baselineAeds);
    expect(eval2d.mode).toBe("2d");
    expect(eval2d.coverage.coveragePct).toBeCloseTo(100, 2);
    for (const node of preset1.nodes) {
      expect(eval2d.stateByNode.get(node.nodeId)?.tier).toBe(1);
    }
  });

  it("磁吸仅在 28px 屏幕半径内锁定 canPlace 候选点", () => {
    const layout = buildSiteLayout(preset1);
    const nodes = layout.floorLayouts.get(1)?.nodes ?? [];
    expect(pickSnapCandidate({ x: 58, y: 54 }, nodes, 3, designTokens.canvas.snapRadiusPx)?.nodeId).toBe(
      "PG_X60_Y55",
    );
    expect(pickSnapCandidate({ x: 0, y: 8 }, nodes, 3, designTokens.canvas.snapRadiusPx)?.nodeId).toBe(
      "TB_F1_X0",
    );
    // 30px > 28px，超出磁吸半径返回 null
    expect(pickSnapCandidate({ x: 0, y: 10 }, nodes, 3, designTokens.canvas.snapRadiusPx)).toBeNull();
    expect(pickSnapCandidate({ x: 30, y: 30 }, nodes, 3, designTokens.canvas.snapRadiusPx)).toBeNull();
  });
});
