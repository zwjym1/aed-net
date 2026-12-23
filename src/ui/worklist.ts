import { runMonteCarlo500 } from "../core/mclpSolver";
import type { AedNode, PhysicsConfig } from "../types/aed";
import { evaluatePlan, type PresetRuntime } from "./coverageEngine";
import { humanNodeLabel, presetDisplay } from "./humanLabels";
import { formatPct } from "./metricsPanel";

export interface AedCoverageSummary {
  count: number;
  weight: number;
  floors: number[];
}

/** 单个 AED 在 4 分钟真实动线内能覆盖多少点位（直接读内核往返矩阵）。 */
export function aedCoverageSummary(runtime: PresetRuntime, aedId: string): AedCoverageSummary {
  let count = 0;
  let weight = 0;
  const floors = new Set<number>();
  const tGolden = runtime.physics.tGoldenSec;
  for (const node of runtime.preset.nodes) {
    const value = runtime.matrix.get(node.nodeId)?.get(aedId);
    if (typeof value === "number" && Number.isFinite(value) && value <= tGolden + 1e-9) {
      count += 1;
      weight += node.weight;
      floors.add(node.z);
    }
  }
  return { count, weight, floors: [...floors].sort((a, b) => a - b) };
}

function nodeFloor(node: AedNode | undefined): string {
  return node ? `F${node.z}` : "?";
}

/**
 * 生成给学校后勤/物业照着改的《AED 点位改造单》纯文本。
 * 所有数字来自内核：当前覆盖率、最优覆盖率、500 次模拟与单机覆盖统计。
 */
export function buildWorklistText(
  runtime: PresetRuntime,
  deployedAedIds: readonly string[],
  kernelName?: string,
): string {
  const preset = runtime.preset;
  const physics: PhysicsConfig = runtime.physics;
  const display = presetDisplay(preset);
  const currentEval = evaluatePlan(runtime, deployedAedIds, "3d");
  const currentPct = currentEval.coverage.coveragePct;
  const planarPct = runtime.baseline2D.coveragePct;
  const optimalPct = runtime.optimal.coveragePct;
  const gain = optimalPct - currentPct;
  const currentMc = runMonteCarlo500(
    preset,
    deployedAedIds,
    runtime.optimal.selectedNodeIds,
    runtime.matrix,
    physics,
  );
  const trials = currentMc.trials;
  const currentCovered = currentMc.baselineCoveredTrials;
  const missed = trials - currentCovered;
  const optimalCovered = runtime.monteCarlo.optimizedCoveredTrials;
  const saved = optimalCovered - currentCovered;

  const lines: string[] = [];
  lines.push("AED 点位改造单");
  lines.push(`场景：${display.title}（${display.subtitle}）`);
  lines.push(`预算：不加设备，仍用 ${preset.budgetK} 台${kernelName ? ` · 计算内核 ${kernelName}` : ""}`);
  lines.push("");
  lines.push("一、现状");
  lines.push(`- 平面地图显示 ${formatPct(planarPct)} 达标（只按直线距离画圈，会骗人）`);
  lines.push(`- 真实 4 分钟内覆盖：${formatPct(currentPct)}`);
  lines.push(`- 模拟 ${trials} 次随机倒地：${currentCovered} 次来得及，${missed} 次来不及`);
  lines.push("");

  lines.push("二、怎么改");
  const fromList = [...deployedAedIds];
  const toList = [...runtime.optimal.selectedNodeIds];
  const moveCount = Math.max(fromList.length, toList.length);
  const moves: Array<{ slot: number; fromId: string | null; toId: string | null }> = [];
  for (let index = 0; index < moveCount; index += 1) {
    const fromId = fromList[index] ?? null;
    const toId = toList[index] ?? null;
    moves.push({ slot: index + 1, fromId, toId });
    if (fromId && toId && fromId === toId) {
      lines.push(
        `${index + 1}. A${index + 1} 保持不动：${humanNodeLabel(preset, toId)}（${toId} · ${nodeFloor(runtime.nodeById.get(toId))}）`,
      );
    } else if (fromId && toId) {
      lines.push(
        `${index + 1}. 把 A${index + 1} 从 ${humanNodeLabel(preset, fromId)}（${fromId} · ${nodeFloor(runtime.nodeById.get(fromId))}）移到 ${humanNodeLabel(preset, toId)}（${toId} · ${nodeFloor(runtime.nodeById.get(toId))}）`,
      );
    } else if (toId) {
      lines.push(
        `${index + 1}. 新增 A${index + 1}：${humanNodeLabel(preset, toId)}（${toId} · ${nodeFloor(runtime.nodeById.get(toId))}）`,
      );
    } else if (fromId) {
      lines.push(
        `${index + 1}. 撤下 A${index + 1}：${humanNodeLabel(preset, fromId)}（${fromId} · ${nodeFloor(runtime.nodeById.get(fromId))}）`,
      );
    }
  }
  lines.push("");

  lines.push("三、为什么这样移");
  for (const move of moves) {
    if (!move.toId) continue;
    const label = humanNodeLabel(preset, move.toId);
    const summary = aedCoverageSummary(runtime, move.toId);
    const floorText =
      summary.floors.length > 0 ? `，覆盖 ${summary.floors.map((floor) => `F${floor}`).join("、")}` : "";
    lines.push(
      `- ${label}（${move.toId}）：4 分钟内可覆盖 ${summary.count} 个点位（权重 ${summary.weight}${floorText}）。`,
    );
  }
  lines.push(
    `- 平面地图忽略楼层、楼梯上下行（上 ${physics.tStairUpSec}s / 下 ${physics.tStairDownSec}s）、围墙绕行与 ${physics.tPrepSec}s 开箱时间；按真实救人动线重排，把机器放到真正够得着人的必经点。`,
  );
  lines.push("");

  lines.push("四、改完结果");
  const gainText = `${gain >= 0 ? "+" : ""}${gain.toFixed(2)}%`;
  lines.push(
    `- 真实 4 分钟内覆盖从 ${formatPct(currentPct)} 变成 ${formatPct(optimalPct)}（${gainText}）`,
  );
  lines.push(
    `- 模拟 ${trials} 次随机倒地：${optimalCovered} 次来得及，比现在多救下 ${saved} 次`,
  );
  lines.push("");
  lines.push("五、落地提醒");
  lines.push("- 按上面的位置把 AED 贴到对应楼梯口/入口，保持 24 小时可取，不要上锁。");
  lines.push(`- ${physics.tPrepSec} 秒开箱时间已计入结果，请定期检查电极片与电池。`);
  return lines.join("\n");
}
