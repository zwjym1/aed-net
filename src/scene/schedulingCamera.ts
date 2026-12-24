import * as THREE from "three";

/**
 * 调度视角（非 FPV）相机策略：
 * - 平滑运镜 flyTo({ target, position, durationMs })
 * - OrbitControls 极角钳制在调度安全区间 25°~78°，加阻尼与缩放上下限防穿地
 * - 第一人称 FPV 底层实现保留，但默认关闭（可按需打开）
 */

export interface SchedulingCameraConfig {
  /** 是否允许进入/展示第一人称 FPV；默认关闭。 */
  fpvEnabled: boolean;
  minPolarAngleDeg: number;
  maxPolarAngleDeg: number;
  dampingFactor: number;
  minDistance: number;
  maxDistance: number;
  minZoom: number;
  maxZoom: number;
}

export const DEFAULT_SCHEDULING_CAMERA_CONFIG: SchedulingCameraConfig = {
  fpvEnabled: false,
  minPolarAngleDeg: 25,
  maxPolarAngleDeg: 78,
  dampingFactor: 0.08,
  minDistance: 25,
  maxDistance: 6500,
  minZoom: 0.65,
  maxZoom: 8,
};

/** 运行时 FPV 可用开关（默认关闭；旧 FPV 类与调用方保持源码兼容）。 */
let fpvEnabled = DEFAULT_SCHEDULING_CAMERA_CONFIG.fpvEnabled;

export function isSchedulingFpvEnabled(): boolean {
  return fpvEnabled;
}

export function setSchedulingFpvEnabled(enabled: boolean): void {
  fpvEnabled = Boolean(enabled);
}

export function schedulingCameraConfig(overrides: Partial<SchedulingCameraConfig> = {}): SchedulingCameraConfig {
  return { ...DEFAULT_SCHEDULING_CAMERA_CONFIG, ...overrides };
}

export interface OrbitPolicyTarget {
  minPolarAngle: number;
  maxPolarAngle: number;
  enableDamping: boolean;
  dampingFactor: number;
  minDistance: number;
  maxDistance: number;
  minZoom?: number;
  maxZoom?: number;
}

/** 将调度安全区间（25°~78°）、阻尼与缩放/距离上下限写入 OrbitControls。 */
export function applySchedulingOrbitPolicy(
  controls: OrbitPolicyTarget,
  overrides: Partial<SchedulingCameraConfig> = {},
): SchedulingCameraConfig {
  const config = schedulingCameraConfig(overrides);
  const toRad = Math.PI / 180;
  controls.minPolarAngle = config.minPolarAngleDeg * toRad;
  controls.maxPolarAngle = config.maxPolarAngleDeg * toRad;
  controls.enableDamping = true;
  controls.dampingFactor = config.dampingFactor;
  controls.minDistance = config.minDistance;
  controls.maxDistance = config.maxDistance;
  if (controls.minZoom !== undefined) controls.minZoom = config.minZoom;
  if (controls.maxZoom !== undefined) controls.maxZoom = config.maxZoom;
  return config;
}

export type Vec3Like = THREE.Vector3 | readonly [number, number, number];

export interface FlyToParams {
  target: Vec3Like;
  position: Vec3Like;
  durationMs?: number;
}

function asVector(value: Vec3Like): THREE.Vector3 {
  if (Array.isArray(value)) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return (value as THREE.Vector3).clone();
}

function easeInOutCubic(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

export interface SmoothCameraFlight {
  /** 推进补间；返回 true 表示仍在飞行中。 */
  update(nowMs: number): boolean;
  cancel(): void;
  readonly done: boolean;
}

/**
 * 平滑运镜补间（纯 three 逻辑，不依赖 DOM）：插值相机位置与观察目标。
 * 调用方在渲染循环中执行 flight.update(nowMs)；到达后自动停止。
 */
export function startFlyTo(
  camera: THREE.Camera,
  controlsTarget: THREE.Vector3 | null,
  params: FlyToParams,
  nowMs: number = typeof performance !== "undefined" ? performance.now() : Date.now(),
): SmoothCameraFlight {
  const endPosition = asVector(params.position);
  const endTarget = asVector(params.target);
  const startPosition = camera.position.clone();
  const startTarget = controlsTarget ? controlsTarget.clone() : endTarget.clone();
  const durationMs = Math.max(0, params.durationMs ?? 900);
  let startTime = nowMs;
  let cancelled = false;
  let done = false;
  const apply = (t: number) => {
    const e = easeInOutCubic(t);
    camera.position.lerpVectors(startPosition, endPosition, e);
    const currentTarget = new THREE.Vector3().lerpVectors(startTarget, endTarget, e);
    if (controlsTarget) controlsTarget.copy(currentTarget);
    camera.lookAt(currentTarget);
    camera.updateMatrixWorld();
  };
  return {
    get done() {
      return done;
    },
    update(now: number): boolean {
      if (done || cancelled) return false;
      if (now < startTime) startTime = now;
      const t = durationMs <= 0 ? 1 : Math.min(1, (now - startTime) / durationMs);
      apply(t);
      if (t >= 1) {
        done = true;
        return false;
      }
      return true;
    },
    cancel(): void {
      cancelled = true;
      done = true;
    },
  };
}

/** 便捷一次性运镜：立即执行第一帧（用于无渲染循环的轻量调用方）。 */
export function flyToInstant(
  camera: THREE.Camera,
  controlsTarget: THREE.Vector3 | null,
  params: FlyToParams,
  nowMs?: number,
): SmoothCameraFlight {
  const flight = startFlyTo(camera, controlsTarget, params, nowMs);
  flight.update(nowMs ?? (typeof performance !== "undefined" ? performance.now() : Date.now()));
  return flight;
}
