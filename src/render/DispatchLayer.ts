import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { CampusGraph, CampusGraphEdge, CampusGraphNode } from "../kernel/campusGraph";
import type { CampusRouteScenario } from "../kernel/campusRealModel";
import {
  buildingCategoryMap, campusEdgeToPhysicsInput, campusPhysicsV2Config, getCampusElevationMap, periodIdToTimeSlot,
} from "../kernel/campusPhysicsV2";
import { estimateEdgeDurationSec, isEdgeLocked, simulatePathPhysicsV2 } from "../kernel/physicsV2";
import type { PeriodId } from "../kernel/spatiotemporalMclp";

type Point = { x: number; z: number };
export type Barrier = { kind: "围墙" | "水域" | "锁门"; points: Point[] };
type Tag = { el: HTMLSpanElement; point: THREE.Vector3; route: boolean };
const targets = { morning: "teaching", meal: "canteen", evening: "sports", night: "dormitory" } as const;
const count = 900;
const overlay = { depthTest: false, depthWrite: false, transparent: true, toneMapped: false };

function clear(group: THREE.Group | THREE.Scene) {
  group.traverse((o) => {
    if (o instanceof THREE.InstancedMesh) o.dispose();
    if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
  group.clear();
}

function crossing(a: Point, b: Point, c: Point, d: Point) {
  const x = b.x - a.x, z = b.z - a.z, u = d.x - c.x, v = d.z - c.z;
  const det = x * v - z * u;
  if (Math.abs(det) < 1e-8) return;
  const t = ((c.x - a.x) * v - (c.z - a.z) * u) / det;
  const s = ((c.x - a.x) * z - (c.z - a.z) * x) / det;
  if (t > 0 && t < 1 && s >= 0 && s <= 1) return t;
}

// 前六个索引为远景衣色剪影，后续索引为实体人物及脚下软影。
function walkerGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, color: number, pivot = 0, swing = 0, coat = false) => {
    const n = g.attributes.position.count;
    const tint = new THREE.Color(color);
    const colors = new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3);
    const joints = new THREE.Float32BufferAttribute(new Float32Array(n * 3), 3);
    for (let j = 0; j < n; j++) {
      colors.setXYZ(j, tint.r, tint.g, tint.b);
      joints.setXYZ(j, pivot, swing, Number(coat));
    }
    parts.push(g.setAttribute("tint", colors).setAttribute("joint", joints));
  };
  add(new THREE.PlaneGeometry(), 0xffffff, -1);
  add(new THREE.CylinderGeometry(.25, .21, .58, 8).scale(1, 1, .7).translate(0, 1.12, 0), 0xffffff, 0, 0, true);
  add(new THREE.CylinderGeometry(.13, .16, .09, 8).translate(0, 1.42, 0), 0xeee5d5);
  add(new THREE.BoxGeometry(.29, .29, .28).translate(0, 1.58, .02), 0xe8b791);
  add(new THREE.BoxGeometry(.33, .14, .33).translate(0, 1.72, 0), 0x392f2c);
  add(new THREE.BoxGeometry(.32, .18, .12).translate(0, 1.6, -.105), 0x392f2c);
  add(new THREE.BoxGeometry(.36, .46, .18).translate(0, 1.16, -.23), 0x33444c);
  add(new THREE.BoxGeometry(.29, .19, .06).translate(0, 1.07, -.34), 0x59646b);
  add(new THREE.BoxGeometry(.21, .035, .014).translate(0, 1.15, -.375), 0xe3bf8c);
  for (const side of [-1, 1]) {
    add(new THREE.BoxGeometry(.055, .37, .28).translate(side * .15, 1.26, .005), 0x35434b);
    add(new THREE.BoxGeometry(.16, .78, .17).translate(side * .11, .45, 0), 0x384657, .85, side * .54);
    add(new THREE.BoxGeometry(.17, .12, .28).translate(side * .11, .065, .05), 0xeee6d8, .85, side * .54);
    add(new THREE.BoxGeometry(.14, .48, .18).translate(side * .26, 1.11, 0), 0xffffff, 1.34, -side * .52, true);
    add(new THREE.BoxGeometry(.135, .055, .17).translate(side * .26, .85, .02), 0xe4ded4, 1.34, -side * .52);
    add(new THREE.BoxGeometry(.12, .14, .14).translate(side * .26, .77, .05), 0xe8b791, 1.34, -side * .52);
  }
  add(new THREE.PlaneGeometry(1.12, 1.66).rotateX(-Math.PI / 2), 0x222421, -2);
  return mergeGeometries(parts);
}

export class DispatchLayer {
  private readonly scene = new THREE.Scene();
  private readonly traffic = new THREE.Group();
  private readonly route = new THREE.Group();
  private readonly night = new THREE.Group();
  private readonly time = { value: 0 };
  private readonly walkers = new THREE.Group();
  readonly pedestrianView = { target: new THREE.Vector3(), eye: new THREE.Vector3() };
  private updateWalkers?: (camera: THREE.PerspectiveCamera, route: boolean) => void;
  private readonly progress = { value: 0 };
  private readonly tags: Tag[] = [];
  private readonly locks: Barrier[] = [];
  private readonly elevations;
  private readonly buildings;
  private readonly bounds = new THREE.Box3();
  private period: PeriodId = "morning";
  private config = campusPhysicsV2Config("morning_rush");
  private pulse?: THREE.MeshBasicMaterial;
  private glow?: THREE.MeshBasicMaterial;
  private routeSeconds = Infinity;

  constructor(
    private readonly host: HTMLElement,
    private readonly graph: CampusGraph,
    private readonly robust: readonly string[],
    private readonly project: (x: number, y: number) => Point,
    private readonly ground: (x: number, z: number) => number,
    private readonly floor: (node: CampusGraphNode) => number,
    private readonly door: (id: string) => Point | undefined,
    private readonly barriers: Barrier[],
  ) {
    this.buildings = buildingCategoryMap(graph);
    this.elevations = getCampusElevationMap(graph);
    this.scene.add(this.walkers, this.traffic, this.night, this.route);
  }

  private input(edge: CampusGraphEdge) {
    return campusEdgeToPhysicsInput(this.graph, edge, this.elevations, this.buildings, this.config.timeSlot);
  }

  private point(id: string) {
    const n = this.graph.nodes.get(id)!;
    const { x, z } = this.project(n.x, n.y);
    return new THREE.Vector3(x, this.floor(n) + 1, z);
  }

  private tag(text: string, point: THREE.Vector3, color: string, route = false) {
    const el = document.createElement("span");
    el.textContent = text;
    el.style.cssText = `position:absolute;pointer-events:none;white-space:nowrap;transform:translate(-50%,-100%);z-index:3;color:${color};border:1px solid ${color};background:#081b29ed;padding:5px 10px;border-radius:6px;font:600 14px/1.35 system-ui;box-shadow:0 3px 12px #061e3144;display:none`;
    this.host.append(el);
    this.tags.push({ el, point, route });
  }

  setPeriod(period: PeriodId) {
    this.period = period;
    this.config = campusPhysicsV2Config(periodIdToTimeSlot(period));
    clear(this.walkers);
    clear(this.traffic);
    clear(this.night);
    this.locks.length = 0;
    for (const tag of this.tags) tag.el.remove();
    this.tags.length = 0;
    const roads = this.graph.edges.filter(e => e.layer === "outdoor" && e.lengthM > 1 && e.src < e.dst);
    const destinations = this.graph.buildings.filter(b => b.category === targets[period]).map(b => b.centroid);
    if (period === "evening") destinations.push(...this.graph.leisureZones.map(zone => zone.centroid));
    let sum = 0;
    const distances = new Map<string, number>();
    const nearest = (id: string) => {
      const n = this.graph.nodes.get(id)!;
      if (!distances.has(id)) distances.set(id, Math.min(...destinations.map(p => Math.hypot(n.x - p.x, n.y - p.y))));
      return distances.get(id)!;
    };
    const lanes = roads.map(e => {
      const from = nearest(e.src), to = nearest(e.dst);
      sum += e.lengthM * (0.04 + Math.exp(-Math.min(from, to) / 95));
      return { a: this.point(from < to ? e.dst : e.src), b: this.point(from < to ? e.src : e.dst), sum };
    });
    const size = lanes.length ? (period === "night" ? 108 : count) : 0;
    const geometry = walkerGeometry();
    const material = new THREE.ShaderMaterial({
      uniforms: { clock: this.time },
      transparent: true,
      vertexShader: `uniform float clock;
        attribute vec3 joint, tint;
        varying vec3 shade;
        varying vec2 st;
        varying float dotMode;
        void main(){
          vec4 p = modelViewMatrix * instanceMatrix[3];
          bool farAway = instanceMatrix[0].w > .5;
          bool sprite = joint.x == -1.;
          dotMode = -joint.x;
          st = uv;
          if (farAway != sprite) {
            gl_Position = vec4(2.,2.,2.,1.);
            return;
          }
          mat3 basis = mat3(instanceMatrix);
          if (sprite) {
            shade = mix(instanceColor, vec3(.085,.077,.07), .48);
            p.xy += position.xy * vec2(.85,1.55) * clamp(-p.z*.0014,1.,2.6);
            gl_Position = projectionMatrix*p;
            return;
          }
          if (joint.x == -2.) {
            shade = tint;
            gl_Position = projectionMatrix*(p+modelViewMatrix*vec4(basis*position,0.));
            return;
          }
          float phase = clock*9. + float(gl_InstanceID)*2.4;
          float stride = sin(phase);
          float angle = joint.y*stride;
          mat2 turn = mat2(cos(angle),sin(angle),-sin(angle),cos(angle));
          vec3 local = position;
          local.yz = turn*(local.yz-vec2(joint.x,0.))+vec2(joint.x,0.);
          local.y -= .81*(1.-cos(.54*stride));
          if (joint.x == .85) local.y += .12*max(0., sign(joint.y)*cos(phase));
          vec3 n = normal;
          n.yz = turn*n.yz;
          float sun = max(0., dot(basis*n, normalize(vec3(-.8,1.1,.6))));
          shade = mix(tint,instanceColor,joint.z) * (.7 + sun*vec3(.67,.54,.4));
          gl_Position = projectionMatrix*(p+modelViewMatrix*vec4(basis*local,0.));
        }`,
      fragmentShader: `varying vec3 shade; varying vec2 st; varying float dotMode;
        void main(){
          float alpha = 1.;
          if (dotMode>.5) {
            float r = length(st-.5);
            if (r>.5) discard;
            alpha = dotMode > 1.5 ? .49*(1.-smoothstep(.06,.5,r)) : .83;
          }
          gl_FragColor = vec4(shade,alpha);
          #include <colorspace_fragment>
        }`,
    });
    const flow = new THREE.InstancedMesh(geometry, material, size);
    flow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    flow.frustumCulled = false;
    const coats = [0xba8350, 0x536c68, 0xb05b4d, 0xe4d8c4, 0x526580, 0x907e87, 0x43484b, 0xa5aca0];
    const walks = Array.from({ length: size }, (_, i) => {
      const pick = ((i * 0.61803398875 + 0.24) % 1) * sum;
      const lane = lanes.find(l => l.sum >= pick)!;
      const a = i % 6 ? lane.a : lane.b, b = i % 6 ? lane.b : lane.a;
      const delta = b.clone().sub(a);
      flow.setMatrixAt(i, new THREE.Matrix4().makeRotationY(Math.atan2(delta.x, delta.z)));
      flow.setColorAt(i, new THREE.Color(coats[i % coats.length]));
      return { a, delta, phase: (i * 0.41421356237) % 1, rate: 5 / Math.max(delta.length(), 1) };
    });
    // 选取实际分配行人最多的路段，不移动或重排行人。
    const density = new Map<THREE.Vector3, number>();
    for (const { a } of walks) density.set(a, (density.get(a) ?? 0) + 1);
    const busy = walks.reduce<typeof walks[number] | undefined>((best, w) =>
      !best || density.get(w.a)! > density.get(best.a)! ? w : best, undefined);
    if (busy) {
      const { target, eye } = this.pedestrianView;
      target.copy(busy.a).addScaledVector(busy.delta, .5);
      target.y = this.ground(target.x, target.z) + 1;
      eye.copy(busy.delta).setY(0).normalize().applyAxisAngle(new THREE.Vector3(0,1,0), .54)
        .multiplyScalar(-9).add(target);
      eye.y += 3.4;
    }
    this.updateWalkers = (camera, route) => {
      let hasBodies = false;
      const matrices = flow.instanceMatrix.array;
      for (let i = 0; i < walks.length; i++) {
        const { a, delta, phase, rate } = walks[i];
        const t = (phase + this.time.value * rate) % 1;
        const x = a.x + delta.x * t, z = a.z + delta.z * t, y = a.y + delta.y * t;
        const distant = (camera.position.x - x) ** 2 + (camera.position.y - y) ** 2 + (camera.position.z - z) ** 2 > 185 ** 2;
        const offset = i * 16;
        // 顶点着色器仅用旋转与平移，空闲的第一列 w 传递本实例的 LOD。
        matrices[offset + 3] = Number(distant);
        matrices[offset + 12] = x;
        matrices[offset + 13] = distant ? y : this.ground(x, z) - .07;
        matrices[offset + 14] = z;
        if (!distant) hasBodies = true;
      }
      // 路线模式保留近处行人，远景只绘制剪影。
      geometry.setDrawRange(route ? 6 : 0, hasBodies ? Infinity : 6);
      flow.visible = size > 0 && (!route || hasBodies);
      flow.instanceMatrix.needsUpdate = true;
    };
    this.walkers.add(flow);
    this.host.dataset.particles = String(size);
    this.host.dataset.flowTarget = targets[period];
    if (period === "night") this.buildNight();
    this.buildBuoys(roads, nearest);
  }

  private buildBuoys(roads: CampusGraphEdge[], nearest: (id: string) => number) {
    const result: THREE.Vector3[] = [];
    const ids: string[] = [];
    const groups = [this.graph.edges.filter(e => e.kind === "building_portal" && this.graph.nodes.get(e.src)?.layer === "portal"),
      this.graph.edges.filter(e => e.kind === "stair_down" && this.graph.nodes.get(e.dst)?.floor === 1), roads];
    for (const edges of groups) {
      const start = result.length;
      for (const edge of edges.sort((a, b) => nearest(a.src) - nearest(b.src))) {
        const input = this.input(edge);
        if (isEdgeLocked(input, this.config)) continue;
        const p = this.point(edge.src).lerp(this.point(edge.dst), .5);
        const door = edge.kind === "building_portal" && edge.buildingId && this.door(edge.buildingId);
        if (door) p.set(door.x, this.ground(door.x, door.z), door.z);
        if (result.some(r => r.distanceTo(p) < 75)) continue;
        const report = simulatePathPhysicsV2([input], this.config);
        if (!report.bottleneckEdgeIds.includes(input.id) && !report.segments.some(s => s.crowdCapped)) continue;
        result.push(p);
        ids.push(input.id);
        if (result.length - start === 8) break;
      }
    }
    this.host.dataset.bottleneckEdgeIds = ids.join(",");
    if (!result.length) return;
    this.pulse = new THREE.MeshBasicMaterial({ ...overlay, color: 0xff233a });
    const geom = mergeGeometries([new THREE.TorusGeometry(11, 1.8, 6, 22).rotateX(Math.PI / 2),
      new THREE.CylinderGeometry(2, 1, 17, 6).translate(0, 8, 0), new THREE.OctahedronGeometry(6).toNonIndexed().translate(0, 20, 0)]
      .map(g => g.index ? g.toNonIndexed() : g));
    const pins = new THREE.InstancedMesh(geom, this.pulse, result.length);
    result.forEach((p, i) => pins.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p)));
    pins.renderOrder = 2;
    this.traffic.add(pins);
  }

  private buildNight() {
    const locked = this.graph.edges.filter(e => e.kind === "building_portal" && this.graph.nodes.get(e.src)?.layer === "portal" && isEdgeLocked(this.input(e), this.config));
    const curtains = new THREE.InstancedMesh(new THREE.PlaneGeometry(20, 18),
      new THREE.MeshBasicMaterial({ ...overlay, color: 0xff203c, side: THREE.DoubleSide, opacity: .76 }), locked.length);
    const m = new THREE.Matrix4();
    let n = 0;
    const marked: THREE.Vector3[] = [];
    for (const e of locked) {
      const building = this.buildings.get(e.buildingId!)!;
      const p = this.door(building.id) ?? this.point(e.src);
      const center = this.project(building.centroid.x, building.centroid.y);
      const angle = Math.atan2(p.x - center.x, p.z - center.z);
      const pos = new THREE.Vector3(p.x, this.ground(p.x, p.z) + 9, p.z);
      curtains.setMatrixAt(n++, m.makeRotationY(angle).setPosition(pos));
      this.locks.push({ kind: "锁门", points: [-1, 1].map(sign => ({ x: p.x + sign * 2 * Math.cos(angle), z: p.z - sign * 2 * Math.sin(angle) })) });
      if (building.category === "teaching" && !marked.some(q => q.distanceTo(pos) < 390)) {
        marked.push(pos);
        this.tag("门禁锁闭", pos.clone().add(new THREE.Vector3(0, 14, 0)), "#ff8690");
      }
    }
    this.night.add(curtains);
    this.host.dataset.lockedGates = String(n);
    const sources = this.graph.candidates.filter(c => c.kind === "outdoor" && this.robust.includes(c.nodeId));
    this.glow = new THREE.MeshBasicMaterial({ ...overlay, color: 0x00ffad });
    const pillars = new THREE.InstancedMesh(new THREE.CylinderGeometry(6, 10, 100, 12), this.glow, sources.length);
    pillars.renderOrder = 3;
    this.night.add(pillars);
    const times = new Map<CampusGraphEdge, number>();
    for (const edge of this.graph.edges) if (edge.layer === "outdoor") times.set(edge, estimateEdgeDurationSec(this.input(edge), this.config));
    const lines: THREE.Vector3[] = [];
    const seen = new Set<CampusGraphEdge>();
    sources.forEach((c, i) => {
      const p = this.point(c.nodeId);
      pillars.setMatrixAt(i, m.makeTranslation(p.x, p.y + 50, p.z));
      this.tag("24h · 室外 AED", p.clone().add(new THREE.Vector3(0, 108, 0)), "#63ffcc");
      const dist = this.graph.dijkstra(c.nodeId, edge => times.get(edge) ?? Infinity);
      for (const [edge, time] of times) {
        if (seen.has(edge) || (dist.get(edge.src) ?? Infinity) + time > 105) continue;
        seen.add(edge);
        lines.push(this.point(edge.src), this.point(edge.dst));
      }
    });
    this.host.dataset.reachableEdges = String(seen.size);
    this.host.dataset.outdoor24h = String(sources.length);
    this.night.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(lines),
      new THREE.LineBasicMaterial({ ...overlay, color: 0x23ffc0, opacity: .85 })));
  }

  setRoute(scenario: CampusRouteScenario | null) {
    clear(this.route);
    for (let i = this.tags.length - 1; i >= 0; i--) if (this.tags[i].route) this.tags.splice(i, 1)[0].el.remove();
    this.bounds.makeEmpty();
    if (!scenario) return;
    const nodes = [...scenario.nodes].reverse();
    const edges = nodes.slice(1).map((to, i) => this.graph.adjacency.get(nodes[i].id)!.find(e => e.dst === to.id)!);
    const inputs = edges.map(edge => this.input(edge));
    const outdoor = this.graph.candidates.some(c => c.nodeId === scenario.fromCandidateId && c.kind === "outdoor");
    const report = simulatePathPhysicsV2(inputs, this.config, { cabinetType: outdoor ? "outdoor_24h" : "indoor_wall" });
    this.routeSeconds = report.outboundRunSec;
    const points = nodes.map(n => this.point(n.id));
    this.bounds.setFromPoints(points);
    const span = this.bounds.getSize(new THREE.Vector3()).length();
    const radius = THREE.MathUtils.clamp(span * .0038, .65, 4);
    const tubes: THREE.BufferGeometry[] = [];
    let length = 0;
    const notes: { point: THREE.Vector3; text: string; color: string; score: number }[] = [];
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i], a = points[i], b = points[i + 1];
      const segment = report.segments[i];
      const grade = Math.abs(inputs[i].deltaElevationM) / Math.max(edge.lengthM, .01);
      const blocked = isEdgeLocked(inputs[i], this.config);
      const crowded = segment?.crowdCapped || report.bottleneckEdgeIds.includes(inputs[i].id);
      const fatigue = segment && segment.fatigueMultiplier < .8;
      const risk = blocked || crowded || grade > .08 ? 2 : grade > .012 || fatigue ? 1 : 0;
      if (risk) notes.push({ point: a.clone().lerp(b, .5), score: blocked ? 10 : crowded ? 4 : risk + Math.min(grade, .8),
        text: blocked ? "门禁锁闭" : crowded ? "人流限速" : edge.kind.startsWith("stair") ? `楼梯 · ${nodes[i].floor}F → ${nodes[i + 1].floor}F` : grade > .012 ? `坡度 ${(grade * 100).toFixed(1)}%` : `疲劳 · 速度 ×${segment.fatigueMultiplier.toFixed(2)}`,
        color: risk === 2 ? "#ff9093" : "#ffd27b" });
      const via = [a];
      if (edge.layer === "outdoor") {
        const steps = Math.ceil(a.distanceTo(b) / 7);
        for (let j = 1; j < steps; j++) {
          const p = a.clone().lerp(b, j / steps);
          p.y = this.ground(p.x, p.z) + 1;
          via.push(p);
        }
      }
      via.push(b);
      for (let j = 1; j < via.length; j++) {
        const line = new THREE.LineCurve3(via[j - 1], via[j]);
        if (line.getLength() < .01) continue;
        const tube = new THREE.TubeGeometry(line, 1, radius, 12, false);
        const uv = tube.attributes.uv;
        for (let k = 0; k < uv.count; k++) uv.setX(k, length + uv.getX(k) * line.getLength());
        tube.setAttribute("risk", new THREE.Float32BufferAttribute(new Float32Array(uv.count).fill(risk), 1));
        length += line.getLength();
        tubes.push(tube);
      }
    }
    if (!tubes.length) return;
    const path = new THREE.Mesh(mergeGeometries(tubes), new THREE.ShaderMaterial({
      ...overlay, uniforms: { distanceM: { value: length }, progress: this.progress, width: { value: radius } },
      vertexShader: `attribute float risk; varying float level; varying vec2 st;
        void main(){level=risk;st=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader: `varying vec2 st; varying float level; uniform float progress,width,distanceM;
        void main(){
          vec3 tint=level>1.5?vec3(1.,.14,.2):level>.5?vec3(1.,.65,.07):vec3(0.,.83,.5);
          float stripe=fract((st.x-progress*distanceM)/(width*6.)+.24*abs(sin(st.y*6.283185)));
          float arrow=1.-smoothstep(.065,.11,abs(stripe-.5));
          gl_FragColor=vec4(mix(tint,vec3(1.),max(arrow,1.-smoothstep(width,width*3.,abs(st.x-progress*distanceM)))),1.);
        }`,
    }));
    path.renderOrder = 4;
    this.route.add(path);
    const start = points[0].clone(), end = points[points.length - 1].clone();
    start.y = end.y = this.bounds.max.y + Math.max(30, span * .08);
    this.bounds.expandByPoint(start);
    this.bounds.expandByPoint(end);
    const direct = new THREE.Line(new THREE.BufferGeometry().setFromPoints([start, end]),
      new THREE.LineDashedMaterial({ ...overlay, color: 0x9e132e, dashSize: radius * 3, gapSize: radius * 1.6 }));
    direct.computeLineDistances();
    direct.renderOrder = 5;
    this.route.add(direct);
    const hits: string[] = [];
    for (const obstacle of [...this.locks, ...this.barriers]) {
      for (let i = 1; i < obstacle.points.length; i++) {
        const t = crossing(start, end, obstacle.points[i - 1], obstacle.points[i]);
        if (t === undefined) continue;
        hits.push(obstacle.kind);
        notes.push({ point: start.clone().lerp(end, t), text: `× ${obstacle.kind}阻断直线`, color: "#ff9093", score: 15 - Math.abs(.5 - t) });
      }
    }
    const chosen: THREE.Vector3[] = [];
    for (const note of notes.sort((a, b) => b.score - a.score)) {
      if (chosen.some(p => p.distanceTo(note.point) < span * .18)) continue;
      this.tag(note.text, note.point, note.color, true);
      chosen.push(note.point);
      if (chosen.length === 3) break;
    }
    this.host.dataset.routeObstacles = hits.join(",");
    this.host.dataset.routeTarget = scenario.targetBuildingName;
    this.host.dataset.routeNotes = String(chosen.length);
  }

  get seconds() { return this.routeSeconds; }

  frame(camera: THREE.PerspectiveCamera) {
    if (this.bounds.isEmpty()) return;
    const center = this.bounds.getCenter(new THREE.Vector3());
    const size = this.bounds.getSize(new THREE.Vector3());
    const distance = Math.max(160, size.x / camera.aspect * 1.75, size.z * 1.55, size.y * 3);
    camera.fov = 45;
    camera.near = 1;
    camera.far = 12000;
    camera.position.copy(center).addScaledVector(new THREE.Vector3(-.1, .8, .59).normalize(), distance);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  render(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, now: number, route: boolean, progress: number) {
    this.time.value = now / 1000;
    this.updateWalkers?.(camera, route);
    this.progress.value = progress;
    if (this.pulse) this.pulse.opacity = .7 + .29 * Math.sin(now * .006);
    if (this.glow) this.glow.opacity = .8 + .2 * Math.cos(now * .003);
    this.route.visible = route;
    this.traffic.visible = !route;
    const w = this.host.clientWidth, h = this.host.clientHeight;
    const occupied: Point[] = [];
    for (const tag of this.tags) {
      const p = tag.point.clone().project(camera);
      const x = (1 + p.x) * w / 2, z = (1 - p.y) * h / 2;
      const show = tag.route === route && Math.abs(p.z) <= 1 && x > 80 && x < w - 80 && z > 108 && z < h - 70 &&
        !occupied.some(o => Math.abs(x - o.x) < 155 && Math.abs(z - o.z) < 40);
      tag.el.style.display = show ? "" : "none";
      if (!show) continue;
      occupied.push({ x, z });
      tag.el.style.left = `${x}px`;
      tag.el.style.top = `${z}px`;
    }
    renderer.autoClear = false;
    renderer.render(this.scene, camera);
    renderer.autoClear = true;
  }

  dispose() {
    clear(this.scene);
    for (const tag of this.tags) tag.el.remove();
  }
}
