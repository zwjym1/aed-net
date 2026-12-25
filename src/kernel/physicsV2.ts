import { createMulberry32, type Rng } from "../core/mulberry32";
import type { BuildingCategory } from "./campusGraph";

/**
 * AED-Net 真实物理引擎 physicsV2（与 legacy_v1 并存，通过 PhysicsProfileId 开关切换）。
 *
 * 模型：
 * 1. 应急奔跑校正 Tobler 坡度速度系数（非台阶道路/坡道）；
 * 2. 冲刺与爬楼双阶段体能衰减曲线（累计负荷 L，取机停顿指数回气）；
 * 3. Weidmann-Fruin 密度-速度基本图 + 门洞净宽排队延迟；
 * 4. 实证分阶段 AED 取用/开箱右偏对数正态分布（Mulberry32 + Box-Muller 确定性采样）。
 */

export type PhysicsProfileId = "legacy_v1" | "realistic_v2";
export type RescuerPreset = "average_student" | "athletic" | "conservative";
export type CampusTimeSlot = "morning_rush" | "noon_peak" | "evening_sport" | "late_night";
export type WeatherCondition = "clear" | "rain_wet" | "snow_icy";
export type AedCabinetType = "indoor_wall" | "outdoor_24h" | "reception_staffed";
export type CrowdSpaceType = "outdoor_road" | "indoor_corridor" | "indoor_stair";
export type CampusSpaceType =
  | "outdoor_road"
  | "indoor_corridor"
  | "indoor_stair"
  | "canteen_entrance"
  | "dorm_stair";

export interface PhysicsV2Config {
  profile: PhysicsProfileId;
  rescuer: RescuerPreset;
  timeSlot: CampusTimeSlot;
  weather: WeatherCondition;
  /** 确定性计算采用的操作耗时分位数: 0.5 (中位) | 0.75 (保守) */
  deterministicDelayQuantile: 0.5 | 0.75;
  /** 仅在蒙特卡洛模式传入，驱动 Mulberry32 确定性抽样 */
  stochasticSeed?: number;
}

export interface PhysicsEdgeInput {
  id: string;
  kind: "outdoor_road" | "outdoor_steps" | "indoor_corridor" | "indoor_stair" | "portal_door" | "elevator";
  lengthM: number;
  deltaElevationM: number; // 终点高程 - 起点高程 (正=上坡/上楼)
  clearWidthM?: number; // 走廊/楼梯/门洞净宽 (默认: 走廊2.2, 楼梯1.4, 门1.2)
  counterFlowRatio?: number; // [0, 1] 逆向人流占比
  portalActionSec?: number; // 推门/刷卡耗时
  isLocked?: boolean; // 夜间门禁锁死 -> 不可通行
  /** 可选：显式空间类型（校园路网适配器会填充）。 */
  spaceType?: CampusSpaceType;
  /** 可选：所属建筑用途，用于区分教学楼楼梯/宿舍楼梯/食堂门洞。 */
  buildingCategory?: BuildingCategory | "other";
  /** 可选：电梯期望等待时间（秒）；默认 67.5s（校园选项为 45–90s 区间中值）。 */
  elevatorWaitSec?: number;
  /** 可选：电梯每层运行时间（秒）；默认 5s。 */
  elevatorTravelSecPerFloor?: number;
  /** 可选：本次电梯行程跨越层数；缺省按 3.5m/层从高差估算。 */
  elevatorFloors?: number;
}

export interface SegmentPhysicsTelemetry {
  edgeId: string;
  leg: "outbound" | "return";
  durationSec: number;
  effectiveSpeedMps: number;
  slopeFactor: number; // Tobler 系数
  fatigueMultiplier: number; // 出边时的体能衰减乘子
  crowdCapped: boolean; // 是否触发 Fruin 拥堵封顶（供前端标红瓶颈）
  cumulativeTimeSec: number;
  cumulativeFatigueLoad: number;
}

export interface RoundTripPhysicsReport {
  totalSec: number;
  survivable240: boolean;
  outboundRunSec: number;
  aedGrabSec: number; // t_locate + t_unbox
  returnRunSec: number;
  patientDeploySec: number; // t_deploy
  totalElevationGainM: number;
  peakFatigueLoad: number;
  bottleneckEdgeIds: string[];
  segments: SegmentPhysicsTelemetry[];
}

export interface RescuerPresetParams {
  vBaseMps: number;
  alphaMin: number;
  vzUpMps: number;
  vzDownMps: number;
  carryFactor: number;
  /** 每米垂直爬升的疲劳负荷增量（3.5m 标准层约 0.308）。 */
  stairLoadPerMeter: number;
}

export const RESCUER_PRESETS: Record<RescuerPreset, RescuerPresetParams> = {
  average_student: {
    vBaseMps: 2.65,
    alphaMin: 0.52,
    vzUpMps: 0.23,
    vzDownMps: 0.34,
    carryFactor: 0.94,
    stairLoadPerMeter: 0.088,
  },
  athletic: {
    vBaseMps: 3.0,
    alphaMin: 0.6,
    vzUpMps: 0.27,
    vzDownMps: 0.39,
    carryFactor: 0.96,
    stairLoadPerMeter: 0.08,
  },
  conservative: {
    vBaseMps: 2.35,
    alphaMin: 0.48,
    vzUpMps: 0.2,
    vzDownMps: 0.3,
    carryFactor: 0.92,
    stairLoadPerMeter: 0.096,
  },
};

export interface CrowdSpaceParams {
  rhoMax: number;
  gamma: number;
  vCrushMps: number;
  betaOpp: number;
}

export const CROWD_SPACE_PARAMS: Record<CrowdSpaceType, CrowdSpaceParams> = {
  outdoor_road: { rhoMax: 5.4, gamma: 1.913, vCrushMps: 0.35, betaOpp: 0.2 },
  indoor_corridor: { rhoMax: 5.0, gamma: 1.8, vCrushMps: 0.3, betaOpp: 0.35 },
  indoor_stair: { rhoMax: 4.0, gamma: 1.45, vCrushMps: 0.18, betaOpp: 0.55 },
};

export interface TimeSlotDensityRow {
  teachingStair: number;
  teachingCorridor: number;
  canteenEntrance: number;
  dormStair: number;
  outdoorRoad: number;
  indoorLocked: boolean;
}

/** 四时段默认密度映射表（单位 ped/m²），无需手工调参。 */
export const TIME_SLOT_DENSITIES: Record<CampusTimeSlot, TimeSlotDensityRow> = {
  morning_rush: {
    teachingStair: 1.85,
    teachingCorridor: 1.35,
    canteenEntrance: 0.35,
    dormStair: 1.1,
    outdoorRoad: 0.65,
    indoorLocked: false,
  },
  noon_peak: {
    teachingStair: 0.6,
    teachingCorridor: 0.45,
    canteenEntrance: 2.1,
    dormStair: 0.85,
    outdoorRoad: 0.95,
    indoorLocked: false,
  },
  evening_sport: {
    teachingStair: 0.3,
    teachingCorridor: 0.25,
    canteenEntrance: 0.7,
    dormStair: 0.55,
    outdoorRoad: 0.4,
    indoorLocked: false,
  },
  late_night: {
    teachingStair: 0,
    teachingCorridor: 0,
    canteenEntrance: 0,
    dormStair: 0.1,
    outdoorRoad: 0.05,
    indoorLocked: true,
  },
};

export const DOOR_QMAX_PER_M_S = 1.3;
const DOOR_ARRIVAL_FLOW_PER_DENSITY = 0.9;
const DOOR_QUEUE_SCALE_SEC = 7.5;
const DOOR_QUEUE_MAX_SEC = 14;
const RECOVERY_TAU_SEC = 90;
const MAX_NON_STEP_GRADE = 0.3;

const DEFAULT_EDGE_WIDTH: Record<PhysicsEdgeInput["kind"], number> = {
  outdoor_road: 4,
  outdoor_steps: 1.4,
  indoor_corridor: 2.2,
  indoor_stair: 1.4,
  portal_door: 1.2,
  elevator: 1.2,
};

export const DEFAULT_PHYSICS_V2_CONFIG: PhysicsV2Config = {
  profile: "realistic_v2",
  rescuer: "average_student",
  timeSlot: "evening_sport",
  weather: "clear",
  deterministicDelayQuantile: 0.5,
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * 应急奔跑校正 Tobler 坡度速度系数：
 * K(s) = min(1.10, exp(-3.5 (|s+0.05| - 0.05)))，s 限幅 [-0.30, 0.30]。
 * 平地=1.00，缓下坡(-5%)=1.10（安全封顶），+10%≈0.70，+15%≈0.59，-20%≈0.70。
 */
export function toblerSlopeFactor(slope: number): number {
  const s = clamp(slope, -MAX_NON_STEP_GRADE, MAX_NON_STEP_GRADE);
  const raw = Math.exp(-3.5 * (Math.abs(s + 0.05) - 0.05));
  return Math.min(1.1, raw);
}

/** 体能衰减乘子 M_fatigue(L) = alpha_min + (1 - alpha_min) exp(-L)。 */
export function fatigueMultiplier(load: number, rescuer: RescuerPreset = "average_student"): number {
  const preset = RESCUER_PRESETS[rescuer];
  return preset.alphaMin + (1 - preset.alphaMin) * Math.exp(-Math.max(0, load));
}

export function outdoorWeatherFactor(weather: WeatherCondition): number {
  if (weather === "rain_wet") return 0.9;
  if (weather === "snow_icy") return 0.78;
  return 1;
}

export function stepWeatherFactor(weather: WeatherCondition): number {
  return weather === "clear" ? 1 : 0.85;
}

function isStairEdge(edge: PhysicsEdgeInput): boolean {
  return edge.kind === "indoor_stair" || edge.kind === "outdoor_steps";
}

function isOutdoorKind(edge: PhysicsEdgeInput): boolean {
  return edge.kind === "outdoor_road" || edge.kind === "outdoor_steps";
}

/** 解析边的空间类型与密度、逆行比例。 */
export function resolveCrowdContext(
  edge: PhysicsEdgeInput,
  config: Pick<PhysicsV2Config, "timeSlot">,
): { crowdSpace: CrowdSpaceType; density: number; counterFlowRatio: number; spaceType: CampusSpaceType } {
  const slot = config.timeSlot;
  const row = TIME_SLOT_DENSITIES[slot];
  const category = edge.buildingCategory;
  let spaceType: CampusSpaceType;
  let density: number;
  let crowdSpace: CrowdSpaceType;

  if (edge.spaceType) {
    spaceType = edge.spaceType;
  } else if (edge.kind === "indoor_stair") {
    spaceType = category === "dormitory" ? "dorm_stair" : "indoor_stair";
  } else if (edge.kind === "portal_door") {
    spaceType =
      category === "canteen" || category === undefined
        ? "canteen_entrance"
        : category === "dormitory"
          ? "dorm_stair"
          : "indoor_corridor";
  } else if (edge.kind === "indoor_corridor") {
    spaceType = category === "dormitory" ? "dorm_stair" : "indoor_corridor";
  } else if (edge.kind === "outdoor_road" || edge.kind === "outdoor_steps") {
    spaceType = "outdoor_road";
  } else {
    spaceType = "indoor_corridor";
  }

  switch (spaceType) {
    case "dorm_stair":
      density = row.dormStair;
      crowdSpace = edge.kind === "indoor_corridor" ? "indoor_corridor" : "indoor_stair";
      break;
    case "canteen_entrance":
      density = row.canteenEntrance;
      crowdSpace = "indoor_corridor";
      break;
    case "indoor_stair":
      density = row.teachingStair;
      crowdSpace = "indoor_stair";
      break;
    case "indoor_corridor":
      density = row.teachingCorridor;
      crowdSpace = "indoor_corridor";
      break;
    case "outdoor_road":
    default:
      density = row.outdoorRoad;
      crowdSpace = "outdoor_road";
      break;
  }

  if (edge.kind === "elevator") {
    density = 0;
    crowdSpace = "outdoor_road";
  }

  let counterFlowRatio: number;
  if (typeof edge.counterFlowRatio === "number") {
    counterFlowRatio = clamp(edge.counterFlowRatio, 0, 1);
  } else if (slot === "morning_rush") {
    if (edge.kind === "indoor_stair") counterFlowRatio = 0.85;
    else if (edge.kind === "portal_door") counterFlowRatio = 0.25;
    else if (edge.kind === "indoor_corridor") counterFlowRatio = 0.45;
    else if (edge.kind === "outdoor_road" || edge.kind === "outdoor_steps") counterFlowRatio = 0.15;
    else counterFlowRatio = 0.2;
  } else if (slot === "noon_peak") {
    if (edge.kind === "portal_door") counterFlowRatio = 0.45;
    else if (edge.kind === "indoor_stair" || edge.kind === "indoor_corridor") counterFlowRatio = 0.3;
    else counterFlowRatio = 0.2;
  } else if (slot === "evening_sport") {
    counterFlowRatio = edge.kind === "outdoor_road" || edge.kind === "outdoor_steps" ? 0.05 : 0.1;
  } else {
    counterFlowRatio = 0;
  }

  return { crowdSpace, density, counterFlowRatio, spaceType };
}

/**
 * Weidmann-Fruin 拥堵速度上限：
 * v_crowd = max(v_crush, v_body * (1 - exp(-gamma * (1/rho_eff - 1/rho_max))))
 * 逆行有效密度 rho_eff = rho * (1 + beta_opp * r_counter)。
 */
export function crowdSpeedLimit(
  bodySpeedMps: number,
  crowdSpace: CrowdSpaceType,
  density: number,
  counterFlowRatio: number,
): { speedMps: number; factor: number; capped: boolean } {
  const params = CROWD_SPACE_PARAMS[crowdSpace];
  if (density <= 0 || !Number.isFinite(bodySpeedMps)) {
    return { speedMps: bodySpeedMps, factor: 1, capped: false };
  }
  const rhoEff = density * (1 + params.betaOpp * clamp(counterFlowRatio, 0, 1));
  const exponent = -params.gamma * (1 / rhoEff - 1 / params.rhoMax);
  const factor = clamp(1 - Math.exp(exponent), 0, 1);
  const raw = bodySpeedMps * factor;
  const limited = Math.min(bodySpeedMps, Math.max(params.vCrushMps, raw));
  const capped = limited < bodySpeedMps * 0.95 - 1e-9;
  return { speedMps: limited, factor, capped };
}

/**
 * 门洞净宽排队延迟：
 * w_eff = max(0.55, w_door - 0.30)，容量 C = q_max * w_eff；
 * 到达流 Q = rho * 0.9 ped/s，超过容量时按超载比例产生排队延迟（上限 14s）。
 */
export function doorQueueDelaySec(
  density: number,
  clearWidthM: number,
  arrivalFlowPerDensity: number = DOOR_ARRIVAL_FLOW_PER_DENSITY,
): number {
  const width = Number.isFinite(clearWidthM) && clearWidthM > 0 ? clearWidthM : DEFAULT_EDGE_WIDTH.portal_door;
  const wEff = Math.max(0.55, width - 0.3);
  const capacity = DOOR_QMAX_PER_M_S * wEff;
  if (capacity <= 0) return 0;
  const arrival = Math.max(0, density) * arrivalFlowPerDensity;
  if (arrival <= capacity) return 0;
  return Math.min(DOOR_QUEUE_MAX_SEC, (arrival / capacity - 1) * DOOR_QUEUE_SCALE_SEC);
}

function defaultPortalActionSec(category: BuildingCategory | "other" | undefined): number {
  if (category === "dormitory") return 4.5;
  if (
    category === "teaching" ||
    category === "library" ||
    category === "medical" ||
    category === "sports"
  ) {
    return 2.5;
  }
  return 0.8;
}

export function defaultClearWidthM(edge: PhysicsEdgeInput): number {
  if (typeof edge.clearWidthM === "number" && edge.clearWidthM > 0) return edge.clearWidthM;
  return DEFAULT_EDGE_WIDTH[edge.kind];
}

export function isEdgeLocked(edge: PhysicsEdgeInput, config: Pick<PhysicsV2Config, "timeSlot">): boolean {
  if (edge.isLocked) return true;
  if (config.timeSlot !== "late_night") return false;
  if (edge.kind === "outdoor_road" || edge.kind === "outdoor_steps" || edge.kind === "elevator") {
    return false;
  }
  if (edge.buildingCategory === "dormitory") return false;
  return true;
}

export function edgeLoadIncrement(
  edge: PhysicsEdgeInput,
  preset: RescuerPreset = "average_student",
): number {
  const params = RESCUER_PRESETS[preset];
  if (edge.kind === "elevator") return 0;
  if (isStairEdge(edge)) {
    return Math.max(0, edge.deltaElevationM) * params.stairLoadPerMeter;
  }
  const length = Math.max(0, edge.lengthM);
  const slope = length > 0.1 ? clamp(edge.deltaElevationM / length, -MAX_NON_STEP_GRADE, MAX_NON_STEP_GRADE) : 0;
  const effort = 1 + 3 * Math.max(0, slope);
  return (length / 200) * effort;
}

export interface EdgePhysicsStep {
  durationSec: number;
  effectiveSpeedMps: number;
  slopeFactor: number;
  fatigueMultiplier: number;
  crowdCapped: boolean;
  queueDelaySec: number;
  locked: boolean;
  deltaLoad: number;
}

export interface EdgePhysicsOptions {
  leg?: "outbound" | "return";
  fatigueLoad?: number;
  /** 显式覆盖是否携带 AED 返程负重（默认返程 true）。 */
  carry?: boolean;
}

/**
 * 单边物理积分（静态边权/精算回放共用）：
 * - 台阶走离散垂直运动学；道路/走廊走 Tobler 坡度系数 × 体能乘子；
 * - 环境拥堵取 min(体能速度, Fruin 上限)；门洞额外叠加热点排队与动作耗时。
 */
export function computeEdgePhysicsStep(
  edge: PhysicsEdgeInput,
  config: PhysicsV2Config,
  options: EdgePhysicsOptions = {},
): EdgePhysicsStep {
  const leg = options.leg ?? "outbound";
  const load = Math.max(0, options.fatigueLoad ?? 0);
  const params = RESCUER_PRESETS[config.rescuer];
  const startFatigue = fatigueMultiplier(load, config.rescuer);
  const locked = isEdgeLocked(edge, config);

  if (locked) {
    return {
      durationSec: Infinity,
      effectiveSpeedMps: 0,
      slopeFactor: 1,
      fatigueMultiplier: startFatigue,
      crowdCapped: false,
      queueDelaySec: 0,
      locked: true,
      deltaLoad: 0,
    };
  }

  if (config.profile === "legacy_v1") {
    return computeLegacyStep(edge, config, options);
  }

  const carrying = options.carry ?? leg === "return";
  const carry = carrying ? params.carryFactor : 1;
  const weatherOutdoor = isOutdoorKind(edge) ? outdoorWeatherFactor(config.weather) : 1;
  const weatherStair = edge.kind === "outdoor_steps" ? stepWeatherFactor(config.weather) : 1;
  const ctx = resolveCrowdContext(edge, config);
  const width = defaultClearWidthM(edge);

  let bodySpeed = 0;
  let slopeFactor = 1;
  let durationSec = 0;
  let crowdCapped = false;
  let queueDelaySec = 0;

  if (edge.kind === "elevator") {
    // 电梯不是瞬移：必须计入候梯时间（45–90s，默认 67.5s）与逐层运行时间（5s/层）。
    // 升级前只按 1.0m/s 提升高度计（单层 3.5s），会让 2F 同楼取机被误算成 37s，与楼梯口径严重分裂。
    const vertical = Math.abs(edge.deltaElevationM);
    const floors = Math.max(
      1,
      edge.elevatorFloors ?? Math.max(1, Math.round((vertical > 0 ? vertical : edge.lengthM) / 3.5)),
    );
    const waitSec = Math.max(0, edge.elevatorWaitSec ?? 67.5);
    const perFloorSec = Math.max(0, edge.elevatorTravelSecPerFloor ?? 5);
    durationSec = waitSec + perFloorSec * floors;
    const travelDist = vertical > 0 ? vertical : edge.lengthM;
    bodySpeed = durationSec > 0 ? travelDist / durationSec : 0;
  } else if (isStairEdge(edge)) {
    const vertical = Math.abs(edge.deltaElevationM);
    if (vertical <= 1e-6) {
      // 无高差台阶按水平走行处理，避免除零。
      slopeFactor = 1;
      bodySpeed = params.vBaseMps * startFatigue * weatherStair * carry;
      const crowd = crowdSpeedLimit(
        bodySpeed,
        ctx.crowdSpace,
        ctx.density,
        ctx.counterFlowRatio,
      );
      bodySpeed = crowd.speedMps;
      crowdCapped = crowd.capped;
      durationSec = edge.lengthM / Math.max(bodySpeed, 1e-6);
    } else {
      slopeFactor = 1;
      const goingUp = edge.deltaElevationM > 0;
      const directionFactor = goingUp
        ? startFatigue
        : 0.5 + 0.5 * startFatigue;
      const baseVertical = goingUp ? params.vzUpMps : params.vzDownMps;
      bodySpeed = baseVertical * directionFactor * weatherStair * carry;
      const crowd = crowdSpeedLimit(
        bodySpeed,
        ctx.crowdSpace,
        ctx.density,
        ctx.counterFlowRatio,
      );
      bodySpeed = crowd.speedMps;
      crowdCapped = crowd.capped;
      durationSec = vertical / Math.max(bodySpeed, 1e-6);
    }
  } else {
    const length = Math.max(0, edge.lengthM);
    const slope = length > 0.1 ? edge.deltaElevationM / length : 0;
    slopeFactor = toblerSlopeFactor(slope);
    bodySpeed = params.vBaseMps * slopeFactor * startFatigue * weatherOutdoor * carry;
    const crowd = crowdSpeedLimit(
      bodySpeed,
      ctx.crowdSpace,
      ctx.density,
      ctx.counterFlowRatio,
    );
    bodySpeed = crowd.speedMps;
    crowdCapped = crowd.capped;
    durationSec = length / Math.max(bodySpeed, 1e-6);
    if (edge.kind === "portal_door") {
      const actionSec =
        typeof edge.portalActionSec === "number"
          ? edge.portalActionSec
          : defaultPortalActionSec(edge.buildingCategory);
      queueDelaySec = doorQueueDelaySec(ctx.density, width);
      durationSec += actionSec + queueDelaySec;
    }
  }

  const deltaLoad = edgeLoadIncrement(edge, config.rescuer);
  const effectiveSpeedMps =
    Number.isFinite(durationSec) && durationSec > 0 && edge.lengthM > 0
      ? edge.lengthM / durationSec
      : bodySpeed;

  return {
    durationSec,
    effectiveSpeedMps,
    slopeFactor,
    fatigueMultiplier: startFatigue,
    crowdCapped,
    queueDelaySec,
    locked: false,
    deltaLoad,
  };
}

function computeLegacyStep(
  edge: PhysicsEdgeInput,
  config: PhysicsV2Config,
  options: EdgePhysicsOptions,
): EdgePhysicsStep {
  void config;
  void options;
  let duration = 0;
  if (edge.kind === "indoor_stair" || edge.kind === "outdoor_steps") {
    const floors = Math.abs(edge.deltaElevationM) / 3.5;
    duration = floors * (edge.deltaElevationM >= 0 ? 18 : 12);
    if (duration <= 0) duration = edge.lengthM / 1.5;
  } else {
    duration = edge.lengthM / 1.5;
  }
  if (edge.kind === "portal_door") duration += 4;
  return {
    durationSec: duration,
    effectiveSpeedMps: duration > 0 ? edge.lengthM / duration : 0,
    slopeFactor: 1,
    fatigueMultiplier: 1,
    crowdCapped: false,
    queueDelaySec: 0,
    locked: false,
    deltaLoad: 0,
  };
}

export function estimateEdgeDurationSec(
  edge: PhysicsEdgeInput,
  config: PhysicsV2Config,
  options: EdgePhysicsOptions = {},
): number {
  return computeEdgePhysicsStep(edge, config, options).durationSec;
}

function reverseEdge(edge: PhysicsEdgeInput): PhysicsEdgeInput {
  return { ...edge, deltaElevationM: -edge.deltaElevationM };
}

export interface PhysicsV2SimulationOptions {
  cabinetType?: AedCabinetType;
  /** 是否在返程应用负重系数，默认 true。 */
  carryOnReturn?: boolean;
}

export function simulatePathPhysicsV2(
  edges: readonly PhysicsEdgeInput[],
  config: PhysicsV2Config,
  options: PhysicsV2SimulationOptions = {},
): RoundTripPhysicsReport {
  const cabinetType = options.cabinetType ?? "indoor_wall";
  const delays = sampleAedOperationDelays(cabinetType, config);
  const segments: SegmentPhysicsTelemetry[] = [];
  const bottlenecks: string[] = [];
  const addBottleneck = (id: string): void => {
    if (!bottlenecks.includes(id)) bottlenecks.push(id);
  };

  let cumulativeTimeSec = 0;
  let load = 0;
  let peakLoad = 0;
  let elevationGain = 0;
  let outboundRunSec = 0;
  let returnRunSec = 0;
  let blocked = false;
  let outboundBlocked = false;

  const carryOnReturn = options.carryOnReturn !== false;
  const traverse = (edge: PhysicsEdgeInput, leg: "outbound" | "return"): boolean => {
    const carry = leg === "return" ? carryOnReturn : false;
    const step = computeEdgePhysicsStep(edge, config, { leg, fatigueLoad: load, carry });
    if (!Number.isFinite(step.durationSec)) {
      cumulativeTimeSec = Infinity;
      segments.push({
        edgeId: edge.id,
        leg,
        durationSec: Infinity,
        effectiveSpeedMps: 0,
        slopeFactor: step.slopeFactor,
        fatigueMultiplier: step.fatigueMultiplier,
        crowdCapped: false,
        cumulativeTimeSec: Infinity,
        cumulativeFatigueLoad: load,
      });
      addBottleneck(edge.id);
      return false;
    }
    cumulativeTimeSec += step.durationSec;
    if (leg === "outbound") outboundRunSec += step.durationSec;
    else returnRunSec += step.durationSec;
    if (edge.deltaElevationM > 0) elevationGain += edge.deltaElevationM;
    load += step.deltaLoad;
    if (load > peakLoad) peakLoad = load;
    if (step.crowdCapped || step.queueDelaySec >= 1) addBottleneck(edge.id);
    segments.push({
      edgeId: edge.id,
      leg,
      durationSec: step.durationSec,
      effectiveSpeedMps: step.effectiveSpeedMps,
      slopeFactor: step.slopeFactor,
      fatigueMultiplier: fatigueMultiplier(load, config.rescuer),
      crowdCapped: step.crowdCapped,
      cumulativeTimeSec,
      cumulativeFatigueLoad: load,
    });
    return true;
  };

  for (const edge of edges) {
    if (!traverse(edge, "outbound")) {
      blocked = true;
      outboundBlocked = true;
      break;
    }
  }
  if (outboundBlocked) outboundRunSec = Infinity;

  const aedGrabSec = delays.grabSec;
  if (!blocked) {
    cumulativeTimeSec += aedGrabSec;
    // 取机停顿：磷肌酸短暂恢复，负荷指数部分下降。
    load *= Math.exp(-aedGrabSec / RECOVERY_TAU_SEC);
    if (peakLoad < load) peakLoad = load;
    for (let i = edges.length - 1; i >= 0; i -= 1) {
      const reversed = reverseEdge(edges[i]);
      if (!traverse(reversed, "return")) {
        blocked = true;
        break;
      }
    }
  } else {
    returnRunSec = Infinity;
  }

  if (blocked) returnRunSec = Infinity;
  const patientDeploySec = delays.deploySec;
  const totalSec = blocked
    ? Infinity
    : outboundRunSec + aedGrabSec + returnRunSec + patientDeploySec;
  if (!blocked) cumulativeTimeSec += patientDeploySec;

  return {
    totalSec,
    survivable240: totalSec <= 240,
    outboundRunSec,
    aedGrabSec,
    returnRunSec,
    patientDeploySec,
    totalElevationGainM: Number(elevationGain.toFixed(3)),
    peakFatigueLoad: Number(peakLoad.toFixed(4)),
    bottleneckEdgeIds: bottlenecks,
    segments,
  };
}

// ---------- 模型四：实证分阶段 AED 取用与开箱延迟分布 ----------

export interface LogNormalStageParams {
  t0: number;
  mu: number;
  sigma: number;
}

export interface CabinetDelayParams {
  locate: LogNormalStageParams;
  unbox: LogNormalStageParams;
  deploy: LogNormalStageParams;
}

export const CABINET_DELAY_PARAMS: Record<AedCabinetType, CabinetDelayParams> = {
  indoor_wall: {
    locate: { t0: 1.5, mu: 1.25, sigma: 0.45 },
    unbox: { t0: 2.5, mu: 1.5, sigma: 0.42 },
    deploy: { t0: 10.0, mu: 2.15, sigma: 0.32 },
  },
  outdoor_24h: {
    locate: { t0: 1.0, mu: 0.95, sigma: 0.35 },
    unbox: { t0: 3.5, mu: 1.75, sigma: 0.45 },
    deploy: { t0: 10.0, mu: 2.15, sigma: 0.32 },
  },
  reception_staffed: {
    locate: { t0: 1.0, mu: 1.0, sigma: 0.35 },
    unbox: { t0: 1.5, mu: 1.15, sigma: 0.35 },
    deploy: { t0: 10.0, mu: 2.15, sigma: 0.32 },
  },
};

export interface AedOperationDelays {
  locateSec: number;
  unboxSec: number;
  deploySec: number;
  grabSec: number;
  totalSec: number;
}

const Z_075 = 0.6744897501960817;

function sampleLogNormalStage(
  rng: Rng,
  params: LogNormalStageParams,
): number {
  // Box-Muller 标准正态（禁止 Math.random）
  const u1 = Math.max(rng(), 1e-12);
  const u2 = rng();
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  return params.t0 + Math.exp(params.mu + params.sigma * z);
}

function quantileStage(params: LogNormalStageParams, quantile: 0.5 | 0.75): number {
  const z = quantile === 0.75 ? Z_075 : 0;
  return params.t0 + Math.exp(params.mu + params.sigma * z);
}

/** 确定性分位（p50/p75）或单次 seeded 随机抽样。 */
export function sampleAedOperationDelays(
  cabinetType: AedCabinetType,
  config: Pick<PhysicsV2Config, "deterministicDelayQuantile" | "stochasticSeed">,
): AedOperationDelays {
  const params = CABINET_DELAY_PARAMS[cabinetType];
  let locateSec: number;
  let unboxSec: number;
  let deploySec: number;
  if (typeof config.stochasticSeed === "number") {
    const rng = createMulberry32(config.stochasticSeed);
    locateSec = sampleLogNormalStage(rng, params.locate);
    unboxSec = sampleLogNormalStage(rng, params.unbox);
    deploySec = sampleLogNormalStage(rng, params.deploy);
  } else {
    locateSec = quantileStage(params.locate, config.deterministicDelayQuantile);
    unboxSec = quantileStage(params.unbox, config.deterministicDelayQuantile);
    deploySec = quantileStage(params.deploy, config.deterministicDelayQuantile);
  }
  const grabSec = locateSec + unboxSec;
  return {
    locateSec,
    unboxSec,
    deploySec,
    grabSec,
    totalSec: grabSec + deploySec,
  };
}

export interface OperationMonteCarloResult {
  cabinetType: AedCabinetType;
  trials: number;
  seed: number;
  totals: number[];
  grabSecs: number[];
  deploySecs: number[];
  mean: number;
  median: number;
  p50: number;
  p90: number;
  min: number;
  max: number;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** 500 次确定性蒙特卡洛开箱分布采样（同 seed 比特级一致）。 */
export function runAedOperationMonteCarlo(
  cabinetType: AedCabinetType,
  trials: number = 500,
  seed: number = 20260401,
): OperationMonteCarloResult {
  const params = CABINET_DELAY_PARAMS[cabinetType];
  const rng = createMulberry32(seed);
  const totals: number[] = [];
  const grabSecs: number[] = [];
  const deploySecs: number[] = [];
  for (let i = 0; i < trials; i += 1) {
    const locate = sampleLogNormalStage(rng, params.locate);
    const unbox = sampleLogNormalStage(rng, params.unbox);
    const deploy = sampleLogNormalStage(rng, params.deploy);
    const grab = locate + unbox;
    grabSecs.push(grab);
    deploySecs.push(deploy);
    totals.push(grab + deploy);
  }
  const sorted = [...totals].sort((a, b) => a - b);
  const mean = totals.reduce((sum, v) => sum + v, 0) / Math.max(1, totals.length);
  const p50 = percentile(sorted, 0.5);
  return {
    cabinetType,
    trials,
    seed,
    totals,
    grabSecs,
    deploySecs,
    mean,
    median: p50,
    p50,
    p90: percentile(sorted, 0.9),
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };
}

/** 单次试验的确定性分位数总耗时（用于 campus MCLP 静态评估）。 */
export function deterministicOperationSec(
  cabinetType: AedCabinetType,
  quantile: 0.5 | 0.75,
): AedOperationDelays {
  return sampleAedOperationDelays(cabinetType, { deterministicDelayQuantile: quantile });
}
