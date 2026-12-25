import type { BuildingCategory, CampusGraph } from "./campusGraph";
import type { CampusTimeSlot } from "./physicsV2";
import { getCampusElevationMap } from "./campusPhysicsV2";
import { getTerrainElevationAt } from "./campusTerrain";

/**
 * 四时段校园人口分布模型（确定性、离线、非实时监控）。
 *
 * 口径说明：
 * - 基准在校活跃人数取 14,000 人（12,000–16,000 合理区间内），
 *   按高校建筑占地、层数、功能用途与四时段作息模型估算，非实时监控数据。
 * - 每 40 人 = 1 颗人口光点；全校每时段固定 350 颗光点（300–450 区间内）。
 * - 每栋现役建筑的每一层与每个室外运动场地按权重参与最大余数整数分配，
 *   四时段总人数严格守恒为 14,000 人。
 */

export const CAMPUS_ACTIVE_POPULATION_BASELINE = 14_000;
export const POPULATION_PEOPLE_PER_DOT = 40;
export const POPULATION_TOTAL_DOTS = CAMPUS_ACTIVE_POPULATION_BASELINE / POPULATION_PEOPLE_PER_DOT;
export const POPULATION_MODEL_NOTE =
  "按高校建筑占地、层数、功能用途与四时段作息模型估算，非实时监控；基准在校活跃 14,000 人，40 人 = 1 颗光点";

export const CAMPUS_TIME_SLOTS: readonly CampusTimeSlot[] = [
  "morning_rush",
  "noon_peak",
  "evening_sport",
  "late_night",
];

export type PopulationCategory = BuildingCategory | "sports_field";

/**
 * 四时段作息权重（作用于“单层建筑面积”或“运动场地面积”）：
 * - 早八：教学楼 / 图书馆高度集中，宿舍只留少量；
 * - 午间：食堂 + 宿舍主导，教学区回落；
 * - 傍晚：操场 / 体育馆 / 室外运动场地 + 宿舍主导；
 * - 深夜：宿舍群 ≥ 95%，仅保留极少量校医院值班。
 */
const TIME_SLOT_CATEGORY_FACTOR: Record<CampusTimeSlot, Record<PopulationCategory, number>> = {
  morning_rush: {
    teaching: 1.0,
    library: 0.95,
    dormitory: 0.08,
    canteen: 0.12,
    sports: 0.08,
    medical: 0.35,
    other: 0.04,
    sports_field: 0.04,
  },
  noon_peak: {
    teaching: 0.1,
    library: 0.18,
    dormitory: 0.5,
    canteen: 1.2,
    sports: 0.08,
    medical: 0.2,
    other: 0.02,
    sports_field: 0.04,
  },
  evening_sport: {
    teaching: 0.08,
    library: 0.16,
    dormitory: 0.42,
    canteen: 0.5,
    sports: 0.72,
    medical: 0.1,
    other: 0.03,
    sports_field: 0.85,
  },
  late_night: {
    teaching: 0.0,
    library: 0.0,
    dormitory: 1.0,
    canteen: 0.0,
    sports: 0.0,
    medical: 0.012,
    other: 0.0,
    sports_field: 0.0,
  },
};

export interface PopulationDot {
  id: number;
  x: number;
  /** 对应楼层真实高度（含 DEM 基底）或操场地形高度（米，校园高程基准）。 */
  y: number;
  /** 平面北向坐标（米制局部坐标，与 campusGraph.y 一致）。 */
  z: number;
  buildingId: string | null;
  /** 0 = 室外运动场地，1..N = 建筑楼层。 */
  floor: number;
  /** 绑定的最近图节点 ID，用于极速查可达性。 */
  nodeId: string;
  peopleRepresented: number;
}

export interface FloorPopulation {
  buildingId: string;
  buildingName: string;
  category: BuildingCategory;
  floor: number;
  headcount: number;
  dotCount: number;
}

export interface FieldPopulation {
  zoneId: string;
  name: string;
  category: string;
  headcount: number;
  dotCount: number;
}

export interface CampusPopulationSlot {
  timeSlot: CampusTimeSlot;
  totalPeople: number;
  dotCount: number;
  peoplePerDot: number;
  dots: PopulationDot[];
  floorPopulations: FloorPopulation[];
  fieldPopulations: FieldPopulation[];
  buildingHeadcount: Record<string, number>;
  floorHeadcount: Record<string, number[]>;
  fieldHeadcount: Record<string, number>;
  categoryHeadcount: Record<PopulationCategory, number>;
  categorySharePct: Record<PopulationCategory, number>;
}

export interface CampusPopulationModel {
  baselinePeople: number;
  peoplePerDot: number;
  dotsPerSlot: number;
  note: string;
  activeBuildingsCounted: number;
  fieldsCounted: number;
  byTimeSlot: Record<CampusTimeSlot, CampusPopulationSlot>;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(value: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function pointInRing(p: { x: number; y: number }, ring: readonly { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function ringBounds(ring: readonly { x: number; y: number }[]): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of ring) {
    if (point.x < minX) minX = point.x;
    if (point.x > maxX) maxX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.y > maxY) maxY = point.y;
  }
  return { minX, maxX, minY, maxY };
}

function samplePointInRing(
  rng: () => number,
  ring: readonly { x: number; y: number }[],
  fallback: { x: number; y: number },
): { x: number; y: number } {
  if (ring.length >= 3) {
    const bounds = ringBounds(ring);
    for (let attempt = 0; attempt < 96; attempt += 1) {
      const x = bounds.minX + (bounds.maxX - bounds.minX) * rng();
      const y = bounds.minY + (bounds.maxY - bounds.minY) * rng();
      if (pointInRing({ x, y }, ring)) return { x, y };
    }
  }
  return {
    x: fallback.x + (rng() - 0.5) * 1.2,
    y: fallback.y + (rng() - 0.5) * 1.2,
  };
}

interface PopulationEntity {
  key: string;
  kind: "floor" | "field";
  buildingId: string | null;
  buildingName: string;
  category: PopulationCategory;
  floor: number;
  zoneId?: string;
  ring: readonly { x: number; y: number }[];
  fallback: { x: number; y: number };
  weight: number;
  units: number;
}

export function buildCampusPopulationModel(
  graph: CampusGraph,
  options: { baselinePeople?: number; peoplePerDot?: number } = {},
): CampusPopulationModel {
  const baselinePeople = options.baselinePeople ?? CAMPUS_ACTIVE_POPULATION_BASELINE;
  const peoplePerDot = options.peoplePerDot ?? POPULATION_PEOPLE_PER_DOT;
  const totalUnits = Math.max(1, Math.round(baselinePeople / peoplePerDot));
  const elevations = getCampusElevationMap(graph);
  const floorHeightM = graph.options.floorHeightM || 3.5;

  const activeBuildings = graph.buildings
    .filter((building) => !building.isAuxiliary)
    .sort((a, b) => a.id.localeCompare(b.id));
  const leisureZones = [...graph.leisureZones].sort((a, b) => a.id.localeCompare(b.id));

  const byTimeSlot = {} as Record<CampusTimeSlot, CampusPopulationSlot>;

  for (const timeSlot of CAMPUS_TIME_SLOTS) {
    const factors = TIME_SLOT_CATEGORY_FACTOR[timeSlot];
    const entities: PopulationEntity[] = [];

    for (const building of activeBuildings) {
      const factor = factors[building.category];
      const floorWeight = building.areaM2 * factor;
      for (let floor = 1; floor <= building.levels; floor += 1) {
        entities.push({
          key: `${building.id}|f${floor}`,
          kind: "floor",
          buildingId: building.id,
          buildingName: building.name,
          category: building.category,
          floor,
          ring: building.footprint,
          fallback: building.centroid,
          weight: floorWeight,
          units: 0,
        });
      }
    }
    for (const zone of leisureZones) {
      entities.push({
        key: `zone|${zone.id}`,
        kind: "field",
        buildingId: null,
        buildingName: zone.name,
        category: "sports_field",
        floor: 0,
        zoneId: zone.id,
        ring: zone.ring,
        fallback: zone.centroid,
        weight: zone.areaM2 * factors.sports_field,
        units: 0,
      });
    }

    const totalWeight = entities.reduce((sum, entity) => sum + Math.max(0, entity.weight), 0);
    if (totalWeight > 0) {
      const rankedRemainders: { index: number; remainder: number; key: string }[] = [];
      let assigned = 0;
      for (let i = 0; i < entities.length; i += 1) {
        const entity = entities[i];
        if (entity.weight <= 0) continue;
        const exact = (entity.weight / totalWeight) * totalUnits;
        const whole = Math.floor(exact);
        entity.units = whole;
        assigned += whole;
        rankedRemainders.push({ index: i, remainder: exact - whole, key: entity.key });
      }
      let remaining = totalUnits - assigned;
      rankedRemainders.sort((a, b) => b.remainder - a.remainder || a.key.localeCompare(b.key));
      for (let i = 0; i < rankedRemainders.length && remaining > 0; i += 1) {
        entities[rankedRemainders[i].index].units += 1;
        remaining -= 1;
      }
    }

    const dots: PopulationDot[] = [];
    const floorPopulations: FloorPopulation[] = [];
    const fieldPopulations: FieldPopulation[] = [];
    const buildingHeadcount: Record<string, number> = {};
    const floorHeadcount: Record<string, number[]> = {};
    const fieldHeadcount: Record<string, number> = {};
    const categoryHeadcount: Record<PopulationCategory, number> = {
      teaching: 0,
      dormitory: 0,
      canteen: 0,
      sports: 0,
      library: 0,
      medical: 0,
      other: 0,
      sports_field: 0,
    };

    for (const entity of entities) {
      const headcount = entity.units * peoplePerDot;
      categoryHeadcount[entity.category] += headcount;
      if (entity.kind === "floor") {
        const buildingId = entity.buildingId as string;
        buildingHeadcount[buildingId] = (buildingHeadcount[buildingId] ?? 0) + headcount;
        if (!floorHeadcount[buildingId]) {
          const building = activeBuildings.find((b) => b.id === buildingId);
          floorHeadcount[buildingId] = new Array(building?.levels ?? entity.floor).fill(0);
        }
        floorHeadcount[buildingId][entity.floor - 1] = headcount;
        floorPopulations.push({
          buildingId,
          buildingName: entity.buildingName,
          category: entity.category as BuildingCategory,
          floor: entity.floor,
          headcount,
          dotCount: entity.units,
        });
        if (entity.units > 0) {
          const rng = mulberry32(
            hashString(`aed-net|population|${timeSlot}|${buildingId}|${entity.floor}|20261225`),
          );
          const floorNodes = ["mid", "a", "b", "ca", "cb"]
            .map((slot) => `${buildingId}_f${entity.floor}_${slot}`)
            .map((nodeId) => ({ nodeId, node: graph.nodes.get(nodeId) }))
            .filter((entry): entry is { nodeId: string; node: NonNullable<typeof entry.node> } => Boolean(entry.node));
          const baseElevation =
            elevations.get(`${buildingId}_f1_mid`) ??
            getTerrainElevationAt(entity.fallback.x, entity.fallback.y);
          const y = baseElevation + (entity.floor - 1) * floorHeightM;
          for (let d = 0; d < entity.units; d += 1) {
            const point = samplePointInRing(rng, entity.ring, entity.fallback);
            let nodeId = floorNodes[0]?.nodeId ?? `${buildingId}_f${entity.floor}_mid`;
            let bestDist = Infinity;
            for (const candidateNode of floorNodes) {
              const dist = Math.hypot(candidateNode.node.x - point.x, candidateNode.node.y - point.y);
              if (dist < bestDist) {
                bestDist = dist;
                nodeId = candidateNode.nodeId;
              }
            }
            dots.push({
              id: dots.length,
              x: point.x,
              y,
              z: point.y,
              buildingId,
              floor: entity.floor,
              nodeId,
              peopleRepresented: peoplePerDot,
            });
          }
        }
      } else {
        const zoneId = entity.zoneId as string;
        fieldHeadcount[zoneId] = headcount;
        fieldPopulations.push({
          zoneId,
          name: entity.buildingName,
          category: entity.category,
          headcount,
          dotCount: entity.units,
        });
        if (entity.units > 0) {
          const rng = mulberry32(hashString(`aed-net|population|${timeSlot}|${zoneId}|field|20261225`));
          const zone = leisureZones.find((z) => z.id === zoneId);
          const nodeId = zone?.nearestNodeId ?? "";
          for (let d = 0; d < entity.units; d += 1) {
            const point = samplePointInRing(rng, entity.ring, entity.fallback);
            dots.push({
              id: dots.length,
              x: point.x,
              y: getTerrainElevationAt(point.x, point.y),
              z: point.y,
              buildingId: null,
              floor: 0,
              nodeId,
              peopleRepresented: peoplePerDot,
            });
          }
        }
      }
    }

    const totalPeople = dots.reduce((sum, dot) => sum + dot.peopleRepresented, 0);
    const categorySharePct = {} as Record<PopulationCategory, number>;
    for (const category of Object.keys(categoryHeadcount) as PopulationCategory[]) {
      categorySharePct[category] = totalPeople > 0
        ? Number(((categoryHeadcount[category] / totalPeople) * 100).toFixed(2))
        : 0;
    }

    byTimeSlot[timeSlot] = {
      timeSlot,
      totalPeople,
      dotCount: dots.length,
      peoplePerDot,
      dots,
      floorPopulations,
      fieldPopulations,
      buildingHeadcount,
      floorHeadcount,
      fieldHeadcount,
      categoryHeadcount,
      categorySharePct,
    };
  }

  return {
    baselinePeople,
    peoplePerDot,
    dotsPerSlot: totalUnits,
    note: POPULATION_MODEL_NOTE,
    activeBuildingsCounted: activeBuildings.length,
    fieldsCounted: leisureZones.length,
    byTimeSlot,
  };
}

const populationModelCache = new WeakMap<CampusGraph, CampusPopulationModel>();

/** 按路网图缓存人口模型（同一图对象只构建一次，纯确定性）。 */
export function getCampusPopulationModel(graph: CampusGraph): CampusPopulationModel {
  const cached = populationModelCache.get(graph);
  if (cached) return cached;
  const model = buildCampusPopulationModel(graph);
  populationModelCache.set(graph, model);
  return model;
}
