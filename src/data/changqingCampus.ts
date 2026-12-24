import { buildCampusGraph, type CampusGeoFeature, type CampusGeoJson, type CampusGraph } from "../kernel/campusGraph";
import { CAMPUS_DISTRICTS } from "../kernel/campusDistricts";

type Point = [number, number];
const outline: Point[] = [
  [-100, 334], [576, 239], [1048, 177], [1043, 632], [1069, 1355], [1044, 1437],
  [1006, 1474], [943, 1510], [783, 1547], [522, 1600], [328, 1600], [233, 1413],
  [132, 1205], [76, 1073], [26, 927], [-58, 654], [-100, 515],
];
export const campusBoundary = outline.map(([x, y]): Point => [116.8 + x / 1e5, 36.55 + y / 1e5]);
const lons = campusBoundary.map(([lon]) => lon);
const lats = campusBoundary.map(([, lat]) => lat);
export const campusBounds = {
  minLon: Math.min(...lons), minLat: Math.min(...lats),
  maxLon: Math.max(...lons), maxLat: Math.max(...lats),
};
export const campusDistricts = CAMPUS_DISTRICTS.map(district => ({
  ...district,
  bboxes: district.bboxes.map(box => ({
    minLon: Math.max(box.minLon, campusBounds.minLon), minLat: Math.max(box.minLat, campusBounds.minLat),
    maxLon: Math.min(box.maxLon, campusBounds.maxLon), maxLat: Math.min(box.maxLat, campusBounds.maxLat),
  })).filter(box => box.minLon < box.maxLon && box.minLat < box.maxLat),
}));

function inside([lon, lat]: Point): boolean {
  const x = (lon - 116.8) * 1e5, y = (lat - 36.55) * 1e5;
  let within = false;
  for (let i = 0; i < outline.length; i++) {
    const [a, b] = outline[i], [c, d] = outline[(i + 1) % outline.length];
    // 外沿坐标取整到约 1m，保留紧贴边界的校门和道路原始端点。
    const dx = c - a, dy = d - b;
    const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)));
    if (Math.hypot(x - a - dx * t, y - b - dy * t) <= 0.75) return true;
    if ((b > y) !== (d > y) && x < a + (y - b) * dx / dy) within = !within;
  }
  return within;
}

function clipFeature(feature: CampusGeoFeature): CampusGeoFeature[] {
  const { properties, geometry } = feature;
  if (properties.highway && (/^(大学路|海棠路|瓦特路|文澜路|A09路|紫薇路|中兴.*路)$/.test(String(properties.name)) ||
      ["primary", "secondary", "tertiary"].includes(String(properties.highway)))) return [];
  const coords = geometry.coordinates;
  if (geometry.type === "Point") return inside(coords as Point) ? [feature] : [];
  if (geometry.type === "LineString") {
    const parts: CampusGeoFeature[] = [];
    let run: Point[] = [];
    for (const point of coords as Point[]) {
      if (!inside(point)) {
        run = [];
        continue;
      }
      run.push(point);
      if (run.length === 2) parts.push({ ...feature, geometry: { ...geometry, coordinates: run } });
    }
    return parts;
  }
  // 建筑、水面和场地整轮廓保留，含多面及内环。
  const polygons = geometry.type === "MultiPolygon" ? coords as Point[][][] : [coords as Point[][]];
  return polygons.some(([ring]) => ring.every(inside)) ? [feature] : [];
}

function restoreOutdoorIds(graph: CampusGraph, original: CampusGraph): void {
  const key = (node: { lon: number; lat: number }) => `${node.lon.toFixed(9)},${node.lat.toFixed(9)}`;
  const originals = new Map<string, string>();
  for (const node of original.nodes.values()) {
    if (node.layer === "outdoor") originals.set(key(node), node.id);
  }
  const ids = new Map<string, string>();
  for (const node of graph.nodes.values()) {
    if (node.layer !== "outdoor") continue;
    const id = originals.get(key(node));
    if (!id) throw new Error(`未匹配原始 DEM 路网节点：${key(node)}`);
    ids.set(node.id, id);
  }
  const remap = (id: string) => ids.get(id) ?? id;
  graph.nodes = new Map([...graph.nodes.values()].map(node => {
    node.id = remap(node.id);
    return [node.id, node];
  }));
  for (const edge of graph.edges) {
    edge.src = remap(edge.src);
    edge.dst = remap(edge.dst);
  }
  graph.adjacency = new Map([...graph.adjacency].map(([id, edges]) => [remap(id), edges]));
  for (const candidate of graph.candidates) candidate.nodeId = remap(candidate.nodeId);
  for (const building of graph.buildings) building.groundAccessNodeId = remap(building.groundAccessNodeId);
  for (const zone of graph.leisureZones) zone.nearestNodeId = remap(zone.nearestNodeId);
}

let cached: { geojson: CampusGeoJson; graph: CampusGraph } | undefined;
export function changqingCampus(raw: string) {
  if (cached) return cached;
  const source = JSON.parse(raw) as CampusGeoJson;
  const original = buildCampusGraph(source);
  const { minLon, minLat, maxLon, maxLat } = campusBounds;
  const geojson = { ...source, bbox: [minLon, minLat, maxLon, maxLat], features: source.features.flatMap(clipFeature) };
  const graph = buildCampusGraph(geojson, { origin: original.origin });
  restoreOutdoorIds(graph, original);
  return cached = { geojson, graph };
}
