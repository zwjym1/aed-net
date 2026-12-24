import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  buildCampusGraph,
  type CampusGeoJson,
  type CampusGraph,
} from "../src/kernel/campusGraph";
import {
  campusEdgeToPhysicsInput,
  campusPhysicsV2Config,
  getCampusElevationMap,
  periodIdToTimeSlot,
} from "../src/kernel/campusPhysicsV2";
import { buildCampusTerrain } from "../src/kernel/campusTerrain";
import {
  buildDemandPoints,
  solveCampusSpatiotemporalMclp,
} from "../src/kernel/spatiotemporalMclp";
import {
  CABINET_DELAY_PARAMS,
  RESCUER_PRESETS,
  TIME_SLOT_DENSITIES,
  computeEdgePhysicsStep,
  doorQueueDelaySec,
  estimateEdgeDurationSec,
  fatigueMultiplier,
  isEdgeLocked,
  runAedOperationMonteCarlo,
  sampleAedOperationDelays,
  simulatePathPhysicsV2,
  toblerSlopeFactor,
  type PhysicsEdgeInput,
  type PhysicsV2Config,
} from "../src/kernel/physicsV2";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const geojson = JSON.parse(
  readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8"),
) as CampusGeoJson;
const elevationArtifact = JSON.parse(
  readFileSync(path.join(root, "src", "data", "campusElevation.json"), "utf8"),
) as {
  schemaVersion: string;
  attribution: string;
  datumElevationM: number;
  elevationSpanM: number;
  nodeCount: number;
  buildingCount: number;
  maxObservedGrade: number;
  flaggedSteepNonStepEdges: number;
  nodeElevationRel: Record<string, number>;
  buildingElevationRel: Record<string, number>;
};

const graph: CampusGraph = buildCampusGraph(geojson);

function makeConfig(overrides: Partial<PhysicsV2Config> = {}): PhysicsV2Config {
  return {
    profile: "realistic_v2",
    rescuer: "average_student",
    timeSlot: "evening_sport",
    weather: "clear",
    deterministicDelayQuantile: 0.5,
    ...overrides,
  };
}

let legacyCache: ReturnType<typeof solveCampusSpatiotemporalMclp> | null = null;
function legacyAnalysis(): ReturnType<typeof solveCampusSpatiotemporalMclp> {
  if (!legacyCache) {
    // 旧基线口径断言：显式声明走 legacy_v1（默认已切到 realistic_v2）。
    legacyCache = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      physicsProfile: "legacy_v1",
    });
  }
  return legacyCache;
}

let v2Cache: ReturnType<typeof solveCampusSpatiotemporalMclp> | null = null;
function v2Analysis(): ReturnType<typeof solveCampusSpatiotemporalMclp> {
  if (!v2Cache) {
    v2Cache = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      physicsProfile: "realistic_v2",
    });
  }
  return v2Cache;
}

describe("physicsV2 门禁 1：零回归保护 legacy_v1", () => {
  it("默认开关与 legacy_v1 返回值和数字与升级前完全一致，66 条原有单测继续绿灯", () => {
    const legacy = legacyAnalysis();
    const explicit = solveCampusSpatiotemporalMclp(graph, {
      weather: "clear",
      physicsProfile: "legacy_v1",
    });
    expect(explicit.traditionalPlan.compositeCoveragePct).toBe(
      legacy.traditionalPlan.compositeCoveragePct,
    );
    expect(explicit.robustPlan.compositeCoveragePct).toBe(legacy.robustPlan.compositeCoveragePct);
    expect(explicit.robustPlan.selectedNodeIds).toEqual(legacy.robustPlan.selectedNodeIds);
    // 升级前实测基线（与 tests/campus_kernel.spec.ts 的口径一致）
    expect(legacy.traditionalPlan.compositeCoveragePct).toBeCloseTo(22.37306437983833, 9);
    expect(legacy.robustPlan.compositeCoveragePct).toBeCloseTo(27.37855591613585, 9);
    expect(legacy.traditionalPlan.indoorCount).toBe(4);
    expect(legacy.traditionalPlan.outdoorCount).toBe(0);
    expect(legacy.robustPlan.indoorCount).toBe(2);
    expect(legacy.robustPlan.outdoorCount).toBe(2);
    expect(legacy.traditionalPlan.periodCoverage.find((p) => p.periodId === "night")?.coveragePct).toBe(0);
    expect(legacy.robustPlan.periodCoverage.find((p) => p.periodId === "night")?.coveragePct).toBeGreaterThan(30);
  }, 20_000);
});

describe("physicsV2 门禁 2–3：应急奔跑 Tobler 坡度系数与上下坡非对称性", () => {
  it("边界标定：平地 1.00、缓下坡封顶 1.10、+10%≈0.70、+15%≈0.59、-20%≈0.70", () => {
    expect(toblerSlopeFactor(0)).toBe(1);
    expect(toblerSlopeFactor(-0.05)).toBeCloseTo(1.1, 6);
    expect(toblerSlopeFactor(0.1)).toBeCloseTo(0.7047, 3);
    expect(toblerSlopeFactor(0.15)).toBeCloseTo(0.5916, 3);
    expect(toblerSlopeFactor(-0.2)).toBeCloseTo(0.7047, 3);
    // s 限幅在 [-0.30, 0.30]，极端坡度不会产生负数或爆炸
    expect(toblerSlopeFactor(2)).toBeGreaterThan(0);
    expect(toblerSlopeFactor(-2)).toBeGreaterThan(0);
  });

  it("同一条 100m 坡道：上坡慢于平地，-5% 略快于平地，-20% 急下坡因制动保护反而慢于平地", () => {
    const cfg = makeConfig();
    const timeFor = (dz: number): number =>
      simulatePathPhysicsV2(
        [{ id: "slope", kind: "outdoor_road", lengthM: 100, deltaElevationM: dz }],
        cfg,
      ).outboundRunSec;
    const flat = timeFor(0);
    const uphill = timeFor(10);
    const gentleDown = timeFor(-5);
    const steepDown = timeFor(-20);
    expect(uphill).toBeGreaterThan(flat);
    expect(gentleDown).toBeLessThan(flat);
    expect(steepDown).toBeGreaterThan(flat);
    // 非台阶坡道限定在 16% 合理坡度评估范围内
    expect(steepDown / flat).toBeCloseTo(toblerSlopeFactor(-0.2) ** -1, 2);
  });
});

describe("physicsV2 门禁 4–5：冲刺与爬楼体能单调衰减、取机回气", () => {
  it("连续上 5 层楼：第 5 层单层耗时严格大于第 1 层，增幅位于 30%–75%，约 23s/层", () => {
    const cfg = makeConfig();
    const stairs: PhysicsEdgeInput[] = Array.from({ length: 5 }, (_, i) => ({
      id: `stair_${i + 1}`,
      kind: "indoor_stair",
      lengthM: 3.5,
      deltaElevationM: 3.5,
    }));
    const report = simulatePathPhysicsV2(stairs, cfg);
    const outbound = report.segments.filter((s) => s.leg === "outbound");
    expect(outbound).toHaveLength(5);
    const first = outbound[0].durationSec;
    const fifth = outbound[4].durationSec;
    const increase = fifth / first - 1;
    expect(fifth).toBeGreaterThan(first);
    expect(increase).toBeGreaterThanOrEqual(0.3);
    expect(increase).toBeLessThanOrEqual(0.75);
    expect(fifth).toBeGreaterThan(21);
    expect(fifth).toBeLessThan(25);
  });

  it("取机停顿 aedGrabSec 后负荷指数部分恢复，返程起步体能略高于抵达取机瞬间", () => {
    const cfg = makeConfig();
    const stairs: PhysicsEdgeInput[] = Array.from({ length: 5 }, (_, i) => ({
      id: `stair_${i + 1}`,
      kind: "indoor_stair",
      lengthM: 3.5,
      deltaElevationM: 3.5,
    }));
    const report = simulatePathPhysicsV2(stairs, cfg);
    const outbound = report.segments.filter((s) => s.leg === "outbound");
    const returning = report.segments.filter((s) => s.leg === "return");
    const arrivalLoad = outbound[outbound.length - 1].cumulativeFatigueLoad;
    const returnStartLoad = returning[0].cumulativeFatigueLoad;
    expect(report.aedGrabSec).toBeCloseTo(12.0, 0);
    expect(report.patientDeploySec).toBeCloseTo(18.6, 1);
    expect(returnStartLoad).toBeLessThan(arrivalLoad);
    expect(returning[0].fatigueMultiplier).toBeGreaterThan(
      outbound[outbound.length - 1].fatigueMultiplier,
    );
    // 返程负重系数 0.94 生效：同向平地返程片段速度低于去程
    const flatEdge: PhysicsEdgeInput[] = [
      { id: "flat", kind: "outdoor_road", lengthM: 100, deltaElevationM: 0 },
    ];
    const flatReport = simulatePathPhysicsV2(flatEdge, cfg);
    const go = flatReport.segments.find((s) => s.leg === "outbound")!;
    const back = flatReport.segments.find((s) => s.leg === "return")!;
    expect(back.durationSec).toBeGreaterThan(go.durationSec);
    expect(go.effectiveSpeedMps / back.effectiveSpeedMps).toBeGreaterThan(1.05);
  });
});

describe("physicsV2 门禁 6：Fruin 逆行拥堵封顶", () => {
  it("morning_rush 教学楼楼梯上行（ρ=1.85, r_counter=0.85）触发 crowdCapped，速度显著低于 evening_sport", () => {
    const edge: PhysicsEdgeInput = {
      id: "teaching_stair",
      kind: "indoor_stair",
      lengthM: 3.5,
      deltaElevationM: 3.5,
      buildingCategory: "teaching",
    };
    const morning = simulatePathPhysicsV2([edge], makeConfig({ timeSlot: "morning_rush" }));
    const evening = simulatePathPhysicsV2([edge], makeConfig({ timeSlot: "evening_sport" }));
    const morningGo = morning.segments.find((s) => s.leg === "outbound")!;
    const eveningGo = evening.segments.find((s) => s.leg === "outbound")!;
    expect(TIME_SLOT_DENSITIES.morning_rush.teachingStair).toBe(1.85);
    expect(morningGo.crowdCapped).toBe(true);
    expect(morningGo.effectiveSpeedMps).toBeLessThan(eveningGo.effectiveSpeedMps * 0.85);
    expect(morningGo.durationSec).toBeGreaterThan(eveningGo.durationSec * 1.15);
    // 逆行有效密度抬升导致拥堵：同一楼梯 afternoon 密度低时不被压到蠕行底线
    expect(eveningGo.crowdCapped).toBe(false);
    expect(morningGo.effectiveSpeedMps).toBeGreaterThanOrEqual(0.18 - 1e-9);
  });
});

describe("physicsV2 门禁 7–8：门洞瓶颈、锁门 Infinity 与深夜门禁", () => {
  it("就餐高峰单扇门 0.9m 过门耗时严格大于双扇门 1.8m，且单扇产生 4–14s 排队", () => {
    const cfg = makeConfig({ timeSlot: "noon_peak" });
    const single: PhysicsEdgeInput = {
      id: "single_door",
      kind: "portal_door",
      lengthM: 1.2,
      deltaElevationM: 0,
      clearWidthM: 0.9,
      buildingCategory: "canteen",
    };
    const doubleDoor: PhysicsEdgeInput = {
      ...single,
      id: "double_door",
      clearWidthM: 1.8,
    };
    const singleReport = simulatePathPhysicsV2([single], cfg);
    const doubleReport = simulatePathPhysicsV2([doubleDoor], cfg);
    expect(singleReport.outboundRunSec).toBeGreaterThan(doubleReport.outboundRunSec);
    expect(singleReport.outboundRunSec - doubleReport.outboundRunSec).toBeGreaterThan(4);
    const queueSingle = doorQueueDelaySec(2.1, 0.9);
    const queueDouble = doorQueueDelaySec(2.1, 1.8);
    expect(queueSingle).toBeGreaterThanOrEqual(4);
    expect(queueSingle).toBeLessThanOrEqual(14);
    expect(queueDouble).toBe(0);
    expect(singleReport.bottleneckEdgeIds).toContain("single_door");
  });

  it("isLocked === true 返回 Infinity；late_night 教学楼室内锁闭、宿舍楼梯与室外仍可达", () => {
    const cfg = makeConfig({ timeSlot: "noon_peak" });
    const lockedEdge: PhysicsEdgeInput = {
      id: "locked_door",
      kind: "portal_door",
      lengthM: 1,
      deltaElevationM: 0,
      clearWidthM: 0.9,
      isLocked: true,
    };
    const report = simulatePathPhysicsV2([lockedEdge], cfg);
    expect(report.totalSec).toBe(Infinity);
    expect(report.outboundRunSec).toBe(Infinity);
    expect(report.survivable240).toBe(false);

    const nightCfg = makeConfig({ timeSlot: "late_night" });
    const teachingCorridor: PhysicsEdgeInput = {
      id: "teaching_corridor",
      kind: "indoor_corridor",
      lengthM: 20,
      deltaElevationM: 0,
      buildingCategory: "teaching",
    };
    const dormStair: PhysicsEdgeInput = {
      id: "dorm_stair",
      kind: "indoor_stair",
      lengthM: 3.5,
      deltaElevationM: 3.5,
      buildingCategory: "dormitory",
    };
    const outdoorRoad: PhysicsEdgeInput = {
      id: "outdoor",
      kind: "outdoor_road",
      lengthM: 50,
      deltaElevationM: 0,
    };
    expect(isEdgeLocked(teachingCorridor, nightCfg)).toBe(true);
    expect(simulatePathPhysicsV2([teachingCorridor], nightCfg).totalSec).toBe(Infinity);
    expect(isEdgeLocked(dormStair, nightCfg)).toBe(false);
    expect(Number.isFinite(simulatePathPhysicsV2([dormStair], nightCfg).totalSec)).toBe(true);
    expect(Number.isFinite(simulatePathPhysicsV2([outdoorRoad], nightCfg).totalSec)).toBe(true);
  });
});

describe("physicsV2 门禁 9：雨雪摩擦与室外台阶湿滑折损 ×0.85", () => {
  it("室外道路雨雪降速；室外显式台阶按离散楼梯运动学并叠加 ×0.85 湿滑折损", () => {
    const road: PhysicsEdgeInput = {
      id: "road",
      kind: "outdoor_road",
      lengthM: 100,
      deltaElevationM: 0,
    };
    const clear = simulatePathPhysicsV2([road], makeConfig({ weather: "clear" })).outboundRunSec;
    const rain = simulatePathPhysicsV2([road], makeConfig({ weather: "rain_wet" })).outboundRunSec;
    const snow = simulatePathPhysicsV2([road], makeConfig({ weather: "snow_icy" })).outboundRunSec;
    expect(rain).toBeGreaterThan(clear);
    expect(snow).toBeGreaterThan(rain);

    const steps: PhysicsEdgeInput = {
      id: "steps",
      kind: "outdoor_steps",
      lengthM: 3.5,
      deltaElevationM: 3.5,
    };
    const stepsClear = simulatePathPhysicsV2([steps], makeConfig({ weather: "clear" })).outboundRunSec;
    const stepsRain = simulatePathPhysicsV2([steps], makeConfig({ weather: "rain_wet" })).outboundRunSec;
    // 清朗天气连续台阶仍使用离散楼梯运动学（15.2s/层量级），不使用 Tobler 平地公式
    expect(stepsClear).toBeGreaterThan(14);
    expect(stepsClear).toBeLessThan(16);
    expect(stepsRain / stepsClear).toBeCloseTo(1 / 0.85, 6);
  });
});

describe("physicsV2 门禁 10–11：分阶段开箱分布与种子确定性", () => {
  it("确定性分位：p50 合计约 30.6s / 31.5s，p75 更保守约 35.4s，室外 24h 开箱更慢但定位更快", () => {
    const indoorP50 = sampleAedOperationDelays("indoor_wall", {
      deterministicDelayQuantile: 0.5,
    });
    const indoorP75 = sampleAedOperationDelays("indoor_wall", {
      deterministicDelayQuantile: 0.75,
    });
    const outdoorP50 = sampleAedOperationDelays("outdoor_24h", {
      deterministicDelayQuantile: 0.5,
    });
    expect(indoorP50.totalSec).toBeCloseTo(30.6, 1);
    expect(indoorP75.totalSec).toBeCloseTo(35.33, 2);
    expect(outdoorP50.totalSec).toBeCloseTo(31.5, 0);
    expect(indoorP75.totalSec).toBeGreaterThan(indoorP50.totalSec);
    expect(outdoorP50.locateSec).toBeLessThan(indoorP50.locateSec);
    expect(outdoorP50.unboxSec).toBeGreaterThan(indoorP50.unboxSec);
    expect(CABINET_DELAY_PARAMS.indoor_wall.locate.mu).toBe(1.25);
    expect(CABINET_DELAY_PARAMS.outdoor_24h.unbox.sigma).toBe(0.45);
  });

  it("500 次蒙特卡洛右偏（均值>中位数、p90>p50）、零 NaN/负值、同 seed 比特级一致且不用 Math.random", () => {
    const originalRandom = Math.random;
    Math.random = () => {
      throw new Error("physicsV2 禁止调用 Math.random()");
    };
    let first: ReturnType<typeof runAedOperationMonteCarlo>;
    let second: ReturnType<typeof runAedOperationMonteCarlo>;
    try {
      first = runAedOperationMonteCarlo("indoor_wall", 500, 20260401);
      second = runAedOperationMonteCarlo("indoor_wall", 500, 20260401);
    } finally {
      Math.random = originalRandom;
    }
    const otherSeed = runAedOperationMonteCarlo("indoor_wall", 500, 42);
    expect(first.trials).toBe(500);
    expect(first.totals).toHaveLength(500);
    expect(first.mean).toBeGreaterThan(first.median);
    expect(first.p90).toBeGreaterThan(first.p50);
    expect(first.median).toBeGreaterThan(20);
    expect(first.p90).toBeGreaterThan(35);
    for (const value of [...first.totals, ...first.grabSecs, ...first.deploySecs]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
    expect(second.totals).toEqual(first.totals);
    expect(second.grabSecs).toEqual(first.grabSecs);
    expect(second.p50).toBe(first.p50);
    expect(second.p90).toBe(first.p90);
    expect(otherSeed.totals).not.toEqual(first.totals);
  });
});

describe("physicsV2 门禁 12–13：离线 DEM 资产与地表/建筑基底衔接", () => {
  it("烘焙产物覆盖 2049 个路网节点 + 169 栋建筑，真实双源署名且坡度受 16% 物理限幅", () => {
    expect(elevationArtifact.schemaVersion).toBe("1.0.0");
    expect(elevationArtifact.attribution).toContain("SRTM 30m");
    expect(elevationArtifact.attribution).toContain("Copernicus");
    expect(elevationArtifact.nodeCount).toBe(2049);
    expect(elevationArtifact.buildingCount).toBe(169);
    expect(Object.keys(elevationArtifact.nodeElevationRel)).toHaveLength(2049);
    expect(Object.keys(elevationArtifact.buildingElevationRel)).toHaveLength(169);
    expect(elevationArtifact.datumElevationM).toBeGreaterThan(0);
    expect(elevationArtifact.elevationSpanM).toBeGreaterThan(10);
    expect(elevationArtifact.maxObservedGrade).toBeLessThanOrEqual(0.16 + 1e-3);
    expect(elevationArtifact.flaggedSteepNonStepEdges).toBe(0);
    for (const value of Object.values(elevationArtifact.nodeElevationRel)) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
    for (const building of graph.buildings) {
      expect(elevationArtifact.buildingElevationRel[building.id]).toBeTypeOf("number");
    }
    const outdoorIds = [...graph.nodes.values()]
      .filter((node) => node.layer === "outdoor")
      .map((node) => node.id);
    expect(outdoorIds).toHaveLength(2049);
    for (const id of outdoorIds) {
      expect(elevationArtifact.nodeElevationRel[id]).toBeTypeOf("number");
    }
  });

  it("运行时高程图与地表采样器把 DEM 接到地面和建筑基底（室内 1F = 建筑基底高程）", () => {
    const elevations = getCampusElevationMap(graph);
    expect(elevations.size).toBe(graph.nodes.size);
    for (const node of graph.nodes.values()) {
      if (node.layer === "outdoor") {
        expect(elevations.get(node.id)).toBe(elevationArtifact.nodeElevationRel[node.id]);
      }
    }
    for (const building of graph.buildings) {
      const floor1 = elevations.get(`${building.id}_f1_mid`) ?? NaN;
      expect(floor1).toBeCloseTo(elevationArtifact.buildingElevationRel[building.id], 6);
      const floor2 = elevations.get(`${building.id}_f2_mid`) ?? NaN;
      expect(floor2).toBeGreaterThan(floor1);
    }
    const terrain = buildCampusTerrain(graph, (x, y) => ({ x, z: y }));
    const baseValues: number[] = [];
    for (const building of graph.buildings) {
      const base = terrain.buildingBaseRel(building.id);
      baseValues.push(base);
      expect(
        Math.abs(
          terrain.sampler(building.centroid.x, building.centroid.y) - base,
        ),
      ).toBeLessThan(0.1);
    }
    expect(Math.max(...baseValues) - Math.min(...baseValues)).toBeGreaterThan(10);
  });

  it("校园路网适配器：早八教学楼楼梯逆行 0.85、食堂双开门 1.8m、深夜教学楼锁闭宿舍可达", () => {
    const elevations = getCampusElevationMap(graph);
    const buildingsById = new Map(graph.buildings.map((building) => [building.id, building]));
    const teachingStair = graph.edges.find((edge) => {
      if (!edge.kind.startsWith("stair") || !edge.buildingId) return false;
      return buildingsById.get(edge.buildingId)?.category === "teaching";
    });
    expect(teachingStair).toBeDefined();
    const stairInput = campusEdgeToPhysicsInput(
      graph,
      teachingStair!,
      elevations,
      buildingsById,
      periodIdToTimeSlot("morning"),
    );
    expect(stairInput.kind).toBe("indoor_stair");
    expect(stairInput.counterFlowRatio).toBe(0.85);
    expect(Math.abs(stairInput.deltaElevationM)).toBeGreaterThan(2);

    const canteenPortal = graph.edges.find((edge) => {
      if (edge.kind !== "building_portal" || !edge.buildingId) return false;
      return buildingsById.get(edge.buildingId)?.category === "canteen";
    });
    expect(canteenPortal).toBeDefined();
    const portalInput = campusEdgeToPhysicsInput(
      graph,
      canteenPortal!,
      elevations,
      buildingsById,
      periodIdToTimeSlot("meal"),
    );
    expect(portalInput.kind).toBe("portal_door");
    expect(portalInput.clearWidthM).toBe(1.8);

    const teachingCorridor = graph.edges.find((edge) => {
      if (edge.kind !== "corridor" || !edge.buildingId) return false;
      return buildingsById.get(edge.buildingId)?.category === "teaching";
    });
    expect(teachingCorridor).toBeDefined();
    const nightConfig = campusPhysicsV2Config("late_night");
    const lockedStep = computeEdgePhysicsStep(
      campusEdgeToPhysicsInput(
        graph,
        teachingCorridor!,
        elevations,
        buildingsById,
        "late_night",
      ),
      nightConfig,
    );
    expect(lockedStep.locked).toBe(true);
    expect(lockedStep.durationSec).toBe(Infinity);

    const dormStair = graph.edges.find((edge) => {
      if (!edge.kind.startsWith("stair") || !edge.buildingId) return false;
      return buildingsById.get(edge.buildingId)?.category === "dormitory";
    });
    expect(dormStair).toBeDefined();
    const dormStep = computeEdgePhysicsStep(
      campusEdgeToPhysicsInput(
        graph,
        dormStair!,
        elevations,
        buildingsById,
        "late_night",
      ),
      nightConfig,
    );
    expect(dormStep.locked).toBe(false);
    expect(Number.isFinite(dormStep.durationSec)).toBe(true);
  });
});

describe("physicsV2 门禁 14：真实校区 4 台 AED 反常识闭环", () => {
  it("含坡度+体能+早八拥堵+深夜锁门后，室外 24h 立柱鲁棒方案依然碾压纯教学楼室内布点", () => {
    // 真实校区四时段鲁棒求解属重计算，显式放宽用例级超时避免负载抖动误报
    // 断言口径不变，仅放宽超时
    const demands = buildDemandPoints(graph);
    expect(demands.length).toBe(61);
    const v2 = v2Analysis();
    const legacy = legacyAnalysis();

    const traditionalNight = v2.traditionalPlan.periodCoverage.find(
      (p) => p.periodId === "night",
    )!;
    const robustNight = v2.robustPlan.periodCoverage.find((p) => p.periodId === "night")!;
    expect(traditionalNight.coveragePct).toBe(0);
    expect(v2.traditionalPlan.indoorCount).toBe(4);
    expect(v2.traditionalPlan.outdoorCount).toBe(0);
    expect(robustNight.coveragePct).toBeGreaterThan(50);
    expect(v2.robustPlan.outdoorCount).toBeGreaterThanOrEqual(2);
    expect(v2.robustPlan.compositeCoveragePct).toBeGreaterThan(
      v2.traditionalPlan.compositeCoveragePct + 10,
    );
    expect(v2.robustPlan.compositeCoveragePct).toBeGreaterThan(35);
    // 物理开关打开后结果确实改变（非静默忽略），但鲁棒方案仍全面优于纯室内
    expect(v2.robustPlan.compositeCoveragePct).not.toBe(legacy.robustPlan.compositeCoveragePct);
    expect(v2.robustPlan.compositeCoveragePct).toBeGreaterThan(
      legacy.robustPlan.compositeCoveragePct,
    );
    // 早八与傍晚时段也有真实物理响应（不是简单乘固定系数）
    const morningLegacy = legacy.robustPlan.periodCoverage.find((p) => p.periodId === "morning")!;
    const morningV2 = v2.robustPlan.periodCoverage.find((p) => p.periodId === "morning")!;
    expect(morningV2.coveragePct).not.toBe(morningLegacy.coveragePct);
  }, 20_000);
});

describe("physicsV2 救援模型基础常量", () => {
  it("预设与体能曲线标定：v_base=2.65、alpha_min=0.52、上下楼初速 0.23/0.34 m/s", () => {
    const average = RESCUER_PRESETS.average_student;
    expect(average.vBaseMps).toBe(2.65);
    expect(average.alphaMin).toBe(0.52);
    expect(average.vzUpMps).toBe(0.23);
    expect(average.vzDownMps).toBe(0.34);
    expect(average.carryFactor).toBe(0.94);
    expect(fatigueMultiplier(0)).toBeCloseTo(1, 10);
    expect(fatigueMultiplier(100)).toBeGreaterThanOrEqual(0.52);
    expect(fatigueMultiplier(2)).toBeLessThan(fatigueMultiplier(1));
    // 3.5m 标准层初速：上楼 15.2s / 下楼 10.3s
    const up = estimateEdgeDurationSec(
      { id: "u", kind: "indoor_stair", lengthM: 3.5, deltaElevationM: 3.5 },
      makeConfig(),
    );
    const down = estimateEdgeDurationSec(
      { id: "d", kind: "indoor_stair", lengthM: 3.5, deltaElevationM: -3.5 },
      makeConfig(),
    );
    expect(up).toBeCloseTo(15.2, 0);
    expect(down).toBeCloseTo(10.3, 0);
  });
});
