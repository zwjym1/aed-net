import type {
  AedPreset,
  CoverageEvaluation,
  MclpSolution,
  MonteCarloTrialRecord,
  MonteCarloResult,
  MonteCarloSeriesResult,
  PhysicsConfig,
} from "../types/aed";
import { choiceWeighted, createMulberry32, uniform } from "./mulberry32";
import type { RoundtripMatrix } from "./spatialGraph";

const EPS = 1e-9;

function summarizeCoverage(
  preset: AedPreset,
  isCovered: (nodeId: string) => boolean,
): CoverageEvaluation {
  let coveredWeight = 0;
  let totalWeight = 0;
  const coveredNodeIds: string[] = [];

  for (const node of preset.nodes) {
    totalWeight += node.weight;
    if (isCovered(node.nodeId)) {
      coveredWeight += node.weight;
      coveredNodeIds.push(node.nodeId);
    }
  }

  return {
    coveredWeight,
    totalWeight,
    coveragePct: totalWeight > 0 ? (coveredWeight / totalWeight) * 100 : 0,
    coveredNodeIds,
  };
}

export function eval2DPlanarCoverage(
  preset: AedPreset,
  selectedAedNodeIds: readonly string[],
  rPlanar2dM: number,
): CoverageEvaluation {
  const aeds = selectedAedNodeIds
    .map((nodeId) => preset.nodes.find((node) => node.nodeId === nodeId))
    .filter((node): node is NonNullable<typeof node> => node !== undefined);

  return summarizeCoverage(preset, (nodeId) => {
    const node = preset.nodes.find((candidate) => candidate.nodeId === nodeId);
    if (!node) {
      return false;
    }
    return aeds.some((aed) => {
      const dx = node.x - aed.x;
      const dy = node.y - aed.y;
      return Math.hypot(dx, dy) <= rPlanar2dM + EPS;
    });
  });
}

export function eval3DCoverage(
  preset: AedPreset,
  selectedAedNodeIds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
  tGoldenSec: number,
): CoverageEvaluation {
  return summarizeCoverage(preset, (nodeId) => {
    const row = roundtripToCandidates.get(nodeId);
    if (!row) {
      return false;
    }
    return selectedAedNodeIds.some((aedId) => {
      const t3d = row.get(aedId);
      return t3d !== undefined && t3d <= tGoldenSec + EPS;
    });
  });
}

function coverageWeight(
  preset: AedPreset,
  selectedAedNodeIds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
  tGoldenSec: number,
): number {
  return eval3DCoverage(preset, selectedAedNodeIds, roundtripToCandidates, tGoldenSec)
    .coveredWeight;
}

export function solveMclpGreedy2Opt(
  preset: AedPreset,
  roundtripToCandidates: RoundtripMatrix,
  tGoldenSec: number,
  budgetK: number = preset.budgetK,
): MclpSolution {
  const candidates = preset.candidateNodeIds;
  const k = Math.max(0, Math.min(budgetK, candidates.length));
  let selected: string[] = [];

  for (let step = 0; step < k; step += 1) {
    let bestCandidate: string | null = null;
    let bestWeight = -1;

    for (const candidateId of candidates) {
      if (selected.includes(candidateId)) {
        continue;
      }
      const weight = coverageWeight(
        preset,
        [...selected, candidateId],
        roundtripToCandidates,
        tGoldenSec,
      );
      if (weight > bestWeight) {
        bestWeight = weight;
        bestCandidate = candidateId;
      }
    }

    if (bestCandidate === null) {
      break;
    }
    selected.push(bestCandidate);
  }

  let improved = true;
  while (improved) {
    improved = false;
    const currentWeight = coverageWeight(preset, selected, roundtripToCandidates, tGoldenSec);

    for (let index = 0; index < selected.length && !improved; index += 1) {
      for (const candidateId of candidates) {
        if (selected.includes(candidateId)) {
          continue;
        }
        const nextSelected = [...selected];
        nextSelected[index] = candidateId;
        const weight = coverageWeight(
          preset,
          nextSelected,
          roundtripToCandidates,
          tGoldenSec,
        );
        if (weight > currentWeight) {
          selected = nextSelected;
          improved = true;
          break;
        }
      }
    }
  }

  const evaluation = eval3DCoverage(
    preset,
    selected,
    roundtripToCandidates,
    tGoldenSec,
  );

  return {
    selectedNodeIds: selected,
    ...evaluation,
  };
}

function nearestRoundtripSec(
  nodeId: string,
  aedNodeIds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
): number {
  const row = roundtripToCandidates.get(nodeId);
  let best = Infinity;
  for (const aedId of aedNodeIds) {
    const response = row?.get(aedId) ?? Infinity;
    if (response < best) {
      best = response;
    }
  }
  return best;
}

/**
 * 与 runMonteCarlo500 完全同源的单次试验序列：
 * 同一 RNG 种子、同一抽样顺序与同一判定口径，仅额外保留逐次试验记录。
 */
export function runMonteCarlo500Series(
  preset: AedPreset,
  baselineAeds: readonly string[],
  optimizedAeds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
  physicsConfig: Pick<PhysicsConfig, "mcTrials" | "mcSeed" | "tGoldenSec" | "tPrepSec">,
): MonteCarloSeriesResult {
  const rng = createMulberry32(physicsConfig.mcSeed);
  const nodes = preset.nodes;
  const weights = nodes.map((node) => node.weight);
  let baselineCoveredTrials = 0;
  let optimizedCoveredTrials = 0;
  const records: MonteCarloTrialRecord[] = [];

  for (let trial = 0; trial < physicsConfig.mcTrials; trial += 1) {
    const victim = choiceWeighted(rng, nodes, weights);
    const paceFactor = uniform(rng, 0.88, 1.12);
    const prepJitter = uniform(rng, -5, 5);

    const baseRoundtrip = nearestRoundtripSec(
      victim.nodeId,
      baselineAeds,
      roundtripToCandidates,
    );
    const tBaseMc =
      (baseRoundtrip - physicsConfig.tPrepSec) * paceFactor +
      physicsConfig.tPrepSec +
      prepJitter;
    const baselineCovered = tBaseMc <= physicsConfig.tGoldenSec + EPS;
    if (baselineCovered) {
      baselineCoveredTrials += 1;
    }

    const optRoundtrip = nearestRoundtripSec(
      victim.nodeId,
      optimizedAeds,
      roundtripToCandidates,
    );
    const tOptMc =
      (optRoundtrip - physicsConfig.tPrepSec) * paceFactor +
      physicsConfig.tPrepSec +
      prepJitter;
    const optimizedCovered = tOptMc <= physicsConfig.tGoldenSec + EPS;
    if (optimizedCovered) {
      optimizedCoveredTrials += 1;
    }

    records.push({
      trial: trial + 1,
      victimNodeId: victim.nodeId,
      paceFactor,
      prepJitter,
      baselineResponseSec: tBaseMc,
      optimizedResponseSec: tOptMc,
      baselineCovered,
      optimizedCovered,
    });
  }

  const trials = physicsConfig.mcTrials;
  return {
    trials,
    seed: physicsConfig.mcSeed,
    baselineCoveredTrials,
    optimizedCoveredTrials,
    baselineCoverageRatePct: trials > 0 ? (baselineCoveredTrials / trials) * 100 : 0,
    optimizedCoverageRatePct: trials > 0 ? (optimizedCoveredTrials / trials) * 100 : 0,
    records,
  };
}

export function runMonteCarlo500(
  preset: AedPreset,
  baselineAeds: readonly string[],
  optimizedAeds: readonly string[],
  roundtripToCandidates: RoundtripMatrix,
  physicsConfig: Pick<PhysicsConfig, "mcTrials" | "mcSeed" | "tGoldenSec" | "tPrepSec">,
): MonteCarloResult {
  const series = runMonteCarlo500Series(
    preset,
    baselineAeds,
    optimizedAeds,
    roundtripToCandidates,
    physicsConfig,
  );
  return {
    trials: series.trials,
    seed: series.seed,
    baselineCoveredTrials: series.baselineCoveredTrials,
    optimizedCoveredTrials: series.optimizedCoveredTrials,
    baselineCoverageRatePct: series.baselineCoverageRatePct,
    optimizedCoverageRatePct: series.optimizedCoverageRatePct,
  };
}
