import * as THREE from 'three';
import type { AedNode } from '../types/aed';
import type { PresetRuntime } from '../ui/coverageEngine';
import type { Rescue } from './rescue';
import { startFlyTo, type FlyToParams, type SmoothCameraFlight } from './schedulingCamera';

export function floorPoint(n: AedNode, base: number) {
  return new THREE.Vector3(n.x, (n.z - base) * 12, n.y);
}

export function sampleRoute(path: Rescue, seconds: number, base: number) {
  const { legs } = path;
  const next = legs.findIndex(l => seconds < l.end);
  const index = next < 0 ? legs.length - 1 : next;
  const leg = legs[index];
  const position = floorPoint(leg?.from ?? path.victim, base);
  const progress = leg && leg.end > leg.start ? THREE.MathUtils.clamp((seconds - leg.start) / (leg.end - leg.start), 0, 1) : 1;
  if (leg) position.lerp(floorPoint(leg.to, base), progress);
  // 竖直楼梯没有水平朝向，沿用入梯方向；起点即楼梯则朝向出口。
  const flat = (l: typeof leg) => l.from.x !== l.to.x || l.from.y !== l.to.y;
  let i = index;
  while (i >= 0 && !flat(legs[i])) i--;
  const heading = legs[i] ?? legs.find(flat);
  const forward = heading ? new THREE.Vector3(heading.to.x - heading.from.x, 0, heading.to.y - heading.from.y).normalize() : new THREE.Vector3(0, 0, -1);
  const slope = leg ? Math.sign(leg.to.z - leg.from.z) : 0;
  const moving = !!leg && leg.from !== leg.to && next >= 0;
  return { position, forward, slope, moving, progress, index };
}

export class CameraRig {
  readonly camera = new THREE.PerspectiveCamera(72, 1, .15, 2600);
  private last = 0;
  private previous?: Rescue;
  private yaw = new THREE.Quaternion();
  private pitch = new THREE.Quaternion();
  private chase = 0;
  private phase = 0;

  private flight?: SmoothCameraFlight;

  constructor(private readonly runtime?: PresetRuntime) {}

  /** 平滑运镜到指定机位与观察目标（不影响 FPV update 的既有行为）。 */
  flyTo(params: FlyToParams) {
    this.flight?.cancel();
    this.flight = startFlyTo(this.camera, null, params);
  }

  tickFlight(now: number) {
    if (this.flight && !this.flight.update(now)) this.flight = undefined;
  }

  update(mode: 'chase' | 'fpv', path: Rescue, seconds: number, now: number, aspect: number) {
    const { camera } = this;
    const { position, forward, slope, moving } = sampleRoute(path, seconds, this.runtime?.floors[0] ?? 1);
    const blend = path !== this.previous ? 1 : 1 - Math.exp(-Math.max(0, now - this.last) / 115);
    if(moving)this.phase += Math.min(80,now-this.last)*(slope?.009:.014);
    this.chase=THREE.MathUtils.lerp(this.chase,Number(mode==='chase'),blend);
    this.previous = path;
    this.last = now;
    this.yaw.slerp(new THREE.Quaternion().setFromAxisAngle(camera.up, Math.atan2(-forward.x, -forward.z)), blend);
    this.pitch.slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), slope * .42), blend);
    const direction = new THREE.Vector3(0, 0, -1).applyQuaternion(this.yaw);
    camera.position.copy(position).addScaledVector(direction,-3.6*this.chase);
    camera.position.y += 1.65 + .75*this.chase + .055*(1-this.chase)*Math.sin(this.phase);
    camera.quaternion.copy(this.yaw).multiply(this.pitch);
    camera.rotateX(-Math.atan2(2.4,3.6+2.5)*this.chase);
    camera.rotateZ(.012*(1-this.chase)*Math.sin(this.phase*.5));
    if (camera.aspect !== aspect) {
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
  }
}
