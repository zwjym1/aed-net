import { buildSiteLayout, type FloorLayout } from "../ui/blueprintLayout";
import type { PlanEvaluation, PresetRuntime } from "../ui/coverageEngine";
import { designTokens } from "../ui/designTokens";
import { formatPct, formatSignedPp } from "../ui/metricsPanel";
import { fitTransform, worldToScreen, type ViewTransform } from "../ui/viewport";
import type { AedNode } from "../types/aed";
import { base64ToBytes, bytesToBase64 } from "./pngEncoder";
import { createSoftwareCanvas } from "./softwareCanvas";

const T = designTokens;

export interface CoveragePngInput {
  runtime: PresetRuntime;
  /** 当前方案（或预览方案）的 2D/3D 评估结果，节点颜色取自 stateByNode。 */
  evaluation: PlanEvaluation;
  deployedAedIds: readonly string[];
  activeFloor?: number;
  projectName?: string;
  kernelName?: string;
}

export interface CoveragePngOptions {
  width?: number;
  height?: number;
  pixelRatio?: number;
  filename?: string;
  canvasFactory?: (width: number, height: number) => ExportCanvasLike;
}

export interface ExportCanvasLike {
  width: number;
  height: number;
  getContext(contextId: "2d"): CanvasRenderingContext2D | null;
  convertToBlob?(options?: { type?: string }): Promise<Blob>;
  toDataURL?(type?: string): string;
  toPngBytes?(): Uint8Array;
}

export interface CoveragePngResult {
  width: number;
  height: number;
  logicalWidth: number;
  logicalHeight: number;
  pixelRatio: number;
  bytes: Uint8Array;
  dataUrl: string;
  blob: Blob | null;
  mimeType: "image/png";
  filename: string;
}

const DEFAULT_WIDTH = 1440;
const DEFAULT_HEIGHT = 900;
const DEFAULT_PIXEL_RATIO = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function tierColor(tier: number): string {
  const index = clamp(Math.round(tier), 1, 4) - 1;
  return T.coverageScale[index]?.color ?? T.coverageScale[3].color;
}

function buildRadiusLookup(preset: PresetRuntime["preset"]): Map<number, number> {
  const weights = [...new Set(preset.nodes.map((node) => node.weight))].sort((a, b) => a - b);
  const lookup = new Map<number, number>();
  if (weights.length === 1) {
    lookup.set(weights[0], T.canvas.nodeRadiusMid);
    return lookup;
  }
  weights.forEach((weight, index) => {
    if (index === 0) {
      lookup.set(weight, T.canvas.nodeRadiusSmall);
    } else if (index === weights.length - 1) {
      lookup.set(weight, T.canvas.nodeRadiusLarge);
    } else {
      lookup.set(weight, T.canvas.nodeRadiusMid);
    }
  });
  return lookup;
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  weight: number,
  color: string,
  family: string,
  align: CanvasTextAlign = "left",
): void {
  ctx.font = `${weight} ${size}px ${family}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}

function drawLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  width: number,
  dash: number[] = [],
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function drawMap(
  ctx: CanvasRenderingContext2D,
  input: CoveragePngInput,
  mapWidth: number,
  height: number,
  floor: number,
  floorLayout: FloorLayout,
  layout: ReturnType<typeof buildSiteLayout>,
): void {
  const { runtime, evaluation, deployedAedIds } = input;
  const transform: ViewTransform = fitTransform(
    layout.viewBounds,
    mapWidth,
    height,
    T.canvas.fitPaddingPx,
  );

  // 纸基 + 校准网格
  ctx.fillStyle = T.color.bg.canvas;
  ctx.fillRect(0, 0, mapWidth, height);
  const gridStep = T.canvas.gridMinorPx;
  for (let x = 0; x <= mapWidth; x += gridStep) {
    const major = Math.round(x / gridStep) % T.canvas.gridMajorStep === 0;
    ctx.fillStyle = major ? T.color.grid.major : T.color.grid.minor;
    ctx.fillRect(x, 0, 1, height);
  }
  for (let y = 0; y <= height; y += gridStep) {
    const major = Math.round(y / gridStep) % T.canvas.gridMajorStep === 0;
    ctx.fillStyle = major ? T.color.grid.major : T.color.grid.minor;
    ctx.fillRect(0, y, mapWidth, 1);
  }

  // L1 分区线框
  ctx.save();
  ctx.strokeStyle = T.color.border.default;
  ctx.lineWidth = T.stroke.hairline;
  ctx.setLineDash([4, 3]);
  for (const zoneFrame of floorLayout.zoneFrames) {
    const topLeft = worldToScreen({ x: zoneFrame.rect.minX, y: zoneFrame.rect.minY }, transform);
    const bottomRight = worldToScreen(
      { x: zoneFrame.rect.maxX, y: zoneFrame.rect.maxY },
      transform,
    );
    ctx.strokeRect(
      topLeft.x,
      topLeft.y,
      Math.max(0, bottomRight.x - topLeft.x),
      Math.max(0, bottomRight.y - topLeft.y),
    );
  }
  ctx.restore();

  // 围墙
  ctx.save();
  ctx.globalAlpha = 0.62;
  ctx.strokeStyle = T.color.ghost.floor;
  ctx.lineWidth = T.stroke.hairline;
  ctx.beginPath();
  for (const wall of floorLayout.walls) {
    const a = worldToScreen({ x: wall.x1, y: wall.y1 }, transform);
    const b = worldToScreen({ x: wall.x2, y: wall.y2 }, transform);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
  ctx.restore();

  // L3 当前楼层普通连线（取两端较差档位色）
  for (const edge of floorLayout.edges) {
    const srcState = evaluation.stateByNode.get(edge.src.nodeId);
    const dstState = evaluation.stateByNode.get(edge.dst.nodeId);
    const tier = Math.max(srcState?.tier ?? 4, dstState?.tier ?? 4);
    const a = worldToScreen(edge.src, transform);
    const b = worldToScreen(edge.dst, transform);
    ctx.save();
    ctx.globalAlpha = 0.78;
    drawLine(
      ctx,
      a.x,
      a.y,
      b.x,
      b.y,
      tierColor(tier),
      T.stroke.base,
      edge.edge.kind === "gate" ? [4, 3] : [],
    );
    ctx.restore();
  }

  // L4 楼梯连线与耗时标注
  for (const stair of floorLayout.stairs) {
    const origin = worldToScreen(stair.node, transform);
    if (stair.up) {
      const target = runtime.nodeById.get(stair.up.toNodeId);
      if (target) {
        const point = worldToScreen(target, transform);
        drawLine(ctx, origin.x, origin.y, point.x, point.y, T.color.ink.secondary, T.stroke.base);
        drawText(
          ctx,
          `↑${stair.up.costSec}s`,
          (origin.x + point.x) / 2,
          (origin.y + point.y) / 2 - 6,
          10,
          T.font.weight.medium,
          T.color.ink.primary,
          T.font.family.mono,
          "center",
        );
      }
    }
    if (stair.down) {
      const target = runtime.nodeById.get(stair.down.toNodeId);
      if (target) {
        const point = worldToScreen(target, transform);
        drawLine(ctx, origin.x, origin.y, point.x, point.y, T.color.ink.secondary, T.stroke.base);
        drawText(
          ctx,
          `↓${stair.down.costSec}s`,
          (origin.x + point.x) / 2,
          (origin.y + point.y) / 2 + 6,
          10,
          T.font.weight.medium,
          T.color.ink.primary,
          T.font.family.mono,
          "center",
        );
      }
    }
  }

  // L5/L6 节点与候选点
  const radiusLookup = buildRadiusLookup(runtime.preset);
  for (const node of floorLayout.nodes) {
    const state = evaluation.stateByNode.get(node.nodeId);
    const tier = state?.tier ?? 4;
    const point = worldToScreen(node, transform);
    const radius = radiusLookup.get(node.weight) ?? T.canvas.nodeRadiusMid;

    ctx.save();
    ctx.fillStyle = tierColor(tier);
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = T.color.ink.inverse;
    ctx.lineWidth = T.stroke.hairline;
    ctx.beginPath();
    ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    if (node.canPlace) {
      const size = T.canvas.candidateReticleSize;
      ctx.save();
      ctx.strokeStyle = T.color.ink.secondary;
      ctx.lineWidth = T.stroke.hairline;
      ctx.strokeRect(point.x - size / 2, point.y - size / 2, size, size);
      ctx.restore();
    }
  }

  // L7 最优对照虚影
  const optimalOnFloor = runtime.optimal.selectedNodeIds
    .map((nodeId) => runtime.nodeById.get(nodeId))
    .filter((node): node is AedNode => node !== undefined && node.z === floor);
  for (const node of optimalOnFloor) {
    const point = worldToScreen(node, transform);
    const half = T.canvas.aedSymbolSize / 2 + 2;
    ctx.save();
    ctx.strokeStyle = T.color.accent.aed;
    ctx.lineWidth = T.stroke.base;
    ctx.setLineDash([3, 2]);
    ctx.strokeRect(point.x - half, point.y - half, half * 2, half * 2);
    ctx.restore();
  }

  // L8 已部署 AED 实体
  deployedAedIds.forEach((nodeId, index) => {
    const node = runtime.nodeById.get(nodeId);
    if (!node || node.z !== floor) {
      return;
    }
    const point = worldToScreen(node, transform);
    const size = T.canvas.aedSymbolSize;
    const half = size / 2;
    ctx.save();
    ctx.fillStyle = T.color.accent.aed;
    ctx.fillRect(point.x - half, point.y - half, size, size);
    ctx.strokeStyle = T.color.ink.inverse;
    ctx.lineWidth = T.stroke.base;
    ctx.strokeRect(point.x - half, point.y - half, size, size);
    drawLine(
      ctx,
      point.x - half + 4,
      point.y,
      point.x + half - 4,
      point.y,
      T.color.ink.inverse,
      1.5,
    );
    drawLine(
      ctx,
      point.x,
      point.y - half + 4,
      point.x,
      point.y + half - 4,
      T.color.ink.inverse,
      1.5,
    );
    drawText(
      ctx,
      `A${index + 1}`,
      point.x + half + 3,
      point.y - half,
      11,
      T.font.weight.semibold,
      T.color.accent.aed,
      T.font.family.mono,
    );
    ctx.restore();
  });

  // 图面标题条
  ctx.save();
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = T.color.bg.surface;
  ctx.fillRect(0, 0, mapWidth, 52);
  ctx.restore();
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(0, 52, mapWidth, 1);
  drawText(
    ctx,
    `AED-NET · ${runtime.preset.name}`,
    16,
    18,
    T.font.size.md,
    T.font.weight.semibold,
    T.color.ink.primary,
    T.font.family.sans,
  );
  drawText(
    ctx,
    `F${floor} · ${evaluation.mode === "2d" ? "2D 假覆盖" : "3D 真实覆盖"} · T_3D ≤ ${runtime.physics.tGoldenSec}s · K=${runtime.preset.budgetK}`,
    16,
    38,
    T.font.size.xs,
    T.font.weight.medium,
    T.color.ink.muted,
    T.font.family.mono,
  );
}

function drawMetricsPanel(
  ctx: CanvasRenderingContext2D,
  input: CoveragePngInput,
  panelX: number,
  panelWidth: number,
  height: number,
  floor: number,
): void {
  const { runtime, evaluation, projectName, kernelName } = input;
  const preset = runtime.preset;
  const scale = clamp(height / DEFAULT_HEIGHT, 0.55, 1.1);
  const pad = Math.round(T.spacing.lg * scale);
  const rowH = Math.round(26 * scale);
  const fs = (size: number): number => Math.max(8, Math.round(size * scale));
  const contentRight = panelX + panelWidth - pad;
  const contentLeft = panelX + pad;
  const contentWidth = contentRight - contentLeft;

  ctx.fillStyle = T.color.bg.surface;
  ctx.fillRect(panelX, 0, panelWidth, height);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(panelX, 0, 1, height);

  let y = pad + fs(T.font.size.md) / 2;

  drawText(
    ctx,
    "关键指标",
    contentLeft,
    y,
    fs(T.font.size.md),
    T.font.weight.semibold,
    T.color.ink.primary,
    T.font.family.sans,
  );
  y += rowH;
  drawText(
    ctx,
    `${projectName ?? "AED-NET"} · F${floor}`,
    contentLeft,
    y,
    fs(T.font.size.xs),
    T.font.weight.regular,
    T.color.ink.muted,
    T.font.family.mono,
  );
  y += Math.round(rowH * 0.7);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(contentLeft, y, contentWidth, 1);
  y += Math.round(rowH * 0.7);

  const drawRow = (
    label: string,
    value: string,
    valueColor: string,
    valueSize: number = fs(T.font.size.base),
    strike = false,
  ): void => {
    const centerY = y + Math.max(valueSize, fs(T.font.size.sm)) / 2;
    drawText(
      ctx,
      label,
      contentLeft,
      centerY,
      fs(T.font.size.sm),
      T.font.weight.regular,
      T.color.ink.secondary,
      T.font.family.sans,
    );
    drawText(
      ctx,
      value,
      contentRight,
      centerY,
      valueSize,
      T.font.weight.bold,
      valueColor,
      T.font.family.mono,
      "right",
    );
    if (strike) {
      ctx.font = `${T.font.weight.bold} ${valueSize}px ${T.font.family.mono}`;
      const width = ctx.measureText(value).width;
      ctx.fillStyle = valueColor;
      ctx.fillRect(contentRight - width - 2, centerY, width + 4, 1);
    }
    y += Math.max(rowH, valueSize + Math.round(8 * scale));
  };

  const drawBar = (pct: number, color: string): void => {
    const barHeight = Math.max(3, Math.round(T.component.metricBarHeight * scale));
    ctx.fillStyle = T.color.border.hairline;
    ctx.fillRect(contentLeft, y, contentWidth, barHeight);
    ctx.fillStyle = color;
    ctx.fillRect(
      contentLeft,
      y,
      (contentWidth * clamp(pct, 0, 100)) / 100,
      barHeight,
    );
    y += barHeight + Math.round(10 * scale);
  };

  const baseline2d = runtime.baseline2D.coveragePct;
  const baseline3d = runtime.baseline3D.coveragePct;
  const current3d = evaluation.coverage.coveragePct;
  const optimal3d = runtime.optimal.coveragePct;
  const netGain = runtime.optimalNetGainPct;
  const monteCarlo = runtime.monteCarlo;
  const currentColor =
    current3d >= optimal3d - 0.005
      ? T.color.accent.optimal
      : current3d >= baseline3d
        ? T.color.ink.primary
        : T.color.accent.danger;

  drawRow("2D 平面假覆盖", formatPct(baseline2d), T.color.ink.muted, fs(T.font.size.lg), true);
  drawBar(baseline2d, T.color.border.default);
  drawRow("3D 当前覆盖", formatPct(current3d), currentColor, fs(T.font.size.xlCompact));
  drawBar(current3d, currentColor);
  drawRow("3D 基线覆盖", formatPct(baseline3d), T.color.accent.danger, fs(T.font.size.base));

  y += Math.round(rowH * 0.3);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(contentLeft, y, contentWidth, 1);
  y += Math.round(rowH * 0.8);

  drawRow("求解器最优 3D", formatPct(optimal3d), T.color.accent.optimal, fs(T.font.size.lg));
  drawRow("净提升", formatSignedPp(netGain), T.color.accent.aed, fs(T.font.size.base));
  drawRow(
    "最优落点",
    runtime.optimal.selectedNodeIds.join(" + ") || "—",
    T.color.ink.primary,
    fs(T.font.size.xs),
  );

  y += Math.round(rowH * 0.3);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(contentLeft, y, contentWidth, 1);
  y += Math.round(rowH * 0.8);

  drawText(
    ctx,
    "蒙特卡洛 500 次",
    contentLeft,
    y + fs(T.font.size.base) / 2,
    fs(T.font.size.base),
    T.font.weight.semibold,
    T.color.ink.primary,
    T.font.family.sans,
  );
  y += rowH;
  drawRow(
    "基线覆盖",
    `${formatPct(monteCarlo.baselineCoverageRatePct)} (${monteCarlo.baselineCoveredTrials}/${monteCarlo.trials})`,
    T.color.accent.danger,
    fs(T.font.size.sm),
  );
  drawRow(
    "优化覆盖",
    `${formatPct(monteCarlo.optimizedCoverageRatePct)} (${monteCarlo.optimizedCoveredTrials}/${monteCarlo.trials})`,
    T.color.accent.optimal,
    fs(T.font.size.sm),
  );
  drawRow(
    "seed / trials",
    `${monteCarlo.seed} · n=${monteCarlo.trials}`,
    T.color.ink.muted,
    fs(T.font.size.xs),
  );

  y += Math.round(rowH * 0.3);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(contentLeft, y, contentWidth, 1);
  y += Math.round(rowH * 0.8);

  drawText(
    ctx,
    "coverageScale 4 档",
    contentLeft,
    y + fs(T.font.size.base) / 2,
    fs(T.font.size.base),
    T.font.weight.semibold,
    T.color.ink.primary,
    T.font.family.sans,
  );
  y += rowH;
  for (const band of T.coverageScale) {
    const centerY = y + fs(T.font.size.sm) / 2;
    ctx.fillStyle = band.color;
    ctx.beginPath();
    ctx.arc(contentLeft + 4, centerY, 4, 0, Math.PI * 2);
    ctx.fill();
    drawText(
      ctx,
      `${band.rangeLabel} ${band.label}`,
      contentLeft + 16,
      centerY,
      fs(T.font.size.sm),
      T.font.weight.medium,
      T.color.ink.secondary,
      T.font.family.mono,
    );
    y += Math.round(rowH * 0.82);
  }

  y += Math.round(rowH * 0.4);
  ctx.fillStyle = T.color.border.hairline;
  ctx.fillRect(contentLeft, y, contentWidth, 1);
  y += Math.round(rowH * 0.7);
  drawText(
    ctx,
    `${kernelName ?? "kernel"} · T_3D ≤ ${runtime.physics.tGoldenSec}s`,
    contentLeft,
    y,
    fs(T.font.size.xs),
    T.font.weight.regular,
    T.color.ink.muted,
    T.font.family.mono,
  );
  y += Math.round(rowH * 0.8);
  drawText(
    ctx,
    `K=${preset.budgetK} · 平面半径 ${runtime.physics.rPlanar2dM}m · v=${runtime.physics.vFlatMps}m/s`,
    contentLeft,
    y,
    fs(T.font.size.xs),
    T.font.weight.regular,
    T.color.ink.muted,
    T.font.family.mono,
  );
}

export function renderCoverageScene(
  ctx: CanvasRenderingContext2D,
  input: CoveragePngInput,
  width: number,
  height: number,
): void {
  const { runtime } = input;
  const layout = buildSiteLayout(runtime.preset);
  const floor =
    input.activeFloor !== undefined && layout.floors.includes(input.activeFloor)
      ? input.activeFloor
      : layout.defaultFloor;
  const floorLayout = layout.floorLayouts.get(floor);
  const panelWidth = Math.min(360, Math.max(220, Math.round(width * 0.25)));
  const mapWidth = Math.max(1, width - panelWidth);

  if (!floorLayout) {
    ctx.fillStyle = T.color.bg.canvas;
    ctx.fillRect(0, 0, width, height);
    return;
  }

  drawMap(ctx, input, mapWidth, height, floor, floorLayout, layout);
  drawMetricsPanel(ctx, input, mapWidth, panelWidth, height, floor);
}

function defaultCanvasFactory(width: number, height: number): ExportCanvasLike {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height) as unknown as ExportCanvasLike;
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas as unknown as ExportCanvasLike;
  }
  return createSoftwareCanvas(width, height);
}

async function extractPngBytes(canvas: ExportCanvasLike): Promise<Uint8Array> {
  if (typeof canvas.toPngBytes === "function") {
    return canvas.toPngBytes();
  }
  if (typeof canvas.convertToBlob === "function") {
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof canvas.toDataURL === "function") {
    const dataUrl = canvas.toDataURL("image/png");
    const comma = dataUrl.indexOf(",");
    return base64ToBytes(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
  }
  throw new Error("Canvas does not support PNG export");
}

/**
 * 离屏 Canvas 导出：优先 OffscreenCanvas，其次 HTMLCanvasElement，Node 测试环境兜底为软件 Canvas。
 * 不读取任何 DOM 布局尺寸，不依赖第三方库。
 */
export async function exportCoveragePng(
  input: CoveragePngInput,
  options: CoveragePngOptions = {},
): Promise<CoveragePngResult> {
  const logicalWidth = Math.max(160, Math.round(options.width ?? DEFAULT_WIDTH));
  const logicalHeight = Math.max(120, Math.round(options.height ?? DEFAULT_HEIGHT));
  const pixelRatio = clamp(
    Number.isFinite(options.pixelRatio) ? (options.pixelRatio as number) : DEFAULT_PIXEL_RATIO,
    1,
    3,
  );
  const width = Math.max(1, Math.round(logicalWidth * pixelRatio));
  const height = Math.max(1, Math.round(logicalHeight * pixelRatio));
  const canvas = (options.canvasFactory ?? defaultCanvasFactory)(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }

  ctx.save();
  ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  renderCoverageScene(ctx, input, logicalWidth, logicalHeight);
  ctx.restore();

  const bytes = await extractPngBytes(canvas);
  if (bytes.length === 0) {
    throw new Error("PNG encoder returned empty bytes");
  }
  const dataUrl = `data:image/png;base64,${bytesToBase64(bytes)}`;
  const blob =
    typeof Blob !== "undefined"
      ? new Blob([bytes as unknown as BlobPart], { type: "image/png" })
      : null;
  const filename =
    options.filename ??
    `aed-net-${input.runtime.preset.presetId}-${input.evaluation.mode}-${logicalWidth}x${logicalHeight}.png`;

  return {
    width,
    height,
    logicalWidth,
    logicalHeight,
    pixelRatio,
    bytes,
    dataUrl,
    blob,
    mimeType: "image/png",
    filename,
  };
}

/** 浏览器端触发下载；Node/无 DOM 环境安全跳过。 */
export function downloadCoveragePng(
  result: CoveragePngResult,
  filename: string = result.filename,
): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }
  const blob =
    result.blob ?? new Blob([result.bytes as unknown as BlobPart], { type: "image/png" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
