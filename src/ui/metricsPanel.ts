import type { PlanEvaluation, PresetRuntime } from "./coverageEngine";
import type { PlanMode2D3D } from "./coverageEngine";
import { humanNodeLabel } from "./humanLabels";

export function formatPct(value: number): string {
  return `${value.toFixed(2)}%`;
}

export function formatSignedPp(value: number): string {
  if (Math.abs(value) < 0.005) {
    return "0.00pp";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}pp`;
}

function requireEl<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}

function setNumericText(element: HTMLElement, text: string, rawValue: number): void {
  element.textContent = text;
  element.dataset.raw = String(rawValue);
  element.title = `原始值: ${rawValue}`;
  // 未触发求解前或无对比项时显示 —，颜色 #9CA3AF，透明度 0.45
  element.classList.toggle("is-empty", !Number.isFinite(rawValue));
}

export type PlanMode = "baseline" | "current" | "drag";

export class MetricsPanel {
  private readonly root = requireEl<HTMLElement>("metrics-panel");
  private readonly planar2d = requireEl("metric-planar2d");
  private readonly current3d = requireEl("metric-current3d");
  private readonly currentGain = requireEl("metric-current-gain");
  private readonly currentGap = requireEl("metric-current-gap");
  private readonly currentMode = requireEl("current-mode");
  private readonly optimal3d = requireEl("metric-optimal3d");
  private readonly netGain = requireEl("metric-netgain");
  private readonly mcBase = requireEl("metric-mc-base");
  private readonly mcOpt = requireEl("metric-mc-opt");
  private readonly mcMeta = requireEl("mc-meta");
  private readonly kernelMeta = requireEl("kernel-meta");
  private readonly optimalList = requireEl("optimal-list");
  private readonly planarNote = requireEl("planar-note");
  private readonly solveStatus = requireEl("solve-status");
  private readonly barPlanar = requireEl("bar-planar");
  private readonly barReal = requireEl("bar-real");
  private readonly barOptimal = requireEl("bar-optimal");

  setRuntime(runtime: PresetRuntime, kernelName: string): void {
    const { physics, baseline2D, baseline3D, optimal, monteCarlo, optimalNetGainPct } = runtime;

    setNumericText(this.planar2d, formatPct(baseline2D.coveragePct), baseline2D.coveragePct);
    setNumericText(this.optimal3d, formatPct(optimal.coveragePct), optimal.coveragePct);
    setNumericText(this.netGain, formatSignedPp(optimalNetGainPct), optimalNetGainPct);

    setNumericText(
      this.mcBase,
      `${formatPct(monteCarlo.baselineCoverageRatePct)} (${monteCarlo.baselineCoveredTrials}/${monteCarlo.trials})`,
      monteCarlo.baselineCoverageRatePct,
    );
    setNumericText(
      this.mcOpt,
      `${formatPct(monteCarlo.optimizedCoverageRatePct)} (${monteCarlo.optimizedCoveredTrials}/${monteCarlo.trials})`,
      monteCarlo.optimizedCoverageRatePct,
    );

    this.planarNote.textContent = `T_3D ≤ ${physics.tGoldenSec}s · 平面半径 ${physics.rPlanar2dM}m`;
    this.mcMeta.textContent = `seed ${monteCarlo.seed} · n=${monteCarlo.trials}`;
    this.kernelMeta.textContent = `${kernelName} · 基线 3D ${formatPct(baseline3D.coveragePct)}`;

    this.barPlanar.style.width = `${Math.max(0, Math.min(100, baseline2D.coveragePct))}%`;
    this.barOptimal.style.width = `${Math.max(0, Math.min(100, optimal.coveragePct))}%`;

    this.optimalList.replaceChildren();
    const maxVisibleTags = 4;
    const visibleIds = optimal.selectedNodeIds.slice(0, maxVisibleTags);
    for (const nodeId of visibleIds) {
      const node = runtime.nodeById.get(nodeId);
      const tag = document.createElement("span");
      tag.className = "node-tag";
      tag.dataset.nodeId = nodeId;
      const floor = document.createElement("span");
      floor.className = "node-tag-floor";
      floor.textContent = node ? `F${node.z}` : "?";
      const label = document.createElement("span");
      label.className = "node-tag-label";
      label.textContent = humanNodeLabel(runtime.preset, nodeId);
      const id = document.createElement("span");
      id.className = "node-tag-id";
      id.textContent = nodeId;
      tag.append(floor, label, id);
      this.optimalList.append(tag);
    }
    const hiddenCount = optimal.selectedNodeIds.length - visibleIds.length;
    if (hiddenCount > 0) {
      const more = document.createElement("span");
      more.className = "node-tag node-tag--more";
      more.dataset.moreCount = String(hiddenCount);
      more.textContent = `+${hiddenCount}`;
      more.title = optimal.selectedNodeIds.slice(maxVisibleTags).join(", ");
      this.optimalList.append(more);
    }
    if (optimal.selectedNodeIds.length === 0) {
      this.optimalList.textContent = "—";
      this.optimalList.classList.add("is-empty");
    } else {
      this.optimalList.classList.remove("is-empty");
    }
  }

  setLive(evaluation: PlanEvaluation, runtime: PresetRuntime, mode: PlanMode): void {
    const currentPct = evaluation.coverage.coveragePct;
    const gain = currentPct - runtime.baseline3D.coveragePct;
    const gap = runtime.optimal.coveragePct - currentPct;

    setNumericText(this.current3d, formatPct(currentPct), currentPct);
    setNumericText(this.currentGain, formatSignedPp(gain), gain);
    const gapPrefix = gap > 0.005 ? "-" : gap < -0.005 ? "+" : "";
    setNumericText(this.currentGap, `${gapPrefix}${Math.abs(gap).toFixed(2)}pp`, gap);
    this.barReal.style.width = `${Math.max(0, Math.min(100, currentPct))}%`;

    this.current3d.classList.toggle("is-preview", mode === "drag");
    this.current3d.classList.toggle("is-baseline", mode === "baseline");
    this.current3d.classList.toggle(
      "is-optimal",
      mode !== "drag" && mode !== "baseline" && currentPct >= runtime.optimal.coveragePct - 0.005,
    );
    this.current3d.classList.toggle(
      "is-current",
      mode === "current" && currentPct < runtime.optimal.coveragePct - 0.005,
    );

    this.currentMode.textContent =
      mode === "drag" ? "拖动预览" : mode === "baseline" ? "基线" : "当前方案";
    this.currentMode.dataset.mode = mode;
    this.root.classList.toggle("is-dragging", mode === "drag");
  }

  setMode(mode: PlanMode2D3D): void {
    this.root.dataset.mode = mode;
  }

  setStatus(text: string, tone: "idle" | "live" | "ok" | "error" = "idle"): void {
    this.solveStatus.textContent = text;
    this.solveStatus.dataset.tone = tone;
  }
}
