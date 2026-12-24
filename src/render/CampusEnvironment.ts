import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { createMulberry32 } from "../core/mulberry32";
import { campusBoundary, campusBounds } from "../data/changqingCampus";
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
const colors: Record<Surface, string> = {
  ground: "#A4B18A",
  grass: "#939F77",
  plaza: "#C4B9A6",
  water: "#065C68",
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
  // 沿最长边二分，插值保留跑道 UV 和水体孔洞。
  const pos = g.attributes.position, tex = g.attributes.uv;
  const vertices = Array.from({ length: pos.count }, (_, i) => [pos.getX(i), pos.getZ(i), tex.getX(i), tex.getY(i)]);
  const indices: number[] = [];
  const split = (a: number, b: number, c: number) => {
    const dist = (i: number, j: number) => (vertices[i][0]-vertices[j][0])**2 + (vertices[i][1]-vertices[j][1])**2;
    const ab = dist(a,b), bc = dist(b,c), ca = dist(c,a);
    if (Math.max(ab,bc,ca) <= 36) { indices.push(a,b,c); return; }
    if (bc > ab && bc >= ca) [a,b,c] = [b,c,a];
    else if (ca > ab) [a,b,c] = [c,a,b];
    const mid = vertices.push(vertices[a].map((v, i) => (v + vertices[b][i]) / 2)) - 1;
    split(a, mid, c);
    split(mid, b, c);
  };
  const input = g.index!.array;
  for (let i = 0; i < input.length; i += 3) split(input[i], input[i+1], input[i+2]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices.flatMap(([x,z]) => [x,height,z]),3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(vertices.flatMap(([, ,u,v]) => [u,v]),2));
  g.deleteAttribute('normal');
  g.setIndex(indices);
  g.computeVertexNormals();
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
  uniform vec4 runnerShadow;
  uniform vec3 night, cyan, horizon, zenith;
  varying vec2 campusXZ;
  varying float campusHeight;
  float contour(float interval) {
    float h = campusHeight / interval;
    float w = fwidth(h);
    float distanceToLine = abs(fract(h + .5) - .5) / max(w, .000001);
    return (1. - smoothstep(.18, 1.05, distanceToLine))
      * smoothstep(.000001, .00001, w) * (1. - smoothstep(.23, .55, w));
  }
  float gridLine(float spacing) {
    vec2 p = campusXZ / spacing;
    vec2 w = max(fwidth(p), vec2(0.00001));
    vec2 dist = abs(fract(p + 0.5) - 0.5) / w;
    return (1.0 - smoothstep(0.0, 1.1, min(dist.x, dist.y)))
      * (1.0 - smoothstep(0.18, 0.55, max(w.x, w.y)));
  }
`;
const shading = `
  float aerial = smoothstep(60.,550.,cameraPosition.y);
  if(layerIndex < 1.5) {
    vec3 surfaceN = inverseTransformDirection(normal, viewMatrix);
    float slope = smoothstep(.015,.32,length(surfaceN.xz));
    float relief = clamp(dot(surfaceN.xz,vec2(-.8,.6))*1.65,-.24,.22);
    float elevation = smoothstep(0.,60.,campusHeight);
    vec2 patchXZ = campusXZ * .024;
    float lawn = sin(patchXZ.x+sin(patchXZ.y*.73))*cos(patchXZ.y+sin(patchXZ.x*.8))
      + .42*sin(dot(patchXZ,vec2(1.7,-2.3)) + cos(patchXZ.x));
    vec3 grassTint = mix(vec3(.91,.99,1.04),vec3(1.12,1.02,.92),elevation);
    outgoingLight *= grassTint * (1. + relief - .1*slope + .085*lawn);
    outgoingLight += vec3(.018,.022,.014);
  } else if(abs(layerIndex-3.)<.1) {
    vec3 eye = normalize(cameraPosition - vec3(campusXZ.x, campusHeight, campusXZ.y));
    float fresnel = pow(1. - clamp(eye.y, 0., 1.), 4.);
    vec3 skyColor = mix(horizon, zenith, clamp(eye.y, 0., 1.));
    outgoingLight = mix(outgoingLight + vec3(.0,.035,.047), skyColor, .055 + .38*fresnel);
  } else if(layerIndex>8.5) {
    outgoingLight += vec3(.05,.065,.08)+aerial*vec3(.075,.08,.085);
  }
  if (tactical > 0. || (scan > 0. && scan < 1.)) {
    float d = length(campusXZ);
    float fade = 1.0 - smoothstep(0.55, 1.25, d / extent);
    float grid = 0.19 * gridLine(50.0) + 0.065 * gridLine(10.0);
    vec3 target = night + outgoingLight * vec3(0.035, 0.12, 0.21);
    target += cyan * fade * grid * 0.23;
    if(layerIndex>8.5) target += vec3(.022,.081,.105);
    if(abs(layerIndex-3.)<.1) target += vec3(.0,.09,.16);
    float ring = exp(-abs(d - scan * extent * 1.18) / max(1.5, extent * 0.013));
    outgoingLight = mix(outgoingLight, target, tactical) + cyan * ring * sin(scan * 3.14159265) * 1.6;
  }
  if (layerIndex < 1.5) {
    float lines = max(.56 * contour(2.), contour(10.));
    vec3 ink = mix(vec3(.055,.078,.048), cyan, tactical);
    outgoingLight = mix(outgoingLight, ink, lines * (.08 + .42*aerial + .12*tactical));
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

let glow: THREE.CanvasTexture | undefined;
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
  readonly barriers: { a: Point; b: Point; reason: string }[] = [];
  readonly flowRoads: Point[][] = [];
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
  private readonly roads: { a: Point; b: Point; width: number; length: number; station: number }[] = [];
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
    base.y = this.terrainHeight(base.x, base.z) + 0.04;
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
  readonly boundaryProfile: THREE.Vector3[] = [];
  private readonly terrainHeight: (x: number, z: number) => number;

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
      const movingStride = moving && !mesh.userData.keepParts ? 2 : 1;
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
    terrainHeight: (x: number, z: number) => number = () => 0,
  ) {
    radius = Math.max(1, radius);
    this.terrainHeight = terrainHeight;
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
    const terrainSize = radius * 2.03;
    const terrainSegments = 320;
    const terrainGround = new THREE.PlaneGeometry(
      terrainSize,
      terrainSize,
      terrainSegments,
      terrainSegments,
    ).rotateX(-Math.PI / 2);
    {
      const positions = terrainGround.attributes.position;
      // 将规则 DEM 网格的四边贴合校界，留出道路、行道树和校门的边距。
      const rim = campusBoundary.map(([lon, lat]) => {
        const [x, z] = project(lon, lat);
        return new THREE.Vector3(x, 0, z).multiplyScalar(1.027);
      });
      const side = (points: THREE.Vector3[]) => {
        const curve = new THREE.CurvePath<THREE.Vector3>();
        for (let i = 1; i < points.length; i++) curve.add(new THREE.LineCurve3(points[i - 1], points[i]));
        return curve.getSpacedPoints(terrainSegments);
      };
      const north = side(rim.slice(8, 11).reverse());
      const south = side(rim.slice(0, 3));
      const west = side([...rim.slice(10), rim[0]]);
      const east = side(rim.slice(2, 9).reverse());
      let bottom = Infinity;
      const p = new THREE.Vector3(), offset = new THREE.Vector3();
      for (let i = 0; i < positions.count; i++) {
        const col = i % (terrainSegments + 1), row = Math.floor(i / (terrainSegments + 1));
        const u = col / terrainSegments, v = row / terrainSegments;
        p.lerpVectors(west[row], east[row], u);
        p.addScaledVector(offset.lerpVectors(rim[10], rim[8], u).sub(north[col]), v - 1);
        p.addScaledVector(offset.lerpVectors(rim[0], rim[2], u).sub(south[col]), -v);
        positions.setXYZ(i, p.x, 0, p.z);
        const y = this.terrainHeight(positions.getX(i), positions.getZ(i));
        positions.setY(i, y);
        bottom = Math.min(bottom, y - 34);
      }
      terrainGround.computeVertexNormals();
      const sides: number[] = [];
      const n = terrainSegments, stride = n + 1;
      for (let i = 0; i < n; i++) {
        for (const [a, b] of [[i,i+1], [n*stride+i,n*stride+i+1], [i*stride,(i+1)*stride], [i*stride+n,(i+1)*stride+n]]) {
          // 取景与 campusBoundary 生成的实际网格共用上下沿，包括底座外扩。
          for (const y of [positions.getY(a), bottom])
            this.boundaryProfile.push(new THREE.Vector3(positions.getX(a), y, positions.getZ(a)));
          for (const [j, y] of [[a,positions.getY(a)], [b,positions.getY(b)], [b,bottom], [a,positions.getY(a)], [b,bottom], [a,bottom]])
            sides.push(positions.getX(j), y, positions.getZ(j));
        }
      }
      const cut = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(sides, 3));
      scene.add(new THREE.Mesh(cut, new THREE.MeshBasicMaterial({ color: 0x283c54, side: THREE.DoubleSide })));
    }
    const batches: Record<Surface, THREE.BufferGeometry[]> = {
      ground: [terrainGround],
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
          const cx = p.x + t * delta.x;
          const cz = p.y + t * delta.y;
          edges.push(cx, this.terrainHeight(cx, cz) + 0.079, cz);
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
    const border: number[] = [], borderColors: number[] = [];
    const outline = (a: Point, b: Point, height: number, wall: boolean) => {
      this.barriers.push({ a, b, reason: wall ? '围墙阻挡' : '水域不可穿越' });
      const color = new THREE.Color(wall ? 0xf97316 : 0x075b69);
      const steps = Math.ceil(Math.hypot(a[0]-b[0], a[1]-b[1]) / 3);
      for (let i = 0; i < steps; i++) for (const t of [i/steps, (i+1)/steps]) {
        const x = a[0] + (b[0]-a[0])*t, z = a[1] + (b[1]-a[1])*t;
        border.push(x, this.terrainHeight(x, z) + height, z);
        borderColors.push(color.r, color.g, color.b);
      }
    };
    const greens: Point[][][] = [];
    const bounds = (ring: Point[]) =>
      new THREE.Box2().setFromPoints(ring.map((p) => new THREE.Vector2(...p)));
    const blocked = footprints.map(bounds);
    const exclusions: { box: THREE.Box2; ring: Point[] }[] = [];
    const trees: Point[] = [],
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
          if (water || tags.highway) exclusions.push({ box: bounds(line), ring: line });
          if (water) {
            for (const ring of rings) for (let i = 1; i < ring.length; i++) outline(ring[i-1], ring[i], 0.22, false);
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
        if (!tags.barrier) this.flowRoads.push(line);
        const walk = ["footway", "path", "cycleway", "steps", "pedestrian"].includes(String(tags.highway));
        const width = Math.max(
          1,
          parseFloat(String(tags.width)) || (walk ? 2.8 : tags.highway === "service" ? 4.5 : 7),
        );
        let station = 0;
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
            const wall = new THREE.BoxGeometry(length, h + 0.5, 0.45, Math.ceil(length / 3))
              .rotateY(angle).translate(x, (h - 0.5) / 2, z);
            const pos = wall.attributes.position;
            for (let j = 0; j < pos.count; j++) pos.setY(j, pos.getY(j) + this.terrainHeight(pos.getX(j), pos.getZ(j)));
            walls.push(wall);
            outline(a, b, h + 0.1, true);
          } else {
            roads.push({ a, b, width, length, station });
            station += length;
            for (const kind of ["curb", "road"] as const) {
              const edge = kind === "curb" ? 0.45 : 0;
              batches[kind].push(
                new THREE.PlaneGeometry(length + width * 0.44 + edge, width + edge, Math.ceil(length / 3), 2)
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
    const sw = project(campusBounds.minLon, campusBounds.minLat),
      ne = project(campusBounds.maxLon, campusBounds.maxLat);
    const viewBox = new THREE.Vector4(sw[0], ne[1], ne[0], sw[1]);
    // 远景中厘米级高度差小于深度精度时，按图层增加深度偏移。
    for (const [layer, kind] of (Object.keys(batches) as Surface[]).entries()) {
      const parts = batches[kind];
      if (!parts.length) continue;
      const g = mergeGeometries(parts);
      // 除已置换的 ground 外，其余贴地多边形（草地/广场/道路/水面/球场）逐顶点跟随 DEM。
      if (kind !== "ground") {
        const positions = g.attributes.position;
        for (let i = 0; i < positions.count; i += 1) {
          const x = positions.getX(i);
          const z = positions.getZ(i);
          positions.setY(i, positions.getY(i) + this.terrainHeight(x, z));
        }
        positions.needsUpdate = true;
        g.computeVertexNormals();
      }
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
        polygonOffsetUnits: -layer * 2,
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
          "varying vec2 campusXZ; varying float campusHeight;\n" +
          shader.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\n campusXZ = position.xz; campusHeight = position.y;",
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
    const contours = new THREE.BufferGeometry();
    contours.setAttribute('position', new THREE.Float32BufferAttribute(border, 3));
    contours.setAttribute('color', new THREE.Float32BufferAttribute(borderColors, 3));
    scene.add(new THREE.LineSegments(contours, new THREE.LineBasicMaterial({ vertexColors: true, toneMapped: false })));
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
          // 长路段的标线也按路面采样，避免用一根弦跨过坡顶或谷底。
          for (let start = 4; start < length - 4; start += 3) {
            const end = Math.min(start + 3, length - 4);
            for (const [s, t] of [[start, 0], [end, 0], [end, 0.09], [start, 0], [end, 0.09], [start, 0.09]]) {
              const px = a[0] + ux * s - uz * (edge + t);
              const pz = a[1] + uz * s + ux * (edge + t);
              paint.push(px, this.terrainHeight(px, pz) + 0.071, pz);
            }
          }
        }
      }
      for (let s = 6; s < length; s += 14) {
        for (const sign of [-1, 1]) {
          const offset = sign * (width / 2 + 3.2);
          trees.push([a[0] + ux * s - uz * offset, a[1] + uz * s + ux * offset]);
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
    const clear = ([x, z]: Point, margin: number, ownRoad?: (typeof roads)[number]) => {
      if (Math.abs(x - gateX) < 25 && z - gateZ > -5 && z - gateZ < 22) return false;
      const p = new THREE.Vector2(x, z);
      const bucket = grid.get(`${cell(x)},${cell(z)}`);
      if (bucket?.boxes.some((box) => box.distanceToPoint(p) < margin)) return false;
      for (const { box, ring } of exclusions) {
        if (box.distanceToPoint(p) >= margin) continue;
        if (inside([x, z], ring)) return false;
        for (let i = 1; i < ring.length; i++) {
          const [ax, az] = ring[i - 1], dx = ring[i][0] - ax, dz = ring[i][1] - az;
          const t = THREE.MathUtils.clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
          if ((x - ax - t * dx) ** 2 + (z - az - t * dz) ** 2 < margin ** 2) return false;
        }
      }
      return !bucket?.roads.some((road) => {
        if (road === ownRoad) return false;
        const { a, b, width, length } = road;
        const ux = (b[0] - a[0]) / length, uz = (b[1] - a[1]) / length;
        const along = (x - a[0]) * ux + (z - a[1]) * uz;
        const across = (z - a[1]) * ux - (x - a[0]) * uz;
        const pad = width * 0.22 + margin;
        return along >= -pad && along <= length + pad && Math.abs(across) < width / 2 + margin;
      });
    };
    const instances = (g: THREE.BufferGeometry, m: THREE.Material, count: number) => {
      const mesh = new THREE.InstancedMesh(g, m, count);
      this.foliage.push(mesh);
      mesh.castShadow = mesh.receiveShadow = true;
      scene.add(mesh);
      return mesh;
    };
    // 只沿传入的道路布景；同一折线的里程跨节点累加，不在每个短段重复摆放。
    const fittings: { matrix: THREE.Matrix4; color: number }[] = [];
    const lights: Point[] = [];
    const dark = 0x334442, wood = 0xb76837, stone = 0xe8d6b8;
    const reserve = (p: Point, radius: number) => {
      index(new THREE.Box2().setFromPoints([new THREE.Vector2(...p)]).expandByScalar(radius));
    };
    for (const road of roads) {
      const { a, b, length, width, station } = road;
      const ux = (b[0] - a[0]) / length, uz = (b[1] - a[1]) / length;
      const at = (s: number, r: number): Point => [a[0] + ux * s - uz * r, a[1] + uz * s + ux * r];
      const rotation = new THREE.Matrix4().makeRotationY(-Math.atan2(uz, ux));
      const part = (s: number, r: number, y: number, w: number, h: number, d: number, color: number, rise = 0) => {
        const [x, z] = at(s, r);
        const matrix = rotation.clone();
        // 局部 X 轴沿道路切线剪切，两端的竖直截面与下一节相接。
        matrix.elements[1] = rise / w;
        matrix.scale(new THREE.Vector3(w, h, d)).setPosition(x, y, z);
        fittings.push({ matrix, color });
      };
      if (width >= 2.5) {
        for (let meter = 6 + 18 * Math.ceil((station - 6) / 18); meter < station + length; meter += 18) {
          const s = meter - station, slot = (meter - 6) / 18;
          const side = slot % 4 < 2 ? 1 : -1;
          const lamp = slot % 2 === 0;
          const r = side * (width / 2 + (lamp ? 1.3 : 1.85));
          const p = at(s, r);
          if (!clear(p, lamp ? 0.55 : 1.15)) continue;
          const y = this.terrainHeight(...p);
          if (lamp) {
            part(s, r, y + 2.48, 0.15, 5.08, 0.15, dark);
            part(s, r, y + 0.19, 0.32, 0.55, 0.32, dark);
            part(s, r - side * 0.68, y + 5, 0.12, 0.12, 1.52, dark);
            part(s, r - side * 1.34, y + 4.88, 0.36, 0.16, 0.8, 0xffefb3);
            lights.push(at(s, r - side * 1.34));
            reserve(p, 0.35);
          } else {
            const feet = [-0.73, 0.73].map(ds => ({ s: s + ds, base: this.terrainHeight(...at(s + ds, r)) }));
            if (feet.some(f => Math.abs(f.base - y) > 0.16)) continue;
            for (const foot of feet) {
              part(foot.s, r, (foot.base + y + 0.36) / 2, 0.1, y + 0.56 - foot.base, 0.46, dark);
              part(foot.s, r + side * 0.31, y + 0.68, 0.09, 0.7, 0.08, dark);
            }
            for (let k = 0; k < 4; k++) part(s, r + 0.14 * k - 0.21, y + 0.48, 2, 0.08, 0.125, wood);
            for (let k = 0; k < 3; k++) part(s, r + side * 0.24, y + 0.62 + k * 0.17, 2, 0.14, 0.08, wood);
            reserve(p, 1.04);
            const bin = s + (s + 1.65 < length ? 1.65 : -1.65);
            if (bin < 0 || !clear(at(bin, r), 0.5)) continue;
            const base = this.terrainHeight(...at(bin, r));
            part(bin, r, base + 0.36, 0.61, 0.86, 0.61, 0x366456);
            part(bin, r, base + 0.85, 0.64, 0.13, 0.64, dark);
            part(bin, r, base + 0.98, 0.67, 0.13, 0.67, 0xceb995);
            reserve(at(bin, r), 0.48);
          }
        }
      }
      if (length < 1) continue;
      const steps = Math.ceil(length / 2.4), span = length / steps;
      for (const side of [-1, 1]) {
        const r = side * (width / 2 + 0.18);
        let prev = this.terrainHeight(...at(0, r)), joined = false;
        for (let i = 0; i < steps; i++) {
          const s = i * span, mid = s + span / 2;
          const y0 = prev, y1 = this.terrainHeight(...at(s + span, r));
          prev = y1;
          const rise = y1 - y0, grade = Math.abs(rise) / span;
          // 横穿道路、楼脚和水岸留空，坡度按每一小段两端的实际地表高差判断。
          if (grade < 0.012 || !clear(at(mid, r), span / 2 + 0.15, road)) {
            joined = false;
            continue;
          }
          const y = (y0 + y1) / 2;
          part(mid, r, y + 0.045, span, 0.32, 0.26, stone, rise);
          if (grade >= 0.05) {
            if (!joined) part(s, r, y0 + 0.6, 0.11, 1, 0.11, dark);
            part(s + span, r, y1 + 0.6, 0.11, 1, 0.11, dark);
            part(mid, r, y + 0.62, span, 0.07, 0.07, dark, rise);
            part(mid, r, y + 1.1, span, 0.12, 0.15, wood, rise);
          }
          joined = grade >= 0.05;
        }
      }
    }
    if (fittings.length) {
      const furniture = instances(new THREE.BoxGeometry(), accent(0xffffff), fittings.length);
      furniture.userData.keepParts = true;
      const tint = new THREE.Color();
      fittings.forEach(({ matrix, color }, i) => {
        furniture.setMatrixAt(i, matrix);
        furniture.setColorAt(i, tint.setHex(color));
      });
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
        const ground = this.terrainHeight(x, z);
        shade.setMatrixAt(
          i,
          new THREE.Matrix4()
            .makeScale(scale, 1, scale)
            .setPosition(x + 0.7 * scale, ground + 0.078, z - 0.52 * scale),
        );
        trunks.setMatrixAt(
          i,
          new THREE.Matrix4().makeScale(scale, scale, scale).setPosition(x, ground + 2 * scale, z),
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
              .setPosition(x + drift, ground + (4.35 + j * 1.55) * scale, z + (j === 2 ? 0.34 : j * 0.18)),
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
            .setPosition(x, this.terrainHeight(x, z) + 0.1, z),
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
            .setPosition(x, this.terrainHeight(x, z) + 0.07, z),
        ),
      );
    }
    if (lights.length) {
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
      lights.forEach(([x, z], i) => {
        const matrix = new THREE.Matrix4().makeTranslation(x, this.terrainHeight(x, z) + 0.086, z);
        matrix.elements[1] = (this.terrainHeight(x + 2, z) - this.terrainHeight(x - 2, z)) / 4;
        matrix.elements[9] = (this.terrainHeight(x, z + 2) - this.terrainHeight(x, z - 2)) / 4;
        pool.setMatrixAt(i, matrix);
      });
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
