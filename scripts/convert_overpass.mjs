// 将 Overpass API 导出的 OSM JSON 转换为 GeoJSON（构建期脚本，运行时零外部请求）。
// 用法：node scripts/convert_overpass.mjs <input.overpass.json> <output.geojson>
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [, , inputArg, outputArg, bboxArg] = process.argv;
if (!inputArg || !outputArg) {
  console.error("用法: node scripts/convert_overpass.mjs <input.json> <output.geojson> [minLon,minLat,maxLon,maxLat]");
  process.exit(1);
}
const clipBbox = bboxArg ? bboxArg.split(",").map(Number) : null;
if (clipBbox && (clipBbox.length !== 4 || clipBbox.some((v) => !Number.isFinite(v)))) {
  console.error("bbox 参数格式应为 minLon,minLat,maxLon,maxLat");
  process.exit(1);
}
const insideBbox = (lon, lat) =>
  !clipBbox ||
  (lon >= clipBbox[0] && lon <= clipBbox[2] && lat >= clipBbox[1] && lat <= clipBbox[3]);

function clipSegment(a, b) {
  if (!clipBbox) return [a, b];
  let [x0, y0] = a;
  let [x1, y1] = b;
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const checks = [
    [-dx, x0 - clipBbox[0]],
    [dx, clipBbox[2] - x0],
    [-dy, y0 - clipBbox[1]],
    [dy, clipBbox[3] - y0],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [
    [x0 + t0 * dx, y0 + t0 * dy],
    [x0 + t1 * dx, y0 + t1 * dy],
  ];
}

function clipLine(coords) {
  if (!clipBbox) return coords;
  const out = [];
  for (let i = 1; i < coords.length; i += 1) {
    const seg = clipSegment(coords[i - 1], coords[i]);
    if (!seg) continue;
    const [a, b] = seg;
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== a[0] || prev[1] !== a[1]) out.push(a);
    if (b[0] !== a[0] || b[1] !== a[1]) out.push(b);
  }
  return out;
}

function centroidOfCoords(coords) {
  let x = 0;
  let y = 0;
  for (const p of coords) {
    x += p[0];
    y += p[1];
  }
  return [x / coords.length, y / coords.length];
}

const raw = JSON.parse(readFileSync(inputArg, "utf8"));
const nodes = new Map();
const ways = new Map();
const relations = [];
for (const element of raw.elements ?? []) {
  if (element.type === "node") {
    nodes.set(element.id, [element.lon, element.lat]);
  } else if (element.type === "way") {
    ways.set(element.id, element);
  } else if (element.type === "relation") {
    relations.push(element);
  }
}

function wayCoords(way) {
  const coords = [];
  for (const nodeId of way.nodes ?? []) {
    const point = nodes.get(nodeId);
    if (point) coords.push(point);
  }
  return coords;
}

function closeRing(coords) {
  if (coords.length === 0) return coords;
  const first = coords[0];
  const last = coords[coords.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    return [...coords, [first[0], first[1]]];
  }
  return coords;
}

function stitchRings(wayList) {
  const segments = wayList.map((way) => wayCoords(way)).filter((coords) => coords.length >= 2);
  const rings = [];
  while (segments.length > 0) {
    let ring = segments.shift();
    let guard = 0;
    while (
      guard < 2000 &&
      (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])
    ) {
      guard += 1;
      const tail = ring[ring.length - 1];
      const head = ring[0];
      let found = false;
      for (let i = 0; i < segments.length; i += 1) {
        const seg = segments[i];
        const s0 = seg[0];
        const s1 = seg[seg.length - 1];
        if (s0[0] === tail[0] && s0[1] === tail[1]) {
          ring = [...ring, ...seg.slice(1)];
          segments.splice(i, 1);
          found = true;
          break;
        }
        if (s1[0] === tail[0] && s1[1] === tail[1]) {
          ring = [...ring, ...[...seg].reverse().slice(1)];
          segments.splice(i, 1);
          found = true;
          break;
        }
        if (s0[0] === head[0] && s0[1] === head[1]) {
          ring = [...[...seg].reverse().slice(0, -1), ...ring];
          segments.splice(i, 1);
          found = true;
          break;
        }
        if (s1[0] === head[0] && s1[1] === head[1]) {
          ring = [...seg.slice(0, -1), ...ring];
          segments.splice(i, 1);
          found = true;
          break;
        }
      }
      if (!found) break;
    }
    if (ring.length >= 4) rings.push(closeRing(ring));
  }
  return rings;
}

const features = [];
const usedWayIds = new Set();

function propertiesFor(element) {
  const props = { ...(element.tags ?? {}) };
  props.osm_id = element.id;
  props.osm_type = element.type;
  return props;
}

// 1) 多边形建筑关系（multipolygon）
for (const relation of relations) {
  const tags = relation.tags ?? {};
  if (!tags.building) continue;
  const members = relation.members ?? [];
  const outerWays = members
    .filter((m) => m.type === "way" && m.role !== "inner")
    .map((m) => ways.get(m.ref))
    .filter(Boolean);
  const innerWays = members
    .filter((m) => m.type === "way" && m.role === "inner")
    .map((m) => ways.get(m.ref))
    .filter(Boolean);
  const outers = stitchRings(outerWays);
  if (outers.length === 0) continue;
  const inners = stitchRings(innerWays);
  for (const m of members) if (m.type === "way") usedWayIds.add(m.ref);
  const center = centroidOfCoords(outers[0]);
  if (!insideBbox(center[0], center[1])) continue;
  const polygons = outers.map((outer) => [outer, ...inners]);
  features.push({
    type: "Feature",
    properties: propertiesFor(relation),
    geometry:
      polygons.length === 1
        ? { type: "Polygon", coordinates: polygons[0] }
        : { type: "MultiPolygon", coordinates: polygons },
  });
}

// 2) 普通 way
const polygonTags = new Set(["building", "natural", "leisure", "landuse"]);
for (const way of ways.values()) {
  if (usedWayIds.has(way.id)) continue;
  const tags = way.tags ?? {};
  const coords = wayCoords(way);
  if (coords.length < 2) continue;

  const isBuilding = Boolean(tags.building && tags.building !== "no");
  const isWater = tags.natural === "water";
  const isLeisure = Boolean(tags.leisure);
  const isHighway = Boolean(tags.highway);
  const isBarrier = Boolean(tags.barrier);
  const isOtherPolygon = isBuilding || isWater || isLeisure;
  if (!isBuilding && !isHighway && !isBarrier && !isWater && !isLeisure) continue;

  const closed =
    coords.length >= 4 &&
    coords[0][0] === coords[coords.length - 1][0] &&
    coords[0][1] === coords[coords.length - 1][1];

  if (isOtherPolygon && closed) {
    const center = centroidOfCoords(coords);
    if (!insideBbox(center[0], center[1])) continue;
    features.push({
      type: "Feature",
      properties: propertiesFor(way),
      geometry: { type: "Polygon", coordinates: [closeRing(coords)] },
    });
  } else if (isHighway || isBarrier) {
    const clipped = clipLine(coords);
    if (clipped.length < 2) continue;
    features.push({
      type: "Feature",
      properties: propertiesFor(way),
      geometry: { type: "LineString", coordinates: clipped },
    });
  } else if (isOtherPolygon) {
    const center = centroidOfCoords(coords);
    if (!insideBbox(center[0], center[1])) continue;
    features.push({
      type: "Feature",
      properties: propertiesFor(way),
      geometry: { type: "Polygon", coordinates: [closeRing(coords)] },
    });
  }
}

// 3) entrance 节点
for (const element of raw.elements ?? []) {
  if (element.type !== "node" || !element.tags?.entrance) continue;
  if (!insideBbox(element.lon, element.lat)) continue;
  features.push({
    type: "Feature",
    properties: propertiesFor(element),
    geometry: { type: "Point", coordinates: [element.lon, element.lat] },
  });
}

// bbox
let minLon = Infinity;
let minLat = Infinity;
let maxLon = -Infinity;
let maxLat = -Infinity;
const visit = (value) => {
  if (typeof value[0] === "number") {
    minLon = Math.min(minLon, value[0]);
    maxLon = Math.max(maxLon, value[0]);
    minLat = Math.min(minLat, value[1]);
    maxLat = Math.max(maxLat, value[1]);
  } else {
    for (const child of value) visit(child);
  }
};
for (const feature of features) visit(feature.geometry.coordinates);

const output = {
  type: "FeatureCollection",
  name: "齐鲁工业大学长清校区（OpenStreetMap 样例）",
  source: "OpenStreetMap via Overpass API (way/relation building, highway, barrier, leisure, entrance)",
  license: "ODbL 1.0 © OpenStreetMap contributors",
  bbox: [minLon, minLat, maxLon, maxLat],
  features,
};
writeFileSync(outputArg, JSON.stringify(output));
const counts = {};
for (const f of features) {
  const p = f.properties;
  const kind = p.building
    ? "building"
    : p.highway
      ? "highway"
      : p.barrier
        ? "barrier"
        : p.natural === "water"
          ? "water"
          : p.leisure
            ? "leisure"
            : p.entrance
              ? "entrance"
              : "other";
  counts[kind] = (counts[kind] ?? 0) + 1;
}
console.log(
  `Wrote ${path.basename(outputArg)}: ${features.length} features`,
  counts,
  `bbox=${output.bbox.map((v) => v.toFixed(5)).join(",")}`,
);
