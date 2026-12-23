import { runMonteCarlo500Series } from "../core/mclpSolver";
import type { RoundtripMatrix } from "../core/spatialGraph";
import type {
  AedPreset,
  MonteCarloResult,
  MonteCarloTrialRecord,
  PhysicsConfig,
} from "../types/aed";

export interface StressCumulativePoint {
  /** 1-based 试验序号。 */
  trial: number;
  /** 前 trial 次中基线覆盖的累计比例（%）。 */
  baselineCoveragePct: number;
  /** 前 trial 次中优化方案覆盖的累计比例（%）。 */
  optimizedCoveragePct: number;
}

export interface StressBin {
  index: number;
  trialStart: number;
  trialEnd: number;
  trials: number;
  baselineCovered: number;
  optimizedCovered: number;
  baselineCoveragePct: number;
  optimizedCoveragePct: number;
}

export interface StressSeries {
  seed: number;
  trials: number;
  /** 与右栏蒙特卡洛数字完全同源的汇总。 */
  summary: MonteCarloResult;
  /** 逐次试验的累计覆盖率序列，可直接作为折线图数据源。 */
  cumulative: StressCumulativePoint[];
  /** 分箱覆盖率序列，可直接作为柱状图数据源。 */
  bins: StressBin[];
  finalBaselinePct: number;
  finalOptimizedPct: number;
  records: MonteCarloTrialRecord[];
}

export interface StressSeriesOptions {
  /** 分箱数量，默认 10（500 次即每箱 50 次）。 */
  binCount?: number;
}

export interface StressRuntimeLike {
  preset: AedPreset;
  physics: PhysicsConfig;
  matrix: RoundtripMatrix;
  optimal: { selectedNodeIds: readonly string[] };
  monteCarlo: MonteCarloResult;
}

export function buildStressSeries(
  preset: AedPreset,
  baselineAeds: readonly string[],
  optimizedAeds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
  physicsConfig: Pick<PhysicsConfig, "mcTrials" | "mcSeed" | "tGoldenSec" | "tPrepSec">,
  options: StressSeriesOptions = {},
): StressSeries {
  const raw = runMonteCarlo500Series(
    preset,
    baselineAeds,
    optimizedAeds,
    roundtripToCandidates,
    physicsConfig,
  );

  let baselineCount = 0;
  let optimizedCount = 0;
  const cumulative: StressCumulativePoint[] = raw.records.map((record) => {
    if (record.baselineCovered) {
      baselineCount += 1;
    }
    if (record.optimizedCovered) {
      optimizedCount += 1;
    }
    return {
      trial: record.trial,
      baselineCoveragePct: (baselineCount / record.trial) * 100,
      optimizedCoveragePct: (optimizedCount / record.trial) * 100,
    };
  });

  const binCount = Math.max(
    1,
    Math.min(options.binCount ?? 10, raw.trials > 0 ? raw.trials : 1),
  );
  const bins: StressBin[] = [];
  for (let index = 0; index < binCount; index += 1) {
    const startIndex = Math.floor((index * raw.trials) / binCount);
    const endIndex = Math.floor(((index + 1) * raw.trials) / binCount);
    let baselineCovered = 0;
    let optimizedCovered = 0;
    let trials = 0;
    for (let cursor = startIndex; cursor < endIndex; cursor += 1) {
      const record = raw.records[cursor];
      if (!record) {
        continue;
      }
      trials += 1;
      if (record.baselineCovered) {
        baselineCovered += 1;
      }
      if (record.optimizedCovered) {
        optimizedCovered += 1;
      }
    }
    bins.push({
      index,
      trialStart: trials > 0 ? startIndex + 1 : 0,
      trialEnd: endIndex,
      trials,
      baselineCovered,
      optimizedCovered,
      baselineCoveragePct: trials > 0 ? (baselineCovered / trials) * 100 : 0,
      optimizedCoveragePct: trials > 0 ? (optimizedCovered / trials) * 100 : 0,
    });
  }

  const summary: MonteCarloResult = {
    trials: raw.trials,
    seed: raw.seed,
    baselineCoveredTrials: raw.baselineCoveredTrials,
    optimizedCoveredTrials: raw.optimizedCoveredTrials,
    baselineCoverageRatePct: raw.baselineCoverageRatePct,
    optimizedCoverageRatePct: raw.optimizedCoverageRatePct,
  };

  const last = cumulative[cumulative.length - 1];
  return {
    seed: raw.seed,
    trials: raw.trials,
    summary,
    cumulative,
    bins,
    finalBaselinePct: last ? last.baselineCoveragePct : 0,
    finalOptimizedPct: last ? last.optimizedCoveragePct : 0,
    records: raw.records,
  };
}

/**
 * 从 PresetRuntime 直接取与右栏相同的输入与汇总，保证图表序列与右栏数字同源。
 */
export function buildStressSeriesFromRuntime(
  runtime: StressRuntimeLike,
  options: StressSeriesOptions = {},
): StressSeries {
  const series = buildStressSeries(
    runtime.preset,
    runtime.preset.baselineAeds,
    runtime.optimal.selectedNodeIds,
    runtime.matrix,
    runtime.physics,
    options,
  );
  return {
    ...series,
    summary: runtime.monteCarlo,
  };
}
