import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

export type FacadeTheme = "red_brick" | "modern_teaching" | "glass_library" | "dorm_balcony" | "stadium_arc";
export type RoofType = "flat_parapet" | "gable" | "arch_stadium";
export interface BuildingVisualMeta {
  id: string;
  footprint: [number, number][];
  levels: number;
  floorHeight?: number;
  facadeTheme: FacadeTheme;
  roofType: RoofType;
  isHero?: boolean;
  isLandmark?: boolean;
  hasNightGateLock?: boolean;
  door?: [number, number];
}

const BASE = 0.15;
const paint = {
  red_brick: "#A65B46",
  modern_teaching: "#D8D3C8",
  glass_library: "#4B677F",
  dorm_balcony: "#DFCEBA",
  stadium_arc: "#C3CAD3",
};
type Surface = FacadeTheme | "roof";
const textures = new Map<Surface, { map: THREE.CanvasTexture; relief: THREE.CanvasTexture }>();

function hash(id: string) {
  let n = 2166136261;
  for (const c of id) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  return n >>> 0;
}

function texture(surface: Surface) {
  const cached = textures.get(surface);
  if (cached) return cached;
  const canvas = () => {
    const el = document.createElement("canvas");
    el.width = el.height = 512;
    return el.getContext("2d")!;
  };
  const color = canvas(),
    relief = canvas();
  // 红通道为凹凸高度，绿通道为粗糙度。
  const rect = (x: number, y: number, w: number, h: number, fill: string, height = 160, glass = false) => {
    color.fillStyle = fill;
    color.fillRect(x, y, w, h);
    relief.fillStyle = `rgb(${height},${glass ? 46 : 217},0)`;
    relief.fillRect(x, y, w, h);
  };
  if (surface === "roof") {
    rect(0, 0, 512, 512, "#94989A");
    for (let x = 0; x < 512; x += 64) {
      rect(x, 0, 2, 512, "#747D81", 190);
      rect(x, (x * 3) % 512, 64, 2, "#7E858A", 188);
    }
    for (let i = 0; i < 4500; i++) {
      const n = hash(`roof${i}`);
      color.fillStyle = i % 2 ? "#40352213" : "#ffffff12";
      color.fillRect(n % 512, (n >>> 10) % 512, 1 + (n % 6), 1 + (n % 9));
    }
  } else {
    rect(0, 0, 512, 512, paint[surface]);
    // 每五开间重复一次，各楼层错开暖窗位置。
    color.scale(512 / 500, 512 / 100);
    relief.scale(512 / 500, 512 / 100);
    if (surface === "red_brick") {
      for (let y = 0; y < 100; y += 4) {
        rect(0, y, 500, 0.5, "#C99A82", 102);
        for (let x = (y % 8) * 1.25; x < 500; x += 10) rect(x, y, 0.8, 4, "#C99A82", 102);
      }
    }
    for (let i = 0; i < 5; i++) {
      const x = 100 * i;
      const pane = (left: number, top: number, w: number, h: number) => {
        rect(x + left, top, w, h, "#253746", 90);
        rect(
          x + left + 2,
          top + 2,
          w - 4,
          h - 4,
          i === 2 && surface === "red_brick"
            ? "#FFE1A8"
            : surface === "glass_library"
              ? paint[surface]
              : "#40566A",
          106,
          true,
        );
        rect(x + left + w / 2 - 1, top, 2, h, "#253542", 138);
        rect(x + left, top + h * 0.32, w, 1.4, "#263B49", 138);
      };
      switch (surface) {
        case "red_brick":
          pane(19, 19, 62, 54);
          rect(x + 15, 73, 70, 4, "#E3C4A6", 220);
          break;
        case "modern_teaching":
          rect(x, 16, 100, 56, "#293847", 118);
          pane(4, 19, 92, 49);
          rect(x, 72, 100, 3, "#ABA69E", 200);
          break;
        case "glass_library":
          pane(0, 0, 100, 98);
          for (let k = 0; k < 100; k += 25) rect(x + k, 0, 3, 100, "#93A9B8", 222);
          break;
        case "dorm_balcony":
          pane(10, 12, 65, 80);
          rect(x + 78, 42, 20, 14, "#F3EEE6", 210);
          for (let y = 44; y < 56; y += 3) rect(x + 80, y, 16, 1, "#717E86");
          for (let k = 6; k < 100; k += 8) rect(x + k, 65, 1.6, 28, "#38434B", 205);
          rect(x, 64, 100, 3, "#38434B", 215);
          rect(x, 92, 100, 8, "#B8AA99", 230);
          break;
        case "stadium_arc":
          for (let k = 0; k < 100; k += 10) {
            rect(x + k, 0, 2, 100, "#9AA6B2", 95);
            rect(x + k + 2, 0, 2, 100, "#E9EFF4", 215);
          }
          pane(0, 18, 100, 24);
      }
    }
  }
  const make = (ctx: CanvasRenderingContext2D) => {
    const t = new THREE.CanvasTexture(ctx.canvas);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    return t;
  };
  const pair = { map: make(color), relief: make(relief) };
  pair.map.colorSpace = THREE.SRGBColorSpace;
  textures.set(surface, pair);
  return pair;
}

function materials(theme: FacadeTheme, mix: THREE.IUniform<number>) {
  const { map, relief } = texture(theme);
  const standard = new THREE.MeshStandardMaterial({
    map,
    bumpMap: relief,
    roughnessMap: relief,
    bumpScale: 0.055,
    side: THREE.DoubleSide,
  });
  standard.forceSinglePass = true;
  const tactical = new THREE.MeshBasicMaterial({
    color: 0x102a49,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
  });
  // 过渡时共享绘制，战术态完成后跳过光照。
  standard.onBeforeCompile = (shader) => {
    shader.uniforms.roofMap = { value: texture("roof").map };
    shader.uniforms.glazing = { value: Number(theme === "glass_library") };
    shader.uniforms.tacticalMix = mix;
    shader.uniforms.tacticalColor = { value: tactical.color };
    shader.vertexShader = `attribute float surface; varying float kind;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\nkind = surface;",
    );
    shader.fragmentShader = `uniform sampler2D roofMap; uniform float tacticalMix, glazing;
      uniform vec3 tacticalColor; varying float kind;\n${shader.fragmentShader}`
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec3 roofColor = texture2D(roofMap, vMapUv).rgb;
        if (kind > 0.5) diffuseColor.rgb = kind > 1.5 ? vec3(0.175,0.16,0.145) : roofColor;
        if (kind > 2.5) diffuseColor.rgb=vec3(.52,.43,.31);
        if (kind > 3.5 && kind < 4.5) totalEmissiveRadiance=vec3(1.8,1.31,.78);
        if (kind > 4.5) {
          diffuseColor.rgb=vec3(.075,.21,.25);
          totalEmissiveRadiance=vec3(.03,.09,.12);
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\nif (kind > 0.5) roughnessFactor = 0.85;",
      )
      .replace(
        "#include <normal_fragment_maps>",
        `vec3 plainNormal = normal;
        #include <normal_fragment_maps>
        if (kind > 0.5) normal = plainNormal;`,
      )
      .replace(
        "#include <opaque_fragment>",
        `if(kind<.5) {
          float reflection=pow(1.-abs(dot(normal,normalize(vViewPosition))),2.);
          outgoingLight += diffuseColor.rgb*.24 + vec3(.016,.025,.035);
          outgoingLight += glazing * vec3(.07,.18,.25)*(.41+reflection+.24*fract(vMapUv.y));
        } else if(kind<1.5) outgoingLight += mix(vec3(.18,.14,.105),vec3(.065,.15,.19),glazing);
        outgoingLight = mix(outgoingLight, tacticalColor, tacticalMix);
        #include <opaque_fragment>`,
      );
  };
  // 移动时像素不足以分辨砖缝凹凸，保留立面贴图与玻璃反射。
  const moving = standard.clone();
  moving.bumpMap = moving.roughnessMap = null;
  moving.roughness = 0.85;
  moving.onBeforeCompile = (shader, renderer) => {
    standard.onBeforeCompile(shader, renderer);
    shader.fragmentShader = "#undef SHADOWMAP_TYPE_PCF_SOFT\n" + shader.fragmentShader;
  };
  return { standard, tactical, moving };
}

type Point = THREE.Vector2;
const lerp = (a: Point, b: Point, t: number) => a.clone().lerp(b, t);
const clamp = THREE.MathUtils.clamp;
function projection(p: Point, a: Point, b: Point) {
  const d = b.clone().sub(a);
  return clamp(p.clone().sub(a).dot(d) / d.lengthSq(), 0, 1);
}

function equipment(ring: Point[], seed: number) {
  const bounds = new THREE.Box2().setFromPoints(ring);
  const size = bounds.getSize(new THREE.Vector2());
  const count = Math.min(12, Math.floor(THREE.ShapeUtils.area(ring) / 260));
  const out: Point[] = [];
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (let n = 0; n < 60 * count && out.length < count; n++) {
    const p = new THREE.Vector2(rand(), rand()).multiply(size).add(bounds.min);
    if (out.some((q) => p.distanceTo(q) < 3.2)) continue;
    let inside = false,
      safe = true;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i],
        b = ring[(i + 1) % ring.length];
      if (p.distanceTo(lerp(a, b, projection(p, a, b))) < 2) {
        safe = false;
        break;
      }
      if (a.y > p.y !== b.y > p.y && p.x < a.x + ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y)) inside = !inside;
    }
    if (safe && inside) out.push(p);
  }
  return out;
}

// 按坡面切分三角形，保留凹多边形轮廓。
function roofProfile(ring: Point[], type: RoofType) {
  const axes = ring.map((p, i) => ring[(i + 1) % ring.length].clone().sub(p));
  const axis = axes.reduce((a, b) => (a.lengthSq() > b.lengthSq() ? a : b)).normalize();
  const cross = (p: Point) => axis.cross(p);
  const lo = Math.min(...ring.map(cross)),
    span = Math.max(...ring.map(cross)) - lo;
  const steps = type === "arch_stadium" ? 12 : type === "gable" ? 2 : 1;
  const cuts = Array.from({ length: steps - 1 }, (_, i) => lo + (span * (i + 1)) / steps);
  const rise = (p: Point) => {
    const x = clamp(((cross(p) - lo) * 2) / span - 1, -1, 1);
    return type === "arch_stadium"
      ? Math.min(9, span * 0.22) * (1 - x * x)
      : type === "gable"
        ? Math.min(4, span * 0.18) * (1 - Math.abs(x))
        : 0;
  };
  const split = (a: Point, b: Point) =>
    cuts
      .map((c) => (c - cross(a)) / (cross(b) - cross(a)))
      .filter((t) => t > 0 && t < 1)
      .sort((a, b) => a - b);
  const faces: Point[][] = [];
  for (const tri of THREE.ShapeUtils.triangulateShape(ring, [])) {
    let poly = tri.map((i) => ring[i]);
    for (const cut of cuts) {
      if (!poly.some((p) => cross(p) < cut) || !poly.some((p) => cross(p) > cut)) continue;
      const left: Point[] = [],
        right: Point[] = [];
      poly.forEach((p, i) => {
        const q = poly[(i + 1) % poly.length],
          a = cross(p) - cut,
          b = cross(q) - cut;
        if (a <= 0) left.push(p);
        if (a >= 0) right.push(p);
        if (a * b < 0) {
          const hit = lerp(p, q, a / (a - b));
          left.push(hit);
          right.push(hit);
        }
      });
      faces.push(left);
      poly = right;
    }
    faces.push(poly);
  }
  return { faces, rise, split };
}

type Range = { startFace: number; endFace: number; buildingId: string };
type Part = { geometry: THREE.BufferGeometry; id: string; distant?: THREE.BufferGeometry };

export class CampusFacadeFactory {
  readonly picks: { mesh: THREE.Mesh; ranges: Range[] }[] = [];
  readonly heroes = new Map<string, THREE.Group>();
  private readonly mix = { value: 0 };
  private readonly frustum = new THREE.Frustum();
  private readonly vp = new THREE.Matrix4();
  private readonly visibility: ((camera: THREE.Camera | null) => void)[] = [];

  private movingCamera = false;

  updateCloseView(camera: THREE.Camera | null, moving = false): void {
    if (this.movingCamera !== moving) {
      this.movingCamera = moving;
      this.setTacticalMix(this.mix.value);
    }
    if (this.units) this.units.visible = !camera;
    if (camera) {
      camera.updateMatrixWorld();
      this.frustum.setFromProjectionMatrix(
        this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      );
    }
    for (const update of this.visibility) update(camera);
  }
  private explode = 1;
  private readonly layers: { group: THREE.Group; lift: number }[] = [];
  private readonly moving: { geometry: THREE.BufferGeometry; start: number; ys: number[]; lift: number }[] =
    [];
  private readonly batches: ({ mesh: THREE.Mesh } & ReturnType<typeof materials>)[] = [];
  private readonly outlines = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0xb5bcc1, roughness: 0.77 });
  private units?: THREE.InstancedMesh;
  private anchors: { p: Point; y: number; lift: number }[] = [];

  build(metas: BuildingVisualMeta[]): THREE.Group {
    this.picks.length = this.layers.length = this.batches.length = 0;
    this.moving.length = this.visibility.length = 0;
    this.heroes.clear();
    this.anchors = [];
    this.units = undefined;
    const root = new THREE.Group();
    const palette = new Map<FacadeTheme, ReturnType<typeof materials>>();
    const background = new Map<FacadeTheme, Part[]>();
    const lines: number[] = [],
      colors: number[] = [];
    const lineGeo = new THREE.BufferGeometry();
    // 英雄楼按层独立拾取，不进入背景合批。
    const batch = (parent: THREE.Group, theme: FacadeTheme, parts: Part[]) => {
      if (!palette.has(theme)) palette.set(theme, materials(theme, this.mix));
      const pair = palette.get(theme)!;
      // 远景顶点放在同一主题缓冲区尾部，不增加材质和绘制批次。
      const geometries = parts.map((p) => p.geometry);
      for (const part of parts) if (part.distant) geometries.push(part.distant);
      const geo = geometries.length === 1 ? geometries[0] : mergeGeometries(geometries);
      const mesh = new THREE.Mesh(geo, pair.standard);
      mesh.castShadow = mesh.receiveShadow = true;
      const ranges: Range[] = [];
      let start = 0;
      for (const part of parts) {
        const pos = part.geometry.getAttribute("position");
        const last = ranges.at(-1);
        const endFace = (start + pos.count) / 3;
        if (last?.buildingId === part.id) last.endFace = endFace;
        else ranges.push({ startFace: start / 3, endFace, buildingId: part.id });
        start += pos.count;
        if (part.geometry !== geo) part.geometry.dispose();
      }
      parent.add(mesh);
      this.batches.push({ mesh, ...pair });
      const pick = { mesh, ranges };
      this.picks.push(pick);
      if (parent === root) {
        // 跟跑时只更新可见建筑的索引，保留主题合批和射线命中楼号。
        const fullCount = start;
        geo.setDrawRange(0, fullCount);
        const distant = parts.map(({ distant }) => {
          if (!distant) return null;
          const first = start;
          start += distant.attributes.position.count;
          distant.dispose();
          return { first, end: start };
        });
        const pos = geo.getAttribute("position");
        const index = new THREE.BufferAttribute(new Uint32Array(pos.count), 1).setUsage(
          THREE.DynamicDrawUsage,
        );
        const point = new THREE.Vector3();
        const boxes = ranges.map(({ startFace, endFace }) => {
          const box = new THREE.Box3();
          for (let i = startFace * 3; i < endFace * 3; i++)
            box.expandByPoint(point.fromBufferAttribute(pos, i));
          return box;
        });
        let previous = "";
        let lastCameraPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
        let lastCameraRotation = new THREE.Quaternion();
        let lastMovingCamera = false;
        let lastUpdate = -Infinity;
        this.visibility.push((camera) => {
          if (!camera) {
            if (previous) {
              geo.setIndex(null);
              geo.setDrawRange(0, fullCount);
              pick.ranges = ranges;
              previous = "";
            }
            return;
          }
          const positionMoved = lastCameraPosition.distanceToSquared(camera.position) > 9;
          const rotated = lastCameraRotation.angleTo(camera.quaternion) > 0.05;
          if (this.movingCamera && performance.now() - lastUpdate < 100) return;
          if (!positionMoved && !rotated && lastMovingCamera === this.movingCamera) return;
          lastUpdate = performance.now();
          lastCameraPosition.copy(camera.position);
          lastCameraRotation.copy(camera.quaternion);
          lastMovingCamera = this.movingCamera;
          const keep = boxes.map((box, i) => {
            const distance = box.distanceToPoint(camera.position);
            if (distance >= 420 || !this.frustum.intersectsBox(box)) return 0;
            const threshold = previous[i] === "2" ? 105 : 125;
            return this.movingCamera && distant[i] && distance > threshold ? 2 : 1;
          });
          const key = keep.join("");
          if (key === previous) return;
          previous = key;
          let n = 0;
          pick.ranges = [];
          ranges.forEach(({ startFace, endFace, buildingId }, i) => {
            if (!keep[i]) return;
            const start = n / 3;
            const proxy = keep[i] === 2 ? distant[i] : null;
            const end = proxy?.end ?? endFace * 3;
            for (let j = proxy?.first ?? startFace * 3; j < end; j++) index.array[n++] = j;
            pick.ranges.push({ buildingId, startFace: start, endFace: n / 3 });
          });
          index.clearUpdateRanges();
          if (n) index.addUpdateRange(0, n);
          index.needsUpdate = true;
          geo.setIndex(index);
          geo.setDrawRange(0, n);
        });
      }
    };
    for (const m of metas) {
      const ring = m.footprint
        .map(([x, z]) => new THREE.Vector2(x, z))
        .filter((p, i, ps) => !p.equals(ps[(i + 1) % ps.length]));
      if (ring.length < 3 || Math.abs(THREE.ShapeUtils.area(ring)) < 0.01) continue;
      if (THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
      const h = m.floorHeight ?? (m.facadeTheme === "dorm_balcony" ? 3.1 : 3.6),
        levels = Math.max(1, Math.floor(m.levels)),
        seed = hash(m.id);
      const hero = m.isHero ? new THREE.Group() : null;
      if (hero) {
        hero.name = m.id;
        hero.position.y = BASE;
        root.add(hero);
        this.heroes.set(m.id, hero);
      }
      const feature = m.isHero || m.isLandmark;
      const tint = new THREE.Color(m.hasNightGateLock ? 0xf59e0b : feature ? 0x22d3ee : 0x559ad6);
      const roof = roofProfile(ring, m.roofType);
      const door = m.door && new THREE.Vector2(...m.door);
      const edges = ring.map((a, i) => {
        const b = ring[(i + 1) % ring.length],
          len = a.distanceTo(b);
        const t = door ? projection(door, a, b) : 0.5;
        const score = door ? door.distanceTo(lerp(a, b, t)) : -len;
        return { a, b, len, t, score, inward: new THREE.Vector2(a.y - b.y, b.x - a.x).normalize() };
      });
      const entrance = edges.reduce((a, b) => (a.score <= b.score ? a : b));
      const positions: number[] = [],
        uv: number[] = [],
        surface: number[] = [];
      const vertex = (p: Point, y: number, kind = 1, u = p.x / 8, v = p.y / 8) => {
        positions.push(p.x, y, p.y);
        uv.push(u, v);
        surface.push(kind);
      };
      const quad = (a: Point, b: Point, c: Point, d: Point, y: number, kind: number) => {
        for (const p of [a, b, c, a, c, d]) vertex(p, y, kind);
      };
      for (let f = 0; f < levels; f++) {
        const top = f === levels - 1,
          lift = hero ? f * h : 0;
        const y = hero ? 0 : BASE + f * h,
          ceiling = y + h;
        const lineStart = lines.length;
        const line = (a: Point, low: number, b: Point, high: number) => {
          lines.push(a.x, BASE + h * f + low, a.y, b.x, BASE + h * f + high, b.y);
          colors.push(tint.r, tint.g, tint.b, tint.r, tint.g, tint.b);
        };
        for (const edge of edges) {
          const { a, b, len, inward } = edge;
          const bays = len / 3.4;
          const bayOffset = hash(`${seed}:${f}`) % 5;
          const wall = (l: number, r: number, low: number, high: number, kind: number) => {
            if (l >= r || low >= high) return;
            const add = (t: number, z: number) =>
              vertex(lerp(a, b, t), y + z, kind, (bayOffset + bays * t) / 5, z / h);
            add(l, low);
            add(l, high);
            add(r, high);
            add(l, low);
            add(r, high);
            add(r, low);
          };
          const panel = (l: number, r: number) => {
            const base = !f && feature ? Math.min(0.9, h) : 0;
            wall(l, r, 0, base, 2);
            wall(l, r, base, h, 0);
          };
          if (!f && edge === entrance && (door || feature)) {
            const l = Math.max(0, edge.t - 1.5 / len),
              r = Math.min(1, edge.t + 1.5 / len);
            const clear = Math.min(2.75, h - 0.12);
            panel(0, l);
            panel(r, 1);
            wall(l, r, clear, h, 2);
            const left = lerp(a, b, l),
              right = lerp(a, b, r);
            line(a, 0, left, 0);
            line(right, 0, b, 0);
            line(left, 0, left, clear);
            line(right, 0, right, clear);
            line(left, clear, right, clear);
            // 门洞两侧包边、进深、门楣与雨棚灯带共用立面批次。
            const strip = (a: Point, b: Point, low: number, high: number, kind: number) => {
              for (const [p, z] of [
                [a, low],
                [a, high],
                [b, high],
                [a, low],
                [b, high],
                [b, low],
              ] as const)
                vertex(p, y + z, kind);
            };
            const tangent = right.clone().sub(left).normalize();
            for (const [jamb, side] of [
              [left, -1],
              [right, 1],
            ] as const) {
              const face = jamb.clone().addScaledVector(inward, -0.15);
              const outer = face.clone().addScaledVector(tangent, side * 0.18);
              strip(face, jamb.clone().addScaledVector(inward, 0.28), 0, clear, 2);
              strip(face, outer, 0, clear, 3);
              strip(outer, outer.clone().addScaledVector(inward, 0.16), 0, clear, 2);
            }
            const p = left.clone().addScaledVector(inward, feature ? -2 : -0.26),
              q = right.clone().addScaledVector(inward, feature ? -2 : -0.26);
            quad(left, right, q, p, y + clear, 2);
            quad(left, right, q, p, y + clear + 0.11, 1);
            strip(p, q, clear, clear + 0.11, 3);
            strip(left, p, clear, clear + 0.11, 2);
            strip(right, q, clear, clear + 0.11, 2);
            if (feature) {
              const u = p.clone().addScaledVector(inward, 0.23),
                v = q.clone().addScaledVector(inward, 0.23);
              quad(
                u,
                v,
                v.clone().addScaledVector(inward, 0.09),
                u.clone().addScaledVector(inward, 0.09),
                y + clear - 0.015,
                4,
              );
            }
            if (feature) {
              // 两扇门向内敞开，跟拍镜头从中央通行。
              const at = (t: number, off: number) => left.clone().lerp(right, t).addScaledVector(inward, off);
              for (const side of [-1, 1]) {
                const leaf = (t: number) => at(0.5 + side * (0.47 - 0.18 * t), 0.08 + t * 1.04);
                strip(leaf(0), leaf(1), 0.03, 0.18, 3);
                strip(leaf(0), leaf(1), 0.18, 2.26, 5);
                strip(leaf(0), leaf(1), 2.26, 2.36, 3);
                strip(leaf(1), leaf(1.05), 0.03, 2.36, 3);
                const handle = leaf(0.85).addScaledVector(tangent, -side * 0.055);
                strip(handle, handle.clone().addScaledVector(inward, 0.05), 0.82, 1.39, 3);
              }
              if (clear > 2.7) strip(at(0.12, 0.17), at(0.88, 0.17), 2.5, 2.62, 3);
              const front = left
                .clone()
                .addScaledVector(inward, -2)
                .lerp(right.clone().addScaledVector(inward, -2), 0.5);
              // 雨棚前沿灯带
              strip(
                front.clone().addScaledVector(tangent, -1.3),
                front.clone().addScaledVector(tangent, 1.3),
                clear + 0.012,
                clear + 0.052,
                4,
              );
            }
            line(p, clear, q, clear);
          } else {
            panel(0, 1);
            if (!f) line(a, 0, b, 0);
          }
          line(a, 0, a, h);
          if (hero || top) line(a, h, b, h);
          if (feature && len > 3.4 && f > 0) {
            // 细挑檐和收边在近景形成连续阴影，远景仍与墙体同批绘制。
            const p = a.clone().addScaledVector(inward, -0.19),
              q = b.clone().addScaledVector(inward, -0.19);
            quad(a, b, q, p, y + 0.08, 1);
            for (const [point, dy] of [
              [p, 0],
              [q, 0],
              [q, 0.08],
              [p, 0],
              [q, 0.08],
              [p, 0.08],
            ] as const)
              vertex(point, y + dy, 3);
          }
          if (!top) continue;
          if (m.roofType === "flat_parapet") {
            const p = a.clone().addScaledVector(inward, 0.35),
              q = b.clone().addScaledVector(inward, 0.35);
            wall(0, 1, h, h + 0.45, 1);
            quad(a, p, q, b, ceiling + 0.45, 1);
            for (const [point, dy] of [
              [p, 0],
              [q, 0],
              [q, 0.45],
              [p, 0],
              [q, 0.45],
              [p, 0.45],
            ] as const) {
              vertex(point, ceiling + dy, 1, (point.x + point.y) / 8, dy / 8);
            }
            line(a, h + 0.45, b, h + 0.45);
          } else {
            let p = a;
            for (const t of [...roof.split(a, b), 1]) {
              const q = lerp(a, b, t),
                u = roof.rise(p),
                v = roof.rise(q);
              if (u > 0) {
                vertex(p, ceiling);
                vertex(p, ceiling + u);
                vertex(q, ceiling + v);
              }
              if (v > 0) {
                vertex(p, ceiling);
                vertex(q, ceiling + v);
                vertex(q, ceiling);
              }
              line(p, h + u, q, h + v);
              p = q;
            }
          }
        }
        if (top) {
          for (const poly of roof.faces) {
            for (let i = 2; i < poly.length; i++) {
              for (const p of [poly[0], poly[i], poly[i - 1]]) vertex(p, ceiling + roof.rise(p));
            }
          }
          if (m.roofType === "flat_parapet") {
            for (const p of equipment(ring, seed))
              this.anchors.push({ p, y: BASE + levels * h + 0.55, lift });
          }
        }
        if (lift)
          this.moving.push({
            geometry: lineGeo,
            start: lineStart / 3,
            lift,
            ys: lines.slice(lineStart).filter((_, i) => i % 3 === 1),
          });
        let layer: THREE.Group | undefined;
        if (hero) {
          layer = new THREE.Group();
          layer.name = `F${f + 1}`;
          layer.userData.floor = f + 1;
          hero.add(layer);
          this.layers.push({ group: layer, lift });
        }
        if (!hero && !top) continue;
        const geometry = new THREE.BufferGeometry();
        if (hero && f > 0) {
          // 仅爆炸展示需要封闭底板，室内跟跑使用带楼梯井的真实楼板。
          const shell = positions.length / 3;
          for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(ring, [])) {
            for (const index of [i, k, j]) vertex(ring[index], y);
          }
          this.visibility.push((camera) => geometry.setDrawRange(0, camera ? shell : Infinity));
        }
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        geometry.setAttribute("surface", new THREE.Float32BufferAttribute(surface, 1));
        geometry.computeVertexNormals();
        positions.length = uv.length = surface.length = 0;
        const part: Part = { geometry, id: m.id };
        if (!feature && m.roofType === "flat_parapet") {
          // 每段外墙用一对三角形重复楼层纹理，保持原始轮廓和女儿墙高度。
          const height = ceiling + 0.45;
          for (const { a, b, len } of edges) {
            const u = len / 17;
            vertex(a, BASE, 0, 0, 0);
            vertex(a, height, 0, 0, levels);
            vertex(b, height, 0, u, levels);
            vertex(a, BASE, 0, 0, 0);
            vertex(b, height, 0, u, levels);
            vertex(b, BASE, 0, u, 0);
          }
          for (const poly of roof.faces) {
            for (let i = 2; i < poly.length; i++) {
              for (const p of [poly[0], poly[i], poly[i - 1]]) vertex(p, height);
            }
          }
          part.distant = new THREE.BufferGeometry();
          part.distant.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
          part.distant.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
          part.distant.setAttribute("surface", new THREE.Float32BufferAttribute(surface, 1));
          part.distant.computeVertexNormals();
        }
        if (layer) batch(layer, m.facadeTheme, [part]);
        else {
          if (!background.has(m.facadeTheme)) background.set(m.facadeTheme, []);
          background.get(m.facadeTheme)!.push(part);
        }
      }
    }
    for (const [theme, parts] of background) batch(root, theme, parts);
    if (lines.length) {
      lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
      lineGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      const wire = new THREE.LineSegments(lineGeo, this.outlines);
      wire.renderOrder = 2;
      root.add(wire);
    }
    if (this.anchors.length) {
      this.units = new THREE.InstancedMesh(
        new THREE.BoxGeometry(2.4, 1.1, 1.7),
        this.metal,
        this.anchors.length,
      );
      root.add(this.units);
    }
    this.setExplodeFactor(this.explode);
    this.setTacticalMix(this.mix.value);
    return root;
  }

  setExplodeFactor(f: number) {
    this.explode = clamp(f, 1, 2.6);
    for (const { group, lift } of this.layers) group.position.y = lift * this.explode;
    for (const { geometry, start, ys, lift } of this.moving) {
      const positions = geometry.getAttribute("position");
      ys.forEach((y, i) => positions.setY(start + i, y + lift * (this.explode - 1)));
      positions.needsUpdate = true;
      geometry.boundingSphere = null;
    }
    if (this.units) {
      const transform = new THREE.Matrix4();
      this.anchors.forEach(({ p, y, lift }, i) =>
        this.units!.setMatrixAt(i, transform.makeTranslation(p.x, y + lift * (this.explode - 1), p.y)),
      );
      this.units.instanceMatrix.needsUpdate = true;
      this.units.computeBoundingSphere();
    }
  }

  setTacticalMix(t: number) {
    this.mix.value = clamp(t, 0, 1);
    const amount = this.mix.value;
    for (const batch of this.batches) {
      const { mesh, tactical } = batch;
      const standard = this.movingCamera ? batch.moving : batch.standard;
      if (standard.transparent !== (amount > 0 && amount < 1)) {
        standard.transparent = amount > 0 && amount < 1;
        standard.depthWrite = !standard.transparent;
        standard.needsUpdate = true;
      }
      standard.opacity = 1 - amount * (1 - tactical.opacity);
      mesh.material = amount === 1 ? tactical : standard;
    }
    this.outlines.visible = amount > 0;
    this.outlines.opacity = amount * 0.9;
    this.metal.transparent = true;
    this.metal.opacity = 1 - amount;
    this.metal.visible = amount < 1;
  }
}
