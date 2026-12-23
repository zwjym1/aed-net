import * as THREE from 'three';
import type { PresetRuntime } from '../ui/coverageEngine';
import { floorPoint, sampleRoute } from './CameraRig';
import type { Rescue } from './rescue';

const amber = 0xffad21, green = 0x10dc8c;

function sign(text: string, returning: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#102338';
  ctx.strokeStyle = returning ? '#10dc8c' : '#ffad21';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.roundRect(6, 6, 756, 180, 32);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 92px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 384, 100, 710);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  sprite.scale.set(3.6, .9, 1);
  sprite.renderOrder = 12;
  return sprite;
}

export class WayfindingLayer extends THREE.Group {
  private runner = new THREE.Group();
  private pack = new THREE.Mesh(new THREE.BoxGeometry(.47, .58, .25), new THREE.MeshBasicMaterial({ color: green }));
  private wave = new THREE.Mesh(new THREE.RingGeometry(.91, 1, 64), new THREE.MeshBasicMaterial({ color: green, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  private sections: { group: THREE.Group; distance: number; direction: THREE.Vector3; origin: THREE.Vector3; marker?: THREE.Sprite }[] = [];
  private prep: number;
  private base: number;

  constructor(private readonly path: Rescue, runtime: PresetRuntime) {
    super();
    this.base = runtime.floors[0];
    this.prep = path.legs.findIndex(l => l.from === l.to);
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(.3, .85, 8, 16), new THREE.MeshStandardMaterial({ color: 0x24559d }));
    body.position.y = .75;
    const head = new THREE.Mesh(new THREE.SphereGeometry(.22), new THREE.MeshStandardMaterial({ color: 0xffd6ad }));
    head.position.y = 1.62;
    this.pack.position.set(0, 1, .32);
    this.runner.add(body, head, this.pack);
    this.wave.rotation.x = -Math.PI / 2;
    this.wave.renderOrder = 10;
    this.add(this.runner, this.wave);

    const shape = new THREE.Shape();
    shape.moveTo(0, .52);
    for (const [x, y] of [[.59, -.05], [.59, -.4], [0, .13], [-.59, -.4], [-.59, -.05]]) shape.lineTo(x, y);
    const geometry = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2);
    const materials = [amber, green].map(color => new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, toneMapped: false, transparent: true }));
    path.legs.forEach((leg, i) => {
      const returning = i > this.prep;
      const origin = floorPoint(leg.from, this.base);
      const direction = floorPoint(leg.to, this.base).sub(origin);
      const distance = direction.length();
      direction.normalize();
      const group = new THREE.Group();
      const vertical = leg.from.z !== leg.to.z;
      const previous = this.sections[i - 1]?.direction;
      const turn = previous && !previous.y ? previous.z * direction.x - previous.x * direction.z : 0;
      const text = i===this.prep ? 'AED · 取机' : vertical ? `${direction.y > 0 ? '↑ 上楼' : '↓ 下楼'} ${leg.to.z}F` :
        leg.note === '通过门禁' ? '门禁通道' : Math.abs(turn) > .25 ? (turn > 0 ? '← 左转' : '右转 →') : '';
      const marker = text ? sign(text, returning) : undefined;
      if (marker) {
        marker.position.copy(origin).addScaledVector(direction, leg.note === '通过门禁' ? distance / 2 : 0).y += 3.1;
        this.add(marker);
      }
      if (!distance) {
        this.wave.position.copy(origin).y += .53;
      } else if (!vertical) {
        group.rotation.y = Math.atan2(-direction.x, -direction.z);
        for (let d = 0; d < distance; d += 3) {
          const arrow = new THREE.Mesh(geometry, materials[returning ? 1 : 0]);
          arrow.position.set(0, .48, -d);
          arrow.renderOrder = 9;
          group.add(arrow);
        }
      }
      this.add(group);
      this.sections.push({ group, distance, direction, origin, marker });
    });
  }

  update(mode: 'god' | 'chase' | 'fpv', seconds: number, now: number): string {
    const prep = this.path.legs[this.prep];
    if (!prep) return '无可达 AED';
    const { position, forward, progress, index } = sampleRoute(this.path, seconds, this.base);
    const returning = seconds >= prep.end;
    this.runner.visible = mode !== 'fpv';
    this.runner.position.copy(position);
    this.runner.rotation.y = Math.atan2(-forward.x, -forward.z);
    this.pack.visible = returning;
    const pulse = (seconds - prep.start) / (prep.end - prep.start);
    this.wave.visible = pulse >= 0 && pulse < 1;
    if (this.wave.visible) {
      this.wave.scale.setScalar(.5 + pulse * 7);
      this.wave.material.opacity = 1 - pulse;
    }
    let remaining = 0;
    const offset = now * .003 % 3;
    this.sections.forEach(({ group, distance, direction, origin, marker }, i) => {
      const active = i >= index && (i > this.prep) === returning;
      group.visible = active;
      if (marker) {
        marker.visible = active && i <= index + 1;
        if(i===index && (direction.y || i===this.prep)){
          marker.position.copy(position).addScaledVector(forward,6).y += 2.4+direction.y*2;
        }
      }
      if (!active) return;
      const covered = i === index ? distance * progress : 0;
      remaining += distance - covered;
      group.position.copy(origin).addScaledVector(direction, offset);
      for (const arrow of group.children) {
        const d = offset - arrow.position.z;
        arrow.visible = d > covered && d < distance;
      }
    });
    return `${returning ? '携机折返 · 剩余' : '距 AED'} ${Math.ceil(remaining)} 米`;
  }
}
