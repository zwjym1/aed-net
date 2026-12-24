import * as THREE from "three";
import { createMulberry32 } from "../core/mulberry32";
import type { CampusGraph, CampusGeoJson } from "../kernel/campusGraph";
import { buildCampusTerrain } from "../kernel/campusTerrain";

type Point = THREE.Vector2;
type Barrier = { kind: "围墙" | "水域"; points: Point[] };
type Area = { rings: Point[][]; type: string; sport: string };
const tau = 2 * Math.PI;
const widths: Record<string, number> = {
  primary: 19, secondary: 15, tertiary: 12, residential: 9, unclassified: 8,
  service: 6, pedestrian: 6, cycleway: 4, footway: 3.6, steps: 3, path: 3,
};

function layout(graph: CampusGraph, geo: CampusGeoJson) {
  const extent = new THREE.Box2();
  const barriers: Barrier[] = [], areas: Area[] = [];
  const roads: { points: Point[]; width: number }[] = [];
  function point(x: number, z: number) {
    const p = new THREE.Vector2(x, z);
    extent.expandByPoint(p);
    return p;
  }
  const footprints = graph.buildings.map(b => b.footprint.map(p => point(p.x, -p.y)));
  for (const n of graph.nodes.values()) point(n.x, -n.y);
  const { lon, lat } = graph.origin;
  const scale = 111320 * Math.cos(lat * Math.PI / 180);
  const project = ([u, v]: number[]) => point((u - lon) * scale, (lat - v) * 110540);
  for (const { properties: p, geometry: g } of geo.features) {
    const multi = g.type.startsWith("Multi");
    const parts = multi ? g.coordinates as unknown[] : [g.coordinates];
    for (const part of parts) {
      const polygon = g.type.endsWith("Polygon");
      if (!polygon && !g.type.endsWith("LineString")) continue;
      const rings = (polygon ? part as number[][][] : [part as number[][]]).map(r => r.map(project));
      const points = rings[0];
      if (!points || points.length < 2) continue;
      if (p.barrier && p.barrier !== "no") barriers.push({ kind: "围墙", points });
      if (p.highway && !polygon) roads.push({ points, width: Number(p.width) || widths[String(p.highway)] || 6 });
      if (!polygon || p.building) continue;
      const water = p.natural === "water" || p.landuse === "reservoir" || p.waterway === "riverbank";
      if (water) for (const ring of rings) barriers.push({ kind: "水域", points: ring });
      const type = water ? "water" : String(p.leisure || p.natural || p.landuse || "");
      if (type) areas.push({ rings, type, sport: String(p.sport || "") });
    }
  }
  if (extent.isEmpty()) point(0, 0);
  extent.expandByScalar(Math.max(24, extent.getSize(new THREE.Vector2()).length() * 0.016));
  extent.min.floor();
  extent.max.ceil();
  return { extent, footprints, barriers, areas, roads };
}

function bake(graph: CampusGraph, extent: THREE.Box2, real: boolean) {
  const { x: x0, y: z0 } = extent.min;
  const { x: w, y: d } = extent.getSize(new THREE.Vector2());
  const step = real ? Math.max(20, w / 192, d / 192) : Math.max(w, d);
  const nx = Math.ceil(w / step), nz = Math.ceil(d / step), stride = nx + 1;
  const count = stride * (nz + 1);
  const xs = Float32Array.from({ length: stride }, (_, i) => x0 + w * i / nx);
  const zs = Float32Array.from({ length: nz + 1 }, (_, i) => z0 + d * i / nz);
  let h = new Float32Array(count);
  if (real) {
    const { sampler } = buildCampusTerrain(graph, (x, y) => ({ x, z: -y }));
    // IDW 在无邻点的空白地带返回零；从有效区域向外延拓，避免林地出现断崖。
    const queue = new Int32Array(count);
    const known = new Uint8Array(count);
    let end = 0;
    for (let i = 0; i < count; i++) {
      h[i] = sampler(xs[i % stride], zs[Math.floor(i / stride)]) * 1.32;
      if (h[i] !== 0) { known[i] = 1; queue[end++] = i; }
    }
    function fill(j: number, value: number) {
      if (!known[j]) { known[j] = 1; h[j] = value; queue[end++] = j; }
    }
    for (let k = 0; k < end; k++) {
      const i = queue[k];
      if (i % stride) fill(i - 1, h[i]);
      if (i % stride < nx) fill(i + 1, h[i]);
      if (i >= stride) fill(i - stride, h[i]);
      if (i + stride < count) fill(i + stride, h[i]);
    }
    let tmp = new Float32Array(count);
    for (let pass = 0; pass < 10; pass++) {
      for (let i = 0; i < count; i++) {
        const a = pass % 2 ? stride : 1;
        const u = pass % 2 ? Math.floor(i / stride) : i % stride;
        tmp[i] = (2 * h[i] + h[u ? i - a : i] + h[u < (pass % 2 ? nz : nx) ? i + a : i]) / 4;
      }
      [h, tmp] = [tmp, h];
    }
  }
  const positions = new Float32Array(count * 3), uv = new Float32Array(count * 2);
  const index = new Uint16Array(nx * nz * 6);
  let k = 0;
  for (let i = 0; i < count; i++) {
    const x = i % stride, z = Math.floor(i / stride);
    positions[i * 3] = xs[x]; positions[i * 3 + 1] = h[i]; positions[i * 3 + 2] = zs[z];
    uv[i * 2] = x / nx; uv[i * 2 + 1] = 1 - z / nz;
    if (x < nx && z < nz) {
      index[k++] = i; index[k++] = i + stride; index[k++] = i + 1;
      index[k++] = i + 1; index[k++] = i + stride; index[k++] = i + stride + 1;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeVertexNormals();
  // 与索引共用右上至左下的对角线，不能用双线性插值代替。
  function height(x: number, z: number) {
    if (!real) return 0;
    x = Math.max(x0, Math.min(x0 + w, x)); z = Math.max(z0, Math.min(z0 + d, z));
    let a = Math.min(nx - 1, Math.floor((x - x0) * nx / w));
    let b = Math.min(nz - 1, Math.floor((z - z0) * nz / d));
    if (x < xs[a]) a--; else if (x > xs[a + 1]) a++;
    if (z < zs[b]) b--; else if (z > zs[b + 1]) b++;
    const u = (x - xs[a]) / (xs[a + 1] - xs[a]), v = (z - zs[b]) / (zs[b + 1] - zs[b]);
    const i = b * stride + a;
    return u + v <= 1 ? h[i] * (1 - u - v) + h[i + 1] * u + h[i + stride] * v
      : h[i + stride + 1] * (u + v - 1) + h[i + 1] * (1 - v) + h[i + stride] * (1 - u);
  }
  const rim: number[] = [];
  for (let i = 0; i < nx; i++) rim.push(i);
  for (let i = 0; i < nz; i++) rim.push(i * stride + nx);
  for (let i = 0; i < nx; i++) rim.push(count - 1 - i);
  for (let i = nz; i > 0; i--) rim.push(i * stride);
  return { geometry, height, rim, positions, index, low: Math.min(...h), high: Math.max(...h) };
}

type Terrain = ReturnType<typeof bake>;
function contours(ctx: CanvasRenderingContext2D, { positions: p, index }: Terrain) {
  ctx.beginPath();
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3, b = index[i + 1] * 3, c = index[i + 2] * 3;
    const lo = Math.min(p[a + 1], p[b + 1], p[c + 1]);
    const hi = Math.max(p[a + 1], p[b + 1], p[c + 1]);
    for (let level = Math.ceil(lo / 4) * 4; level < hi; level += 4) {
      let first = true;
      for (let j = 0; j < 3; j++) {
        const u = 3 * index[i + j], v = 3 * index[i + (j + 1) % 3];
        if ((p[u + 1] > level) === (p[v + 1] > level)) continue;
        const t = (level - p[u + 1]) / (p[v + 1] - p[u + 1]);
        const x = p[u] + t * (p[v] - p[u]), z = p[u + 2] + t * (p[v + 2] - p[u + 2]);
        if (first) ctx.moveTo(x, z); else ctx.lineTo(x, z);
        first = false;
      }
    }
  }
  ctx.strokeStyle = "#596e493d"; ctx.lineWidth = 0.82; ctx.stroke();
}

function sports(ctx: CanvasRenderingContext2D, { rings: [ring], type, sport }: Area) {
  // 取最长边作局部轴，保留原始场地朝向。
  let angle = 0, longest = 0;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i], length = a.distanceToSquared(b);
    if (length > longest) { longest = length; angle = Math.atan2(b.y - a.y, b.x - a.x); }
  }
  const origin = new THREE.Vector2();
  const box = new THREE.Box2().setFromPoints(ring.map(p => p.clone().rotateAround(origin, -angle)));
  const center = box.getCenter(new THREE.Vector2());
  let { x: w, y: d } = box.getSize(new THREE.Vector2());
  ctx.rotate(angle); ctx.translate(center.x, center.y);
  if (w < d) { [w, d] = [d, w]; ctx.rotate(Math.PI / 2); }
  const track = type === "track" || type === "stadium" || sport === "athletics" || sport === "running";
  const court = sport === "basketball" || sport === "tennis" || w < 45;
  ctx.strokeStyle = "#fff8df";
  if (track) {
    const r = Math.min(d * 0.49, w * 0.267), half = w * 0.49 - r;
    ctx.lineWidth = 0.36;
    for (let lane = 0; lane <= 8; lane++) {
      const radius = r * (1 - lane * 0.028);
      ctx.beginPath();
      ctx.arc(half, 0, radius, -Math.PI / 2, Math.PI / 2);
      ctx.arc(-half, 0, radius, Math.PI / 2, 1.5 * Math.PI);
      ctx.closePath();
      if (!lane || lane === 8) { ctx.fillStyle = lane ? "#76a36a" : "#bf5941"; ctx.fill(); }
      ctx.stroke();
    }
    w *= 0.58; d = r * 1.38;
  }
  const cols = court ? Math.max(1, Math.round(w / 32)) : 1;
  const rows = court ? Math.max(1, Math.round(d / 19)) : 1;
  const l = w / cols * 0.91, s = d / rows * 0.9;
  ctx.lineWidth = court ? 0.38 : 0.65;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    ctx.save(); ctx.translate(((i + 0.5) / cols - 0.5) * w, ((j + 0.5) / rows - 0.5) * d);
    ctx.fillStyle = sport === "tennis" ? "#498e92" : court ? "#ce805c" : "#63995b";
    ctx.fillRect(-l / 2, -s / 2, l, s);
    if (!court) {
      ctx.fillStyle = "#ffffff19";
      for (let n = -5; n < 5; n += 2) ctx.fillRect(n * l / 10, -s / 2, l / 10, s);
    }
    ctx.strokeRect(-l / 2, -s / 2, l, s);
    ctx.beginPath(); ctx.moveTo(0, -s / 2); ctx.lineTo(0, s / 2); ctx.stroke();
    if (sport === "tennis") ctx.strokeRect(-l * 0.27, -s * 0.38, l * 0.54, s * 0.76);
    else {
      ctx.beginPath(); ctx.arc(0, 0, s * 0.13, 0, tau); ctx.stroke();
      for (const side of [-1, 1]) ctx.strokeRect(side * l / 2, -s * 0.29, -side * l * 0.16, s * 0.58);
    }
    ctx.restore();
  }
}

function surface(data: ReturnType<typeof layout>, terrain: Terrain) {
  const { extent, footprints, areas, barriers, roads } = data;
  const { x, y: z } = extent.min, { x: w, y: d } = extent.getSize(new THREE.Vector2());
  const rng = createMulberry32(5703);
  function canvas(scale: number, read = false) {
    const c = document.createElement("canvas");
    c.width = Math.ceil(w * scale); c.height = Math.ceil(d * scale);
    const ctx = c.getContext("2d", { willReadFrequently: read })!;
    ctx.scale(c.width / w, c.height / d); ctx.translate(-x, -z);
    ctx.lineJoin = ctx.lineCap = "round";
    return ctx;
  }
  const ctx = canvas(Math.min(4, 4096 / Math.max(w, d)));
  const mask = canvas(Math.min(1, 1280 / Math.max(w, d)), true);
  function path(c: CanvasRenderingContext2D, rings: Point[][], close = true) {
    c.beginPath();
    for (const ring of rings) {
      if (!ring.length) continue;
      c.moveTo(ring[0].x, ring[0].y);
      for (let i = 1; i < ring.length; i++) c.lineTo(ring[i].x, ring[i].y);
      if (close) c.closePath();
    }
  }
  function stroke(c: CanvasRenderingContext2D, width: number, color: string) {
    c.lineWidth = width; c.strokeStyle = color; c.stroke();
  }
  function exclude(rings: Point[][], width: number, close = true) {
    path(mask, rings, close);
    if (close) mask.fill("evenodd");
    stroke(mask, width, "black");
  }
  ctx.fillStyle = "#b9c99a"; ctx.fillRect(x, z, w, d);
  for (let i = 0; i < 480; i++) {
    ctx.fillStyle = i % 2 ? "#eff0ae18" : "#65925c19";
    ctx.beginPath(); ctx.ellipse(x + rng() * w, z + rng() * d, w * rng() * 0.07, d * rng() * 0.045, -0.4, 0, tau); ctx.fill();
  }
  contours(ctx, terrain);
  for (const area of areas) {
    const { type, rings } = area;
    path(ctx, rings);
    if (type === "water") {
      exclude(rings, 9);
      stroke(ctx, 7, "#809d75"); stroke(ctx, 4, "#e2d6ad");
      const box = new THREE.Box2().setFromPoints(rings[0]);
      const grad = ctx.createLinearGradient(box.min.x, box.min.y, box.max.x, box.max.y);
      grad.addColorStop(0, "#73c8ba"); grad.addColorStop(1, "#269698");
      ctx.fillStyle = grad; ctx.fill("evenodd"); ctx.save(); ctx.clip("evenodd");
      stroke(ctx, 11, "#b9f3d84d"); stroke(ctx, 2, "#d5f5d9");
      ctx.fillStyle = "#ddffff70";
      for (let i = 0; i < 280; i++) ctx.fillRect(THREE.MathUtils.lerp(box.min.x, box.max.x, rng()), THREE.MathUtils.lerp(box.min.y, box.max.y, rng()), 2 + rng() * 8, 0.65);
      ctx.restore();
    } else if (["stadium", "track", "pitch"].includes(type)) {
      exclude(rings, 10); stroke(ctx, 3, "#ded6b8");
      ctx.fillStyle = "#78a36e"; ctx.fill(); ctx.save(); ctx.clip(); sports(ctx, area); ctx.restore();
    } else if (["wood", "forest", "park", "grass"].includes(type)) {
      ctx.fillStyle = "#89ad79"; ctx.fill("evenodd");
    }
  }
  for (const ring of footprints) {
    exclude([ring], 12); path(ctx, [ring]); stroke(ctx, 8, "#d5cfad"); stroke(ctx, 3, "#a3a281");
  }
  for (const b of barriers) if (b.kind === "围墙") exclude([b.points], 8, false);
  for (const { points, width } of roads) exclude([points], width + 10, false);
  // 分层画全部路肩再铺路面，路口不会出现横切接缝。
  for (const [extra, color] of [[3.8, "#919d79"], [2.6, "#d1bb98"], [0, "#faf1d9"]] as const) {
    for (const { points, width } of roads) {
      path(ctx, [points], false); stroke(ctx, width + extra, color);
    }
  }
  ctx.setLineDash([6, 6]);
  for (const { points, width } of roads) if (width >= 12) {
    path(ctx, [points], false); stroke(ctx, 0.8, "#c6ab77");
  }
  const { width, height } = mask.canvas;
  const pixels = mask.getImageData(0, 0, width, height).data;
  const map = new THREE.CanvasTexture(ctx.canvas);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  return {
    map,
    blocked: (a: number, b: number) => pixels[(Math.floor((b - z) * height / d) * width + Math.floor((a - x) * width / w)) * 4 + 3] > 0,
    shade(a: number, b: number, r: number) {
      ctx.fillStyle = "#294f302e"; ctx.beginPath(); ctx.ellipse(a, b, r * 1.3, r, -0.4, 0, tau); ctx.fill();
    },
  };
}

function plinth(scene: THREE.Scene, t: Terrain, bottom: number) {
  const { rim, positions: p } = t;
  const vertices: number[] = [], colors: number[] = [];
  const bands = [new THREE.Color(0x394c4b), new THREE.Color(0xb49964), new THREE.Color(0x253438)];
  const thickness = t.low - bottom;
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i] * 3, b = rim[(i + 1) % rim.length] * 3;
    const levels = [0, bottom + thickness * 0.28, bottom + thickness * 0.21, bottom];
    for (let j = 0; j < 3; j++) {
      for (const v of [0, 1, 2, 2, 1, 3]) {
        const u = v % 2 ? b : a;
        const k = j + (v >> 1);
        vertices.push(p[u], k ? levels[k] : p[u + 1], p[u + 2]);
        colors.push(bands[j].r, bands[j].g, bands[j].b);
      }
    }
  }
  const last = p.length - 3;
  for (const [x, z] of [[0, 2], [last, 2], [0, last + 2], [0, last + 2], [last, 2], [last, last + 2]]) {
    vertices.push(p[x], bottom, p[z]); colors.push(bands[2].r, bands[2].g, bands[2].b);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  scene.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true })));
}

export function relief(scene: THREE.Scene, graph: CampusGraph, geo: CampusGeoJson, real: boolean) {
  const data = layout(graph, geo);
  const { extent, barriers } = data;
  const terrain = bake(graph, extent, real);
  const { height } = terrain;
  const { x: w, y: d } = extent.getSize(new THREE.Vector2());
  const bottom = terrain.low - Math.max(9, Math.min(w, d) * 0.018);
  const bounds = new THREE.Box3(new THREE.Vector3(extent.min.x, bottom, extent.min.y), new THREE.Vector3(extent.max.x, terrain.high, extent.max.y));
  const paint = typeof document === "undefined" ? null : surface(data, terrain);
  const ground = new THREE.Mesh(terrain.geometry, new THREE.MeshLambertMaterial(paint ? { map: paint.map } : { color: 0xb9c99a }));
  ground.receiveShadow = true;
  scene.add(ground);
  plinth(scene, terrain, bottom);

  const dummy = new THREE.Object3D();
  const material = new THREE.MeshLambertMaterial({ flatShading: true });
  function batch(geometry: THREE.BufferGeometry, capacity: number) {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.count = 0; mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  }
  function place(mesh: THREE.InstancedMesh, color: THREE.Color) {
    dummy.updateMatrix(); mesh.setMatrixAt(mesh.count, dummy.matrix); mesh.setColorAt(mesh.count++, color);
  }
  const walls = barriers.filter(b => b.kind === "围墙");
  if (walls.length) {
    let count = 0;
    for (const { points } of walls) for (let i = 1; i < points.length; i++) count += Math.ceil(points[i].distanceTo(points[i - 1]) / 10);
    const blocks = batch(new THREE.BoxGeometry(), count * 3);
    const stone = new THREE.Color(0xa49984), cap = new THREE.Color(0xe8d9b8);
    for (const { points } of walls) for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i], len = a.distanceTo(b), n = Math.ceil(len / 10);
      for (let j = 0; j < n; j++) {
        const u = a.clone().lerp(b, j / n), v = a.clone().lerp(b, (j + 1) / n);
        const y = height(u.x, u.y), dy = height(v.x, v.y) - y;
        dummy.rotation.set(0, -Math.atan2(v.y - u.y, v.x - u.x), Math.atan2(dy, len / n), "YXZ");
        dummy.position.set((u.x + v.x) / 2, y + dy / 2 + 0.9, (u.y + v.y) / 2);
        dummy.scale.set(Math.hypot(len / n, dy), 3.2, 0.85); place(blocks, stone);
        dummy.position.y += 1.7; dummy.scale.set(dummy.scale.x, 0.28, 1.15); place(blocks, cap);
        dummy.rotation.z = 0; dummy.position.set(u.x, y + 1.2, u.y); dummy.scale.set(1.35, 3.6, 1.35); place(blocks, stone);
      }
    }
  }
  if (paint) {
    const rng = createMulberry32(1937);
    const limit = Math.min(10500, Math.ceil(w * d / 260));
    const trunks = batch(new THREE.CylinderGeometry(0.32, 0.52, 1, 5), limit);
    const crowns = batch(new THREE.IcosahedronGeometry(1, 0), limit * 2);
    const firs = batch(new THREE.ConeGeometry(1, 1, 7), limit * 2);
    const palette = [0x427556, 0x669153, 0x8ea959, 0x54865e, 0x9bb964, 0x36765b].map(c => new THREE.Color(c));
    const bark = new THREE.Color(0x80664c), light = new THREE.Color();
    const used = new Set<number>();
    function tree(x: number, z: number, species: number) {
      if (trunks.count >= limit || x < extent.min.x + 8 || x > extent.max.x - 8 || z < extent.min.y + 8 || z > extent.max.y - 8 || paint!.blocked(x, z)) return;
      const key = Math.floor(x / 6) + Math.floor(z / 6) * 100000;
      if (used.has(key)) return;
      used.add(key);
      const y = height(x, z), r = 2.4 + rng() * 3.1, pine = species === 0 || species === 5;
      const color = palette[species];
      paint!.shade(x, z, r);
      dummy.rotation.set(0, rng() * tau, 0);
      dummy.position.set(x, y + r * 0.55, z); dummy.scale.set(1, r * 1.6, 1); place(trunks, bark);
      dummy.position.y = y + r * 1.65; dummy.scale.set(r, r * (pine ? 2.65 : 1.15), r * 0.94);
      place(pine ? firs : crowns, color);
      dummy.position.y += r * (pine ? 1.05 : 0.48);
      if (!pine) dummy.position.x += 0.36 * r;
      dummy.scale.multiplyScalar(0.73); place(pine ? firs : crowns, light.copy(color).multiplyScalar(1.25));
      bounds.max.y = Math.max(bounds.max.y, y + r * (pine ? 3.7 : 3));
    }
    for (const { points, width } of data.roads) if (width >= 8) {
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i], length = a.distanceTo(b);
        const dx = (b.x - a.x) / length, dz = (b.y - a.y) / length;
        for (let s = 8; s < length; s += 17) for (const side of [-1, 1]) {
          const offset = side * (width / 2 + 8);
          tree(a.x + dx * s - dz * offset, a.y + dz * s + dx * offset, 3);
        }
      }
    }
    for (let i = 0; i < Math.max(30, w * d / 10500) && trunks.count < limit; i++) {
      const x = extent.min.x + rng() * w, z = extent.min.y + rng() * d;
      const species = Math.floor(rng() * palette.length), size = 15 + rng() * 55;
      for (let j = 0; j < 24; j++) {
        const angle = tau * rng(), radius = size * Math.sqrt(rng());
        tree(x + radius * Math.cos(angle), z + radius * Math.sin(angle) * 0.64, rng() < 0.7 ? species : Math.floor(rng() * palette.length));
      }
    }
  }
  return { height, bounds, barriers };
}
