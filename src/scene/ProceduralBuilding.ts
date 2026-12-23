import * as THREE from 'three';
import { facadeTexture, trackTexture } from './ProceduralTextures';
import type { AedNode, AedPreset } from '../types/aed';
import type { PlanEvaluation, PresetRuntime } from '../ui/coverageEngine';

const STEP = 12;
const green = 0x10b981, orange = 0xf97316, red = 0xef4444;
const amber = 0xffb544, cyan = 0x4ae8ff;
const solid = (color: number, map: THREE.Texture | null = null) =>
  new THREE.MeshStandardMaterial({ color, map, roughness: .82, transparent: true });
const glow = (color: number) => new THREE.LineBasicMaterial({
  color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
});
const tint = (color: number, opacity: number) => new THREE.MeshBasicMaterial({
  color, transparent: true, opacity, depthWrite: false, toneMapped: false,
});

// 每层按材质批量绘制，楼层拉开时只移动父组。
class Batch {
  matrices: THREE.Matrix4[] = [];
  add(x: number, h: number, y: number, w: number, height: number, d: number, angle = 0) {
    this.matrices.push(new THREE.Matrix4().makeRotationY(angle)
      .scale(new THREE.Vector3(w, height, d)).setPosition(x, h, y));
  }
  draw(group: THREE.Group, material: THREE.Material, geometry: THREE.BufferGeometry) {
    const mesh = new THREE.InstancedMesh(geometry, material, this.matrices.length);
    this.matrices.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.receiveShadow = mesh.castShadow = material instanceof THREE.MeshStandardMaterial;
    group.add(mesh);
    return mesh;
  }
}

function lines(group: THREE.Object3D, coords: number[], material: THREE.LineBasicMaterial) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
  const mesh = new THREE.LineSegments(geo, material);
  if (material instanceof THREE.LineDashedMaterial) mesh.computeLineDistances();
  group.add(mesh);
  return mesh;
}

function field(nodes: AedNode[], group: THREE.Group, solids: Batch, gate?: number) {
  const xs = nodes.map(n => n.x), ys = nodes.map(n => n.y);
  const left = Math.min(...xs) - 15, right = Math.max(...xs) + 15;
  const top = Math.min(...ys) - 22.5, bottom = Math.max(...ys) + 22.5;
  const x = (left + right) / 2, y = (top + bottom) / 2;
  const w = right - left, d = bottom - top;
  const grass = new THREE.Mesh(new THREE.BoxGeometry(w, 1.2, d), solid(0x538457));
  grass.position.set(x, -.6, y);
  grass.receiveShadow = true;
  group.add(grass);
  for (const side of [left, right]) solids.add(side, 2, y, 1.1, 4, d);
  solids.add(x, 2, bottom, w, 4, 1.1);
  if (gate !== undefined) {
    solids.add((left + gate - 8) / 2, 2, top, gate - 8 - left, 4, 1.1);
    solids.add((right + gate + 8) / 2, 2, top, right - gate - 8, 4, 1.1);
    for (const dx of [-8, 8]) solids.add(gate + dx, 3, top, 2, 6, 2);
  } else solids.add(x, 2, top, w, 4, 1.1);

  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 92.52 / 176.91), solid(0xffffff, trackTexture()));
  pitch.rotation.x = -Math.PI / 2;
  pitch.position.set(x, .025, y);
  pitch.receiveShadow = true;
  group.add(pitch);
  const markings: number[] = [];
  function stroke(ax: number, ay: number, bx: number, by: number) {
    const scale = w / 176.91;
    markings.push(x + ax * scale, .58, y + ay * scale, x + bx * scale, .58, y + by * scale);
  }
  function arc(cx: number, r: number, start: number, length: number) {
    const point = (i: number) => start + length * i / 64;
    for (let i = 0; i < 64; i++) {
      const a = point(i), b = point(i + 1);
      stroke(cx + r * Math.cos(a), r * Math.sin(a), cx + r * Math.cos(b), r * Math.sin(b));
    }
  }
  for (const r of [36.5, 41.38, 46.26]) {
    for (const sign of [-1, 1]) {
      stroke(-42.195, sign * r, 42.195, sign * r);
      arc(sign * 42.195, r, -sign * Math.PI / 2, Math.PI);
    }
  }
  arc(0, 10, 0, Math.PI * 2);
  stroke(0, -27, 0, 27);
  for (const sign of [-1, 1]) {
    stroke(-48, sign * 27, 48, sign * 27);
    stroke(sign * 48, -27, sign * 48, 27);
    stroke(sign * 34, -15, sign * 34, 15);
    for (const end of [-15, 15]) stroke(sign * 34, end, sign * 48, end);
  }
  const markingsMesh = lines(group, markings, glow(cyan));
  markingsMesh.renderOrder = 3;
  return { grass, pitch, markingsMesh };
}

type Heat = { mesh: THREE.InstancedMesh; ids: string[]; start: THREE.Color[]; end: THREE.Color[] };

export class ProceduralBuilding extends THREE.Group {
  readonly targets: THREE.Mesh[] = [];
  private readonly picks = new Map<string, THREE.Mesh>();
  private readonly levels = new Map<number, THREE.Group>();
  private readonly heat: Heat[] = [];
  private readonly vertical = new THREE.Group();
  private readonly guides = new THREE.Group();
  private readonly graph = new THREE.Group();
  private readonly discs = new THREE.Group();
  private readonly outline = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry()),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, depthTest: false, depthWrite: false }));
  private changed = -Infinity;
  private planar = false;
  private readonly slab = solid(0xd6cabe);
  private readonly trim = solid(0xe6ded0);
  private readonly facade = solid(0xffffff, facadeTexture());
  private readonly roof = tint(0x92877b, .48);
  private readonly wire = glow(amber);
  private readonly rail = glow(cyan);
  private readonly warning = tint(0xff2035, .2);
  private readonly curtains = tint(0xff263b, .45);
  private readonly alerts: { mesh: THREE.InstancedMesh; ids: string[]; matrices: THREE.Matrix4[] }[] = [];
  private field?: ReturnType<typeof field>;
  private mix = 0;
  private immersive = false;

  constructor(private readonly runtime: PresetRuntime, layout: AedPreset, plan: PlanEvaluation) {
    super();
    const { floors, nodeById, preset } = runtime;
    const cube = new THREE.BoxGeometry();
    this.facade.map!.repeat.y = .5;
    this.facade.emissiveMap = this.facade.map;
    this.facade.emissive.set(0xffce8c);
    this.facade.emissiveIntensity = .32;
    this.warning.blending = THREE.AdditiveBlending;
    const entrances = new Set<string>();
    const ascending = new Set<string>(), descending = new Set<string>();
    const pads = tint(0xffffff, .54);
    const pick = new THREE.MeshBasicMaterial({ visible: false });
    const pickBox = new THREE.BoxGeometry().translate(0, .5, 0);
    this.outline.position.y = .5;
    const guides: number[] = [], topology: number[] = [], points: number[] = [];
    const open = new Set(preset.edges.map(e => `${e.src}>${e.dst}`));
    const blocked = new Set<string>();
    const height = (n: AedNode) => (n.z - floors[0]) * STEP;
    const vertex = (n: AedNode) => [n.x, height(n), n.y];
    this.add(this.vertical, this.discs);
    this.vertical.add(this.graph, this.guides);
    this.outline.visible = false;
    this.outline.renderOrder = 15;
    this.add(this.outline);
    for (const floor of floors) {
      const group = new THREE.Group();
      this.levels.set(floor, group);
      this.add(group);
    }
    const seen = new Set<string>();
    for (const e of preset.edges) {
      const key = [e.src, e.dst].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      topology.push(...vertex(nodeById.get(e.src)!), ...vertex(nodeById.get(e.dst)!));
    }
    for (const n of preset.nodes) points.push(...vertex(n));
    const wire = lines(this.graph, topology, new THREE.LineBasicMaterial({ color: 0x334155,
      transparent: true, opacity: .84, depthTest: false, depthWrite: false }));
    wire.renderOrder = 8;
    const dots = new THREE.Points(new THREE.BufferGeometry().setAttribute('position',
      new THREE.Float32BufferAttribute(points, 3)), new THREE.PointsMaterial({ color: 0x1e293b,
      size: 5, sizeAttenuation: false, transparent: true, depthTest: false, depthWrite: false }));
    dots.renderOrder = 9;
    this.graph.add(dots);

    const roads = new Batch(), landscape = new Batch(), crowns = new Batch();
    let gate: number | undefined;
    for (const edge of layout.edges) {
      const a = nodeById.get(edge.src)!, b = nodeById.get(edge.dst)!;
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      const vertical = a.z !== b.z;
      if (vertical) {
        ascending.add(a.z < b.z ? a.nodeId : b.nodeId);
        descending.add(a.z > b.z ? a.nodeId : b.nodeId);
        if (a.z < b.z) for (const dx of [-4, 4]) for (const dy of [-4, 4]) {
          guides.push(a.x + dx, height(a), a.y + dy, b.x + dx, height(b), b.y + dy);
        }
      } else if (edge.kind === 'gate' || a.zone !== b.zone) {
        if (edge.kind === 'gate') gate = x;
        entrances.add(`${a.nodeId}:${Math.sign(b.x - a.x || b.y - a.y)}`);
        entrances.add(`${b.nodeId}:${Math.sign(a.x - b.x || a.y - b.y)}`);
        if (a.nodeId < b.nodeId) {
          const inset = (n: AedNode) => n.zone === 'playground' ? 22.5 : n.zone === 'courtyard' ? 7 : 13;
          const angle = Math.atan2(b.y - a.y, b.x - a.x), offset = (inset(a) - inset(b)) / 2;
          roads.add(x + offset * Math.cos(angle), -.45, y + offset * Math.sin(angle),
            Math.hypot(a.x - b.x, a.y - b.y) - inset(a) - inset(b), .9, 12, -angle);
          if (a.y === b.y) {
            for (const side of [-1, 1]) for (const offset of [-10, 10]) {
              landscape.add(x + offset, 2, y + side * 15, .9, 5, .9);
              crowns.add(x + offset, 7, y + side * 15, 4, 5.5, 4);
            }
          }
        }
      }
      const key = [edge.src, edge.dst].sort().join('|');
      if (open.has(`${edge.src}>${edge.dst}`) || blocked.has(key)) continue;
      blocked.add(key);
      const curtain = new THREE.Mesh(cube, this.curtains);
      curtain.scale.set(vertical ? 9 : 14, vertical ? STEP : 9, vertical ? 9 : .7);
      curtain.rotation.y = vertical ? 0 : Math.atan2(b.x - a.x, b.y - a.y);
      curtain.position.set(x, vertical ? (height(a) + height(b)) / 2 : 4.5, y);
      curtain.renderOrder = 6;
      const border = new THREE.LineSegments(new THREE.EdgesGeometry(cube),
        new THREE.LineBasicMaterial({ color: red, transparent: true }));
      border.renderOrder = 7;
      const bars: number[] = [];
      for (let i = -4; i <= 4; i++) bars.push(i / 10, -.5, .51, i / 10, .5, .51);
      lines(curtain, bars, glow(0xff2433)).renderOrder = 7;
      curtain.add(border);
      (vertical ? this.vertical : this.levels.get(a.z)!).add(curtain);
    }
    lines(this.guides, guides, new THREE.LineDashedMaterial({ color: cyan, dashSize: .9,
      gapSize: .8, transparent: true, opacity: .88, depthTest: false, depthWrite: false })).renderOrder = 5;
    if (gate !== undefined) {
      const lawn = layout.nodes.filter(n => n.zone === 'playground');
      for (const x of new Set(lawn.map(n => n.x))) {
        if (Math.abs(x - gate) < 14) continue;
        const y = Math.min(...lawn.map(n => n.y)) - 32;
        landscape.add(x, 2, y, .9, 5, .9);
        crowns.add(x, 7, y, 3.7, 5, 3.7);
      }
    }
    if (roads.matrices.length) roads.draw(this, this.slab, cube);
    if (crowns.matrices.length) {
      landscape.draw(this, solid(0x71523b), cube);
      crowns.draw(this, solid(0x527c53), new THREE.IcosahedronGeometry(1, 1));
    }

    for (const [floor, group] of this.levels) {
      const nodes = layout.nodes.filter(n => n.z === floor);
      const ground = nodes.filter(n => n.zone === 'playground');
      const solids = new Batch(), walls = new Batch(), frames = new Batch(), roofs = new Batch();
      const heat = new Batch(), ids: string[] = [], rails: number[] = [], edges: number[] = [];
      const alerts = new Batch(), rooms: string[] = [];
      if (ground.length) this.field = field(ground, group, solids, gate);
      for (const n of nodes) {
        const { x, y, nodeId, zone } = n;
        const lawn = zone === 'playground', yard = zone === 'courtyard';
        const across = zone.startsWith('building_');
        const span = zone.startsWith('floor_') ? 30 : across ? 24 : 25;
        const w = lawn ? 29.5 : yard ? 14 : across ? 26 : span;
        const d = lawn ? 44.5 : yard ? 14 : across ? span : 26;
        const target = new THREE.Mesh(pickBox, pick);
        const h = lawn || yard ? .5 : 10;
        target.scale.set(w - .3, h, d - .3);
        target.position.set(x, 0, y);
        target.userData.id = nodeId;
        this.picks.set(nodeId, target);
        this.targets.push(target);
        group.add(target);
        const box = (batch: Batch, u: number, v: number, level: number, width: number, depth: number, size: number) => {
          if (across) batch.add(x + v, level, y + u, depth, size, width);
          else batch.add(x + u, level, y + v, width, size, depth);
          if (batch === heat) ids.push(nodeId);
        };
        // 上层楼板绕开原位升降的楼梯轴，踏步放在侧边，不侵入横向通道。
        if (descending.has(nodeId)) {
          box(solids, 0, 8.5, -.66, span, 9, 1.32);
          box(solids, 0, -12, -.66, span, 2, 1.32);
          box(solids, 2 - span / 4, -7.5, -.66, span / 2 + 4, 7, 1.32);
          box(solids, 5.5 + span / 4, -7.5, -.66, span / 2 - 11, 7, 1.32);
          for (const side of [-1, 1]) {
            box(solids, side * (span + 8) / 4, 0, -.66, span / 2 - 4, 8, 1.32);
          }
        } else if (!lawn) solids.add(x, -.66, y, w, 1.32, d);
        if (lawn || yard) {
          box(heat, 0, 0, .2, w - .4, d - .4, .4);
          continue;
        }
        box(heat, 0, 0, .15, span - 1.5, 24.8, .3);
        const top = floor === floors[floors.length - 1];
        if (top) box(roofs, 0, 0, 10.8, span, 26, .45);
        rooms.push(nodeId, nodeId);
        box(alerts, 0, 0, 5.2, span - 2, 23, 10.4);
        box(alerts, 0, 0, 18, 1.8, 1.8, 36);
        const point = (u: number, v: number, h: number) => across ? [x + v, h, y + u] : [x + u, h, y + v];
        for (const sign of [-1, 1]) {
          box(heat, 0, sign * 13.02, -.48, span - 1, .22, .96);
          const end = !nodes.some(other => other.zone === zone &&
            (across ? other.y - y : other.x - x) === sign * span);
          if (end) {
            box(heat, sign * (span / 2 + .02), 0, -.48, .22, 25.8, .96);
            box(walls, sign * (span / 2 - .35), 0, 5.3, .7, 23.6, 10.6);
            if (top) box(frames, sign * (span / 2 - .4), 0, 11.55, .8, 24, 1.9);
          }
          if (entrances.has(`${nodeId}:${sign}`)) {
            for (const side of [-1, 1]) box(walls, side * (span + 10) / 4, sign * 12.25, 5.3, span / 2 - 5, .9, 10.6);
          } else box(walls, 0, sign * 12.25, 5.3, span, .9, 10.6);
          box(frames, -span / 2 + .45, sign * 12.25, 5.3, .9, 1.25, 10.6);
          box(frames, 0, sign * 12.4, 10.36, span, 1.2, .48);
          if (top) box(frames, 0, sign * 12.4, 11.55, span, .9, 1.9);
          const u = sign * span / 2, v = sign * 13;
          edges.push(...point(-u, v, 0), ...point(u, v, 0), ...point(u, v, 0), ...point(u, v, 10.6),
            ...point(-u, v, 10.6), ...point(u, v, 10.6));
          rails.push(...point(u, -v, 0), ...point(u, v, 0), ...point(-u, sign * 4, .1), ...point(u, sign * 4, .1));
        }
        if (ascending.has(nodeId)) {
          for (let i = 0; i < 16; i++) {
            const level = (i + 1) * STEP / 16;
            const v = i < 8 ? -5.75 : -9.25;
            const u = i < 8 ? 4 + i * .875 : 11 - (i - 8) * .875;
            box(frames, u + (i < 8 ? .4375 : -.4375), v, level - .375, .875, 3.5, .75);
            rails.push(...point(u, v - 1.75, level), ...point(u, v + 1.75, level));
          }
        }
      }
      solids.draw(group, this.slab, cube);
      walls.draw(group, this.facade, cube);
      frames.draw(group, this.trim, cube);
      if (roofs.matrices.length) roofs.draw(group, this.roof, cube).renderOrder = 2;
      lines(group, edges, this.wire).renderOrder = 4;
      lines(group, rails, this.rail).renderOrder = 4;
      const columns = alerts.draw(group, this.warning, cube);
      columns.renderOrder = 3;
      this.alerts.push({ mesh: columns, ids: rooms, matrices: alerts.matrices });
      const mesh = heat.draw(group, pads.clone(), cube);
      mesh.renderOrder = 1;
      this.heat.push({ mesh, ids, start: ids.map(() => new THREE.Color()), end: ids.map(() => new THREE.Color()) });
    }
    const radius = runtime.physics.rPlanar2dM;
    const circle = new THREE.CircleGeometry(radius, 128).rotateX(-Math.PI / 2);
    const fill = tint(green, .23);
    fill.depthTest = false;
    const rim = new THREE.LineDashedMaterial({ color: orange, dashSize: 5, gapSize: 3,
      depthTest: false, depthWrite: false, transparent: true });
    const path = new THREE.BufferGeometry().setFromPoints(new THREE.EllipseCurve(0, 0, radius, radius).getPoints(256));
    path.rotateX(-Math.PI / 2);
    const disc = new THREE.Mesh(circle, fill);
    const edge = new THREE.Line(path, rim).computeLineDistances();
    disc.renderOrder = 6;
    edge.renderOrder = 7;
    const sweep = new THREE.Mesh(new THREE.CircleGeometry(radius, 24, 0, .36).rotateX(-Math.PI / 2), tint(cyan, .32));
    sweep.material.depthTest = false;
    sweep.material.blending = THREE.AdditiveBlending;
    sweep.renderOrder = 7;
    disc.add(edge, sweep);
    this.discs.add(disc);
    this.theme(0, false);
    this.setPlan(plan);
    this.update(1, plan.mode === '2d' ? 1 : 0, false, this.changed + 500);
  }

  theme(mix: number, immersive: boolean) {
    this.mix = mix;
    this.immersive = immersive;
    for (const material of [this.slab, this.trim, this.facade]) {
      material.depthWrite = mix < .2;
      material.opacity = (material === this.facade && !immersive ? .72 : 1) * (1 - mix * (material === this.slab ? .86 : .96));
    }
    if (this.field) {
      this.field.grass.material.opacity = this.field.pitch.material.opacity = 1 - .88 * mix;
      this.field.markingsMesh.material.opacity = .84 * mix;
    }
    this.wire.opacity = .86 * mix;
    this.rail.opacity = .55 * mix;
    this.roof.opacity = immersive || this.planar ? 0 : .48 * (1 - mix) * Math.max(0, 2 - this.vertical.scale.y);
    this.roof.visible = this.roof.opacity > .01;
    this.warning.visible = !immersive && !this.planar && mix > .01;
  }

  hover(id: string | null) {
    const target = id ? this.picks.get(id) : undefined;
    this.outline.visible = !!target;
    if (!target) return;
    target.add(this.outline);
  }

  setPlan(plan: PlanEvaluation) {
    this.changed = performance.now();
    for (const { mesh, ids, matrices } of this.alerts) {
      mesh.count = 0;
      ids.forEach((id, i) => {
        if ((plan.responseByNode.get(id) ?? Infinity) > this.runtime.physics.tGoldenSec)
          mesh.setMatrixAt(mesh.count++, matrices[i]);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
    }
    for (const { mesh, ids, start, end } of this.heat) {
      ids.forEach((id, i) => {
        if (mesh.instanceColor) mesh.getColorAt(i, start[i]);
        const seconds = plan.responseByNode.get(id) ?? Infinity;
        end[i].set(seconds <= 180 ? green : seconds <= 240 ? orange : red);
      });
    }
    while (this.discs.children.length < plan.aedNodeIds.length) {
      this.discs.add(this.discs.children[0].clone());
    }
    this.discs.children.forEach((disc, i) => {
      const n = this.runtime.nodeById.get(plan.aedNodeIds[i]);
      disc.visible = !!n;
      if (n) disc.position.set(n.x, 0, n.y);
    });
  }

  update(factor: number, flat: number, xray: boolean, now: number) {
    const base = this.runtime.floors[0];
    const planar = flat >= .5;
    if (planar !== this.planar) {
      this.planar = planar;
      this.targets.length = 0;
      for (const target of this.picks.values()) {
        if (!planar || target.parent === this.levels.get(base)) this.targets.push(target);
      }
    }
    for (const [floor, group] of this.levels) {
      group.position.y = (floor - base) * STEP * factor;
      group.visible = !planar || floor === base;
    }
    this.vertical.scale.y = factor;
    this.vertical.visible = !planar;
    this.graph.visible = xray;
    this.guides.visible = factor > 1.01;
    this.warning.opacity = (.23 + .07 * Math.sin(now * .004)) * this.mix;
    this.curtains.opacity = .42 + .14 * Math.sin(now * .006);
    this.discs.visible = flat > .01;
    for (const disc of this.discs.children) {
      disc.scale.setScalar(flat);
      disc.children[1].rotation.y = now * .0014;
      (disc as THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>).material.opacity = .23 * flat;
      (disc.children[0] as THREE.Line<THREE.BufferGeometry, THREE.LineDashedMaterial>).material.opacity = flat;
    }
    const t = THREE.MathUtils.clamp((now - this.changed) / 500, 0, 1);
    for (const { mesh, ids, start, end } of this.heat) {
      const floor = this.runtime.floors.indexOf(this.runtime.nodeById.get(ids[0])!.z);
      const reveal = THREE.MathUtils.clamp((1 - flat) * 2 - floor / this.levels.size, 0, 1);
      mesh.visible = !planar && reveal > 0;
      (mesh.material as THREE.MeshBasicMaterial).opacity = (this.immersive ? .05 : .27 + .13 * this.mix) * reveal;
      if (this.changed === -Infinity) continue;
      const color = new THREE.Color();
      ids.forEach((_, i) => mesh.setColorAt(i, color.lerpColors(start[i], end[i], t * t * (3 - 2 * t))));
      mesh.instanceColor!.needsUpdate = true;
    }
    if (t === 1) this.changed = -Infinity;
  }
}
