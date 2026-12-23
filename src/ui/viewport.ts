import type { AedNode } from "../types/aed";

export interface Point {
  x: number;
  y: number;
}

export interface ViewTransform {
  /** CSS pixels per world meter */
  scale: number;
  /** CSS pixel offset of world origin */
  panX: number;
  panY: number;
}

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ClientRectLike {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CanvasMetrics {
  cssWidth: number;
  cssHeight: number;
  dpr: number;
  backingWidth: number;
  backingHeight: number;
}

/** world -> canvas CSS px */
export function worldToScreen(point: Point, transform: ViewTransform): Point {
  return {
    x: point.x * transform.scale + transform.panX,
    y: point.y * transform.scale + transform.panY,
  };
}

/** canvas CSS px -> world */
export function screenToWorld(point: Point, transform: ViewTransform): Point {
  return {
    x: (point.x - transform.panX) / transform.scale,
    y: (point.y - transform.panY) / transform.scale,
  };
}

/**
 * clientX/Y -> canvas CSS px。
 * 同时考虑 canvas 的 CSS 盒尺寸与布局尺寸可能不同（例如被 CSS 缩放），
 * 与 DPR 无关：DPR 只作用于 backing store。
 */
export function clientToScreen(
  clientX: number,
  clientY: number,
  rect: ClientRectLike,
  cssWidth: number,
  cssHeight: number,
): Point {
  const scaleX = rect.width > 0 ? cssWidth / rect.width : 1;
  const scaleY = rect.height > 0 ? cssHeight / rect.height : 1;
  return {
    x: (clientX - rect.left) * scaleX,
    y: (clientY - rect.top) * scaleY,
  };
}

/** canvas CSS px -> clientX/Y，clientToScreen 的严格逆变换 */
export function screenToClient(
  point: Point,
  rect: ClientRectLike,
  cssWidth: number,
  cssHeight: number,
): Point {
  const scaleX = cssWidth > 0 ? rect.width / cssWidth : 1;
  const scaleY = cssHeight > 0 ? rect.height / cssHeight : 1;
  return {
    x: rect.left + point.x * scaleX,
    y: rect.top + point.y * scaleY,
  };
}

export function clientToWorld(
  clientX: number,
  clientY: number,
  rect: ClientRectLike,
  cssWidth: number,
  cssHeight: number,
  transform: ViewTransform,
): Point {
  return screenToWorld(
    clientToScreen(clientX, clientY, rect, cssWidth, cssHeight),
    transform,
  );
}

export function worldToClient(
  point: Point,
  rect: ClientRectLike,
  cssWidth: number,
  cssHeight: number,
  transform: ViewTransform,
): Point {
  return screenToClient(
    worldToScreen(point, transform),
    rect,
    cssWidth,
    cssHeight,
  );
}

export function fitTransform(
  bounds: WorldBounds,
  cssWidth: number,
  cssHeight: number,
  paddingPx: number,
): ViewTransform {
  const worldWidth = Math.max(1e-6, bounds.maxX - bounds.minX);
  const worldHeight = Math.max(1e-6, bounds.maxY - bounds.minY);
  const availableWidth = Math.max(1, cssWidth - paddingPx * 2);
  const availableHeight = Math.max(1, cssHeight - paddingPx * 2);
  const scale = Math.min(availableWidth / worldWidth, availableHeight / worldHeight);
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const panX = (cssWidth - worldWidth * safeScale) / 2 - bounds.minX * safeScale;
  const panY = (cssHeight - worldHeight * safeScale) / 2 - bounds.minY * safeScale;
  return { scale: safeScale, panX, panY };
}

/** 以屏幕上某个锚点为中心缩放，保持锚点下的世界坐标不动。 */
export function zoomAt(
  transform: ViewTransform,
  anchorScreen: Point,
  factor: number,
  minScale: number,
  maxScale: number,
): ViewTransform {
  const nextScale = Math.min(maxScale, Math.max(minScale, transform.scale * factor));
  if (nextScale === transform.scale) {
    return transform;
  }
  const worldAnchor = screenToWorld(anchorScreen, transform);
  return {
    scale: nextScale,
    panX: anchorScreen.x - worldAnchor.x * nextScale,
    panY: anchorScreen.y - worldAnchor.y * nextScale,
  };
}

export function panBy(transform: ViewTransform, dx: number, dy: number): ViewTransform {
  return {
    scale: transform.scale,
    panX: transform.panX + dx,
    panY: transform.panY + dy,
  };
}

/** 高分屏 backing store 尺寸：canvas 位图 = CSS 尺寸 × DPR。 */
export function computeCanvasMetrics(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
): CanvasMetrics {
  const safeWidth = Math.max(1, cssWidth);
  const safeHeight = Math.max(1, cssHeight);
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return {
    cssWidth: safeWidth,
    cssHeight: safeHeight,
    dpr: ratio,
    backingWidth: Math.max(1, Math.round(safeWidth * ratio)),
    backingHeight: Math.max(1, Math.round(safeHeight * ratio)),
  };
}

/** 命中当前楼层最近的节点（按屏幕像素半径判定）。 */
export function pickNearestNode(
  world: Point,
  nodes: readonly AedNode[],
  scale: number,
  maxScreenPx: number,
): AedNode | null {
  let best: AedNode | null = null;
  let bestScreenDist = maxScreenPx;
  for (const node of nodes) {
    const screenDist = Math.hypot(node.x - world.x, node.y - world.y) * scale;
    if (screenDist <= bestScreenDist) {
      best = node;
      bestScreenDist = screenDist;
    }
  }
  return best;
}

/** 吸附：最近的可放置候选点（不受距离阈值限制，始终给出最近者）。 */
export function pickNearestCandidate(
  world: Point,
  nodes: readonly AedNode[],
): AedNode | null {
  let best: AedNode | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    if (!node.canPlace) {
      continue;
    }
    const dx = node.x - world.x;
    const dy = node.y - world.y;
    const distSq = dx * dx + dy * dy;
    if (distSq < bestDistSq) {
      best = node;
      bestDistSq = distSq;
    }
  }
  return best;
}

/**
 * 磁吸：仅在屏幕半径 snapRadiusPx（28px）内选择最近的 canPlace 候选点。
 * 超出半径返回 null，松手时按取消处理。
 */
export function pickSnapCandidate(
  world: Point,
  nodes: readonly AedNode[],
  scale: number,
  snapRadiusPx: number,
): AedNode | null {
  let best: AedNode | null = null;
  let bestScreenDist = snapRadiusPx;
  for (const node of nodes) {
    if (!node.canPlace) {
      continue;
    }
    const screenDist = Math.hypot(node.x - world.x, node.y - world.y) * scale;
    if (screenDist <= bestScreenDist) {
      best = node;
      bestScreenDist = screenDist;
    }
  }
  return best;
}
