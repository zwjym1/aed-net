import elevationArtifactRaw from "../data/campusElevation.json";
import type {
  CampusGraph,
  CampusGraphEdge,
  CompiledBuilding,
} from "./campusGraph";
import type { PeriodId } from "./spatiotemporalMclp";
import type {
  CampusTimeSlot,
  PhysicsEdgeInput,
  PhysicsV2Config,
  RescuerPreset,
  WeatherCondition,
} from "./physicsV2";

/**
 * 真实校园路网 → physicsV2 适配层：
 * - 读取离线烘焙的 DEM 高度资产（2049 路网节点 + 169 建筑质心）；
 * - 把 CampusGraphEdge 转成 PhysicsEdgeInput（坡度、楼层高差、门洞净宽、建筑用途）；
 * - 不修改 legacy_v1 的任何既有路径。
 */

interface ElevationArtifact {
  nodeElevationRel: Record<string, number>;
  buildingElevationRel: Record<string, number>;
}

const elevationArtifact = elevationArtifactRaw as unknown as ElevationArtifact;
const elevationCache = new WeakMap<CampusGraph, Map<string, number>>();

export function periodIdToTimeSlot(periodId: PeriodId): CampusTimeSlot {
  switch (periodId) {
    case "morning":
      return "morning_rush";
    case "meal":
      return "noon_peak";
    case "evening":
      return "evening_sport";
    case "night":
      return "late_night";
  }
}

export function buildingCategoryMap(graph: CampusGraph): Map<string, CompiledBuilding> {
  return new Map(graph.buildings.map((building) => [building.id, building]));
}

/** 校园门洞真实净宽（无 OSM 宽度标签时的确定性物理标定）。 */
export function portalClearWidthForBuilding(building: CompiledBuilding | undefined): number {
  if (!building) return 1.2;
  if (building.category === "canteen") return 1.8; // 食堂双扇常开
  if (building.category === "dormitory") return 0.9; // 宿舍刷卡单扇
  if (building.category === "library" || building.category === "sports") return 1.8;
  if (building.category === "teaching") return building.areaM2 >= 3000 ? 1.8 : 0.9;
  if (building.category === "medical") return 1.2;
  return 0.9;
}

export function getCampusElevationMap(graph: CampusGraph): Map<string, number> {
  const cached = elevationCache.get(graph);
  if (cached) return cached;
  const nodeElev = elevationArtifact.nodeElevationRel ?? {};
  const buildingElev = elevationArtifact.buildingElevationRel ?? {};
  const elevations = new Map<string, number>();

  for (const node of graph.nodes.values()) {
    if (node.layer === "outdoor") {
      const z = nodeElev[node.id];
      elevations.set(node.id, typeof z === "number" ? z : 0);
    }
  }
  for (const node of graph.nodes.values()) {
    if (node.layer === "portal") {
      const neighbors = graph.adjacency.get(node.id) ?? [];
      let sum = 0;
      let count = 0;
      for (const edge of neighbors) {
        const dst = graph.nodes.get(edge.dst);
        if (dst?.layer === "outdoor" && elevations.has(dst.id)) {
          sum += elevations.get(dst.id) as number;
          count += 1;
        }
      }
      if (count > 0) {
        elevations.set(node.id, sum / count);
      } else {
        const base = node.buildingId ? buildingElev[node.buildingId] : undefined;
        elevations.set(node.id, typeof base === "number" ? base : 0);
      }
    }
  }
  for (const node of graph.nodes.values()) {
    if (node.layer === "indoor") {
      const base = node.buildingId ? buildingElev[node.buildingId] : undefined;
      const baseZ = typeof base === "number" ? base : 0;
      elevations.set(node.id, baseZ + node.z);
    }
  }
  elevationCache.set(graph, elevations);
  return elevations;
}

function classifyEdgeKind(edge: CampusGraphEdge): PhysicsEdgeInput["kind"] {
  if (edge.kind === "elevator") return "elevator";
  if (edge.kind === "corridor") return "indoor_corridor";
  if (edge.kind === "stair_up" || edge.kind === "stair_down") return "indoor_stair";
  if (edge.kind === "building_portal") return "portal_door";
  if (edge.kind === "portal_sidewalk") return "outdoor_road";
  if (edge.layer === "outdoor") {
    return edge.highway === "steps" || edge.kind === "steps" ? "outdoor_steps" : "outdoor_road";
  }
  return "outdoor_road";
}

export function campusEdgeToPhysicsInput(
  graph: CampusGraph,
  edge: CampusGraphEdge,
  elevations: Map<string, number>,
  buildingsById: Map<string, CompiledBuilding>,
  timeSlot: CampusTimeSlot,
): PhysicsEdgeInput {
  const kind = classifyEdgeKind(edge);
  const elevationFrom = elevations.get(edge.src) ?? 0;
  const elevationTo = elevations.get(edge.dst) ?? 0;
  const building = edge.buildingId ? buildingsById.get(edge.buildingId) : undefined;
  const category = building?.category;
  const input: PhysicsEdgeInput = {
    id: `${edge.src}->${edge.dst}:${edge.kind}`,
    kind,
    lengthM: edge.lengthM,
    deltaElevationM: elevationTo - elevationFrom,
    buildingCategory: category,
  };
  if (kind === "portal_door") {
    input.clearWidthM = portalClearWidthForBuilding(building);
  }
  if (kind === "indoor_stair") {
    if (category === "dormitory") {
      input.spaceType = "dorm_stair";
      input.counterFlowRatio = timeSlot === "morning_rush" ? 0.35 : undefined;
      if (input.counterFlowRatio === undefined) delete input.counterFlowRatio;
    } else {
      input.spaceType = "indoor_stair";
      if (timeSlot === "morning_rush") input.counterFlowRatio = 0.85;
    }
  } else if (kind === "portal_door") {
    if (category === "canteen") input.spaceType = "canteen_entrance";
  }
  if (kind === "elevator") {
    const floorHeightM = graph.options.floorHeightM || 3.5;
    input.elevatorFloors = Math.max(1, Math.round(Math.abs(input.deltaElevationM) / floorHeightM));
    input.elevatorWaitSec = graph.options.elevatorWaitSec;
    input.elevatorTravelSecPerFloor = graph.options.elevatorTravelSecPerFloor;
  }
  return input;
}

export interface CampusPhysicsV2Options {
  rescuer?: RescuerPreset;
  weather?: WeatherCondition;
  deterministicDelayQuantile?: 0.5 | 0.75;
  stochasticSeed?: number;
}

export function campusPhysicsV2Config(
  timeSlot: CampusTimeSlot,
  options: CampusPhysicsV2Options = {},
): PhysicsV2Config {
  return {
    profile: "realistic_v2",
    rescuer: options.rescuer ?? "average_student",
    timeSlot,
    weather: options.weather ?? "clear",
    deterministicDelayQuantile: options.deterministicDelayQuantile ?? 0.5,
    stochasticSeed: options.stochasticSeed,
  };
}
