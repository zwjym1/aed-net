import type { AedNode, AedPreset } from "../types/aed";
import type { FloorLayout, SiteLayout } from "./blueprintLayout";
import type { NodeCoverageState, PlanEvaluation } from "./coverageEngine";
import { designTokens } from "./designTokens";
import type { DragState } from "./dragMachine";
import {
  screenToWorld,
  worldToScreen,
  type Point,
  type ViewTransform,
} from "./viewport";

const T = designTokens;

export type DegradationLevel = "normal" | "light" | "extreme";

export interface RenderFrame {
  cssWidth: number;
  cssHeight: number;
  /** 生效渲染像素比（正常 min(devicePixelRatio, 2)，极限降级为 1）。 */
  dpr: number;
  transform: ViewTransform;
  /** 相对适配基准的缩放倍率（0.5..3.0），用于网格 20px@1.0 口径。 */
  zoom: number;
  baseScale: number;
  layout: SiteLayout;
  floorLayout: FloorLayout;
  preset: AedPreset;
  nodeById: Map<string, AedNode>;
  tGoldenSec: number;
  stairUpSec: number;
  stairDownSec: number;
  evaluation: PlanEvaluation;
  /** 真实 3D 评估（不随 2D 假象模式切换），供 L10 路径读数使用。 */
  readingEvaluation: PlanEvaluation;
  previousEvaluation: PlanEvaluation | null;
  /** 0..1，1 表示 2D/3D 颜色过渡完成。 */
  modeTransition: number;
  /** 当前部署（workingAeds 顺序即 A1/A2 槽位）。 */
  deployedAedIds: readonly string[];
  optimalNodeIds: readonly string[];
  /** 0..1，拖拽期间 0.40，松手后 240ms 淡入到 1.0。 */
  optimalOpacity: number;
  hoverNodeId: string | null;
  hoverAedId: string | null;
  selectedNodeId: string | null;
  drag: DragState;
  pointerScreen: Point | null;
  pointerOverCanvas: boolean;
  /** 0..1，1 表示楼层切换过渡完成。 */
  floorTransition: number;
  degradation: DegradationLevel;
}

interface WeightRadii {
  small: number;
  mid: number;
  large: number;
  byWeight: Map<number, number>;
}

function buildWeightRadii(preset: AedPreset): WeightRadii {
  const weights = [...new Set(preset.nodes.map((node) => node.weight))].sort((a, b) => a - b);
  const byWeight = new Map<number, number>();
  if (weights.length === 1) {
    byWeight.set(weights[0], T.canvas.nodeRadiusMid);
  } else {
    weights.forEach((weight, index) => {
      if (index === 0) {
        byWeight.set(weight, T.canvas.nodeRadiusSmall);
      } else if (index === weights.length - 1) {
        byWeight.set(weight, T.canvas.nodeRadiusLarge);
      } else {
        byWeight.set(weight, T.canvas.nodeRadiusMid);
      }
    });
  }
  return {
    small: T.canvas.nodeRadiusSmall,
    mid: T.canvas.nodeRadiusMid,
    large: T.canvas.nodeRadiusLarge,
    byWeight,
  };
}

function radiusFor(node: AedNode, radii: WeightRadii): number {
  return radii.byWeight.get(node.weight) ?? radii.mid;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const value = clean.length === 3
    ? clean.split("").map((ch) => ch + ch).join("")
    : clean.slice(0, 6);
  const num = Number.parseInt(value, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixColor(from: string, to: string, t: number): string {
  if (t >= 1) {
    return to;
  }
  if (t <= 0) {
    return from;
  }
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r}, ${g}, ${bl})`;
}

function tierColor(tier: number): string {
  const band = T.coverageScale[clamp(tier, 1, 4) - 1];
  return band ? band.color : T.coverageScale[3].color;
}

function stateOf(evaluation: PlanEvaluation | null, nodeId: string): NodeCoverageState {
  const state = evaluation?.stateByNode.get(nodeId);
  if (state) {
    return state;
  }
  return { responseSec: Number.POSITIVE_INFINITY, covered: false, tier: 4, bandIndex: 3 };
}

function monoFont(sizePx: number, weight: number = 500): string {
  return `${weight} ${sizePx}px ${T.font.family.mono}`;
}

function screenRect(rect: { minX: number; minY: number; maxX: number; maxY: number }, transform: ViewTransform) {
  const topLeft = worldToScreen({ x: rect.minX, y: rect.minY }, transform);
  const bottomRight = worldToScreen({ x: rect.maxX, y: rect.maxY }, transform);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: Math.max(0, bottomRight.x - topLeft.x),
    height: Math.max(0, bottomRight.y - topLeft.y),
  };
}

function formatSec(value: number): string {
  if (!Number.isFinite(value)) {
    return "∞";
  }
  if (Math.abs(value - Math.round(value)) < 0.05) {
    return `${Math.round(value)}`;
  }
  return value.toFixed(1);
}

/**
 * 蓝图 Canvas 2D 渲染器：
 * L0 纸基网格+标尺 / L1 分区线框 / L2 非当前楼层投影 → 离屏静层缓存；
 * L3 连线 / L4 楼梯 / L5 普通节点 / L6 候选点 / L7 最优虚影 /
 * L8 AED 实体 / L9 拖拽吸附 / L10 选中引出标牌 → 动态层。
 */
export class BlueprintRenderer {
  private staticCanvas: HTMLCanvasElement | null = null;
  private staticKey = "";
  private staticFloor: number | null = null;
  private transitionPrevCanvas: HTMLCanvasElement | null = null;
  private transitionPrevFloor: number | null = null;
  private radiiPresetId = "";
  private radii: WeightRadii = buildWeightRadii({
    presetId: "",
    name: "",
    budgetK: 2,
    baselineAeds: [],
    nodes: [],
    edges: [],
    candidateNodeIds: [],
  });

  render(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { cssWidth, cssHeight, dpr } = frame;
    const backingWidth = Math.max(1, Math.round(cssWidth * dpr));
    const backingHeight = Math.max(1, Math.round(cssHeight * dpr));
    if (ctx.canvas.width !== backingWidth || ctx.canvas.height !== backingHeight) {
      ctx.canvas.width = backingWidth;
      ctx.canvas.height = backingHeight;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    if (this.radiiPresetId !== frame.preset.presetId) {
      this.radii = buildWeightRadii(frame.preset);
      this.radiiPresetId = frame.preset.presetId;
    }

    this.ensureStaticLayer(frame);

    // L0–L2 静层拷贝（拖拽期间每帧只做一次整图拷贝）
    ctx.fillStyle = T.color.bg.canvas;
    ctx.fillRect(0, 0, cssWidth, cssHeight);
    const floorTransition = clamp(frame.floorTransition, 0, 1);
    if (
      floorTransition < 1 &&
      this.transitionPrevCanvas &&
      this.transitionPrevFloor !== frame.floorLayout.floor
    ) {
      // 楼层切换：原楼层图元 1.0 → 0.22，新楼层图元 0.22 → 1.0
      ctx.globalAlpha = 1 - 0.78 * floorTransition;
      ctx.drawImage(this.transitionPrevCanvas, 0, 0, cssWidth, cssHeight);
      ctx.globalAlpha = 0.22 + 0.78 * floorTransition;
      if (this.staticCanvas) {
        ctx.drawImage(this.staticCanvas, 0, 0, cssWidth, cssHeight);
      }
      ctx.globalAlpha = 1;
    } else if (this.staticCanvas) {
      ctx.drawImage(this.staticCanvas, 0, 0, cssWidth, cssHeight);
    }

    const dynamicAlpha = floorTransition < 1 ? 0.22 + 0.78 * floorTransition : 1;
    ctx.save();
    ctx.globalAlpha = dynamicAlpha;
    this.drawL3Edges(ctx, frame);
    this.drawL4Stairs(ctx, frame);
    this.drawL5OrdinaryNodes(ctx, frame);
    this.drawL6Candidates(ctx, frame);
    this.drawL7OptimalGhost(ctx, frame);
    this.drawL8AedEntities(ctx, frame);
    this.drawL9Drag(ctx, frame);
    this.drawL10Callout(ctx, frame);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // ---------- 静态层缓存 ----------

  private ensureStaticLayer(frame: RenderFrame): void {
    const hideGhost = frame.degradation === "extreme";
    const key = [
      frame.preset.presetId,
      frame.floorLayout.floor,
      frame.cssWidth.toFixed(2),
      frame.cssHeight.toFixed(2),
      frame.dpr.toFixed(3),
      frame.transform.scale.toFixed(6),
      frame.transform.panX.toFixed(3),
      frame.transform.panY.toFixed(3),
      hideGhost ? "nogh" : "gh",
    ].join("|");

    if (key === this.staticKey && this.staticCanvas) {
      return;
    }

    const floorChanged =
      this.staticCanvas !== null &&
      this.staticFloor !== null &&
      this.staticFloor !== frame.floorLayout.floor &&
      this.staticKey.startsWith(`${frame.preset.presetId}|`);

    if (floorChanged && this.staticCanvas) {
      this.transitionPrevCanvas = this.staticCanvas;
      this.transitionPrevFloor = this.staticFloor;
    }

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(frame.cssWidth * frame.dpr));
    canvas.height = Math.max(1, Math.round(frame.cssHeight * frame.dpr));
    const off = canvas.getContext("2d");
    if (off) {
      off.setTransform(frame.dpr, 0, 0, frame.dpr, 0, 0);
      this.paintStaticLayer(off, frame, hideGhost);
    }
    this.staticCanvas = canvas;
    this.staticKey = key;
    this.staticFloor = frame.floorLayout.floor;
  }

  private paintStaticLayer(
    ctx: CanvasRenderingContext2D,
    frame: RenderFrame,
    hideGhost: boolean,
  ): void {
    const { cssWidth, cssHeight, transform, baseScale } = frame;
    // 静层保持透明：纸基底色由主画布每帧铺底，便于楼层切换时按透明度叠加
    // ---- L0 网格 ----
    const spacingWorld = T.canvas.gridMinorPx / Math.max(1e-6, baseScale);
    const majorStep = T.canvas.gridMajorStep;
    const topLeft = screenToWorld({ x: 0, y: 0 }, transform);
    const bottomRight = screenToWorld({ x: cssWidth, y: cssHeight }, transform);

    const minorPath = new Path2D();
    const majorPath = new Path2D();

    const startIx = Math.floor(topLeft.x / spacingWorld);
    const endIx = Math.ceil(bottomRight.x / spacingWorld);
    for (let ix = startIx; ix <= endIx; ix += 1) {
      const worldX = ix * spacingWorld;
      const sx = worldX * transform.scale + transform.panX;
      const isMajor = ((ix % majorStep) + majorStep) % majorStep === 0;
      const path = isMajor ? majorPath : minorPath;
      path.moveTo(sx, 0);
      path.lineTo(sx, cssHeight);
    }
    const startIy = Math.floor(topLeft.y / spacingWorld);
    const endIy = Math.ceil(bottomRight.y / spacingWorld);
    for (let iy = startIy; iy <= endIy; iy += 1) {
      const worldY = iy * spacingWorld;
      const sy = worldY * transform.scale + transform.panY;
      const isMajor = ((iy % majorStep) + majorStep) % majorStep === 0;
      const path = isMajor ? majorPath : minorPath;
      path.moveTo(0, sy);
      path.lineTo(cssWidth, sy);
    }

    ctx.lineWidth = T.stroke.hairline;
    ctx.strokeStyle = T.color.grid.minor;
    ctx.stroke(minorPath);
    ctx.strokeStyle = T.color.grid.major;
    ctx.stroke(majorPath);

    // L0 上/左边缘标尺刻度线
    ctx.strokeStyle = T.color.grid.major;
    ctx.fillStyle = T.color.ink.muted;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.regular);
    ctx.textBaseline = "middle";
    for (let ix = startIx; ix <= endIx; ix += 1) {
      const worldX = ix * spacingWorld;
      const sx = worldX * transform.scale + transform.panX;
      if (sx < -2 || sx > cssWidth + 2) {
        continue;
      }
      const isMajor = ((ix % majorStep) + majorStep) % majorStep === 0;
      const tick = isMajor ? 9 : 4;
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, tick);
      ctx.stroke();
      if (isMajor) {
        ctx.textAlign = "center";
        ctx.fillText(`${Math.round(worldX)}`, sx, 17);
      }
    }
    for (let iy = startIy; iy <= endIy; iy += 1) {
      const worldY = iy * spacingWorld;
      const sy = worldY * transform.scale + transform.panY;
      if (sy < -2 || sy > cssHeight + 2) {
        continue;
      }
      const isMajor = ((iy % majorStep) + majorStep) % majorStep === 0;
      const tick = isMajor ? 9 : 4;
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(tick, sy);
      ctx.stroke();
      if (isMajor) {
        ctx.textAlign = "left";
        ctx.fillText(`${Math.round(worldY)}`, 12, sy);
      }
    }

    // ---- L1 校园实景蓝图：操场跑道 / 教学楼斜线双墙 / 围墙与出入口 ----
    ctx.save();
    const roundedRectPath = (
      x: number,
      y: number,
      width: number,
      height: number,
      radius: number,
    ) => {
      const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + width - r, y);
      ctx.quadraticCurveTo(x + width, y, x + width, y + r);
      ctx.lineTo(x + width, y + height - r);
      ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
      ctx.lineTo(x + r, y + height);
      ctx.quadraticCurveTo(x, y + height, x, y + height - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    };

    // 操场：双圆角跑道淡灰底纹
    for (const playground of frame.floorLayout.playgrounds) {
      const rect = screenRect(playground.rect, transform);
      const outerR = Math.min(rect.width, rect.height) * 0.32;
      const inset = Math.max(6, Math.min(14, rect.width * 0.03));
      const innerInset = inset * 2;
      roundedRectPath(rect.x, rect.y, rect.width, rect.height, outerR);
      ctx.fillStyle = T.color.bg.surfaceSubtle;
      ctx.globalAlpha = 0.75;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = T.color.border.default;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      roundedRectPath(
        rect.x + inset,
        rect.y + inset,
        rect.width - inset * 2,
        rect.height - inset * 2,
        Math.max(4, outerR - inset),
      );
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = T.color.ghost.floor;
      ctx.globalAlpha = 0.55;
      ctx.stroke();
      ctx.setLineDash([]);
      roundedRectPath(
        rect.x + innerInset,
        rect.y + innerInset,
        rect.width - innerInset * 2,
        rect.height - innerInset * 2,
        Math.max(3, outerR - innerInset),
      );
      ctx.fillStyle = T.color.bg.canvas;
      ctx.fill();
      ctx.strokeStyle = T.color.ghost.floor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 0.4;
      const midX = rect.x + rect.width / 2;
      ctx.beginPath();
      ctx.moveTo(midX, rect.y + innerInset + 4);
      ctx.lineTo(midX, rect.y + rect.height - innerInset - 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(midX, rect.y + rect.height / 2, Math.min(rect.width, rect.height) * 0.12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // 教学楼/楼体：浅灰斜线填充 + 双实线外墙
    for (const building of frame.floorLayout.buildings) {
      const rect = screenRect(building.rect, transform);
      ctx.fillStyle = T.color.bg.surface;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      ctx.strokeStyle = T.color.grid.major;
      ctx.globalAlpha = 0.38;
      ctx.lineWidth = 1;
      const step = 9;
      for (let offset = -rect.height; offset < rect.width + rect.height; offset += step) {
        ctx.beginPath();
        ctx.moveTo(rect.x + offset, rect.y + rect.height);
        ctx.lineTo(rect.x + offset + rect.height, rect.y);
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = T.color.ink.secondary;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(rect.x + 0.5, rect.y + 0.5, rect.width - 1, rect.height - 1);
      ctx.strokeStyle = T.color.border.default;
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x + 3.5, rect.y + 3.5, rect.width - 7, rect.height - 7);
    }

    // 围墙：粗黑实线
    ctx.strokeStyle = T.color.ink.primary;
    ctx.lineWidth = 2.2;
    ctx.globalAlpha = 0.9;
    for (const wall of frame.floorLayout.walls) {
      const a = worldToScreen({ x: wall.x1, y: wall.y1 }, transform);
      const b = worldToScreen({ x: wall.x2, y: wall.y2 }, transform);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 出入口缺口标记与标注
    ctx.fillStyle = T.color.ink.primary;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.semibold);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const gate of frame.floorLayout.gates) {
      const src = frame.nodeById.get(gate.edge.src);
      const dst = frame.nodeById.get(gate.edge.dst);
      if (!src || !dst) continue;
      const mid = worldToScreen(gate.midpoint, transform);
      const edgeVertical = Math.abs(dst.y - src.y) >= Math.abs(dst.x - src.x);
      const half = 15 * transform.scale;
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (edgeVertical) {
        ctx.moveTo(mid.x - half, mid.y - 5);
        ctx.lineTo(mid.x - half, mid.y + 5);
        ctx.moveTo(mid.x + half, mid.y - 5);
        ctx.lineTo(mid.x + half, mid.y + 5);
      } else {
        ctx.moveTo(mid.x - 5, mid.y - half);
        ctx.lineTo(mid.x + 5, mid.y - half);
        ctx.moveTo(mid.x - 5, mid.y + half);
        ctx.lineTo(mid.x + 5, mid.y + half);
      }
      ctx.stroke();
      ctx.fillText("出入口", mid.x, mid.y + (edgeVertical ? -14 : 12));
    }
    for (const courtyard of frame.floorLayout.courtyards) {
      const center = {
        x: (courtyard.rect.minX + courtyard.rect.maxX) / 2,
        y: (courtyard.rect.minY + courtyard.rect.maxY) / 2,
      };
      const b = frame.layout.wallBounds;
      const nearest = [
        { edge: "left" as const, dist: Math.abs(center.x - b.minX) },
        { edge: "right" as const, dist: Math.abs(b.maxX - center.x) },
        { edge: "top" as const, dist: Math.abs(center.y - b.minY) },
        { edge: "bottom" as const, dist: Math.abs(b.maxY - center.y) },
      ].sort((a, c) => a.dist - c.dist)[0]?.edge ?? "left";
      const vertical = nearest === "left" || nearest === "right";
      const wallX = nearest === "left" ? b.minX : nearest === "right" ? b.maxX : center.x;
      const wallY = nearest === "top" ? b.minY : nearest === "bottom" ? b.maxY : center.y;
      const openingCenter = vertical ? center.y : center.x;
      const p = worldToScreen({ x: wallX, y: wallY }, transform);
      const c = worldToScreen(
        { x: vertical ? wallX : openingCenter, y: vertical ? openingCenter : wallY },
        transform,
      );
      const half = 15 * transform.scale;
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (vertical) {
        ctx.moveTo(p.x - 5, c.y - half);
        ctx.lineTo(p.x + 5, c.y - half);
        ctx.moveTo(p.x - 5, c.y + half);
        ctx.lineTo(p.x + 5, c.y + half);
      } else {
        ctx.moveTo(c.x - half, p.y - 5);
        ctx.lineTo(c.x + half, p.y - 5);
        ctx.moveTo(c.x - half, p.y + 5);
        ctx.lineTo(c.x + half, p.y + 5);
      }
      ctx.stroke();
      ctx.fillText("出入口", c.x + (vertical ? 16 : 0), c.y + (vertical ? -16 : 14));
    }

    // 非建筑区域保留虚线分区框
    ctx.lineWidth = T.stroke.hairline;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = T.color.border.default;
    for (const zoneFrame of frame.floorLayout.zoneFrames) {
      if (
        zoneFrame.kind === "teaching" ||
        zoneFrame.kind === "building" ||
        zoneFrame.kind === "complex" ||
        zoneFrame.kind === "playground"
      ) {
        continue;
      }
      const rect = screenRect(zoneFrame.rect, transform);
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }
    ctx.setLineDash([]);

    // 区域标签（人话）
    ctx.fillStyle = T.color.ink.muted;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.medium);
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    for (const building of frame.floorLayout.buildings) {
      const rect = screenRect(building.rect, transform);
      const label =
        building.kind === "building"
          ? building.label.replace(/^B(\d+)/, "$1 号楼")
          : building.label;
      ctx.fillText(`${label} ${frame.floorLayout.floor}F`, rect.x + 2, Math.max(2, rect.y - 14));
    }
    for (const playground of frame.floorLayout.playgrounds) {
      const rect = screenRect(playground.rect, transform);
      ctx.fillText("操场", rect.x + 8, rect.y + 6);
    }
    for (const zoneFrame of frame.floorLayout.zoneFrames) {
      if (zoneFrame.kind !== "courtyard" && zoneFrame.kind !== "generic") {
        continue;
      }
      const rect = screenRect(zoneFrame.rect, transform);
      const maxWidth = Math.max(20, rect.width - 12);
      let label = zoneFrame.kind === "courtyard" ? "小区大门" : zoneFrame.label;
      while (label.length > 4 && ctx.measureText(label).width > maxWidth) {
        label = label.slice(0, -2);
      }
      ctx.fillText(label, rect.x + 6, rect.y + 5);
    }
    ctx.restore();

    // ---- L2 非当前楼层投影层 ----
    if (!hideGhost) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = T.color.ghost.edge;
      ctx.lineWidth = T.stroke.hairline;
      for (const edge of frame.preset.edges) {
        if (edge.kind === "stair_up" || edge.kind === "stair_down") {
          continue;
        }
        const src = frame.nodeById.get(edge.src);
        const dst = frame.nodeById.get(edge.dst);
        if (!src || !dst || src.z === frame.floorLayout.floor || dst.z === frame.floorLayout.floor) {
          continue;
        }
        const a = worldToScreen(src, transform);
        const b = worldToScreen(dst, transform);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      const half = T.canvas.candidateReticleSize / 2;
      for (const node of frame.preset.nodes) {
        if (node.z === frame.floorLayout.floor) {
          continue;
        }
        const p = worldToScreen(node, transform);
        ctx.fillStyle = T.color.ghost.floor;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radiusFor(node, this.radii), 0, Math.PI * 2);
        ctx.fill();
        // 禁用态候选点：仅保留 #94A3B8 1px 外框（层透明度 0.22）
        if (node.canPlace) {
          ctx.strokeStyle = T.color.ghost.floor;
          ctx.lineWidth = T.stroke.hairline;
          ctx.strokeRect(
            p.x - half,
            p.y - half,
            T.canvas.candidateReticleSize,
            T.canvas.candidateReticleSize,
          );
        }
      }
      ctx.restore();
    }
  }

  // ---------- 颜色与状态 ----------

  private nodeTier(evaluation: PlanEvaluation | null, nodeId: string): number {
    return stateOf(evaluation, nodeId).tier;
  }

  private displayNodeColor(frame: RenderFrame, nodeId: string): string {
    const cur = tierColor(this.nodeTier(frame.evaluation, nodeId));
    if (frame.previousEvaluation && frame.modeTransition < 1) {
      const prev = tierColor(this.nodeTier(frame.previousEvaluation, nodeId));
      return mixColor(prev, cur, clamp(frame.modeTransition, 0, 1));
    }
    return cur;
  }

  private displayEdgeColor(frame: RenderFrame, srcId: string, dstId: string): string {
    const cur = tierColor(
      Math.max(this.nodeTier(frame.evaluation, srcId), this.nodeTier(frame.evaluation, dstId)),
    );
    if (frame.previousEvaluation && frame.modeTransition < 1) {
      const prev = tierColor(
        Math.max(
          this.nodeTier(frame.previousEvaluation, srcId),
          this.nodeTier(frame.previousEvaluation, dstId),
        ),
      );
      return mixColor(prev, cur, clamp(frame.modeTransition, 0, 1));
    }
    return cur;
  }

  // ---------- L3 当前楼层普通连线 ----------

  private drawL3Edges(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { transform, floorLayout } = frame;
    const dragging = frame.drag.phase === "dragging";
    const hoverNodeId = dragging ? null : frame.hoverNodeId;
    const selectedNodeId = dragging ? null : frame.selectedNodeId;
    const baseAlpha = dragging ? 0.70 : 0.78;
    const batch = frame.degradation !== "normal" && !hoverNodeId && !selectedNodeId;

    if (batch) {
      const groups = new Map<string, { color: string; gate: boolean; path: Path2D }>();
      for (const edge of floorLayout.edges) {
        const color = this.displayEdgeColor(frame, edge.src.nodeId, edge.dst.nodeId);
        const gate = edge.edge.kind === "gate";
        const key = `${color}|${gate ? "g" : "c"}`;
        let group = groups.get(key);
        if (!group) {
          group = { color, gate, path: new Path2D() };
          groups.set(key, group);
        }
        const a = worldToScreen(edge.src, transform);
        const b = worldToScreen(edge.dst, transform);
        group.path.moveTo(a.x, a.y);
        group.path.lineTo(b.x, b.y);
      }
      ctx.save();
      ctx.lineWidth = T.stroke.base;
      ctx.globalAlpha = baseAlpha;
      for (const group of groups.values()) {
        ctx.strokeStyle = group.color;
        ctx.setLineDash(group.gate ? [4, 3] : []);
        ctx.stroke(group.path);
      }
      ctx.restore();
      return;
    }

    for (const edge of floorLayout.edges) {
      const a = worldToScreen(edge.src, transform);
      const b = worldToScreen(edge.dst, transform);
      const connectedHover =
        hoverNodeId !== null &&
        (edge.src.nodeId === hoverNodeId || edge.dst.nodeId === hoverNodeId);
      const connectedSelected =
        selectedNodeId !== null &&
        (edge.src.nodeId === selectedNodeId || edge.dst.nodeId === selectedNodeId);
      const gate = edge.edge.kind === "gate";

      let color = this.displayEdgeColor(frame, edge.src.nodeId, edge.dst.nodeId);
      let width: number = T.stroke.base;
      let alpha = baseAlpha;

      if (connectedSelected) {
        width = 2.5;
        alpha = 1;
        color = T.color.ink.primary;
      } else if (connectedHover) {
        width = 2.5;
        alpha = 1;
      } else if (hoverNodeId !== null || selectedNodeId !== null) {
        alpha = 0.55;
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(gate ? [4, 3] : []);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  // ---------- L4 楼梯连线与非对称标注 ----------

  private drawL4Stairs(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { transform, floorLayout, degradation } = frame;
    const dragging = frame.drag.phase === "dragging";
    const hidePlates = degradation !== "normal";
    const hoverNodeId = dragging ? null : frame.hoverNodeId;
    const selectedNodeId = dragging ? null : frame.selectedNodeId;
    const arrowLen = T.canvas.stairArrowLen;
    const offset = T.canvas.stairOffsetPx;
    // 线段半长 20px：高于 AED 实体半宽 10px，保证楼梯节点上部署 AED 时成对箭头仍清晰外露
    const segmentHalf = 20;

    for (const stair of floorLayout.stairs) {
      const center = worldToScreen(stair.node, transform);
      const isHover = hoverNodeId === stair.node.nodeId;
      const isSelected = selectedNodeId === stair.node.nodeId;
      const hasUp = stair.up !== null;
      const hasDown = stair.down !== null;
      if (!hasUp && !hasDown) {
        continue;
      }
      // 每处楼梯核心成对绘制上行/下行反向箭头；缺失方向按 physics 口径补齐标注
      const upCost = stair.up ? stair.up.costSec : frame.stairUpSec;
      const downCost = stair.down ? stair.down.costSec : frame.stairDownSec;

      let arrowColor: string = T.color.stair.arrow;
      let arrowWidth: number = T.stroke.base;
      let alpha = 0.95;
      let plateBorder: string = T.color.ghost.floor;
      let plateBorderWidth: number = T.stroke.hairline;
      let plateText: string = T.color.ink.primary;
      let plateBg: string = T.color.bg.canvas;

      if (isSelected) {
        arrowColor = T.color.accent.aed;
        arrowWidth = T.stroke.strong;
        alpha = 1;
        plateBorder = T.color.accent.aed;
        plateBorderWidth = T.stroke.base;
        plateText = T.color.accent.aed;
        plateBg = T.color.stair.plateSelected;
      } else if (isHover) {
        arrowColor = T.color.accent.aed;
        arrowWidth = T.stroke.strong;
        alpha = 1;
        plateBorder = T.color.accent.aed;
        plateBorderWidth = T.stroke.base;
        plateText = T.color.accent.aed;
      } else if (dragging) {
        alpha = 0.60;
      }

      if (degradation !== "normal" && dragging) {
        arrowColor = T.color.stair.arrowDegraded;
        arrowWidth = T.stroke.hairline;
        alpha = 0.50;
      }

      const upX = center.x + offset;
      const downX = center.x - offset;

      ctx.save();
      // 楼梯间符号：4–5 道短平行阶梯线（保留 ↑18s / ↓12s 标牌与成对箭头）
      ctx.globalAlpha = alpha * 0.55;
      ctx.strokeStyle = arrowColor;
      ctx.lineWidth = 1;
      for (let step = 0; step < 5; step += 1) {
        const y = center.y - 8 + step * 4;
        ctx.beginPath();
        ctx.moveTo(center.x - 9, y);
        ctx.lineTo(center.x + 9, y);
        ctx.stroke();
      }
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = arrowColor;
      ctx.fillStyle = arrowColor;
      ctx.lineWidth = arrowWidth;

      {
        const topY = center.y - segmentHalf;
        const bottomY = center.y + segmentHalf;
        ctx.beginPath();
        ctx.moveTo(upX, bottomY);
        ctx.lineTo(upX, topY + arrowLen * 0.6);
        ctx.stroke();
        // 实心反向箭头（向上）
        ctx.beginPath();
        ctx.moveTo(upX, topY);
        ctx.lineTo(upX - 3.4, topY + arrowLen);
        ctx.lineTo(upX + 3.4, topY + arrowLen);
        ctx.closePath();
        ctx.fill();
      }
      {
        const topY = center.y - segmentHalf;
        const bottomY = center.y + segmentHalf;
        ctx.beginPath();
        ctx.moveTo(downX, topY);
        ctx.lineTo(downX, bottomY - arrowLen * 0.6);
        ctx.stroke();
        // 实心反向箭头（向下）
        ctx.beginPath();
        ctx.moveTo(downX, bottomY);
        ctx.lineTo(downX - 3.4, bottomY - arrowLen);
        ctx.lineTo(downX + 3.4, bottomY - arrowLen);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      if (!hidePlates) {
        const drawPlate = (text: string, y: number) => {
          ctx.save();
          ctx.font = monoFont(T.font.size.xs, T.font.weight.medium);
          const textWidth = ctx.measureText(text).width;
          const plateW = textWidth + 8;
          const plateH = 16;
          const px = center.x + offset + 8;
          const py = y - plateH / 2;
          ctx.globalAlpha = alpha;
          ctx.fillStyle = plateBg;
          ctx.fillRect(px, py, plateW, plateH);
          ctx.strokeStyle = plateBorder;
          ctx.lineWidth = plateBorderWidth;
          ctx.strokeRect(px + 0.5, py + 0.5, plateW - 1, plateH - 1);
          ctx.fillStyle = plateText;
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(text, px + 4, py + plateH / 2 + 0.5);
          ctx.restore();
        };
        drawPlate(`↑${formatSec(upCost)}s`, center.y - 10);
        drawPlate(`↓${formatSec(downCost)}s`, center.y + 10);
      }
    }
  }

  // ---------- L5 普通节点 ----------

  private drawL5OrdinaryNodes(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { transform, floorLayout, degradation } = frame;
    const dragging = frame.drag.phase === "dragging";
    const extreme = degradation === "extreme" && dragging;
    const hoverNodeId = dragging ? null : frame.hoverNodeId;
    const selectedNodeId = dragging ? null : frame.selectedNodeId;
    const nodeAlpha = dragging ? 0.75 : 1;

    for (const node of floorLayout.nodes) {
      if (node.canPlace) {
        continue;
      }
      const p = worldToScreen(node, transform);
      const radius = radiusFor(node, this.radii);
      const fill = this.displayNodeColor(frame, node.nodeId);

      ctx.save();
      ctx.globalAlpha = nodeAlpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (!extreme) {
        ctx.strokeStyle = T.color.bg.canvas;
        ctx.lineWidth = T.stroke.hairline;
        ctx.stroke();
      }
      ctx.restore();

      if (hoverNodeId === node.nodeId) {
        ctx.save();
        ctx.strokeStyle = T.color.ink.primary;
        ctx.lineWidth = T.stroke.base;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + T.spacing.xxs, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (selectedNodeId === node.nodeId) {
        ctx.save();
        ctx.strokeStyle = T.color.accent.aed;
        ctx.lineWidth = T.stroke.strong;
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // ---------- L6 候选点 ----------

  private drawL6Candidates(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { transform, floorLayout, degradation } = frame;
    const dragging = frame.drag.phase === "dragging";
    const extreme = degradation === "extreme" && dragging;
    const hoverNodeId = dragging ? null : frame.hoverNodeId;
    const selectedNodeId = dragging ? null : frame.selectedNodeId;
    const snapTargetId = dragging ? frame.drag.snapTargetId : null;
    const occupied = new Set(frame.deployedAedIds);
    const half = T.canvas.candidateReticleSize / 2;

    for (const node of floorLayout.nodes) {
      if (!node.canPlace) {
        continue;
      }
      const p = worldToScreen(node, transform);
      const radius = radiusFor(node, this.radii);
      const fill = this.displayNodeColor(frame, node.nodeId);
      const isOccupied = occupied.has(node.nodeId);

      // 内圆：映射 coverageScale 4 档
      ctx.save();
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      if (!extreme) {
        ctx.strokeStyle = T.color.bg.canvas;
        ctx.lineWidth = T.stroke.hairline;
        ctx.stroke();
      }
      ctx.restore();

      // 已占用：外框隐藏，由 L8 实体完全覆盖
      if (isOccupied) {
        continue;
      }

      const isHover = hoverNodeId === node.nodeId;
      const isSelected = selectedNodeId === node.nodeId;
      const isSnap = snapTargetId === node.nodeId;

      let stroke: string = T.color.reticle;
      let width: number = T.stroke.hairline;
      let alpha = 1;
      let tick = 2;

      if (isSnap) {
        stroke = T.color.accent.aed;
        width = T.stroke.strong;
      } else if (isSelected) {
        stroke = T.color.accent.aed;
        width = T.stroke.strong;
      } else if (isHover) {
        stroke = T.color.accent.aed;
        width = T.stroke.base;
        tick = 5;
      } else if (dragging) {
        alpha = 0.85;
      }

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      const x0 = p.x - half;
      const y0 = p.y - half;
      const size = T.canvas.candidateReticleSize;
      ctx.strokeRect(x0, y0, size, size);

      // 十字准星延伸刻度
      ctx.beginPath();
      ctx.moveTo(p.x, y0 - tick);
      ctx.lineTo(p.x, y0);
      ctx.moveTo(p.x, y0 + size);
      ctx.lineTo(p.x, y0 + size + tick);
      ctx.moveTo(x0 - tick, p.y);
      ctx.lineTo(x0, p.y);
      ctx.moveTo(x0 + size, p.y);
      ctx.lineTo(x0 + size + tick, p.y);
      ctx.stroke();

      // 选中态：实心角标
      if (isSelected) {
        const c = 3;
        ctx.fillStyle = T.color.accent.aed;
        ctx.fillRect(x0 - c / 2, y0 - c / 2, c, c);
        ctx.fillRect(x0 + size - c / 2, y0 - c / 2, c, c);
        ctx.fillRect(x0 - c / 2, y0 + size - c / 2, c, c);
        ctx.fillRect(x0 + size - c / 2, y0 + size - c / 2, c, c);
      }
      ctx.restore();
    }
  }

  // ---------- L7 最优对照虚影 ----------

  private drawL7OptimalGhost(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const opacity = clamp(frame.optimalOpacity, 0, 1);
    if (opacity <= 0.01 || frame.optimalNodeIds.length === 0) {
      return;
    }
    const { transform, floorLayout } = frame;
    const activeFloor = floorLayout.floor;
    // 同一投影位置可能有多个跨楼层最优落点（如预设 3 的 CM_F0_X120 / CM_F3_X120），标签纵向错开
    const labelStacks = new Map<string, number>();

    for (const nodeId of frame.optimalNodeIds) {
      const node = frame.nodeById.get(nodeId);
      if (!node) {
        continue;
      }
      const p = worldToScreen(node, transform);
      const sameFloor = node.z === activeFloor;
      const alpha = sameFloor ? opacity : opacity * 0.8;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = T.color.accent.optimal;
      ctx.lineWidth = T.stroke.base;
      if (!sameFloor) {
        ctx.setLineDash([3, 3]);
      }
      const outerHalf = sameFloor ? 14 : 12;
      const innerHalf = sameFloor ? 11.5 : 9;
      ctx.strokeRect(p.x - outerHalf, p.y - outerHalf, outerHalf * 2, outerHalf * 2);
      ctx.strokeRect(p.x - innerHalf, p.y - innerHalf, innerHalf * 2, innerHalf * 2);
      if (!sameFloor) {
        ctx.setLineDash([]);
        ctx.font = monoFont(T.font.size.xs, T.font.weight.semibold);
        ctx.fillStyle = T.color.accent.optimal;
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        // 标签置于方框上方左侧，避开右侧 ↑18s/↓12s 楼梯标牌；重叠位置纵向错开 12px
        const stackKey = `${Math.round(p.x)}|${Math.round(p.y)}`;
        const stackIndex = labelStacks.get(stackKey) ?? 0;
        labelStacks.set(stackKey, stackIndex + 1);
        ctx.fillText(`F${node.z}`, p.x - outerHalf, p.y - outerHalf - 3 - stackIndex * 12);
      }
      ctx.restore();

      if (!sameFloor) {
        continue;
      }

      // 指向最近现位 AED 的细虚线引线
      let nearest: AedNode | null = null;
      let bestDist = Number.POSITIVE_INFINITY;
      for (const aedId of frame.deployedAedIds) {
        const aed = frame.nodeById.get(aedId);
        if (!aed || aed.z !== activeFloor) {
          continue;
        }
        const dist = Math.hypot(aed.x - node.x, aed.y - node.y);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = aed;
        }
      }
      if (nearest && bestDist * transform.scale > 4) {
        const q = worldToScreen(nearest, transform);
        ctx.save();
        ctx.globalAlpha = alpha * 0.75;
        ctx.strokeStyle = T.color.accent.optimal;
        ctx.lineWidth = T.stroke.hairline;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // ---------- L8 已部署 AED 实体 ----------

  private drawAedSymbol(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    options: { fill?: string; alpha?: number; label?: string; selected?: boolean; hover?: boolean },
  ): void {
    const half = T.canvas.aedSymbolSize / 2;
    ctx.save();
    if (options.alpha !== undefined) {
      ctx.globalAlpha = options.alpha;
    }
    ctx.fillStyle = options.fill ?? T.color.accent.aed;
    ctx.fillRect(x - half, y - half, half * 2, half * 2);
    ctx.strokeStyle = T.color.ink.inverse;
    ctx.lineWidth = T.stroke.base;
    ctx.strokeRect(x - half, y - half, half * 2, half * 2);
    // 白色内十字
    ctx.beginPath();
    ctx.moveTo(x - 5, y);
    ctx.lineTo(x + 5, y);
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y + 5);
    ctx.stroke();

    if (options.hover) {
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = T.stroke.base;
      ctx.strokeRect(x - half - 2, y - half - 2, (half + 2) * 2, (half + 2) * 2);
    }
    if (options.selected) {
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = T.stroke.strong;
      // 外扩双线框 2px，线间净间隔 2px：第一框中心 half+2，第二框中心 half+6
      const r1 = half + 2;
      const r2 = half + 6;
      ctx.strokeRect(x - r1, y - r1, r1 * 2, r1 * 2);
      ctx.strokeRect(x - r2, y - r2, r2 * 2, r2 * 2);
    }
    if (options.label) {
      ctx.font = monoFont(T.font.size.xs, T.font.weight.bold);
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.lineWidth = 3;
      ctx.strokeStyle = T.color.bg.canvas;
      ctx.strokeText(options.label, x, y - half - 6);
      ctx.fillStyle = T.color.accent.aed;
      ctx.fillText(options.label, x, y - half - 6);
    }
    ctx.restore();
  }

  private drawL8AedEntities(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    const { transform, floorLayout } = frame;
    const activeFloor = floorLayout.floor;
    const dragging = frame.drag.phase === "dragging";
    const draggedPlacedId =
      dragging && frame.drag.source?.kind === "placed" ? frame.drag.source.nodeId : null;
    const half = T.canvas.aedSymbolSize / 2;

    frame.deployedAedIds.forEach((nodeId, index) => {
      const node = frame.nodeById.get(nodeId);
      if (!node) {
        return;
      }
      const p = worldToScreen(node, transform);
      const label = `A${index + 1}`;

      if (node.z !== activeFloor) {
        // 跨楼层已部署参考：空心方框 #0B4F8A 1.5px，透明度 0.35
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = T.color.accent.aed;
        ctx.lineWidth = T.stroke.base;
        ctx.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
        ctx.font = monoFont(T.font.size.xs, T.font.weight.semibold);
        ctx.fillStyle = T.color.accent.aed;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(label, p.x, p.y - half - 4);
        ctx.restore();
        return;
      }

      if (draggedPlacedId === nodeId) {
        // 原位保留虚线占位框 #0B4F8A 1px 透明度 0.35
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.strokeStyle = T.color.accent.aed;
        ctx.lineWidth = T.stroke.hairline;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
        ctx.restore();
        return;
      }

      const isHover = frame.hoverAedId === nodeId;
      const isSelected = frame.selectedNodeId === nodeId;
      this.drawAedSymbol(ctx, p.x, p.y, {
        fill: isHover ? T.color.accent.aedHover : T.color.accent.aed,
        label,
        selected: isSelected,
        hover: isHover && !isSelected,
      });
    });
  }

  // ---------- L9 拖拽与吸附交互 ----------

  private drawL9Drag(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    if (frame.drag.phase !== "dragging" || !frame.drag.source) {
      return;
    }
    const { transform, floorLayout } = frame;
    const activeFloor = floorLayout.floor;
    const source = frame.drag.source;

    // 满额 K=2 时标记最早部署 AED 的待替换红色虚线框（跨楼层按其投影位置标记）
    if (
      source.kind === "new" &&
      frame.deployedAedIds.length >= frame.preset.budgetK &&
      frame.deployedAedIds.length > 0
    ) {
      const earliest = frame.nodeById.get(frame.deployedAedIds[0]);
      if (earliest) {
        const p = worldToScreen(earliest, transform);
        ctx.save();
        ctx.strokeStyle = T.color.accent.danger;
        ctx.lineWidth = T.stroke.base;
        ctx.setLineDash([4, 3]);
        const half = T.canvas.aedSymbolSize / 2 + 4;
        ctx.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
        ctx.restore();
      }
    }

    if (!frame.pointerOverCanvas || !frame.pointerScreen) {
      return;
    }
    const pointer = frame.pointerScreen;

    // 磁吸实线引导线（28px 内锁定最近候选点圆心）
    if (frame.drag.snapTargetId) {
      const target = frame.nodeById.get(frame.drag.snapTargetId);
      if (target && target.z === activeFloor) {
        const tp = worldToScreen(target, transform);
        ctx.save();
        ctx.strokeStyle = T.color.accent.aed;
        ctx.lineWidth = T.stroke.strong;
        ctx.beginPath();
        ctx.moveTo(pointer.x, pointer.y);
        ctx.lineTo(tp.x, tp.y);
        ctx.stroke();
        ctx.fillStyle = T.color.accent.aed;
        ctx.beginPath();
        ctx.arc(tp.x, tp.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 光标跟随的 AED 拖拽虚影
    let label = "A1";
    if (source.kind === "placed") {
      const idx = frame.deployedAedIds.indexOf(source.nodeId);
      label = `A${idx >= 0 ? idx + 1 : 1}`;
    } else if (frame.deployedAedIds.length < frame.preset.budgetK) {
      label = `A${frame.deployedAedIds.length + 1}`;
    }
    this.drawAedSymbol(ctx, pointer.x, pointer.y, {
      fill: T.color.accent.aed,
      alpha: 0.85,
      label,
    });

    // 满额替换：拖拽虚影外加 #B91C1C 虚线框 1.5px
    if (source.kind === "new" && frame.deployedAedIds.length >= frame.preset.budgetK) {
      const ghostHalf = T.canvas.aedSymbolSize / 2 + 5;
      ctx.save();
      ctx.strokeStyle = T.color.accent.danger;
      ctx.lineWidth = T.stroke.base;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(
        pointer.x - ghostHalf,
        pointer.y - ghostHalf,
        ghostHalf * 2,
        ghostHalf * 2,
      );
      ctx.restore();
    }
  }

  // ---------- L10 选中标注与路径读数 ----------

  private drawL10Callout(ctx: CanvasRenderingContext2D, frame: RenderFrame): void {
    if (!frame.selectedNodeId) {
      return;
    }
    if (frame.drag.phase === "dragging" && frame.degradation !== "normal") {
      // 轻量/极限降级期间暂停 L10 更新
      return;
    }
    const node = frame.nodeById.get(frame.selectedNodeId);
    if (!node || node.z !== frame.floorLayout.floor) {
      return;
    }
    const p = worldToScreen(node, frame.transform);
    const reading = frame.readingEvaluation ?? frame.evaluation;
    const state = stateOf(reading, node.nodeId);
    const secText = formatSec(state.responseSec);
    const modeLabel = "T_3D";
    const statusText = state.covered ? `${frame.tGoldenSec}s 达标` : `${frame.tGoldenSec}s 超时`;
    const statusColor = state.covered ? T.color.accent.optimal : T.color.accent.danger;

    const line1 = node.nodeId;
    const line2 = `${node.zone} · F${node.z}`;
    const line3 = `${modeLabel} ${secText}s · ${statusText}`;

    ctx.save();
    ctx.font = monoFont(T.font.size.sm, T.font.weight.bold);
    const w1 = ctx.measureText(line1).width;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.regular);
    const w2 = ctx.measureText(line2).width;
    const w3 = ctx.measureText(line3).width;
    const boxW = Math.max(w1, w2, w3) + 20;
    const boxH = 58;

    const dirX = p.x < frame.cssWidth / 2 ? 1 : -1;
    const dirY = p.y < frame.cssHeight / 2 ? 1 : -1;
    const elbow = { x: p.x + dirX * 26, y: p.y + dirY * 26 };
    let boxX = dirX > 0 ? elbow.x + 8 : elbow.x - 8 - boxW;
    let boxY = dirY > 0 ? elbow.y : elbow.y - boxH;
    boxX = clamp(boxX, 8, Math.max(8, frame.cssWidth - boxW - 8));
    boxY = clamp(boxY, 8, Math.max(8, frame.cssHeight - boxH - 8));

    // 45° 工程引线
    ctx.strokeStyle = T.color.accent.aed;
    ctx.lineWidth = T.stroke.hairline;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(elbow.x, elbow.y);
    const attachX = dirX > 0 ? boxX : boxX + boxW;
    const attachY = clamp(elbow.y, boxY + 10, boxY + boxH - 10);
    ctx.lineTo(attachX, attachY);
    ctx.stroke();

    // 标牌
    ctx.fillStyle = T.color.bg.surface;
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = T.color.accent.aed;
    ctx.lineWidth = T.stroke.hairline;
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
    ctx.fillStyle = T.color.accent.aed;
    ctx.fillRect(boxX, boxY, T.stroke.accentBar, boxH);

    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = T.color.ink.primary;
    ctx.font = monoFont(T.font.size.sm, T.font.weight.bold);
    ctx.fillText(line1, boxX + 12, boxY + 7);
    ctx.fillStyle = T.color.ink.secondary;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.regular);
    ctx.fillText(line2, boxX + 12, boxY + 24);
    ctx.fillStyle = statusColor;
    ctx.font = monoFont(T.font.size.xs, T.font.weight.semibold);
    ctx.fillText(line3, boxX + 12, boxY + 40);
    ctx.restore();
  }
}
