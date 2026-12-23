import * as THREE from "three";
import type { BuildingCategory, CampusGraph, CampusGraphNode, CompiledBuilding } from "../kernel/campusGraph";
import type { BuildingDetailMeta, DetailedDoorPoint } from "../kernel/campusDistricts";

export type GeometryBucket = "solid" | "glass" | "interior";

export interface BucketBuffer {
  positions: number[];
  normals: number[];
  colors: number[];
}

export type BucketBuffers = Record<GeometryBucket, BucketBuffer>;

export interface BuildingPickRange {
  bucket: GeometryBucket;
  startFace: number;
  endFace: number;
  buildingId: string;
}

export interface ScenePoint {
  x: number;
  z: number;
}

export interface DetailedBuildingInput {
  building: CompiledBuilding;
  detail: BuildingDetailMeta;
  ringXZ: ScenePoint[];
  centerX: number;
  centerZ: number;
  door: DetailedDoorPoint | null;
  doorEdgeIndex: number;
  doorT: number;
  baseY: number;
  axisA: ScenePoint;
  axisB: ScenePoint;
  axisMid: ScenePoint;
  doorScene: ScenePoint | null;
}

type VisualCategory = "teaching" | "dormitory" | "canteen" | "sports" | "other";

interface DetailPalette {
  wall: number;
  wallAlt: number;
  band: number;
  plinth: number;
  glass: number;
  glassFrame: number;
  roof: number;
  parapet: number;
  interiorFloor: number;
  interiorCorridor: number;
  interiorWall: number;
  interiorCeiling: number;
  stair: number;
  stairEdge: number;
  centerline: number;
  doorFrame: number;
}

const PALETTES: Record<VisualCategory, DetailPalette> = {
  teaching: {
    wall: 0xe8edf2,
    wallAlt: 0xdbe4ec,
    band: 0xf7f9fb,
    plinth: 0x9aa3ab,
    glass: 0x6f95b3,
    glassFrame: 0x4b5a66,
    roof: 0xaebccb,
    parapet: 0xc9d4df,
    interiorFloor: 0xd9d2c3,
    interiorCorridor: 0xece5d7,
    interiorWall: 0xf1eee6,
    interiorCeiling: 0xf5f3ec,
    stair: 0xbfb6a7,
    stairEdge: 0x9e9587,
    centerline: 0xd7a63b,
    doorFrame: 0x5d5147,
  },
  dormitory: {
    wall: 0xf2dfc8,
    wallAlt: 0xead2b6,
    band: 0xfbf3e7,
    plinth: 0xa58c72,
    glass: 0x7f9bb0,
    glassFrame: 0x6a5a4a,
    roof: 0xc9a683,
    parapet: 0xe0c4a4,
    interiorFloor: 0xd8cfc0,
    interiorCorridor: 0xece3d2,
    interiorWall: 0xf4efe4,
    interiorCeiling: 0xf7f3ea,
    stair: 0xbdb3a2,
    stairEdge: 0x9c917e,
    centerline: 0xd7a63b,
    doorFrame: 0x6b5846,
  },
  canteen: {
    wall: 0xf3d3c4,
    wallAlt: 0xecc0ad,
    band: 0xfdf0e9,
    plinth: 0x9d7565,
    glass: 0x82a7ba,
    glassFrame: 0x6f5548,
    roof: 0xd59b84,
    parapet: 0xe8b7a3,
    interiorFloor: 0xdcd0bf,
    interiorCorridor: 0xefe3d1,
    interiorWall: 0xf6ede2,
    interiorCeiling: 0xfaf3ea,
    stair: 0xc0b4a1,
    stairEdge: 0x9c8f7b,
    centerline: 0xd7a63b,
    doorFrame: 0x6b4f41,
  },
  sports: {
    wall: 0xd7ead5,
    wallAlt: 0xc7dfc5,
    band: 0xeef8ed,
    plinth: 0x7f9b83,
    glass: 0x74a3a8,
    glassFrame: 0x4f6663,
    roof: 0x94bf9d,
    parapet: 0xb4d3ba,
    interiorFloor: 0xd5d3c2,
    interiorCorridor: 0xe9e6d3,
    interiorWall: 0xf0f2e8,
    interiorCeiling: 0xf4f6ee,
    stair: 0xb9b7a5,
    stairEdge: 0x969481,
    centerline: 0xd7a63b,
    doorFrame: 0x4e5f52,
  },
  other: {
    wall: 0xe4e0d7,
    wallAlt: 0xd9d4c8,
    band: 0xf4f1e9,
    plinth: 0x999386,
    glass: 0x8b9ba5,
    glassFrame: 0x5f5a51,
    roof: 0xc0bbaf,
    parapet: 0xd6d1c5,
    interiorFloor: 0xd5d0c4,
    interiorCorridor: 0xe9e4d8,
    interiorWall: 0xf1eee7,
    interiorCeiling: 0xf6f4ee,
    stair: 0xbbb5a7,
    stairEdge: 0x999284,
    centerline: 0xd7a63b,
    doorFrame: 0x5d574e,
  },
};

export function visualCategoryOf(category: BuildingCategory): VisualCategory {
  if (category === "teaching" || category === "library") {
    return "teaching";
  }
  if (category === "dormitory") {
    return "dormitory";
  }
  if (category === "canteen") {
    return "canteen";
  }
  if (category === "sports") {
    return "sports";
  }
  return "other";
}

export function createBucketBuffers(): BucketBuffers {
  return {
    solid: { positions: [], normals: [], colors: [] },
    glass: { positions: [], normals: [], colors: [] },
    interior: { positions: [], normals: [], colors: [] },
  };
}

const SUN_LEN = Math.hypot(0.45, 0.72, 0.35);
const SUN_X = 0.45 / SUN_LEN;
const SUN_Y = 0.72 / SUN_LEN;
const SUN_Z = 0.35 / SUN_LEN;

export function pushVertex(
  buffer: BucketBuffer,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  color: THREE.Color,
): void {
  // 预烘焙方向光 + 环境光遮蔽到顶点色，避免软件渲染下逐像素光照开销。
  const shade = 0.58 + 0.48 * Math.max(0, nx * SUN_X + ny * SUN_Y + nz * SUN_Z);
  buffer.positions.push(x, y, z);
  buffer.normals.push(nx, ny, nz);
  buffer.colors.push(color.r * shade, color.g * shade, color.b * shade);
}

export function pushVerticalQuad(
  buffer: BucketBuffer,
  a: ScenePoint,
  b: ScenePoint,
  y0: number,
  y1: number,
  nx: number,
  nz: number,
  color: THREE.Color,
  offset = 0,
): void {
  const ox = nx * offset;
  const oz = nz * offset;
  pushVertex(buffer, a.x + ox, y0, a.z + oz, nx, 0, nz, color);
  pushVertex(buffer, b.x + ox, y0, b.z + oz, nx, 0, nz, color);
  pushVertex(buffer, b.x + ox, y1, b.z + oz, nx, 0, nz, color);
  pushVertex(buffer, a.x + ox, y0, a.z + oz, nx, 0, nz, color);
  pushVertex(buffer, b.x + ox, y1, b.z + oz, nx, 0, nz, color);
  pushVertex(buffer, a.x + ox, y1, a.z + oz, nx, 0, nz, color);
}

function pushFlatQuad(
  buffer: BucketBuffer,
  a: ScenePoint,
  b: ScenePoint,
  c: ScenePoint,
  d: ScenePoint,
  y: number,
  color: THREE.Color,
  normalY = 1,
): void {
  pushVertex(buffer, a.x, y, a.z, 0, normalY, 0, color);
  pushVertex(buffer, b.x, y, b.z, 0, normalY, 0, color);
  pushVertex(buffer, c.x, y, c.z, 0, normalY, 0, color);
  pushVertex(buffer, a.x, y, a.z, 0, normalY, 0, color);
  pushVertex(buffer, c.x, y, c.z, 0, normalY, 0, color);
  pushVertex(buffer, d.x, y, d.z, 0, normalY, 0, color);
}

function appendOrientedBox(
  buffer: BucketBuffer,
  cx: number,
  cz: number,
  ux: number,
  uz: number,
  vx: number,
  vz: number,
  halfU: number,
  halfV: number,
  y0: number,
  y1: number,
  color: THREE.Color,
  skipBottom = false,
): void {
  const p = (su: number, sv: number, y: number) => ({
    x: cx + ux * halfU * su + vx * halfV * sv,
    z: cz + uz * halfU * su + vz * halfV * sv,
    y,
  });
  const p00 = p(-1, -1, y0);
  const p10 = p(1, -1, y0);
  const p11 = p(1, 1, y0);
  const p01 = p(-1, 1, y0);
  const q00 = p(-1, -1, y1);
  const q10 = p(1, -1, y1);
  const q11 = p(1, 1, y1);
  const q01 = p(-1, 1, y1);
  const tri = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    c: { x: number; y: number; z: number },
    nx: number,
    ny: number,
    nz: number,
  ) => {
    pushVertex(buffer, a.x, a.y, a.z, nx, ny, nz, color);
    pushVertex(buffer, b.x, b.y, b.z, nx, ny, nz, color);
    pushVertex(buffer, c.x, c.y, c.z, nx, ny, nz, color);
  };
  const quad = (
    a: { x: number; y: number; z: number },
    b: { x: number; y: number; z: number },
    c: { x: number; y: number; z: number },
    d: { x: number; y: number; z: number },
    nx: number,
    ny: number,
    nz: number,
  ) => {
    tri(a, b, c, nx, ny, nz);
    tri(a, c, d, nx, ny, nz);
  };
  // top
  quad(q00, q10, q11, q01, 0, 1, 0);
  // bottom
  if (!skipBottom) {
    quad(p00, p01, p11, p10, 0, -1, 0);
  }
  // -v side
  quad(p00, q00, q10, p10, -vx, 0, -vz);
  // +v side
  quad(p11, q11, q01, p01, vx, 0, vz);
  // -u side
  quad(p01, q01, q00, p00, -ux, 0, -uz);
  // +u side
  quad(p10, q10, q11, p11, ux, 0, uz);
}

function pointInRing2D(p: ScenePoint, ring: ScenePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i].x;
    const zi = ring[i].z;
    const xj = ring[j].x;
    const zj = ring[j].z;
    if (zi > p.z !== zj > p.z && p.x < ((xj - xi) * (p.z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

interface StairRect {
  center: ScenePoint;
  ux: number;
  uz: number;
  vx: number;
  vz: number;
  halfU: number;
  halfV: number;
}

function makeStairRect(
  center: ScenePoint,
  ux: number,
  uz: number,
  vx: number,
  vz: number,
  ringXZ: ScenePoint[],
  extent: number,
): StairRect {
  let halfU = Math.min(1.9, Math.max(0.7, extent * 0.12));
  let halfV = 1.25;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const corners: ScenePoint[] = [
      { x: center.x - ux * halfU - vx * halfV, z: center.z - uz * halfU - vz * halfV },
      { x: center.x + ux * halfU - vx * halfV, z: center.z + uz * halfU - vz * halfV },
      { x: center.x + ux * halfU + vx * halfV, z: center.z + uz * halfU + vz * halfV },
      { x: center.x - ux * halfU + vx * halfV, z: center.z - uz * halfU + vz * halfV },
    ];
    if (corners.every((corner) => pointInRing2D(corner, ringXZ))) {
      return { center, ux, uz, vx, vz, halfU, halfV };
    }
    halfU *= 0.78;
    halfV *= 0.78;
  }
  return { center, ux, uz, vx, vz, halfU, halfV };
}

function rectCorners(rect: StairRect, center: ScenePoint = rect.center): ScenePoint[] {
  return [
    {
      x: center.x - rect.ux * rect.halfU - rect.vx * rect.halfV,
      z: center.z - rect.uz * rect.halfU - rect.vz * rect.halfV,
    },
    {
      x: center.x + rect.ux * rect.halfU - rect.vx * rect.halfV,
      z: center.z + rect.uz * rect.halfU - rect.vz * rect.halfV,
    },
    {
      x: center.x + rect.ux * rect.halfU + rect.vx * rect.halfV,
      z: center.z + rect.uz * rect.halfU + rect.vz * rect.halfV,
    },
    {
      x: center.x - rect.ux * rect.halfU + rect.vx * rect.halfV,
      z: center.z - rect.uz * rect.halfU + rect.vz * rect.halfV,
    },
  ];
}

function appendShapeSlab(
  buffer: BucketBuffer,
  ringXZ: ScenePoint[],
  holes: StairRect[],
  y: number,
  color: THREE.Color,
  normalY: number,
): void {
  const shape = new THREE.Shape(ringXZ.map((point) => new THREE.Vector2(point.x, -point.z)));
  for (const hole of holes) {
    const corners = rectCorners(hole);
    const path = new THREE.Path(corners.map((point) => new THREE.Vector2(point.x, -point.z)));
    shape.holes.push(path);
  }
  let geometry: THREE.BufferGeometry;
  try {
    geometry = new THREE.ShapeGeometry(shape);
  } catch {
    return;
  }
  const positions = geometry.getAttribute("position");
  if (!positions || positions.count < 3) {
    geometry.dispose();
    return;
  }
  const index = geometry.getIndex();
  const count = index ? index.count : positions.count;
  for (let i = 0; i < count; i += 3) {
    const ids = [0, 1, 2].map((k) => (index ? index.getX(i + k) : i + k));
    let pts = ids.map((id) => ({
      x: positions.getX(id),
      z: -positions.getY(id),
    }));
    // ShapeGeometry 在旋转前法线朝 +z；投影到 XZ 后按 normalY 统一绕序与法线。
    const crossY =
      (pts[1].z - pts[0].z) * (pts[2].x - pts[0].x) - (pts[1].x - pts[0].x) * (pts[2].z - pts[0].z);
    if ((normalY > 0 && crossY < 0) || (normalY < 0 && crossY > 0)) {
      pts = [pts[0], pts[2], pts[1]];
    }
    for (const point of pts) {
      pushVertex(buffer, point.x, y, point.z, 0, normalY, 0, color);
    }
  }
  geometry.dispose();
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash);
}

function corridorAxisPoint(
  axisA: ScenePoint,
  dirX: number,
  dirZ: number,
  distance: number,
  offset: number,
  perpX: number,
  perpZ: number,
): ScenePoint {
  return {
    x: axisA.x + dirX * distance + perpX * offset,
    z: axisA.z + dirZ * distance + perpZ * offset,
  };
}

export function appendDetailedBuilding(
  buffers: BucketBuffers,
  ranges: BuildingPickRange[],
  graph: CampusGraph,
  input: DetailedBuildingInput,
  interiorOnly = false,
): void {
  const { building, detail, ringXZ, centerX, centerZ, door, doorEdgeIndex, doorT, baseY } = input;
  if (ringXZ.length < 3) {
    return;
  }
  const visual = visualCategoryOf(building.category);
  const palette = PALETTES[visual];
  const c = (hex: number) => new THREE.Color(hex);
  const wall = c(palette.wall);
  const wallAlt = c(palette.wallAlt);
  const band = c(palette.band);
  const plinth = c(palette.plinth);
  const glass = c(palette.glass);
  const glassFrame = c(palette.glassFrame);
  const roof = c(palette.roof);
  const parapet = c(palette.parapet);
  const interiorFloor = c(palette.interiorFloor).multiplyScalar(0.86);
  const interiorCorridor = c(palette.interiorCorridor).multiplyScalar(0.88);
  const interiorWall = c(palette.interiorWall);
  const interiorCeiling = c(palette.interiorCeiling);
  const stairColor = c(palette.stair).multiplyScalar(0.86);
  const stairEdge = c(palette.stairEdge).multiplyScalar(0.76);
  const centerline = c(palette.centerline);
  const doorFrame = c(palette.doorFrame);
  const roomDoor = new THREE.Color(0x6d5a48);
  const roomDoorAlt = new THREE.Color(0x466c88);
  const dado = interiorWall.clone().multiplyScalar(0.9).lerp(new THREE.Color(0x9aa3a4), 0.22);

  const levels = detail.levels;
  const floorH = detail.floorHeightM;
  const totalH = levels * floorH;
  const roofY = baseY + totalH;

  const startFaces: Record<GeometryBucket, number> = {
    solid: buffers.solid.positions.length / 9,
    glass: buffers.glass.positions.length / 9,
    interior: buffers.interior.positions.length / 9,
  };

  if (!interiorOnly) {
    // ---------- 1. 立面：楼层分带 + 窗带 + 门洞真实开洞 ----------
    for (let i = 0; i < ringXZ.length; i += 1) {
      const a = ringXZ[i];
      const b = ringXZ[(i + 1) % ringXZ.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) {
        continue;
      }
      let nx = -dz / len;
      let nz = dx / len;
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      if (nx * (midX - centerX) + nz * (midZ - centerZ) < 0) {
        nx = -nx;
        nz = -nz;
      }
      const at = (t: number): ScenePoint => ({
        x: a.x + dx * t,
        z: a.z + dz * t,
      });
      const hasDoor = door !== null && i === doorEdgeIndex && len > 1.2;
      const doorWidthM = Math.min(2.6, Math.max(1.8, len * 0.22));
      const doorHalfT = hasDoor ? Math.min(0.42, doorWidthM / 2 / len) : 0;
      const t0 = hasDoor ? Math.max(0.04, doorT - doorHalfT) : 0;
      const t1 = hasDoor ? Math.min(0.96, doorT + doorHalfT) : 0;
      const doorTop = baseY + Math.min(floorH * 0.78, 3.0);
      const hasWindows = len >= 3.2;

      const addWindowBand = (from: ScenePoint, to: ScenePoint, floorIndex: number): void => {
        if (!hasWindows) {
          return;
        }
        const y0 = baseY + floorIndex * floorH;
        const winY0 = y0 + floorH * 0.34;
        const winY1 = y0 + floorH * 0.7;
        const spanLen = Math.hypot(to.x - from.x, to.z - from.z);
        if (spanLen < 2.2) {
          return;
        }
        const glassFrom: ScenePoint = {
          x: from.x + (to.x - from.x) * 0.06 + nx * 0.05,
          z: from.z + (to.z - from.z) * 0.06 + nz * 0.05,
        };
        const glassTo: ScenePoint = {
          x: from.x + (to.x - from.x) * 0.94 + nx * 0.05,
          z: from.z + (to.z - from.z) * 0.94 + nz * 0.05,
        };
        pushVerticalQuad(buffers.glass, glassFrom, glassTo, winY0, winY1, nx, nz, glass, 0);
        // 窗下压条（窗带分带）
        pushVerticalQuad(buffers.solid, glassFrom, glassTo, winY0 - 0.14, winY0, nx, nz, glassFrame, 0.07);
        // 长立面加一根竖向分隔，控制三角面数量
        if (spanLen > 16) {
          const tt = 0.5;
          const mx = from.x + (to.x - from.x) * tt + nx * 0.075;
          const mz = from.z + (to.z - from.z) * tt + nz * 0.075;
          const half = 0.05;
          pushVerticalQuad(
            buffers.solid,
            { x: mx - ((to.x - from.x) * half) / spanLen, z: mz - ((to.z - from.z) * half) / spanLen },
            { x: mx + ((to.x - from.x) * half) / spanLen, z: mz + ((to.z - from.z) * half) / spanLen },
            winY0,
            winY1,
            nx,
            nz,
            glassFrame,
            0,
          );
        }
      };

      const addWallSegment = (from: ScenePoint, to: ScenePoint, floorIndex: number): void => {
        const y0 = baseY + floorIndex * floorH;
        const y1 = y0 + floorH;
        pushVerticalQuad(buffers.solid, from, to, y0, y1, nx, nz, floorIndex % 2 === 0 ? wall : wallAlt, 0);
        addWindowBand(from, to, floorIndex);
      };

      for (let floorIndex = 0; floorIndex < levels; floorIndex += 1) {
        const y0 = baseY + floorIndex * floorH;
        // 楼层分带（腰线）
        if (floorIndex > 0) {
          pushVerticalQuad(buffers.solid, a, b, y0 - 0.14, y0 + 0.16, nx, nz, band, 0.16);
        }
        if (floorIndex === 0) {
          pushVerticalQuad(buffers.solid, a, b, baseY - 0.02, baseY + 0.45, nx, nz, plinth, 0.1);
        }
        if (floorIndex === 0 && hasDoor) {
          const leftA = a;
          const leftB = at(t0);
          const rightA = at(t1);
          const rightB = b;
          if (t0 > 0.005) {
            addWallSegment(leftA, leftB, floorIndex);
          }
          if (t1 < 0.995) {
            addWallSegment(rightA, rightB, floorIndex);
          }
          // 门洞上方墙体
          if (doorTop < y0 + floorH - 0.02) {
            pushVerticalQuad(buffers.solid, at(t0), at(t1), doorTop, y0 + floorH, nx, nz, wall, 0);
          }
          // 门框（左右立柱 + 门楣）
          const frameOffset = 0.14;
          const postT = 0.1 / Math.max(0.1, len);
          pushVerticalQuad(
            buffers.solid,
            at(Math.max(0, t0 - postT)),
            at(t0),
            baseY,
            doorTop + 0.16,
            nx,
            nz,
            doorFrame,
            frameOffset,
          );
          pushVerticalQuad(
            buffers.solid,
            at(t1),
            at(Math.min(1, t1 + postT)),
            baseY,
            doorTop + 0.16,
            nx,
            nz,
            doorFrame,
            frameOffset,
          );
          pushVerticalQuad(
            buffers.solid,
            at(t0),
            at(t1),
            doorTop,
            doorTop + 0.16,
            nx,
            nz,
            doorFrame,
            frameOffset,
          );
          // 门洞内退侧壁与门槛，让开洞有厚度
          const sideDepth = 0.28;
          pushFlatQuad(
            buffers.solid,
            {
              x: a.x + dx * t0,
              z: a.z + dz * t0,
            },
            {
              x: a.x + dx * t1,
              z: a.z + dz * t1,
            },
            {
              x: a.x + dx * t1 - nx * sideDepth,
              z: a.z + dz * t1 - nz * sideDepth,
            },
            {
              x: a.x + dx * t0 - nx * sideDepth,
              z: a.z + dz * t0 - nz * sideDepth,
            },
            baseY + 0.03,
            plinth,
            1,
          );
        } else {
          addWallSegment(a, b, floorIndex);
        }
      }
    }

    // ---------- 2. 屋顶 + 女儿墙 + 屋顶设备 ----------
    appendShapeSlab(buffers.solid, ringXZ, [], roofY + 0.02, roof, 1);
    for (let i = 0; i < ringXZ.length; i += 1) {
      const a = ringXZ[i];
      const b = ringXZ[(i + 1) % ringXZ.length];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 0.05) {
        continue;
      }
      let nx = -dz / len;
      let nz = dx / len;
      if (nx * ((a.x + b.x) / 2 - centerX) + nz * ((a.z + b.z) / 2 - centerZ) < 0) {
        nx = -nx;
        nz = -nz;
      }
      pushVerticalQuad(buffers.solid, a, b, roofY, roofY + 0.6, nx, nz, parapet, 0);
    }
    const roofHash = hashString(building.id);
    if (building.areaM2 > 180) {
      const ux = 1;
      const uz = 0;
      const vx = 0;
      const vz = 1;
      const bulkX = centerX + ((roofHash % 9) - 4) * 0.8;
      const bulkZ = centerZ + (((roofHash >> 4) % 9) - 4) * 0.8;
      if (pointInRing2D({ x: bulkX, z: bulkZ }, ringXZ)) {
        appendOrientedBox(buffers.solid, bulkX, bulkZ, ux, uz, vx, vz, 1.7, 1.5, roofY, roofY + 2.1, wallAlt);
      }
      const acCount = building.areaM2 > 1500 ? 2 : 1;
      for (let k = 0; k < acCount; k += 1) {
        const ax = centerX + (((roofHash >> (8 + k * 3)) % 11) - 5) * 0.7;
        const az = centerZ + (((roofHash >> (12 + k * 3)) % 11) - 5) * 0.7;
        if (pointInRing2D({ x: ax, z: az }, ringXZ)) {
          appendOrientedBox(buffers.solid, ax, az, ux, uz, vx, vz, 0.8, 0.6, roofY, roofY + 0.8, band);
        }
      }
    }
  }

  // ---------- 3. 室内：楼板/吊顶/走廊/楼梯 ----------
  const sceneA = input.axisA;
  const sceneB = input.axisB;
  const sceneMid = input.axisMid;
  void sceneMid;
  void graph;
  const axisDx = sceneB.x - sceneA.x;
  const axisDz = sceneB.z - sceneA.z;
  const axisLen = Math.hypot(axisDx, axisDz);
  if (axisLen < 0.6) {
    recordRanges(ranges, building.id, startFaces, buffers);
    return;
  }
  const ux = axisDx / axisLen;
  const uz = axisDz / axisLen;
  const vx = -uz;
  const vz = ux;
  const stairA = makeStairRect(sceneA, ux, uz, vx, vz, ringXZ, axisLen);
  const stairB = makeStairRect(sceneB, -ux, -uz, -vx, -vz, ringXZ, axisLen);
  const stairRects = [stairA, stairB];

  for (let floorIndex = 0; floorIndex < levels; floorIndex += 1) {
    const floorY = baseY + floorIndex * floorH;
    const slabY = floorY + 0.02;
    appendShapeSlab(buffers.interior, ringXZ, stairRects, slabY, interiorFloor, 1);

    // 走廊地面与中轴线
    const halfCorridor = 1.15;
    const corridorA1 = corridorAxisPoint(sceneA, ux, uz, 0, halfCorridor, vx, vz);
    const corridorA2 = corridorAxisPoint(sceneA, ux, uz, 0, -halfCorridor, vx, vz);
    const corridorB1 = corridorAxisPoint(sceneA, ux, uz, axisLen, halfCorridor, vx, vz);
    const corridorB2 = corridorAxisPoint(sceneA, ux, uz, axisLen, -halfCorridor, vx, vz);
    pushFlatQuad(
      buffers.interior,
      corridorA1,
      corridorB1,
      corridorB2,
      corridorA2,
      slabY + 0.012,
      interiorCorridor,
      1,
    );
    const lineHalf = 0.07;
    pushFlatQuad(
      buffers.interior,
      corridorAxisPoint(sceneA, ux, uz, 0, lineHalf, vx, vz),
      corridorAxisPoint(sceneA, ux, uz, axisLen, lineHalf, vx, vz),
      corridorAxisPoint(sceneA, ux, uz, axisLen, -lineHalf, vx, vz),
      corridorAxisPoint(sceneA, ux, uz, 0, -lineHalf, vx, vz),
      slabY + 0.028,
      centerline,
      1,
    );

    // 顶部灯带与灯罩：抬头近景时提供真实发光面，避免吊顶一片死白
    const ceilY = floorY + floorH - 0.3;
    const lampColor = new THREE.Color(0xfff6e4);
    const lampRim = new THREE.Color(0x8f8a7e);
    for (let ls = 1.4; ls + 1.5 <= axisLen - 1; ls += 3.4) {
      const a = corridorAxisPoint(sceneA, ux, uz, ls, 0.26, vx, vz);
      const b = corridorAxisPoint(sceneA, ux, uz, ls + 1.5, 0.26, vx, vz);
      const c = corridorAxisPoint(sceneA, ux, uz, ls + 1.5, -0.26, vx, vz);
      const d = corridorAxisPoint(sceneA, ux, uz, ls, -0.26, vx, vz);
      pushFlatQuad(buffers.interior, a, b, c, d, ceilY, lampRim, 1);
      pushFlatQuad(
        buffers.interior,
        corridorAxisPoint(sceneA, ux, uz, ls + 0.06, 0.22, vx, vz),
        corridorAxisPoint(sceneA, ux, uz, ls + 1.44, 0.22, vx, vz),
        corridorAxisPoint(sceneA, ux, uz, ls + 1.44, -0.22, vx, vz),
        corridorAxisPoint(sceneA, ux, uz, ls + 0.06, -0.22, vx, vz),
        ceilY - 0.012,
        lampColor,
        1,
      );
    }
    // 走廊两侧墙（两端留楼梯井开口；首层在门洞投影处留开口）
    const wallBottom = floorY + 0.03;
    const wallTop = floorY + floorH - 0.28;
    const endOpen = Math.min(1.7, axisLen * 0.18);
    let doorS = -1;
    let doorSide = 0;
    if (floorIndex === 0 && input.doorScene) {
      const relX = input.doorScene.x - sceneA.x;
      const relZ = input.doorScene.z - sceneA.z;
      doorS = relX * ux + relZ * uz;
      doorSide = relX * vx + relZ * vz >= 0 ? 1 : -1;
    }
    for (const side of [1, -1] as const) {
      const offset = side * halfCorridor;
      const intervals: [number, number][] = [[endOpen, axisLen - endOpen]];
      if (floorIndex === 0 && doorSide === side && doorS >= 0) {
        const next: [number, number][] = [];
        for (const [s0, s1] of intervals) {
          const g0 = Math.max(s0, doorS - 1.35);
          const g1 = Math.min(s1, doorS + 1.35);
          if (g1 <= s0 || g0 >= s1) {
            next.push([s0, s1]);
            continue;
          }
          if (g0 > s0 + 0.05) {
            next.push([s0, g0]);
          }
          if (g1 < s1 - 0.05) {
            next.push([g1, s1]);
          }
        }
        intervals.length = 0;
        intervals.push(...next);
      }
      for (const [s0, s1] of intervals) {
        if (s1 - s0 < 0.15) {
          continue;
        }
        const p0 = corridorAxisPoint(sceneA, ux, uz, s0, offset, vx, vz);
        const p1 = corridorAxisPoint(sceneA, ux, uz, s1, offset, vx, vz);
        pushVerticalQuad(
          buffers.interior,
          p0,
          p1,
          wallBottom,
          wallTop,
          vx * side,
          vz * side,
          interiorWall,
          0,
        );
        // 踢脚线
        pushVerticalQuad(
          buffers.interior,
          p0,
          p1,
          wallBottom,
          wallBottom + 0.24,
          -vx * side,
          -vz * side,
          stairEdge,
          0.014,
        );
        // 墙裙：把通高白墙分成墙裙、腰线与上部墙面三层，近景更有尺度
        pushVerticalQuad(
          buffers.interior,
          p0,
          p1,
          wallBottom + 0.24,
          wallBottom + 1.02,
          -vx * side,
          -vz * side,
          dado,
          0.012,
        );
        pushVerticalQuad(
          buffers.interior,
          p0,
          p1,
          wallBottom + 1.02,
          wallBottom + 1.05,
          -vx * side,
          -vz * side,
          stairEdge,
          0.02,
        );
        // 首层疏散指示牌：救援路线经过的门厅处提供绿色发光标识
        if (floorIndex === 0 && Math.abs(s0 - endOpen) < 0.01 && s1 - s0 > 1.4) {
          for (const [from, to, color, depth] of [
            [0.18, 0.92, new THREE.Color(0x1a8f5c), 0.03],
            [0.26, 0.84, new THREE.Color(0xbdf7d4), 0.041],
          ] as const) {
            pushVerticalQuad(
              buffers.interior,
              corridorAxisPoint(sceneA, ux, uz, s0 + from, offset, vx, vz),
              corridorAxisPoint(sceneA, ux, uz, s0 + to, offset, vx, vz),
              wallTop - 0.5,
              wallTop - 0.16,
              -vx * side,
              -vz * side,
              color,
              depth,
            );
          }
        }
        // 走廊两侧房间门（增加进深与尺度感）
        const doorStep = 5.6;
        const firstDoor = s0 + 2.2;
        for (let ds = firstDoor; ds + 1.1 <= s1 - 0.6; ds += doorStep) {
          const doorA = corridorAxisPoint(sceneA, ux, uz, ds, offset, vx, vz);
          const doorB = corridorAxisPoint(sceneA, ux, uz, ds + 1.05, offset, vx, vz);
          const doorColor = Math.floor(ds / doorStep) % 2 === 0 ? roomDoor : roomDoorAlt;
          pushVerticalQuad(
            buffers.interior,
            doorA,
            doorB,
            wallBottom + 0.02,
            wallBottom + 2.1,
            -vx * side,
            -vz * side,
            doorColor,
            0.022,
          );
          const inset = (from: number, to: number, bottom: number, top: number, color: THREE.Color) => {
            pushVerticalQuad(
              buffers.interior,
              corridorAxisPoint(sceneA, ux, uz, ds + from, offset, vx, vz),
              corridorAxisPoint(sceneA, ux, uz, ds + to, offset, vx, vz),
              wallBottom + bottom,
              wallBottom + top,
              -vx * side,
              -vz * side,
              color,
              0.037,
            );
          };
          inset(-0.055, 0, 0, 2.14, stairEdge);
          inset(1.05, 1.105, 0, 2.14, stairEdge);
          inset(0, 1.05, 2.1, 2.14, stairEdge);
          inset(0.16, 0.89, 1.33, 1.86, new THREE.Color(0x769199));
          inset(0.76, 0.98, 0.94, 0.995, new THREE.Color(0xd5ba85));
        }
      }
    }
  }

  // 楼梯踏步 + 楼梯井侧墙
  for (let floorIndex = 0; floorIndex < levels - 1; floorIndex += 1) {
    const y0 = baseY + floorIndex * floorH;
    const y1 = y0 + floorH;
    for (const [slotIndex, rect] of stairRects.entries()) {
      const dirUx = slotIndex === 0 ? ux : -ux;
      const dirUz = slotIndex === 0 ? uz : -uz;
      const stepCount = Math.max(12, Math.round((y1 - y0) / 0.18));
      const rise = (y1 - y0) / stepCount;
      const run = (rect.halfU * 2) / stepCount;
      for (let i = 0; i < stepCount; i += 1) {
        const s = -rect.halfU + (i + 0.5) * run;
        const cx = rect.center.x + dirUx * s;
        const cz = rect.center.z + dirUz * s;
        const top = y0 + (i + 1) * rise;
        const bottom = y0 + i * rise;
        appendOrientedBox(
          buffers.interior,
          cx,
          cz,
          dirUx,
          dirUz,
          rect.vx,
          rect.vz,
          run * 0.54,
          rect.halfV - 0.16,
          bottom,
          top,
          stairColor,
          true,
        );
        const lip = s - run * 0.41;
        appendOrientedBox(
          buffers.interior,
          rect.center.x + dirUx * lip,
          rect.center.z + dirUz * lip,
          dirUx,
          dirUz,
          rect.vx,
          rect.vz,
          0.019,
          rect.halfV - 0.16,
          top,
          top + 0.009,
          i === 0 || i === stepCount - 1 ? new THREE.Color(0xe5a042) : stairEdge,
          true,
        );
        for (const side of [-1, 1]) {
          const lateral = side * (rect.halfV - 0.21);
          const px = cx + rect.vx * lateral,
            pz = cz + rect.vz * lateral;
          if (i % 4 === 0)
            appendOrientedBox(
              buffers.interior,
              px,
              pz,
              dirUx,
              dirUz,
              rect.vx,
              rect.vz,
              0.023,
              0.023,
              top,
              top + 0.89,
              stairEdge,
            );
          const rail = new THREE.Color(0x805237);
          const start = top + 0.88 - rise * 0.5;
          const end = start + rise;
          for (const [d, height] of [
            [-0.5, start],
            [0.5, end],
            [0.5, end + 0.067],
            [-0.5, start],
            [0.5, end + 0.067],
            [-0.5, start + 0.067],
          ]) {
            buffers.interior.positions.push(px + dirUx * run * d, height, pz + dirUz * run * d);
            buffers.interior.colors.push(rail.r, rail.g, rail.b);
          }
        }
      }
      // 休息平台
      const landingCenter = corridorAxisPoint(
        rect.center,
        dirUx,
        dirUz,
        rect.halfU * 0.78,
        0,
        rect.vx,
        rect.vz,
      );
      appendOrientedBox(
        buffers.interior,
        landingCenter.x,
        landingCenter.z,
        dirUx,
        dirUz,
        rect.vx,
        rect.vz,
        rect.halfU * 0.24,
        rect.halfV - 0.16,
        y1 - 0.16,
        y1,
        stairColor,
      );
    }
  }
  // 楼梯井侧墙（贯穿全高，两端开口）
  for (const rect of stairRects) {
    for (const side of [1, -1] as const) {
      const offset = side * rect.halfV;
      const p0 = corridorAxisPoint(rect.center, rect.ux, rect.uz, -rect.halfU, offset, rect.vx, rect.vz);
      const p1 = corridorAxisPoint(rect.center, rect.ux, rect.uz, rect.halfU, offset, rect.vx, rect.vz);
      pushVerticalQuad(
        buffers.interior,
        p0,
        p1,
        baseY + 0.02,
        roofY - 0.2,
        rect.vx * side,
        rect.vz * side,
        interiorWall,
        0,
      );
      // 楼梯间采光窗：白天光带落在休息平台上，近景不再是整面死白墙
      const glass = new THREE.Color(0xc7dfec);
      const sash = new THREE.Color(0x7b858c);
      for (let f = 0; f < levels; f += 1) {
        const sill = baseY + f * floorH + 1.02;
        const band = (
          from: number,
          to: number,
          bottom: number,
          top: number,
          color: THREE.Color,
          depth: number,
        ) =>
          pushVerticalQuad(
            buffers.interior,
            corridorAxisPoint(rect.center, rect.ux, rect.uz, rect.halfU * from, offset, rect.vx, rect.vz),
            corridorAxisPoint(rect.center, rect.ux, rect.uz, rect.halfU * to, offset, rect.vx, rect.vz),
            bottom,
            top,
            -rect.vx * side,
            -rect.vz * side,
            color,
            depth,
          );
        band(-0.55, 0.55, sill, sill + 1.28, sash, 0.026);
        band(-0.47, 0.47, sill + 0.07, sill + 1.2, glass, 0.034);
        band(-0.04, 0.04, sill + 0.07, sill + 1.2, sash, 0.042);
        band(-0.47, 0.47, sill + 0.6, sill + 0.66, sash, 0.042);
        band(-0.62, 0.62, sill - 0.09, sill, stairEdge, 0.03);
        // 楼层标识与 AED 引导牌：跟跑镜头抬头即可读到楼层与急救方向
        const tagY = baseY + f * floorH + 1.62;
        const tag = new THREE.Color(0x0f8a5f);
        const ink = new THREE.Color(0xf4fffa);
        band(0.6, 0.96, tagY - 0.24, tagY + 0.24, tag, 0.028);
        band(0.7, 0.86, tagY - 0.035, tagY + 0.035, ink, 0.036);
        band(0.745, 0.815, tagY - 0.15, tagY + 0.15, ink, 0.036);
        for (let n = 0; n <= f && n < 6; n += 1) {
          const x0 = 0.64 + n * 0.05;
          band(x0, x0 + 0.022, tagY + 0.09, tagY + 0.2, ink, 0.036);
        }
      }
    }
    // 梯井顶盖：避免仰视时看到穿天的白色空洞
    const c = (u: number, v: number) =>
      corridorAxisPoint(rect.center, rect.ux, rect.uz, rect.halfU * u, rect.halfV * v, rect.vx, rect.vz);
    pushFlatQuad(buffers.interior, c(-1, 1), c(1, 1), c(1, -1), c(-1, -1), roofY - 0.2, interiorCeiling, 1);
    pushFlatQuad(
      buffers.interior,
      c(-0.62, 0.42),
      c(0.62, 0.42),
      c(0.62, -0.42),
      c(-0.62, -0.42),
      roofY - 0.26,
      new THREE.Color(0xe8f2f6),
      1,
    );
  }

  recordRanges(ranges, building.id, startFaces, buffers);
}

function recordRanges(
  ranges: BuildingPickRange[],
  buildingId: string,
  startFaces: Record<GeometryBucket, number>,
  buffers: BucketBuffers,
): void {
  for (const bucket of ["solid", "glass", "interior"] as GeometryBucket[]) {
    const endFace = buffers[bucket].positions.length / 9;
    if (endFace > startFaces[bucket]) {
      ranges.push({ bucket, startFace: startFaces[bucket], endFace, buildingId });
    }
  }
}
