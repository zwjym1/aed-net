import { describe, expect, it } from "vitest";

import payloadJson from "../data/aed_net_presets_payload.json";
import {
  eval2DPlanarCoverage,
  eval3DCoverage,
  runMonteCarlo500,
  solveMclpGreedy2Opt,
} from "../src/core/mclpSolver";
import { createMulberry32 } from "../src/core/mulberry32";
import {
  allPairsRoundtripToCandidates,
  buildSpatialGraph,
  type RoundtripMatrix,
} from "../src/core/spatialGraph";
import type { AedPreset, AedPresetPayload } from "../src/types/aed";

const payload = payloadJson as unknown as AedPresetPayload;
const physics = payload.physicsConfig;

interface PreparedPreset {
  preset: AedPreset;
  matrix: RoundtripMatrix;
}

const preparedCache = new Map<string, PreparedPreset>();

function preparePreset(presetId: string): PreparedPreset {
  const cached = preparedCache.get(presetId);
  if (cached) {
    return cached;
  }
  const preset = payload.presets.find((item) => item.presetId === presetId);
  if (!preset) {
    throw new Error(`Unknown preset: ${presetId}`);
  }
  const graph = buildSpatialGraph(preset);
  const matrix = allPairsRoundtripToCandidates(
    graph,
    preset.candidateNodeIds,
    physics.tPrepSec,
  );
  const prepared = { preset, matrix };
  preparedCache.set(presetId, prepared);
  return prepared;
}

describe("aed-net", () => {
  it("0. mulberry32 seed=20260401 前 5 个值精确匹配", () => {
    const rng = createMulberry32(20260401);
    const actual = Array.from({ length: 5 }, () => rng());
    const expected = [
      0.46507471753284335,
      0.81777112395502627,
      0.19491523713804781,
      0.25509099289774895,
      0.19994311616756022,
    ];

    expect(actual).toEqual(expected);
    actual.forEach((value, index) => {
      expect(value).toBe(expected[index]);
    });
  });

  it("1. 预设1 2D 平面覆盖率为 100.0%", () => {
    const { preset } = preparePreset("preset_1");
    const result = eval2DPlanarCoverage(
      preset,
      preset.baselineAeds,
      physics.rPlanar2dM,
    );

    expect(result.coveragePct).toBeCloseTo(100.0, 2);
  });

  it("2. 预设1 基线 3D 覆盖率为 51.53%", () => {
    const { preset, matrix } = preparePreset("preset_1");
    const result = eval3DCoverage(
      preset,
      preset.baselineAeds,
      matrix,
      physics.tGoldenSec,
    );

    expect(result.coveragePct).toBeCloseTo(51.53, 2);
  });

  it("3. 预设1 贪心+2-opt 优化覆盖率为 86.24%", () => {
    const { preset, matrix } = preparePreset("preset_1");
    const solution = solveMclpGreedy2Opt(preset, matrix, physics.tGoldenSec);

    expect(solution.coveragePct).toBeCloseTo(86.24, 2);
  });

  it("4. 预设1 覆盖率提升为 34.71 个百分点", () => {
    const { preset, matrix } = preparePreset("preset_1");
    const baseline = eval3DCoverage(
      preset,
      preset.baselineAeds,
      matrix,
      physics.tGoldenSec,
    );
    const optimized = solveMclpGreedy2Opt(preset, matrix, physics.tGoldenSec);
    const improvement = optimized.coveragePct - baseline.coveragePct;

    expect(improvement).toBeCloseTo(34.71, 2);
  });

  it("5. 蒙特卡洛 500 次覆盖率：基线 48.20%，优化 86.40%", () => {
    const { preset, matrix } = preparePreset("preset_1");
    const optimized = solveMclpGreedy2Opt(preset, matrix, physics.tGoldenSec);
    const mc = runMonteCarlo500(
      preset,
      preset.baselineAeds,
      optimized.selectedNodeIds,
      matrix,
      physics,
    );

    expect(mc.baselineCoverageRatePct).toBeCloseTo(48.2, 2);
    expect(mc.optimizedCoverageRatePct).toBeCloseTo(86.4, 2);
  });

  it("6. 预设3 优化覆盖率为 100.0% 且选址为 CM_F0_X120 / CM_F3_X120", () => {
    const { preset, matrix } = preparePreset("preset_3");
    const solution = solveMclpGreedy2Opt(preset, matrix, physics.tGoldenSec);

    expect(solution.coveragePct).toBeCloseTo(100.0, 2);
    expect(solution.selectedNodeIds).toEqual(["CM_F0_X120", "CM_F3_X120"]);
  });
});
