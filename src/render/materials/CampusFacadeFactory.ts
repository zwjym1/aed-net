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
  /** DEM 相对基准面海拔（米），用于把建筑基底锚定到真实地形。 */
  baseElevation?: number;
  foundationDepth?: number;
}

const BASE = 0.15;
const BAYS = 8;
const brick = ["#A14E37", "#A55842", "#94432F", "#B26147"];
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
    el.width = surface === "roof" ? 512 : BAYS * 128;
    el.height = surface === "roof" ? 512 : 128;
    return el.getContext("2d")!;
  };
  const color = canvas(),
    relief = canvas();
  // 红通道为凹凸高度，绿通道为粗糙度。
  const rect = (x: number, y: number, w: number, h: number, fill: string | CanvasGradient, height = 160, glass = false) => {
    color.fillStyle = fill;
    color.fillRect(x, y, w, h);
    relief.fillStyle = `rgb(${height},${glass ? 46 : 217},0)`;
    relief.fillRect(x, y, w, h);
  };
  if (surface === "roof") {
    rect(0, 0, 512, 512, "#AB9C88");
    for (let x = 0; x < 512; x += 64) {
      rect(x, 0, 2, 512, "#857361", 190);
      rect(x, (x * 3) % 512, 64, 2, "#90806D", 188);
    }
    for (let i = 0; i < 4500; i++) {
      const n = hash(`roof${i}`);
      color.fillStyle = i % 2 ? "#40352213" : "#ffffff12";
      color.fillRect(n % 512, (n >>> 10) % 512, 1 + (n % 6), 1 + (n % 9));
    }
  } else {
    // 每层一行完整的窗格。砖、窗楣和石质腰线共享一张色图与凹凸图。
    const width = color.canvas.width;
    rect(0, 0, width, 128, "#CD937B", 120);
    for (let y = 0; y < 128; y += 4) {
      for (let x = y % 8 ? -4 : 0; x < width; x += 8) {
        rect(x, y, 7.5, 3.5, brick[(hash(`${x}:${y}`) >>> 16) % brick.length]);
      }
    }
    rect(0, 0, width, 6, "#E8D6B8", 215);
    rect(0, 6, width, 3, "#683326", 126);
    for (let i = 0; i < BAYS; i++) {
      const x = 128 * i;
      if (i % 4 === 0) {
        rect(x, 6, 10, 122, "#E1C9A8", 198);
        rect(x + 10, 6, 3, 122, "#783D2C", 128);
      }
      const pane = (top: number, w: number, h: number, columns: number) => {
        const left = x + (128 - w) / 2;
        const lit = surface !== "glass_library" && [0, 2, 3, 5, 7].includes(i);
        const glass = color.createLinearGradient(0, top, 0, top + h);
        glass.addColorStop(0, lit ? "#FFF6C6" : "#9FC2D0");
        glass.addColorStop(1, lit ? "#EDAC63" : "#334C61");
        rect(left, top, w, h, "#E6D8C3", 195);
        rect(left + 2, top + 2, w - 4, h - 4, "#452D28", 135);
        rect(left + 5, top + 5, w - 10, h - 10, glass, 96, true);
        for (let j = 1; j < columns; j++) {
          rect(left + 4 + (w - 8) * j / columns - 1, top + 4, 2, h - 8, "#452D28", 142);
        }
        rect(left + 4, top + Math.round(h * 0.3), w - 8, 2, "#452D28", 142);
        rect(left - 3, top + h + 2, w + 6, 4, "#632E22", 126);
        rect(left - 3, top + h - 2, w + 6, 5, "#FFF1D5", 225);
      };
      switch (surface) {
        case "red_brick":
          pane(23, 90, 73, 3);
          break;
        case "modern_teaching":
          pane(24, 102, 66, 4);
          break;
        case "glass_library":
          pane(14, 102, 103, 3);
          break;
        case "dorm_balcony":
          pane(21, 86, 89, 3);
          for (let k = 16; k <= 112; k += 8) rect(x + k, 80, 2, 28, "#38434B", 205);
          rect(x + 15, 78, 100, 4, "#38434B", 215);
          rect(x + 12, 108, 104, 8, "#E8D6B8", 235);
          break;
        case "stadium_arc":
          pane(20, 102, 42, 4);
          rect(x, 9, 10, 119, "#E1C9A8", 205);
          break;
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
  // 用同一顶点属性控制整楼夜锁亮度，避免按门禁状态拆批。
  const surfaceShader = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.vertexShader = `attribute float surface, nightScale; varying float kind, brightness;\n${shader.vertexShader}`.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\nkind = surface; brightness = nightScale;",
    );
    shader.fragmentShader = `varying float kind, brightness;\n${shader.fragmentShader}`;
  };
  tactical.onBeforeCompile = (shader) => {
    surfaceShader(shader);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <opaque_fragment>",
      "outgoingLight *= brightness;\n#include <opaque_fragment>",
    );
  };
  // 过渡时共享绘制，战术态完成后跳过光照。
  standard.onBeforeCompile = (shader) => {
    surfaceShader(shader);
    shader.uniforms.tacticalMix = mix;
    shader.uniforms.tacticalColor = { value: tactical.color };
    shader.fragmentShader = `uniform float tacticalMix; uniform vec3 tacticalColor;\n${shader.fragmentShader}`;
    shader.uniforms.roofMap = { value: texture("roof").map };
    shader.uniforms.glazing = { value: Number(theme === "glass_library") };
    shader.fragmentShader = `uniform sampler2D roofMap; uniform float glazing;\n${shader.fragmentShader}`
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        vec3 roofColor = texture2D(roofMap, vMapUv).rgb;
        if (kind > 0.5) diffuseColor.rgb = kind > 1.5 ? vec3(0.175,0.16,0.145) : roofColor;
        if (kind > 2.5) diffuseColor.rgb=vec3(.81,.68,.49);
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
          outgoingLight += diffuseColor.rgb * vec3(.32,.27,.22);
          outgoingLight += glazing * vec3(.05,.13,.17)*(.41+reflection+.24*fract(vMapUv.y));
        } else if(kind<1.5) outgoingLight += vec3(.065,.048,.035);
        outgoingLight = mix(outgoingLight, tacticalColor * brightness, tacticalMix);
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
type Part = { geometry: THREE.BufferGeometry; id: string };

export class CampusFacadeFactory {
  readonly picks: { mesh: THREE.Mesh; ranges: Range[] }[] = [];
  private readonly layers: { group: THREE.Group; lift: number }[] = [];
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
  private readonly moving: { geometry: THREE.BufferGeometry; start: number; ys: number[]; lift: number }[] =
    [];
  private readonly batches: ({ mesh: THREE.Mesh } & ReturnType<typeof materials>)[] = [];
  private readonly outlines = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
  });
  private readonly metal = new THREE.MeshStandardMaterial({ color: 0xc5ad90, roughness: 0.77 });
  private units?: THREE.InstancedMesh;
  private anchors: { p: Point; y: number; lift: number }[] = [];

  build(metas: BuildingVisualMeta[]): THREE.Group {
    this.picks.length = this.batches.length = 0;
    this.moving.length = this.visibility.length = 0;
    this.heroes.clear();
    this.layers.length = 0;
    this.anchors = [];
    this.units = undefined;
    const root = new THREE.Group();
    const palette = new Map<FacadeTheme, ReturnType<typeof materials>>();
    const core = new Map<FacadeTheme, Part[]>();
    const lines: number[] = [],
      colors: number[] = [];
    const lineGeo = new THREE.BufferGeometry();
    // 英雄楼独立成批，按楼层顶点区间展开。
    const batch = (parent: THREE.Group, theme: FacadeTheme, parts: Part[]) => {
      if (!palette.has(theme)) palette.set(theme, materials(theme, this.mix));
      const pair = palette.get(theme)!;
      const geometries = parts.map((p) => p.geometry);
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
        const pos = geo.getAttribute("position");
        const index = new THREE.BufferAttribute(new Uint32Array(pos.count), 1).setUsage(THREE.DynamicDrawUsage);
        const point = new THREE.Vector3();
        const boxes = ranges.map(({ startFace, endFace }) => {
          const box = new THREE.Box3();
          for (let i = startFace * 3; i < endFace * 3; i++) box.expandByPoint(point.fromBufferAttribute(pos, i));
          return box;
        });
        let previous = "";
        const lastCameraPosition = new THREE.Vector3();
        const lastCameraRotation = new THREE.Quaternion();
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
          if (previous && this.movingCamera && performance.now() - lastUpdate < 100) return;
          if (previous && !positionMoved && !rotated && lastMovingCamera === this.movingCamera) return;
          lastUpdate = performance.now();
          lastCameraPosition.copy(camera.position);
          lastCameraRotation.copy(camera.quaternion);
          lastMovingCamera = this.movingCamera;
          const keep = boxes.map((box) => Number(box.distanceToPoint(camera.position) < 420 && this.frustum.intersectsBox(box)));
          const key = keep.join("");
          if (key === previous) return;
          previous = key;
          let n = 0;
          pick.ranges = [];
          ranges.forEach(({ startFace, endFace, buildingId }, i) => {
            if (!keep[i]) return;
            const start = n / 3;
            for (let j = startFace * 3; j < endFace * 3; j++) index.array[n++] = j;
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
      const baseY = BASE + (m.baseElevation ?? 0);
      const hero = m.isHero ? new THREE.Group() : null;
      if (hero) {
        hero.name = m.id;
        hero.position.y = baseY;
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
        const y = hero ? 0 : baseY + f * h,
          ceiling = y + h;
        if (f === 0) {
          const depth = Math.max(2.5, m.foundationDepth ?? 0);
          const skirtTop = hero ? 0 : baseY;
          for (const { a, b } of edges) {
            vertex(a, skirtTop - depth, 2);
            vertex(a, skirtTop, 2);
            vertex(b, skirtTop, 2);
            vertex(a, skirtTop - depth, 2);
            vertex(b, skirtTop, 2);
            vertex(b, skirtTop - depth, 2);
          }
        }
        const lineStart = lines.length;
        const line = (a: Point, low: number, b: Point, high: number) => {
          lines.push(a.x, baseY + h * f + low, a.y, b.x, baseY + h * f + high, b.y);
          colors.push(tint.r, tint.g, tint.b, tint.r, tint.g, tint.b);
        };
        for (const edge of edges) {
          const { a, b, len, inward } = edge;
          const bays = Math.round(len / 3.5);
          // 层间仅错开半幅纹理，确保每四开间的石柱上下对齐。
          const bayOffset = (seed % 4) + (hash(`${seed}:${f}`) % 2) * (BAYS / 2);
          const wall = (l: number, r: number, low: number, high: number, kind: number) => {
            if (l >= r || low >= high) return;
            const add = (t: number, z: number) =>
              vertex(lerp(a, b, t), y + z, kind, bays ? (bayOffset + bays * t) / BAYS : 0.006, z / h);
            add(l, low);
            add(l, high);
            add(r, high);
            add(l, low);
            add(r, high);
            add(r, low);
          };
          const panel = (l: number, r: number) => {
            const base = !f ? Math.min(0.2, h) : 0;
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
            const depth = feature ? 2.6 : 1.65;
            const start = left.clone().addScaledVector(tangent, -0.65),
              end = right.clone().addScaledVector(tangent, 0.65);
            const p = start.clone().addScaledVector(inward, -depth),
              q = end.clone().addScaledVector(inward, -depth);
            const cap = clear + 0.22;
            quad(start, end, q, p, y + clear, 2);
            quad(start, end, q, p, y + cap, 3);
            strip(p, q, clear, cap, 3);
            strip(start, p, clear, cap, 3);
            strip(end, q, clear, cap, 3);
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
              const front = lerp(p, q, 0.5).addScaledVector(inward, -0.01);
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
          if (len > 3.4 && f > 0 && (feature || m.facadeTheme === "dorm_balcony")) {
            const overhang = m.facadeTheme === "dorm_balcony" ? -0.42 : -0.19;
            const p = a.clone().addScaledVector(inward, overhang),
              q = b.clone().addScaledVector(inward, overhang);
            quad(a, b, q, p, y + 0.08, 3);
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
            const p = a.clone().addScaledVector(inward, 0.45),
              q = b.clone().addScaledVector(inward, 0.45);
            const parapet = 0.72;
            wall(0, 1, h, h + parapet, 3);
            quad(a, p, q, b, ceiling + parapet, 2);
            for (const [point, dy] of [
              [p, 0],
              [q, 0],
              [q, parapet],
              [p, 0],
              [q, parapet],
              [p, parapet],
            ] as const) {
              vertex(point, ceiling + dy, 3);
            }
            line(a, h + parapet, b, h + parapet);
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
              this.anchors.push({ p, y: baseY + levels * h + 0.55, lift });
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
        const brightness = (feature ? 1 : 0.55) * (m.hasNightGateLock ? 0.65 : 1);
        geometry.setAttribute("nightScale", new THREE.BufferAttribute(new Float32Array(surface.length).fill(brightness), 1));
        geometry.computeVertexNormals();
        positions.length = uv.length = surface.length = 0;
        const part: Part = { geometry, id: m.id };
        if (layer) batch(layer, m.facadeTheme, [part]);
        else {
          if (!core.has(m.facadeTheme)) core.set(m.facadeTheme, []);
          core.get(m.facadeTheme)!.push(part);
        }
      }
    }
    for (const [theme, parts] of core) batch(root, theme, parts);
    if (lines.length) {
      lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(lines, 3));
      lineGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
      const wire = new THREE.LineSegments(lineGeo, this.outlines);
      wire.renderOrder = 2;
      root.add(wire);
    }
    if (this.anchors.length) {
      const casing = new THREE.BoxGeometry(2.4, 1.1, 1.7);
      const lid = new THREE.BoxGeometry(2.6, 0.16, 1.9).translate(0, 0.63, 0);
      const unit = mergeGeometries([casing, lid]);
      this.units = new THREE.InstancedMesh(unit, this.metal, this.anchors.length);
      casing.dispose();
      lid.dispose();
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
