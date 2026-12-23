import { describe, expect, it } from "vitest";

import payloadJson from "../data/aed_net_presets_payload.json";
import sampleJson from "../docs/sample-custom-scenario.json";
import type { AedPresetPayload } from "../src/types/aed";
import { buildSiteLayout } from "../src/ui/blueprintLayout";
import { preparePresetRuntime } from "../src/ui/coverageEngine";
import {
  MAX_SCENE_IMPORT_CHARS,
  validateSceneObject,
  validateSceneText,
} from "../src/ui/sceneImport";

const payload = payloadJson as unknown as AedPresetPayload;
const physics = payload.physicsConfig;

type RawScene = Record<string, unknown>;

function cloneSample(): RawScene {
  return structuredClone(sampleJson) as unknown as RawScene;
}

function errorsOf(raw: unknown): string[] {
  const result = validateSceneObject(raw, physics);
  expect(result.ok).toBe(false);
  return result.ok ? [] : result.errors;
}

describe("aed-net 自定义场景导入校验", () => {
  it("合法导入示例场景：字段归一化并可完成图/覆盖/最优/蒙特卡洛重算", () => {
    const result = validateSceneText(JSON.stringify(sampleJson), physics);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.preset.presetId).toBe("sample_campus");
    expect(result.preset.name).toBe("示例·两层教学楼");
    expect(result.preset.nodes).toHaveLength(8);
    expect(result.preset.edges).toHaveLength(14);
    expect(result.preset.candidateNodeIds).toHaveLength(5);
    expect(result.preset.budgetK).toBe(2);
    expect(result.preset.baselineAeds).toEqual(["S_F1_W"]);
    expect(result.physics).toEqual(physics);

    const runtime = preparePresetRuntime(result.preset, result.physics);
    expect(runtime.floors).toEqual([1, 2]);
    expect(runtime.candidateNodes).toHaveLength(5);
    expect(runtime.optimal.selectedNodeIds).toHaveLength(2);
    expect(runtime.optimal.coveragePct).toBeGreaterThanOrEqual(
      runtime.baseline3D.coveragePct,
    );
    expect(runtime.monteCarlo.trials).toBe(500);
    for (const node of result.preset.nodes) {
      const row = runtime.matrix.get(node.nodeId);
      expect(row).toBeDefined();
      for (const candidateId of result.preset.candidateNodeIds) {
        expect(Number.isFinite(row?.get(candidateId))).toBe(true);
      }
    }

    const layout = buildSiteLayout(result.preset);
    expect(layout.floors).toEqual([1, 2]);
    expect(layout.defaultFloor).toBe(1);
  });

  it("physicsConfig 可选覆盖并与默认物理参数合并", () => {
    const raw = cloneSample();
    raw.physicsConfig = { tGoldenSec: 180, mcTrials: 120, mcSeed: 7 };
    const result = validateSceneObject(raw, physics);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.physics.tGoldenSec).toBe(180);
    expect(result.physics.mcTrials).toBe(120);
    expect(result.physics.mcSeed).toBe(7);
    expect(result.physics.vFlatMps).toBe(physics.vFlatMps);
    expect(result.physics.rPlanar2dM).toBe(physics.rPlanar2dM);

    const bad = cloneSample();
    bad.physicsConfig = { vFlatMps: -1, unknownKey: 3 };
    const badErrors = errorsOf(bad);
    expect(badErrors.some((msg) => msg.includes("physicsConfig.vFlatMps"))).toBe(true);
    expect(badErrors.some((msg) => msg.includes("physicsConfig.unknownKey"))).toBe(true);
  });

  it("缺字段：逐项给出字段名", () => {
    for (const field of [
      "nodes",
      "edges",
      "candidateNodeIds",
      "budgetK",
      "baselineAeds",
    ]) {
      const raw = cloneSample();
      delete raw[field];
      const errors = errorsOf(raw);
      expect(errors.some((msg) => msg.includes(field))).toBe(true);
    }

    const raw = cloneSample();
    const nodes = raw.nodes as Array<Record<string, unknown>>;
    delete nodes[1].weight;
    delete nodes[2].zone;
    delete nodes[3].z;
    const errors = errorsOf(raw);
    expect(errors.some((msg) => msg.includes("nodes[1]") && msg.includes("weight"))).toBe(
      true,
    );
    expect(errors.some((msg) => msg.includes("nodes[2]") && msg.includes("zone"))).toBe(
      true,
    );
    expect(errors.some((msg) => msg.includes("nodes[3]") && msg.includes("z"))).toBe(
      true,
    );
  });

  it("重复节点 ID：指出重复位置与 ID", () => {
    const raw = cloneSample();
    const nodes = raw.nodes as Array<Record<string, unknown>>;
    nodes[3].nodeId = nodes[0].nodeId;
    const errors = errorsOf(raw);
    expect(
      errors.some(
        (msg) => msg.includes("节点 ID 重复") && msg.includes("S_F1_W") && msg.includes("第 4 个"),
      ),
    ).toBe(true);
  });

  it("悬空边：错误精确到第几条边与不存在的节点 ID", () => {
    const raw = cloneSample();
    const edges = raw.edges as Array<Record<string, unknown>>;
    edges[2].dst = "TB_F9_X0";
    const errors = errorsOf(raw);
    expect(
      errors.some(
        (msg) =>
          msg.includes("第 3 条边") &&
          msg.includes("edges[2]") &&
          msg.includes("引用了不存在的节点 TB_F9_X0"),
      ),
    ).toBe(true);
  });

  it("非法数值：负权重、非整数 z、非正 costSec", () => {
    const raw = cloneSample();
    const nodes = raw.nodes as Array<Record<string, unknown>>;
    nodes[0].weight = -3;
    nodes[1].z = 1.5;
    const edges = raw.edges as Array<Record<string, unknown>>;
    edges[0].costSec = 0;
    edges[1].costSec = -12;
    const errors = errorsOf(raw);
    expect(errors.some((msg) => msg.includes("nodes[0]") && msg.includes("weight"))).toBe(
      true,
    );
    expect(errors.some((msg) => msg.includes("nodes[1]") && msg.includes("z"))).toBe(true);
    expect(errors.some((msg) => msg.includes("第 1 条边") && msg.includes("costSec"))).toBe(
      true,
    );
    expect(errors.some((msg) => msg.includes("第 2 条边") && msg.includes("costSec"))).toBe(
      true,
    );
  });

  it("candidateNodeIds 非法：非 canPlace、空数组、不存在、重复；budgetK 越界", () => {
    const nonPlace = cloneSample();
    nonPlace.candidateNodeIds = ["S_F1_W", "S_F1_E"];
    const nonPlaceErrors = errorsOf(nonPlace);
    expect(
      nonPlaceErrors.some(
        (msg) =>
          msg.includes("candidateNodeIds[1]") &&
          msg.includes("S_F1_E") &&
          msg.includes("canPlace=false"),
      ),
    ).toBe(true);

    const empty = cloneSample();
    empty.candidateNodeIds = [];
    expect(errorsOf(empty).some((msg) => msg.includes("candidateNodeIds 不能为空"))).toBe(
      true,
    );

    const unknown = cloneSample();
    unknown.candidateNodeIds = ["S_F1_W", "GHOST"];
    expect(
      errorsOf(unknown).some(
        (msg) => msg.includes("candidateNodeIds[1]") && msg.includes("GHOST"),
      ),
    ).toBe(true);

    const duplicate = cloneSample();
    duplicate.candidateNodeIds = ["S_F1_W", "S_F1_W"];
    expect(errorsOf(duplicate).some((msg) => msg.includes("重复"))).toBe(true);

    const tooBig = cloneSample();
    tooBig.budgetK = 6;
    expect(
      errorsOf(tooBig).some(
        (msg) => msg.includes("budgetK") && msg.includes("候选点数量"),
      ),
    ).toBe(true);

    const zero = cloneSample();
    zero.budgetK = 0;
    expect(errorsOf(zero).some((msg) => msg.includes("budgetK"))).toBe(true);
  });

  it("图不连通：提示不可达节点而不崩溃", () => {
    const raw = cloneSample();
    raw.nodes = (raw.nodes as Array<Record<string, unknown>>).concat({
      nodeId: "ISLAND",
      x: 500,
      y: 500,
      z: 1,
      weight: 5,
      zone: "island",
      canPlace: false,
    });
    const errors = errorsOf(raw);
    expect(
      errors.some(
        (msg) => msg.includes("图不连通") && msg.includes("ISLAND") && msg.includes("不可达"),
      ),
    ).toBe(true);

    // 多节点但没有边：同样以连通性错误拒绝
    const noEdges = cloneSample();
    noEdges.edges = [];
    const noEdgeErrors = errorsOf(noEdges);
    expect(noEdgeErrors.some((msg) => msg.includes("图不连通"))).toBe(true);
  });

  it("有向边不可逆：提示无法形成往返路径", () => {
    const raw = cloneSample();
    const edges = raw.edges as Array<Record<string, unknown>>;
    // 去掉 S_PG_B -> S_PG_A，S_PG_B 只能进不能出
    raw.edges = edges.filter(
      (edge) => !(edge.src === "S_PG_B" && edge.dst === "S_PG_A"),
    );
    const errors = errorsOf(raw);
    expect(
      errors.some(
        (msg) => msg.includes("图不连通") && msg.includes("S_PG_B") && msg.includes("往返"),
      ),
    ).toBe(true);
  });

  it("边界：空文件、非 JSON、超大内容、单节点场景", () => {
    const empty = validateSceneText("   \n  ", physics);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors[0]).toContain("导入内容为空");
    }

    const notJson = validateSceneText("{ nodes: [", physics);
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) {
      expect(notJson.errors[0]).toContain("JSON 解析失败");
    }

    const huge = validateSceneText("x".repeat(MAX_SCENE_IMPORT_CHARS + 1), physics);
    expect(huge.ok).toBe(false);
    if (!huge.ok) {
      expect(huge.errors[0]).toContain("导入内容过大");
      expect(huge.errors[0]).toContain(String(MAX_SCENE_IMPORT_CHARS));
    }

    // 单节点场景：无边也合法
    const single = {
      nodes: [
        { nodeId: "ONLY", x: 0, y: 0, z: 1, weight: 10, zone: "single", canPlace: true },
      ],
      edges: [],
      candidateNodeIds: ["ONLY"],
      budgetK: 1,
      baselineAeds: ["ONLY"],
    };
    const singleResult = validateSceneObject(single, physics);
    expect(singleResult.ok).toBe(true);
    if (singleResult.ok) {
      const runtime = preparePresetRuntime(singleResult.preset, singleResult.physics);
      expect(runtime.optimal.coveragePct).toBe(100);
      const layout = buildSiteLayout(singleResult.preset);
      expect(layout.floors).toEqual([1]);
    }
  });

  it("baselineAeds 引用不存在的节点会被拒绝", () => {
    const raw = cloneSample();
    raw.baselineAeds = ["S_F1_W", "MISSING_AED"];
    const errors = errorsOf(raw);
    expect(
      errors.some(
        (msg) => msg.includes("baselineAeds[1]") && msg.includes("MISSING_AED"),
      ),
    ).toBe(true);
  });
});
