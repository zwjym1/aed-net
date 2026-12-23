import type { AedEdge, AedNode, AedPreset } from "../types/aed";

export interface WorldRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface BuildingShape {
  id: string;
  zone: string;
  label: string;
  kind: "teaching" | "building" | "complex" | "generic";
  rect: WorldRect;
  floors: number[];
}

export interface PlaygroundShape {
  id: string;
  label: string;
  rect: WorldRect;
  floors: number[];
}

export interface CourtyardShape {
  id: string;
  label: string;
  rect: WorldRect;
  floors: number[];
}

export interface WallSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface GateMark {
  edge: AedEdge;
  midpoint: { x: number; y: number };
  floor: number;
}

export interface StairDirection {
  toNodeId: string;
  toZ: number;
  costSec: number;
}

export interface StairConnection {
  node: AedNode;
  up: StairDirection | null;
  down: StairDirection | null;
}

export interface SameFloorEdge {
  src: AedNode;
  dst: AedNode;
  edge: AedEdge;
}

export interface ZoneFrame {
  zone: string;
  label: string;
  kind: "teaching" | "building" | "complex" | "generic" | "playground" | "courtyard";
  rect: WorldRect;
}

export interface FloorLayout {
  floor: number;
  nodes: AedNode[];
  zoneFrames: ZoneFrame[];
  buildings: BuildingShape[];
  playgrounds: PlaygroundShape[];
  courtyards: CourtyardShape[];
  walls: WallSegment[];
  gates: GateMark[];
  stairs: StairConnection[];
  edges: SameFloorEdge[];
}

export interface SiteLayout {
  bounds: WorldRect;
  wallBounds: WorldRect;
  viewBounds: WorldRect;
  floors: number[];
  defaultFloor: number;
  buildings: BuildingShape[];
  floorLayouts: Map<number, FloorLayout>;
}

const SITE_MARGIN = 38;

function boundsOf(nodes: readonly AedNode[]): WorldRect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x);
    maxY = Math.max(maxY, node.y);
  }
  return { minX, minY, maxX, maxY };
}

function expandRect(rect: WorldRect, marginX: number, marginY: number): WorldRect {
  return {
    minX: rect.minX - marginX,
    minY: rect.minY - marginY,
    maxX: rect.maxX + marginX,
    maxY: rect.maxY + marginY,
  };
}

function ensureMinSize(rect: WorldRect, minWidth: number, minHeight: number): WorldRect {
  let { minX, minY, maxX, maxY } = rect;
  const width = maxX - minX;
  const height = maxY - minY;
  if (width < minWidth) {
    const pad = (minWidth - width) / 2;
    minX -= pad;
    maxX += pad;
  }
  if (height < minHeight) {
    const pad = (minHeight - height) / 2;
    minY -= pad;
    maxY += pad;
  }
  return { minX, minY, maxX, maxY };
}

function uniqueSorted(values: Iterable<number>): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function splitLine(
  start: number,
  end: number,
  openings: Array<{ center: number; half: number }>,
): Array<[number, number]> {
  const sorted = [...openings].sort((a, b) => a.center - b.center);
  const segments: Array<[number, number]> = [];
  let cursor = start;
  for (const opening of sorted) {
    const from = Math.max(start, opening.center - opening.half);
    const to = Math.min(end, opening.center + opening.half);
    if (from > cursor) {
      segments.push([cursor, from]);
    }
    cursor = Math.max(cursor, to);
  }
  if (cursor < end) {
    segments.push([cursor, end]);
  }
  return segments;
}

interface OuterOpening {
  edge: "left" | "right" | "top" | "bottom";
  center: number;
  half: number;
}

function classifyZone(zone: string): BuildingShape["kind"] | "playground" | "courtyard" {
  if (/playground/i.test(zone)) {
    return "playground";
  }
  if (/courtyard/i.test(zone)) {
    return "courtyard";
  }
  if (/teaching/i.test(zone)) {
    return "teaching";
  }
  if (/^building[_ -]?/i.test(zone)) {
    return "building";
  }
  if (/^floor[_ -]?/i.test(zone) || /complex/i.test(zone)) {
    return "complex";
  }
  return "generic";
}

function buildingLabel(zone: string, kind: BuildingShape["kind"]): string {
  if (kind === "teaching") {
    return "教学楼";
  }
  if (kind === "complex") {
    return "综合体";
  }
  if (kind === "building") {
    const match = zone.match(/(\d+)/);
    return match ? `B${match[1]} 栋` : zone;
  }
  return zone;
}

export function buildSiteLayout(preset: AedPreset): SiteLayout {
  const nodeById = new Map<string, AedNode>();
  for (const node of preset.nodes) {
    nodeById.set(node.nodeId, node);
  }

  const bounds = boundsOf(preset.nodes);
  let wallBounds = expandRect(bounds, SITE_MARGIN, SITE_MARGIN);
  wallBounds = ensureMinSize(wallBounds, 120, 84);
  const viewBounds = expandRect(wallBounds, 6, 6);

  const zoneGroups = new Map<string, AedNode[]>();
  for (const node of preset.nodes) {
    const group = zoneGroups.get(node.zone);
    if (group) {
      group.push(node);
    } else {
      zoneGroups.set(node.zone, [node]);
    }
  }

  const buildings: BuildingShape[] = [];
  const playgrounds: PlaygroundShape[] = [];
  const courtyards: CourtyardShape[] = [];

  for (const [zone, nodes] of zoneGroups) {
    const kind = classifyZone(zone);
    const zoneBounds = boundsOf(nodes);
    const floors = uniqueSorted(nodes.map((node) => node.z));

    if (kind === "playground") {
      playgrounds.push({
        id: `playground:${zone}`,
        label: "操场",
        rect: expandRect(zoneBounds, 8, 9),
        floors,
      });
      continue;
    }
    if (kind === "courtyard") {
      courtyards.push({
        id: `courtyard:${zone}`,
        label: "庭院 · 入口",
        rect: expandRect(zoneBounds, 18, 14),
        floors,
      });
      continue;
    }

    const width = zoneBounds.maxX - zoneBounds.minX;
    const height = zoneBounds.maxY - zoneBounds.minY;
    const marginX = width < 1 ? 18 : 14;
    const marginY = height < 1 ? 18 : 16;
    buildings.push({
      id: `building:${zone}`,
      zone,
      label: buildingLabel(zone, kind),
      kind,
      rect: expandRect(zoneBounds, marginX, marginY),
      floors,
    });
  }

  // ---- 围墙：外圈 + 门禁边形成的分隔墙 ----
  const outerOpenings: OuterOpening[] = [];
  const courtyardNodes = preset.nodes.filter((node) => /courtyard/i.test(node.zone));
  for (const node of courtyardNodes) {
    const candidates: Array<{ edge: OuterOpening["edge"]; distance: number; center: number }> = [
      { edge: "left", distance: Math.abs(node.x - wallBounds.minX), center: node.y },
      { edge: "right", distance: Math.abs(wallBounds.maxX - node.x), center: node.y },
      { edge: "top", distance: Math.abs(node.y - wallBounds.minY), center: node.x },
      { edge: "bottom", distance: Math.abs(wallBounds.maxY - node.y), center: node.x },
    ];
    candidates.sort((a, b) => a.distance - b.distance);
    const nearest = candidates[0];
    if (nearest && nearest.distance <= 70) {
      outerOpenings.push({ edge: nearest.edge, center: nearest.center, half: 15 });
    }
  }

  const wallSegments: WallSegment[] = [];
  const openingsFor = (edge: OuterOpening["edge"]) =>
    outerOpenings
      .filter((opening) => opening.edge === edge)
      .map((opening) => ({ center: opening.center, half: opening.half }));

  for (const [from, to] of splitLine(wallBounds.minY, wallBounds.maxY, openingsFor("left"))) {
    wallSegments.push({ x1: wallBounds.minX, y1: from, x2: wallBounds.minX, y2: to });
  }
  for (const [from, to] of splitLine(wallBounds.minY, wallBounds.maxY, openingsFor("right"))) {
    wallSegments.push({ x1: wallBounds.maxX, y1: from, x2: wallBounds.maxX, y2: to });
  }
  for (const [from, to] of splitLine(wallBounds.minX, wallBounds.maxX, openingsFor("top"))) {
    wallSegments.push({ x1: from, y1: wallBounds.minY, x2: to, y2: wallBounds.minY });
  }
  for (const [from, to] of splitLine(wallBounds.minX, wallBounds.maxX, openingsFor("bottom"))) {
    wallSegments.push({ x1: from, y1: wallBounds.maxY, x2: to, y2: wallBounds.maxY });
  }

  const gateMarks: GateMark[] = [];
  for (const edge of preset.edges) {
    if (edge.kind !== "gate") {
      continue;
    }
    const src = nodeById.get(edge.src);
    const dst = nodeById.get(edge.dst);
    if (!src || !dst) {
      continue;
    }
    const midX = (src.x + dst.x) / 2;
    const midY = (src.y + dst.y) / 2;
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const length = Math.hypot(dx, dy) || 1;
    const perpX = -dy / length;
    const perpY = dx / length;

    if (Math.abs(perpX) >= Math.abs(perpY)) {
      // 分隔墙为水平方向
      const pieces = splitLine(wallBounds.minX, wallBounds.maxX, [{ center: midX, half: 15 }]);
      for (const [from, to] of pieces) {
        wallSegments.push({ x1: from, y1: midY, x2: to, y2: midY });
      }
    } else {
      // 分隔墙为垂直方向
      const pieces = splitLine(wallBounds.minY, wallBounds.maxY, [{ center: midY, half: 15 }]);
      for (const [from, to] of pieces) {
        wallSegments.push({ x1: midX, y1: from, x2: midX, y2: to });
      }
    }

    // 门禁边只记录在较低楼层端点上（数据里两端同层）
    gateMarks.push({
      edge,
      midpoint: { x: midX, y: midY },
      floor: src.z,
    });
  }

  const floors = uniqueSorted(preset.nodes.map((node) => node.z));
  const floorLayouts = new Map<number, FloorLayout>();

  for (const floor of floors) {
    const nodes = preset.nodes.filter((node) => node.z === floor);

    const stairs: StairConnection[] = [];
    for (const node of nodes) {
      const outgoing = preset.edges.filter((edge) => edge.src === node.nodeId);
      const upEdge = outgoing.find((edge) => edge.kind === "stair_up");
      const downEdge = outgoing.find((edge) => edge.kind === "stair_down");
      if (!upEdge && !downEdge) {
        continue;
      }
      const upDst = upEdge ? nodeById.get(upEdge.dst) : undefined;
      const downDst = downEdge ? nodeById.get(downEdge.dst) : undefined;
      stairs.push({
        node,
        up: upEdge && upDst
          ? { toNodeId: upEdge.dst, toZ: upDst.z, costSec: upEdge.costSec }
          : null,
        down: downEdge && downDst
          ? { toNodeId: downEdge.dst, toZ: downDst.z, costSec: downEdge.costSec }
          : null,
      });
    }

    const seenEdgeKeys = new Set<string>();
    const edges: SameFloorEdge[] = [];
    for (const edge of preset.edges) {
      if (edge.kind === "stair_up" || edge.kind === "stair_down") {
        continue;
      }
      const src = nodeById.get(edge.src);
      const dst = nodeById.get(edge.dst);
      if (!src || !dst || src.z !== floor || dst.z !== floor) {
        continue;
      }
      const key = `${[edge.src, edge.dst].sort().join("|")}::${edge.kind}`;
      if (seenEdgeKeys.has(key)) {
        continue;
      }
      seenEdgeKeys.add(key);
      edges.push({ src, dst, edge });
    }

    const floorZoneGroups = new Map<string, AedNode[]>();
    for (const node of nodes) {
      const group = floorZoneGroups.get(node.zone);
      if (group) {
        group.push(node);
      } else {
        floorZoneGroups.set(node.zone, [node]);
      }
    }
    const zoneFrames: ZoneFrame[] = [];
    for (const [zone, zoneNodes] of floorZoneGroups) {
      const kind = classifyZone(zone);
      const zoneBounds = boundsOf(zoneNodes);
      const width = zoneBounds.maxX - zoneBounds.minX;
      const height = zoneBounds.maxY - zoneBounds.minY;
      let rect: WorldRect;
      if (kind === "playground") {
        rect = expandRect(zoneBounds, 8, 9);
      } else if (kind === "courtyard") {
        rect = expandRect(zoneBounds, 18, 14);
      } else {
        rect = expandRect(zoneBounds, width < 1 ? 18 : 14, height < 1 ? 18 : 16);
      }
      zoneFrames.push({ zone, label: zone.toUpperCase(), kind, rect });
    }

    floorLayouts.set(floor, {
      floor,
      nodes,
      zoneFrames,
      buildings: buildings.filter((shape) => shape.floors.includes(floor)),
      playgrounds: playgrounds.filter((shape) => shape.floors.includes(floor)),
      courtyards: courtyards.filter((shape) => shape.floors.includes(floor)),
      walls: wallSegments,
      gates: gateMarks.filter((mark) => mark.floor === floor),
      stairs,
      edges,
    });
  }

  const defaultFloor = floors.includes(1) ? 1 : floors[0] ?? 1;

  return {
    bounds,
    wallBounds,
    viewBounds,
    floors,
    defaultFloor,
    buildings,
    floorLayouts,
  };
}
