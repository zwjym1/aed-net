import { describe, expect, it } from "vitest";

import payloadJson from "../data/aed_net_presets_payload.json";
import {
  compileConstraints,
  compileConstraintsAsync,
  compileConstraintsLocal,
} from "../src/ai/constraintCompiler";
import { buildStressSeriesFromRuntime } from "../src/analysis/stressPipeline";
import {
  downloadCoveragePng,
  exportCoveragePng,
  type CoveragePngResult,
} from "../src/export/coveragePng";
import { evaluatePlan3D, preparePresetRuntime } from "../src/ui/coverageEngine";
import type { AedPreset, AedPresetPayload } from "../src/types/aed";

const payload = payloadJson as unknown as AedPresetPayload;
const physics = payload.physicsConfig;
const preset1 = payload.presets.find((preset) => preset.presetId === "preset_1") as AedPreset;

interface PngInspection {
  width: number;
  height: number;
  chunkTypes: string[];
}

function inspectPng(bytes: Uint8Array): PngInspection {
  expect(Array.from(bytes.subarray(0, 8))).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkTypes: string[] = [];
  let offset = 8;
  let width = 0;
  let height = 0;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    chunkTypes.push(type);
    if (type === "IHDR") {
      width = view.getUint32(offset + 8, false);
      height = view.getUint32(offset + 12, false);
    }
    offset += 12 + length;
  }
  expect(offset).toBe(bytes.length);
  return { width, height, chunkTypes };
}

describe("aed-net session 3", () => {
  it("约束编译：四类零 Key 正则降级确定性覆盖", () => {
    // 1) 台数提取：中文数字与 K= 形式
    const budgetCn = compileConstraints("放三台 AED");
    expect(budgetCn.budgetK).toBe(3);
    expect(budgetCn.compiler).toBe("regex_fallback");
    expect(budgetCn.fallbackUsed).toBe(true);
    expect(budgetCn.lockedEdges).toEqual([]);
    expect(budgetCn.weightOverrides).toEqual({});
    expect(budgetCn.physicsPatch).toEqual({});

    const budgetK = compileConstraints("K=3，优先覆盖教学楼");
    expect(budgetK.budgetK).toBe(3);
    expect(budgetK.priorityZones).toContain("teaching_building");

    // 2) 楼梯封锁：方向解析 + 楼梯不可用全封锁
    const eastBlocked = compileConstraints("封锁东侧楼梯", { preset: preset1 });
    expect(eastBlocked.lockedEdges.length).toBeGreaterThan(0);
    expect(eastBlocked.lockedEdges.every((rule) => rule.direction === "east")).toBe(true);
    expect(
      eastBlocked.lockedEdges.every(
        (rule) => rule.kind === "stair_up" || rule.kind === "stair_down",
      ),
    ).toBe(true);
    expect(
      eastBlocked.lockedEdges.every((rule) => rule.src?.includes("_X150") ?? false),
    ).toBe(true);
    expect(
      eastBlocked.lockedEdges.some((rule) => rule.edgeId === "TB_F1_X150->TB_F2_X150:stair_up"),
    ).toBe(true);

    const allBlocked = compileConstraintsLocal("楼梯不可用", { preset: preset1 });
    expect(allBlocked.lockedEdges.length).toBeGreaterThan(eastBlocked.lockedEdges.length);
    expect(allBlocked.lockedEdges.every((rule) => rule.direction === null)).toBe(true);

    const semantic = compileConstraints("封锁东侧楼梯");
    expect(semantic.lockedEdges).toHaveLength(1);
    expect(semantic.lockedEdges[0].edgeId).toBe("stair:east");
    expect(semantic.lockedEdges[0].src).toBeNull();

    // 3) 操场高危加权
    for (const text of ["操场人多", "操场重点"]) {
      const weighted = compileConstraints(text);
      expect(weighted.weightOverrides.playground).toBe(2);
      expect(weighted.priorityZones).toContain("playground");
    }

    // 4) 老年慢速模式
    const slow = compileConstraints("老人多，慢速模式");
    expect(slow.physicsPatch.vFlatMps).toBeLessThan(physics.vFlatMps);
    expect(slow.physicsPatch.tStairUpSec).toBeGreaterThan(physics.tStairUpSec);
    expect(slow.physicsPatch.tStairDownSec).toBeGreaterThan(physics.tStairDownSec);

    // 确定性：同输入重复编译完全一致
    expect(compileConstraints("封锁东侧楼梯")).toEqual(compileConstraints("封锁东侧楼梯"));
  });

  it("约束编译：LLM 失败或未配置 Key 时回落本地正则，成功时标记 llm", async () => {
    const failed = compileConstraints("放三台", {
      apiKey: "test-key",
      llmCompiler: () => {
        throw new Error("request failed");
      },
    });
    expect(failed.compiler).toBe("regex_fallback");
    expect(failed.fallbackUsed).toBe(true);
    expect(failed.budgetK).toBe(3);

    const llmOk = compileConstraints("放三台", {
      apiKey: "test-key",
      llmCompiler: (text) => ({
        ...compileConstraintsLocal(text),
        budgetK: 4,
        fallbackUsed: false,
        compiler: "llm",
      }),
    });
    expect(llmOk.compiler).toBe("llm");
    expect(llmOk.fallbackUsed).toBe(false);
    expect(llmOk.budgetK).toBe(4);

    const asyncFallback = await compileConstraintsAsync("K=3", {
      apiKey: "test-key",
      llmCompiler: async () => {
        throw new Error("async request failed");
      },
    });
    expect(asyncFallback.compiler).toBe("regex_fallback");
    expect(asyncFallback.fallbackUsed).toBe(true);
    expect(asyncFallback.budgetK).toBe(3);
  });

  it("500 次压测序列与右栏蒙特卡洛数字同源一致", () => {
    const runtime = preparePresetRuntime(preset1, physics);
    const series = buildStressSeriesFromRuntime(runtime);

    expect(runtime.monteCarlo.seed).toBe(20260401);
    expect(runtime.monteCarlo.trials).toBe(500);
    expect(runtime.monteCarlo.baselineCoveredTrials).toBe(241);
    expect(runtime.monteCarlo.optimizedCoveredTrials).toBe(432);
    expect(runtime.monteCarlo.baselineCoverageRatePct).toBeCloseTo(48.2, 2);
    expect(runtime.monteCarlo.optimizedCoverageRatePct).toBeCloseTo(86.4, 2);

    // 直接复用右栏 runtime.monteCarlo 作为汇总对象
    expect(series.summary).toBe(runtime.monteCarlo);
    expect(series.seed).toBe(20260401);
    expect(series.trials).toBe(500);

    // 逐次累计序列末值与右栏完全一致
    expect(series.cumulative).toHaveLength(500);
    expect(series.cumulative[0].trial).toBe(1);
    expect(series.cumulative[499].trial).toBe(500);
    expect(series.cumulative[499].baselineCoveragePct).toBeCloseTo(
      runtime.monteCarlo.baselineCoverageRatePct,
      9,
    );
    expect(series.cumulative[499].optimizedCoveragePct).toBeCloseTo(
      runtime.monteCarlo.optimizedCoverageRatePct,
      9,
    );
    expect(series.finalBaselinePct).toBeCloseTo(48.2, 2);
    expect(series.finalOptimizedPct).toBeCloseTo(86.4, 2);

    // 分箱序列可直接喂柱状图，且计数回加等于右栏覆盖次数
    expect(series.bins).toHaveLength(10);
    expect(series.bins[0].trialStart).toBe(1);
    expect(series.bins[9].trialEnd).toBe(500);
    expect(series.bins.reduce((sum, bin) => sum + bin.trials, 0)).toBe(500);
    expect(series.bins.reduce((sum, bin) => sum + bin.baselineCovered, 0)).toBe(
      runtime.monteCarlo.baselineCoveredTrials,
    );
    expect(series.bins.reduce((sum, bin) => sum + bin.optimizedCovered, 0)).toBe(
      runtime.monteCarlo.optimizedCoveredTrials,
    );
    for (const bin of series.bins) {
      expect(bin.baselineCoveragePct).toBeGreaterThanOrEqual(0);
      expect(bin.baselineCoveragePct).toBeLessThanOrEqual(100);
      expect(bin.optimizedCoveragePct).toBeGreaterThanOrEqual(0);
      expect(bin.optimizedCoveragePct).toBeLessThanOrEqual(100);
    }
  });

  it("PNG 导出：离屏 Canvas 输出有效 PNG，尺寸与非空校验通过", async () => {
    const runtime = preparePresetRuntime(preset1, physics);
    const evaluation = evaluatePlan3D(runtime, preset1.baselineAeds);

    const result: CoveragePngResult = await exportCoveragePng(
      {
        runtime,
        evaluation,
        deployedAedIds: preset1.baselineAeds,
        activeFloor: 1,
        projectName: payload.project,
        kernelName: payload.kernel,
      },
      { width: 640, height: 360, pixelRatio: 1 },
    );

    expect(result.mimeType).toBe("image/png");
    expect(result.width).toBe(640);
    expect(result.height).toBe(360);
    expect(result.bytes.length).toBeGreaterThan(5000);
    expect(result.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(result.filename.endsWith(".png")).toBe(true);

    const inspection = inspectPng(result.bytes);
    expect(inspection.width).toBe(640);
    expect(inspection.height).toBe(360);
    expect(inspection.chunkTypes).toEqual(["IHDR", "IDAT", "IEND"]);

    // 非空校验：像素数据确实包含多种字节值（非全零/单色占位）
    const sample = result.bytes.subarray(0, Math.min(result.bytes.length, 8192));
    expect(new Set(sample).size).toBeGreaterThan(16);

    // 像素比 2 时输出像素尺寸按倍率放大
    const hiDpi = await exportCoveragePng(
      {
        runtime,
        evaluation,
        deployedAedIds: preset1.baselineAeds,
        activeFloor: 1,
        projectName: payload.project,
        kernelName: payload.kernel,
      },
      { width: 320, height: 180, pixelRatio: 2 },
    );
    const hiInspection = inspectPng(hiDpi.bytes);
    expect(hiInspection.width).toBe(640);
    expect(hiInspection.height).toBe(360);
    expect(hiDpi.bytes.length).toBeGreaterThan(5000);

    // Node 环境无 DOM 时下载函数安全跳过
    expect(() => downloadCoveragePng(result)).not.toThrow();
  });
});
