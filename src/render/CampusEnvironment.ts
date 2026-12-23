import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createMulberry32 } from "../core/mulberry32";
import type { CampusGeoJson } from "../kernel/campusGraph";

import { entrance } from "./CampusFixtures";

type Point = [number, number];
type Project = (lon: number, lat: number) => Point;
type Surface =
  | "ground"
  | "grass"
  | "plaza"
  | "water"
  | "track"
  | "pitch"
  | "basketball"
  | "tennis"
  | "curb"
  | "road";
const textures = new Map<Surface, THREE.CanvasTexture>();
let glow: THREE.CanvasTexture | null = null;
const colors: Record<Surface, string> = {
  ground: "#8DBD87",
  grass: "#829667",
  plaza: "#C4B9A6",
  water: "#558E99",
  track: "#4D7A50",
  pitch: "#4D7A50",
  basketball: "#c57955",
  tennis: "#428891",
  curb: "#DBD6C7",
  road: "#69777C",
};

function texture(kind: Surface, anisotropy: number) {
  const cached = textures.get(kind);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  const size = kind === "track" ? 1024 : 512;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = colors[kind];
  ctx.fillRect(0, 0, size, size);
  const rng = createMulberry32(813);
  if (kind === "track" || kind === "pitch") {
    // 按米绘制，避免长方形场地拉伸弯道。
    ctx.scale(size / 180, size / 94);
    ctx.strokeStyle = "#FFF9EA";
    ctx.lineWidth = 0.24;
    if (kind === "track") {
      for (let i = 0; i <= 8; i++) {
        const r = 46.8 - i * 1.22;
        ctx.beginPath();
        ctx.roundRect(90 - 42 - r, 47 - r, 84 + 2 * r, 2 * r, r);
        ctx.fillStyle = i === 8 ? "#4D7A50" : "#B85346";
        ctx.fill();
        ctx.stroke();
      }
      ctx.translate(37.5, 13);
      ctx.scale(105 / 180, 68 / 94);
    }
    ctx.lineWidth = 0.55;
    ctx.strokeRect(3, 3, 174, 88);
    ctx.strokeRect(3, 19, 26, 56);
    ctx.strokeRect(151, 19, 26, 56);
    ctx.beginPath();
    ctx.moveTo(90, 3);
    ctx.lineTo(90, 91);
    ctx.moveTo(104, 47);
    ctx.arc(90, 47, 14, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.resetTransform();
  }
  if (kind === "basketball" || kind === "tennis") {
    ctx.strokeStyle = "#fff6de";
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 20, 472, 472);
    ctx.fillStyle = "#fff6de";
    ctx.fillRect(254, 20, 4, 472);
    if (kind === "basketball") {
      ctx.beginPath();
      ctx.arc(256, 256, 52, 0, Math.PI * 2);
      ctx.stroke();
      for (const x of [20, 402]) {
        ctx.fillStyle = "#427e87";
        ctx.fillRect(x, 184, 90, 144);
        ctx.strokeRect(x, 184, 90, 144);
      }
    } else {
      ctx.strokeRect(20, 75, 472, 362);
      ctx.strokeRect(128, 75, 256, 362);
      ctx.fillRect(128, 254, 256, 4);
    }
  }
  if (kind === "water") {
    for (let i = 0; i < 1600; i++) {
      ctx.fillStyle = rng() < 0.5 ? "#DBF7FF42" : "#1947622C";
      ctx.fillRect(rng() * size, rng() * size, 2 + rng() * 17, 1.5);
    }
  }
  const pixels = ctx.getImageData(0, 0, size, size);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const noise = (rng() - 0.5) * (kind === "ground" || kind === "grass" ? 34 : 14);
    for (let j = 0; j < 3; j++) pixels.data[i + j] += noise;
  }
  ctx.putImageData(pixels, 0, 0);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.anisotropy = Math.min(4, anisotropy);
  textures.set(kind, map);
  return map;
}

function polygon(rings: Point[][], height: number, sports: boolean) {
  const paths = rings.map((ring) => ring.map(([x, z]) => new THREE.Vector2(x, -z)));
  const shape = new THREE.Shape(paths[0]);
  shape.holes = paths.slice(1).map((path) => new THREE.Path(path));
  const g = new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2).translate(0, height, 0);
  if (sports) {
    const ring = paths[0];
    let axis = new THREE.Vector2(0, 0);
    for (let i = 0; i < ring.length; i++) {
      const edge = ring[(i + 1) % ring.length].clone().sub(ring[i]);
      if (edge.lengthSq() > axis.lengthSq()) axis = edge;
    }
    const angle = -axis.angle();
    const origin = new THREE.Vector2();
    const local = paths.flat().map((p) => p.clone().rotateAround(origin, angle));
    const box = new THREE.Box2().setFromPoints(local);
    const size = box.getSize(new THREE.Vector2());
    const { position, uv } = g.attributes;
    for (let i = 0; i < position.count; i++) {
      const p = new THREE.Vector2(position.getX(i), -position.getZ(i))
        .rotateAround(origin, angle)
        .sub(box.min);
      const u = p.x / (size.x || 1),
        v = p.y / (size.y || 1);
      uv.setXY(i, size.x >= size.y ? u : v, size.x >= size.y ? v : u);
    }
  }
  return g;
}

function inside([x, z]: Point, ring: Point[]) {
  let result = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j];
    if (b > z !== d > z && x < a + ((z - b) * (c - a)) / (d - b)) result = !result;
  }
  return result;
}

const overlay = `
  uniform float tactical, seconds, extent, scan, layerIndex;
  uniform vec4 viewBox, runnerShadow;
  uniform vec3 night, cyan;
  varying vec2 campusXZ;
  float gridLine(float spacing) {
    vec2 p = campusXZ / spacing;
    vec2 w = max(fwidth(p), vec2(0.00001));
    vec2 dist = abs(fract(p + 0.5) - 0.5) / w;
    return (1.0 - smoothstep(0.0, 1.1, min(dist.x, dist.y)))
      * (1.0 - smoothstep(0.18, 0.55, max(w.x, w.y)));
  }
`;
const shading = `
  vec2 uvCampus = (campusXZ-viewBox.xy)/(viewBox.zw-viewBox.xy);
  float aerial = smoothstep(60.,550.,cameraPosition.y);
  float edge = min(min(uvCampus.x-0.23*max(0.,.74-uvCampus.y),1.-uvCampus.x), min(uvCampus.y,1.-uvCampus.y));
  vec2 sports = abs(uvCampus-vec2(.145,.123))-vec2(.104,.094);
  edge = max(edge,-max(sports.x,sports.y));
  float outside = 1.-smoothstep(-.055,.008,edge);
  float lawn = sin(campusXZ.x*.031+sin(campusXZ.y*.02))*cos(campusXZ.y*.026);
  if(layerIndex < 1.5) {
    outgoingLight *= vec3(.74,1.15,.96)*(1.+.1*lawn);
    outgoingLight += vec3(.026,.086,.042);
    vec3 context = vec3(.39,.48,.435) + .016*lawn + .033*gridLine(80.);
    outgoingLight = mix(outgoingLight,context,outside*aerial*.62);
  } else if(abs(layerIndex-3.)<.1) {
    outgoingLight = outgoingLight*.55+vec3(.025,.21,.26);
  } else if(layerIndex>8.5) {
    outgoingLight += vec3(.05,.065,.08)+aerial*vec3(.075,.08,.085);
    outgoingLight = mix(outgoingLight,vec3(.32,.38,.39),outside*aerial*.66);
  }
  if (tactical > 0. || (scan > 0. && scan < 1.)) {
    float d = length(campusXZ);
    float fade = 1.0 - smoothstep(0.55, 1.25, d / extent);
    float grid = 0.19 * gridLine(50.0) + 0.065 * gridLine(10.0);
    vec3 target = night + outgoingLight * vec3(0.035, 0.12, 0.21);
    target += cyan * fade * grid * 0.23;
    if(layerIndex>8.5) target += vec3(.022,.081,.105);
    if(abs(layerIndex-3.)<.1) target += vec3(.0,.09,.16);
    if(layerIndex<1.5) target *= 1.-.44*outside*aerial;
    float ring = exp(-abs(d - scan * extent * 1.18) / max(1.5, extent * 0.013));
    outgoingLight = mix(outgoingLight, target, tactical) + cyan * ring * sin(scan * 3.14159265) * 1.6;
  }
  if (runnerShadow.w > 0.) {
    vec2 offset = campusXZ - runnerShadow.xy;
    vec2 local = vec2(dot(offset,vec2(.8,-.6)),dot(offset,vec2(.6,.8)));
    vec2 projected = (local - vec2(1.08,0.)) / vec2(1.52,.44);
    float body = 1. - smoothstep(.23,1.,dot(projected,projected));
    float feet = 1. - smoothstep(.01,.34,dot(offset,offset));
    outgoingLight *= 1. - max(.36*body,feet*runnerShadow.z)*runnerShadow.w;
  }
  #include <opaque_fragment>
`;

function glowTexture() {
  if (glow) return glow;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  gradient.addColorStop(0, "rgba(255,236,196,0.62)");
  gradient.addColorStop(0.45, "rgba(255,214,150,0.22)");
  gradient.addColorStop(1, "rgba(255,204,132,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  glow = new THREE.CanvasTexture(canvas);
  glow.colorSpace = THREE.SRGBColorSpace;
  return glow;
}

export class CampusEnvironment {
  private readonly uniforms = {
    runnerShadow: { value: new THREE.Vector4(0, 0, 0, 0) },
    tactical: { value: 0 },
    seconds: { value: 0 },
    scan: { value: 0 },
    extent: { value: 1 },
    night: { value: new THREE.Color("#09111E") },
    cyan: { value: new THREE.Color("#22D3EE") },
    horizon: { value: new THREE.Color("#F6D2AE") },
    zenith: { value: new THREE.Color("#84A6C9") },
  };
  private readonly fog: THREE.FogExp2;
  private readonly foliage: THREE.InstancedMesh[] = [];
  private readonly originalMatrices = new Map<THREE.InstancedMesh, Float32Array>();
  private readonly originalColors = new Map<THREE.InstancedMesh, Float32Array>();
  private readonly roads: { a: Point; b: Point; width: number; length: number }[] = [];
  private readonly roadCells = new Map<string, number[]>();
  private roadCell(x: number, z: number) {
    return `${Math.floor(x / 32)},${Math.floor(z / 32)}`;
  }

  roadside(x: number, z: number) {
    let nearest = Infinity;
    const base = new THREE.Vector3(x, 0.05, z);
    const candidates = this.roadCells.get(this.roadCell(x, z)) ?? [];
    for (const index of candidates) {
      const { a, b, width, length } = this.roads[index];
      const ux = (b[0] - a[0]) / length,
        uz = (b[1] - a[1]) / length;
      const t = THREE.MathUtils.clamp((x - a[0]) * ux + (z - a[1]) * uz, 0, length);
      const px = a[0] + ux * t,
        pz = a[1] + uz * t;
      const distance = Math.hypot(px - x, pz - z);
      if (distance >= nearest || distance > width / 2 + 0.6) continue;
      nearest = distance;
      const offset = (ux < 0 ? 1 : -1) * (width / 2 + 0.85);
      base.set(px - uz * offset, 0.04, pz + ux * offset);
    }
    return base;
  }

  private readonly lastEye = new THREE.Vector3(Infinity, Infinity, Infinity);

  private readonly lastRotation = new THREE.Quaternion();
  private lastAspect = 0;
  private readonly streetFrustum = new THREE.Frustum();
  private readonly streetBatches: ((view: THREE.Frustum | null) => void)[] = [];

  // 按原始图元分块，只重排索引，避免拆成大量独立绘制调用。
  private streetBatch(g: THREE.BufferGeometry, stride: number) {
    const positions = g.attributes.position;
    const original = g.index;
    const size = original?.count ?? positions.count;
    const visible = new THREE.BufferAttribute(new Uint32Array(size), 1).setUsage(THREE.DynamicDrawUsage);
    const bounds: THREE.Box3[] = [];
    const point = new THREE.Vector3();
    for (let start = 0; start < size; start += stride) {
      const box = new THREE.Box3();
      for (let i = start; i < Math.min(start + stride, size); i++)
        box.expandByPoint(point.fromBufferAttribute(positions, original?.getX(i) ?? i));
      bounds.push(box);
    }
    this.streetBatches.push((view) => {
      if (!view) {
        g.setIndex(original);
        g.setDrawRange(0, Infinity);
        return;
      }
      let count = 0;
      for (let j = 0; j < bounds.length; j++) {
        if (!view.intersectsBox(bounds[j])) continue;
        for (let i = j * stride; i < Math.min((j + 1) * stride, size); i++)
          visible.array[count++] = original?.getX(i) ?? i;
      }
      visible.clearUpdateRanges();
      if (count) visible.addUpdateRange(0, count);
      visible.needsUpdate = true;
      g.setIndex(visible);
      g.setDrawRange(0, count);
    });
  }

  private readonly surfaces: { mesh: THREE.Mesh; full: THREE.Material; moving: THREE.Material }[] = [];

  private streetMoving = false;
  private foliageDirty = false;

  setStreetView(camera: THREE.PerspectiveCamera | null, moving = false) {
    if (this.streetMoving !== moving) {
      this.streetMoving = moving;
      for (const surface of this.surfaces) surface.mesh.material = moving ? surface.moving : surface.full;
      this.foliageDirty = true;
    }
    const eye = camera?.position;
    if (camera && eye) {
      if (
        this.lastAspect === camera.aspect &&
        this.lastEye.distanceToSquared(eye) < 36 &&
        this.lastRotation.angleTo(camera.quaternion) < 0.075
      )
        return;
      this.lastAspect = camera.aspect;
      this.lastEye.copy(eye);
      this.lastRotation.copy(camera.quaternion);
      const projection = camera.projectionMatrix.clone();
      projection.elements[0] *= 0.85;
      projection.elements[5] *= 0.85;
      this.streetFrustum.setFromProjectionMatrix(projection.multiply(camera.matrixWorldInverse));
      for (const plane of this.streetFrustum.planes) plane.constant += 8;
    } else {
      if (!Number.isFinite(this.lastEye.x)) return;
      this.lastEye.set(Infinity, Infinity, Infinity);
    }
    if (!eye || this.foliageDirty) {
      for (const update of this.streetBatches) update(eye ? this.streetFrustum : null);
    }
    if (eye && !this.foliageDirty) return;
    const sphere = new THREE.Sphere(new THREE.Vector3(), 6);
    for (const mesh of this.foliage) {
      const dest = mesh.instanceMatrix.array;
      const movingStride = moving ? 2 : 1;
      if (!this.originalMatrices.has(mesh)) this.originalMatrices.set(mesh, Float32Array.from(dest));
      const src = this.originalMatrices.get(mesh)!;
      const colors = mesh.instanceColor;
      if (colors && !this.originalColors.has(mesh))
        this.originalColors.set(mesh, Float32Array.from(colors.array));
      const palette = this.originalColors.get(mesh);
      let count = 0;
      for (let i = 0, instance = 0; i < src.length; i += 16, instance++) {
        const selected = movingStride === 1 || instance % movingStride === 0;
        if (!selected && eye && (src[i + 12] - eye.x) ** 2 + (src[i + 14] - eye.z) ** 2 > 90 ** 2) continue;
        if (eye && (src[i + 12] - eye.x) ** 2 + (src[i + 14] - eye.z) ** 2 > 170 ** 2) continue;
        if (eye) {
          sphere.center.set(src[i + 12], src[i + 13], src[i + 14]);
          if (!this.streetFrustum.intersectsSphere(sphere)) continue;
        }
        const c = (i / 16) * 3;
        if (palette && colors) colors.array.set(palette.subarray(c, c + 3), count * 3);
        dest.set(src.subarray(i, i + 16), count++ * 16);
      }
      if (colors) colors.needsUpdate = true;
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.boundingSphere = null;
    }
    this.foliageDirty = false;
  }
  private readonly sun = new THREE.DirectionalLight("#FFD8A8", 2.4);
  private readonly fill = new THREE.HemisphereLight("#9BBCE0", "#A98970", 1.12);
  private readonly accents: THREE.MeshStandardMaterial[] = [];
  private readonly tint = new THREE.Color("#305A73");
  private from = 0;
  private target = 0;
  private started = 0;

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    geo: CampusGeoJson,
    project: Project,
    footprints: Point[][],
    radius: number,
  ) {
    radius = Math.max(1, radius);
    this.uniforms.extent.value = radius;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    const sun = this.sun;
    sun.position
      .set(-0.8, Math.tan(THREE.MathUtils.degToRad(28)), 0.6)
      .normalize()
      .multiplyScalar(radius * 2 + 100);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const span = radius * 1.05;
    Object.assign(sun.shadow.camera, {
      left: -span,
      right: span,
      top: span,
      bottom: -span,
      near: 1,
      far: radius * 4 + 200,
    });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.00012;
    sun.shadow.normalBias = Math.min(0.45, span / 2048);
    scene.add(sun, this.fill);
    scene.fog = this.fog = new THREE.FogExp2("#F6D2AE", 0.23 / radius);
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(1, 32, 16),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        side: THREE.BackSide,
        depthWrite: false,
        toneMapped: false,
        vertexShader: `varying float altitude;
        void main() {
          altitude = position.y;
          vec4 clip = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          gl_Position = clip.xyww;
        }`,
        fragmentShader: `varying float altitude;
        uniform vec3 horizon, zenith, night, cyan;
        uniform float tactical;
        void main() {
          float h = pow(clamp(altitude, 0.0, 1.0), 0.65);
          gl_FragColor = vec4(mix(mix(horizon, zenith, h), night + cyan * 0.013 * (1.0-h), tactical), 1.0);
          #include <colorspace_fragment>
        }`,
      }),
    );
    sky.frustumCulled = false;
    sky.renderOrder = -100;
    scene.add(sky);
    this.build(scene, geo, project, footprints, radius, renderer.capabilities.getMaxAnisotropy());
  }

  private build(
    scene: THREE.Scene,
    geo: CampusGeoJson,
    project: Project,
    footprints: Point[][],
    radius: number,
    anisotropy: number,
  ) {
    const batches: Record<Surface, THREE.BufferGeometry[]> = {
      ground: [new THREE.PlaneGeometry(radius * 16, radius * 16).rotateX(-Math.PI / 2)],
      grass: [],
      plaza: [],
      water: [],
      track: [],
      pitch: [],
      tennis: [],
      basketball: [],
      curb: [],
      road: [],
    };
    // 楼脚接触阴影沿实际轮廓向外渐隐，不用额外的后处理通道。
    const edges: number[] = [],
      shades: number[] = [];
    for (const footprint of footprints) {
      const ring = footprint.map((p) => new THREE.Vector2(...p));
      const side = THREE.ShapeUtils.isClockWise(ring) ? -1 : 1;
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i],
          b = ring[(i + 1) % ring.length];
        const delta = new THREE.Vector2(b.y - a.y, a.x - b.x).normalize().multiplyScalar(side * 4);
        for (const [p, t] of [
          [a, 0],
          [b, 0],
          [b, 1],
          [a, 0],
          [b, 1],
          [a, 1],
        ] as const) {
          edges.push(p.x + t * delta.x, 0.079, p.y + t * delta.y);
          shades.push(0.045, 0.085, 0.075, t ? 0 : 0.47);
        }
      }
    }
    const contacts = new THREE.BufferGeometry();
    contacts.setAttribute("position", new THREE.Float32BufferAttribute(edges, 3));
    contacts.setAttribute("color", new THREE.Float32BufferAttribute(shades, 4));
    const shade = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
    });
    this.streetBatch(contacts, 6);
    scene.add(new THREE.Mesh(contacts, shade));
    const walls: THREE.BufferGeometry[] = [];
    const greens: Point[][][] = [];
    const bounds = (ring: Point[]) =>
      new THREE.Box2().setFromPoints(ring.map((p) => new THREE.Vector2(...p)));
    const blocked = footprints.map(bounds);
    const waters: { box: THREE.Box2; ring: Point[] }[] = [];
    const trees: Point[] = [],
      lamps: Point[] = [],
      bankRocks: [number, number, number][] = [],
      bankReeds: [number, number, number][] = [];
    const roads = this.roads;
    const treeMargin = 1.75;
    const rng = createMulberry32(715);
    for (const { geometry, properties: tags } of geo.features) {
      if (!geometry || tags.building || !Array.isArray(geometry.coordinates)) continue;
      const c = geometry.coordinates;
      const areas = geometry.type === "Polygon" || geometry.type === "MultiPolygon";
      const parts: Point[][][] =
        geometry.type === "Polygon"
          ? [c]
          : geometry.type === "MultiPolygon"
            ? c
            : geometry.type === "LineString"
              ? [[c]]
              : geometry.type === "MultiLineString"
                ? c.map((line) => [line])
                : [];
      if (geometry.type === "Point" && tags.natural === "tree") trees.push(project(c[0], c[1]));
      for (const part of parts) {
        const rings = part.map((line) => line.map(([lon, lat]) => project(lon, lat)));
        const line = rings[0];
        if (!line || line.length < 2) continue;
        const sport = ["track", "pitch", "stadium"].includes(String(tags.leisure));
        const water = tags.natural === "water" || tags.landuse === "reservoir" || !!tags.water;
        const grass =
          ["grass", "forest", "meadow"].includes(String(tags.landuse)) ||
          ["park", "garden"].includes(String(tags.leisure)) ||
          ["wood", "grassland"].includes(String(tags.natural));
        const plaza = tags.place === "square" || tags.landuse === "plaza" || tags.amenity === "parking";
        if ((areas || sport) && line.length >= 3 && (sport || water || grass || plaza || tags.highway)) {
          const kind = water
            ? "water"
            : sport
              ? tags.leisure === "pitch" && tags.sport !== "athletics"
                ? tags.sport === "tennis" || tags.sport === "basketball"
                  ? tags.sport
                  : "pitch"
                : "track"
              : grass
                ? "grass"
                : plaza || tags.highway === "pedestrian"
                  ? "plaza"
                  : "road";
          batches[kind].push(
            polygon(rings, water ? 0.03 : sport ? 0.04 : kind === "road" ? 0.06 : 0.02, sport),
          );
          if (water) {
            // 弯曲水道不能按整个外接矩形排除行道树。
            waters.push({ box: bounds(line), ring: line });
            for (let i = 1; i < line.length; i++) {
              const [x, z] = line[i - 1],
                dx = line[i][0] - x,
                dz = line[i][1] - z;
              const length = Math.hypot(dx, dz);
              for (let d = 5; d < length; d += 10 + rng() * 7) {
                const setback = 5 + rng() * 5;
                for (const side of [-1, 1]) {
                  trees.push([
                    x + (dx * d - side * dz * setback) / length,
                    z + (dz * d + side * dx * setback) / length,
                  ]);
                  const edge = 1.1 + rng() * 1.5;
                  const ex = x + (dx * d - side * dz * edge) / length;
                  const ez = z + (dz * d + side * dx * edge) / length;
                  if (rng() < 0.42) bankRocks.push([ex, ez, 0.34 + rng() * 0.3]);
                  else if (rng() < 0.55) bankReeds.push([ex, ez, 0.7 + rng() * 0.5]);
                }
              }
            }
          } else if (sport) blocked.push(bounds(line));
          else if (grass) greens.push(rings);
        }
        if (!tags.barrier && (!tags.highway || areas)) continue;
        const walk = ["footway", "path", "cycleway", "steps", "pedestrian"].includes(String(tags.highway));
        const width = Math.max(
          1,
          parseFloat(String(tags.width)) || (walk ? 2.8 : tags.highway === "service" ? 4.5 : 7),
        );
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1],
            b = line[i];
          const dx = b[0] - a[0],
            dz = b[1] - a[1],
            length = Math.hypot(dx, dz);
          if (length < 0.05) continue;
          const angle = -Math.atan2(dz, dx),
            x = (a[0] + b[0]) / 2,
            z = (a[1] + b[1]) / 2;
          if (tags.barrier) {
            const h = tags.barrier === "fence" ? 1.35 : 2;
            walls.push(new THREE.BoxGeometry(length, h, 0.28).rotateY(angle).translate(x, h / 2, z));
          } else {
            roads.push({ a, b, width, length });
            for (const kind of ["curb", "road"] as const) {
              const edge = kind === "curb" ? 0.45 : 0;
              batches[kind].push(
                new THREE.PlaneGeometry(length + width * 0.44 + edge, width + edge)
                  .rotateX(-Math.PI / 2)
                  .rotateY(angle)
                  .translate(x, edge ? 0.055 : 0.06, z),
              );
            }
          }
        }
      }
    }

    const roadCellSize = 32;
    for (const [index, road] of roads.entries()) {
      const steps = Math.max(1, Math.ceil(road.length / 16));
      for (let step = 0; step <= steps; step++) {
        const t = step / steps;
        const x = Math.floor((road.a[0] + (road.b[0] - road.a[0]) * t) / roadCellSize);
        const z = Math.floor((road.a[1] + (road.b[1] - road.a[1]) * t) / roadCellSize);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dz = -1; dz <= 1; dz++) {
            const key = `${x + dx},${z + dz}`;
            let bucket = this.roadCells.get(key);
            if (!bucket) this.roadCells.set(key, (bucket = []));
            if (bucket[bucket.length - 1] !== index) bucket.push(index);
          }
        }
      }
    }
    const sw = project(116.7986, 36.5521),
      ne = project(116.8109, 36.5658);
    const viewBox = new THREE.Vector4(sw[0], ne[1], ne[0], sw[1]);
    // 远景中厘米级高度差小于深度精度时，按图层增加深度偏移。
    for (const [layer, kind] of (Object.keys(batches) as Surface[]).entries()) {
      const parts = batches[kind];
      if (!parts.length) continue;
      const g = mergeGeometries(parts);
      if (kind === "basketball" || kind === "tennis") {
        const { uv } = g.attributes;
        for (let i = 0; i < uv.count; i++)
          uv.setXY(i, uv.getX(i) * (kind === "basketball" ? 5 : 2), uv.getY(i) * 2);
      } else if (kind !== "track" && kind !== "pitch") {
        const { position, uv } = g.attributes;
        for (let i = 0; i < position.count; i++) uv.setXY(i, position.getX(i) / 24, position.getZ(i) / 24);
      }
      const mat = new THREE.MeshStandardMaterial({
        map: texture(kind, anisotropy),
        roughness: kind === "water" ? 0.34 : 0.93,
        polygonOffset: true,
        polygonOffsetUnits: (9 - layer) * 2,
      });
      if (kind === "water") {
        mat.bumpMap = mat.map;
        mat.bumpScale = 0.15;
      }
      mat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, this.uniforms, {
          viewBox: { value: viewBox },
          layerIndex: { value: layer },
        });
        shader.vertexShader =
          "varying vec2 campusXZ;\n" +
          shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\n campusXZ = position.xz;",
          );
        shader.fragmentShader =
          overlay + shader.fragmentShader.replace("#include <opaque_fragment>", shading);
      };
      if (kind === "road" || kind === "curb") this.streetBatch(g, 6);
      const surface = new THREE.Mesh(g, mat);
      surface.renderOrder = layer - 10;
      if (kind === "curb") mat.depthWrite = false;
      const moving = new THREE.MeshLambertMaterial({
        map: mat.map,
        polygonOffset: true,
        polygonOffsetUnits: mat.polygonOffsetUnits,
        depthWrite: mat.depthWrite,
      });
      // 跟跑复用静态深度图，单次比较代替多点软阴影；暂停时恢复完整材质。
      moving.onBeforeCompile = (shader, renderer) => {
        mat.onBeforeCompile(shader, renderer);
        shader.fragmentShader = "#undef SHADOWMAP_TYPE_PCF_SOFT\n" + shader.fragmentShader;
      };
      this.surfaces.push({ mesh: surface, full: mat, moving });
      surface.receiveShadow = true;
      scene.add(surface);
    }
    const accent = (color: number, vertexColors = false) => {
      const m = new THREE.MeshStandardMaterial({ color, vertexColors });
      this.accents.push(m);
      return m;
    };
    if (walls.length) {
      const wall = new THREE.Mesh(mergeGeometries(walls), accent(0xb9a895));
      this.streetBatch(wall.geometry, 36);
      wall.castShadow = wall.receiveShadow = true;
      scene.add(wall);
    }
    const paint: number[] = [];
    for (const { a, b, width, length } of roads) {
      const ux = (b[0] - a[0]) / length,
        uz = (b[1] - a[1]) / length;
      if (width >= 4 && length > 10) {
        for (const side of [-1, 1]) {
          const edge = side * (width / 2 - 0.28);
          for (const [s, t] of [
            [4, 0],
            [length - 4, 0],
            [length - 4, 0.09],
            [4, 0],
            [length - 4, 0.09],
            [4, 0.09],
          ]) {
            paint.push(a[0] + ux * s - uz * (edge + t), 0.071, a[1] + uz * s + ux * (edge + t));
          }
        }
      }
      for (let s = 6; s < length; s += 14) {
        for (const sign of [-1, 1]) {
          const lamp = sign === 1 && width >= 4 && s % 42 === 6;
          const offset = sign * (width / 2 + (lamp ? 1.2 : 3.2));
          (lamp ? lamps : trees).push([a[0] + ux * s - uz * offset, a[1] + uz * s + ux * offset]);
        }
      }
    }
    if (paint.length) {
      const markings = new THREE.BufferGeometry();
      markings.setAttribute("position", new THREE.Float32BufferAttribute(paint, 3));
      markings.computeVertexNormals();
      this.streetBatch(markings, 12);
      const enamel = accent(0xeee2bd);
      enamel.side = THREE.DoubleSide;
      const lines = new THREE.Mesh(markings, enamel);
      lines.receiveShadow = true;
      scene.add(lines);
    }
    for (const [ring, ...holes] of greens) {
      const { min, max } = bounds(ring);
      const step = Math.max(10, Math.sqrt(((max.x - min.x) * (max.y - min.y)) / 1600));
      for (let x = min.x; x < max.x; x += step)
        for (let z = min.y; z < max.y; z += step) {
          const p: Point = [x + rng() * step, z + rng() * step];
          if (inside(p, ring) && !holes.some((h) => inside(p, h))) trees.push(p);
        }
    }
    // 布点只对同一网格内的障碍物做精确距离检查，包围盒预留最大净距。
    const cell = (v: number) => Math.floor(v / 32);
    const grid = new Map<string, { boxes: THREE.Box2[]; roads: typeof roads }>();
    const index = (box: THREE.Box2, road?: (typeof roads)[number]) => {
      const pad = treeMargin + (road?.width ?? 0) / 2;
      for (let x = cell(box.min.x - pad); x <= cell(box.max.x + pad); x++) {
        for (let z = cell(box.min.y - pad); z <= cell(box.max.y + pad); z++) {
          const key = `${x},${z}`;
          let bucket = grid.get(key);
          if (!bucket) grid.set(key, (bucket = { boxes: [], roads: [] }));
          if (road) bucket.roads.push(road);
          else bucket.boxes.push(box);
        }
      }
    };
    for (const box of blocked) index(box);
    for (const road of roads) {
      index(new THREE.Box2().setFromPoints([new THREE.Vector2(...road.a), new THREE.Vector2(...road.b)]), road);
    }
    const [gateX, gateZ] = project(...entrance);
    const clear = ([x, z]: Point, margin: number) => {
      if (Math.abs(x - gateX) < 25 && z - gateZ > -5 && z - gateZ < 22) return false;
      const p = new THREE.Vector2(x, z);
      const bucket = grid.get(`${cell(x)},${cell(z)}`);
      if (bucket?.boxes.some((box) => box.distanceToPoint(p) < margin)) return false;
      if (waters.some(({ box, ring }) => box.containsPoint(p) && inside([x, z], ring))) return false;
      return !bucket?.roads.some(({ a, b, width, length }) => {
        const dx = b[0] - a[0],
          dz = b[1] - a[1];
        const t = THREE.MathUtils.clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (length * length), 0, 1);
        return (x - a[0] - t * dx) ** 2 + (z - a[1] - t * dz) ** 2 < (width / 2 + margin) ** 2;
      });
    };
    const instances = (g: THREE.BufferGeometry, m: THREE.Material, count: number) => {
      const mesh = new THREE.InstancedMesh(g, m, count);
      this.foliage.push(mesh);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };
    // 座椅按道路切线摆放，错开行道树，作为视觉布景而非路网节点。
    const seats: THREE.Matrix4[] = [];
    for (const { a, b, width, length } of roads) {
      if (width < 4 || length < 27) continue;
      const ux = (b[0] - a[0]) / length,
        uz = (b[1] - a[1]) / length;
      for (let s = 13; s < length - 6; s += 42) {
        const side = s % 84 === 13 ? 1 : -1;
        const offset = side * (width / 2 + 1.85);
        const x = a[0] + ux * s - uz * offset,
          z = a[1] + uz * s + ux * offset;
        if (clear([x, z], 1.15))
          seats.push(
            new THREE.Matrix4()
              .makeRotationY(-Math.atan2(uz, ux) + (side > 0 ? Math.PI : 0))
              .setPosition(x, 0.04, z),
          );
      }
    }
    if (seats.length) {
      const parts: THREE.BufferGeometry[] = [];
      const slat = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
        const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
        const c = new THREE.Color(color);
        const colors = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
        for (let i = 0; i < colors.count; i++) colors.setXYZ(i, c.r, c.g, c.b);
        parts.push(g.setAttribute("color", colors));
      };
      for (const x of [-0.74, 0.74]) {
        slat(0.075, 0.44, 0.45, x, 0.22, 0, 0x304246);
        slat(0.065, 0.52, 0.065, x, 0.68, -0.24, 0x304246);
      }
      for (const z of [-0.16, 0, 0.16]) slat(1.94, 0.065, 0.145, 0, 0.465, z, 0xc48954);
      for (const y of [0.68, 0.86]) slat(1.94, 0.145, 0.055, 0, y, -0.18, 0xb26a38);
      const benches = instances(mergeGeometries(parts), accent(0xffffff, true), seats.length);
      seats.forEach((matrix, index) => benches.setMatrixAt(index, matrix));
    }
    const grove = trees.filter((p) => clear(p, treeMargin));
    if (grove.length) {
      const trunks = instances(new THREE.CylinderGeometry(0.13, 0.24, 4, 6), accent(0x70513c), grove.length);
      const crowns = instances(new THREE.IcosahedronGeometry(1, 0), accent(0xffffff), grove.length * 3);
      const palette = [0x478461, 0x74a549, 0xe4ae47, 0x91b85b, 0x357862];
      const shade = new THREE.InstancedMesh(
        new THREE.PlaneGeometry(8, 6).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({
          map: glowTexture(),
          color: 0x102b21,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        }),
        grove.length,
      );
      this.foliage.push(shade);
      scene.add(shade);
      grove.forEach(([x, z], i) => {
        const scale = 0.88 + rng() * 0.38;
        shade.setMatrixAt(
          i,
          new THREE.Matrix4()
            .makeScale(scale, 1, scale)
            .setPosition(x + 0.7 * scale, 0.078, z - 0.52 * scale),
        );
        trunks.setMatrixAt(
          i,
          new THREE.Matrix4().makeScale(scale, scale, scale).setPosition(x, 2 * scale, z),
        );
        const color = new THREE.Color(palette[Math.floor(rng() * palette.length)]);
        for (const j of [0, 1, 2]) {
          const r = scale * (2.2 - j * 0.52);
          const drift = j === 2 ? -0.42 : 0.55 * j;
          crowns.setMatrixAt(
            i * 3 + j,
            new THREE.Matrix4()
              .makeRotationY(rng() * 3)
              .makeScale(r, r * 1.2, r)
              .setPosition(x + drift, (4.35 + j * 1.55) * scale, z + (j === 2 ? 0.34 : j * 0.18)),
          );
          crowns.setColorAt(i * 3 + j, color.clone().multiplyScalar(1 + j * 0.22));
        }
      });
    }
    // 河岸景石与芦苇：单一实例化批次，靠近水面形成卵石滩层次
    if (bankRocks.length) {
      const rocks = instances(
        new THREE.DodecahedronGeometry(1).scale(1, 0.62, 1),
        accent(0x9b958a),
        bankRocks.length,
      );
      bankRocks.forEach(([x, z, s], i) =>
        rocks.setMatrixAt(
          i,
          new THREE.Matrix4()
            .makeRotationY(i * 1.7)
            .makeScale(s, s * 0.8, s)
            .setPosition(x, 0.1, z),
        ),
      );
    }
    if (bankReeds.length) {
      const blade = new THREE.ConeGeometry(0.16, 1.5, 4).translate(0, 0.75, 0);
      const reeds = instances(
        mergeGeometries([
          blade,
          blade.clone().rotateZ(0.22),
          blade.clone().rotateZ(-0.26).translate(0.3, 0, 0.1),
        ]),
        accent(0x6d8f3f),
        bankReeds.length,
      );
      bankReeds.forEach(([x, z, s], i) =>
        reeds.setMatrixAt(
          i,
          new THREE.Matrix4()
            .makeRotationY(i * 0.9)
            .makeScale(s, s, s)
            .setPosition(x, 0.07, z),
        ),
      );
    }
    const lights = lamps.filter((p) => clear(p, 0.65));
    if (lights.length) {
      const pole = new THREE.CylinderGeometry(0.075, 0.13, 5, 6).translate(0, 2.5, 0);
      const bulb = new THREE.SphereGeometry(0.38, 8, 5).translate(0, 5.2, 0);
      for (const g of [pole, bulb]) {
        const c = new THREE.Color(g === pole ? 0x454e55 : 0xffe1a6);
        const attr = new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 3), 3);
        for (let i = 0; i < attr.count; i++) attr.setXYZ(i, c.r, c.g, c.b);
        g.setAttribute("color", attr);
      }
      const mesh = instances(mergeGeometries([pole, bulb]), accent(0xffffff, true), lights.length);
      lights.forEach(([x, z], i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, z)));
      // 灯下地面光斑：单一实例化批次，成本固定在一次绘制
      const pool = new THREE.InstancedMesh(
        new THREE.PlaneGeometry(8.4, 8.4).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({
          map: glowTexture(),
          opacity: 0.24,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
        lights.length,
      );
      pool.renderOrder = 2;
      this.foliage.push(pool);
      lights.forEach(([x, z], i) => pool.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0.086, z)));
      scene.add(pool);
    }
  }

  // 地面直接计算随步态变化的接触影，无需每帧重绘全校阴影贴图。
  setRunnerShadow(position: THREE.Vector3 | null, stride = 0) {
    const shadow = this.uniforms.runnerShadow.value;
    if (position) {
      if (shadow.x === position.x && shadow.y === position.z && shadow.z === 0.62 - 0.16 * Math.abs(stride) && shadow.w === 1) return;
      shadow.set(position.x, position.z, 0.62 - 0.16 * Math.abs(stride), 1);
    } else if (shadow.w !== 0) {
      shadow.w = 0;
    }
  }

  setVisualMode(mode: "realistic" | "tactical", immediate = false) {
    const target = mode === "tactical" ? 1 : 0;
    if (!immediate && target === this.target) return;
    this.from = immediate ? target : this.uniforms.tactical.value;
    this.target = target;
    this.started = performance.now();
    if (immediate) this.update(this.started);
  }

  update(now: number): number {
    const u = this.uniforms;
    const t = this.from === this.target ? 1 : THREE.MathUtils.clamp((now - this.started) / 700, 0, 1);
    const mix = THREE.MathUtils.lerp(this.from, this.target, t * t * (3 - 2 * t));
    u.seconds.value = now / 1000;
    u.scan.value = t < 1 ? t * (2 - t) : 0;
    this.sun.intensity = 2.4 - 2.05 * mix;
    this.fill.intensity = 1.12 - 0.58 * mix;
    u.tactical.value = mix;
    this.fog.color.lerpColors(u.horizon.value, u.night.value, mix);
    this.fog.density = Number.isFinite(this.lastEye.x) ? 0.0048 : (0.082 + 0.3 * mix) / u.extent.value;
    for (const m of this.accents) {
      m.userData.base ??= m.color.clone();
      m.color.lerpColors(m.userData.base, this.tint, mix);
    }
    return mix;
  }
}
