#!/usr/bin/env node
/**
 * AED-Net 离线 DEM 高程烘焙脚本（开发期一次性运行，产物静态打包，运行时 100% 离线）
 *
 * 数据源：主源 Open Topo Data srtm30m（cubic），备源 Open-Meteo Copernicus DEM GLO-90。
 * 用法：
 *   node --import tsx scripts/bake-campus-dem.mjs \
 *     --graph data/campus_qilu_changqing.geojson \
 *     --out src/data/campusElevation.json
 *
 * 实际仓库没有预生成的 campusGraph.json，脚本会直接读取真实 OSM GeoJSON，
 * 复用 src/kernel/campusGraph.ts 的 buildCampusGraph 得到 2049 个室外路网节点与 169 栋建筑质心。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BATCH_SIZE = 100;
const RATE_LIMIT_MS = 1150; // 严格遵守 Open Topo Data 1 req/s 限制
const OPEN_METEO_RATE_LIMIT_MS = 350;
const SMOOTH_ITERATIONS = 3;
const SMOOTH_ALPHA = 0.45; // 图拉普拉斯平滑系数
const MAX_NON_STEP_GRADE = 0.16; // 非台阶道路最大合理坡度 16%
const GRADE_CLAMP_ITERATIONS = 12;
const FETCH_TIMEOUT_MS = 45000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseArgs(argv) {
  const args = {
    graph: "data/campus_qilu_changqing.geojson",
    out: "src/data/campusElevation.json",
    cache: ".cache/dem-raw.json",
    overrides: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (key === "--graph" && value) {
      args.graph = value;
      i += 1;
    } else if (key === "--out" && value) {
      args.out = value;
      i += 1;
    } else if (key === "--cache" && value) {
      args.cache = value;
      i += 1;
    } else if (key === "--overrides" && value) {
      args.overrides = value;
      i += 1;
    }
  }
  return args;
}

function round2(value) {
  return Number(value.toFixed(2));
}

async function fetchOpenTopoBatch(points, dataset = "srtm30m") {
  const locations = points
    .map((p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`)
    .join("|");
  const url = `https://api.opentopodata.org/v1/${dataset}?locations=${encodeURIComponent(locations)}&interpolation=cubic`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`OpenTopoData HTTP ${res.status}`);
  const json = await res.json();
  if (json.status !== "OK" || !Array.isArray(json.results)) {
    throw new Error(`OpenTopoData invalid status: ${json.status}`);
  }
  return json.results.map((r) => (typeof r.elevation === "number" ? r.elevation : null));
}

async function fetchOpenMeteoBatch(points) {
  const lats = points.map((p) => p.lat.toFixed(6)).join(",");
  const lons = points.map((p) => p.lon.toFixed(6)).join(",");
  const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lons}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json.elevation)) throw new Error("Open-Meteo invalid response");
  return json.elevation.map((v) => (typeof v === "number" ? v : null));
}

async function queryBatchWithFallback(points) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const vals = await fetchOpenTopoBatch(points, "srtm30m");
      if (vals.every((v) => v !== null)) {
        return { source: "srtm30m", vals };
      }
      // 局部空值用 Open-Meteo 补齐（仅请求缺失点）
      const missingIdx = vals.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
      const fallbackRaw = await fetchOpenMeteoBatch(missingIdx.map((i) => points[i]));
      const merged = [...vals];
      missingIdx.forEach((idx, k) => {
        merged[idx] = fallbackRaw[k];
      });
      return { source: "srtm30m+copernicus90", vals: merged };
    } catch (err) {
      lastError = err;
      if (attempt < 3) {
        await sleep(1500 * attempt);
      }
    }
  }
  try {
    const fallback = await fetchOpenMeteoBatch(points);
    return { source: "copernicus90", vals: fallback };
  } catch (err) {
    throw new Error(
      `DEM 主源与备源均失败：${lastError?.message ?? "unknown"} / fallback: ${err.message}`,
    );
  }
}

/**
 * 沿路网拓扑做反距离加权图拉普拉斯平滑：
 * - 消除 30m 栅格跳变导致的短边假悬崖
 * - 显式跳过标记为 steps / bridge 的边，保留真实台阶高差
 */
function smoothGraphElevations(nodes, edges, rawElevMap) {
  const adj = new Map();
  for (const n of nodes) {
    adj.set(n.id, []);
  }
  const seen = new Set();
  for (const e of edges) {
    if (e.highway === "steps" || e.isBridge || e.kind === "steps") continue;
    const key = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const w = 1 / Math.max(e.lengthM, 2.0);
    adj.get(e.from)?.push({ to: e.to, w });
    adj.get(e.to)?.push({ to: e.from, w });
  }

  let cur = new Map(rawElevMap);
  for (let iter = 0; iter < SMOOTH_ITERATIONS; iter += 1) {
    const next = new Map();
    for (const n of nodes) {
      const neighbors = adj.get(n.id) || [];
      const z0 = cur.get(n.id);
      if (!neighbors.length || z0 == null) {
        next.set(n.id, z0);
        continue;
      }
      let sumW = 0;
      let sumZ = 0;
      for (const nb of neighbors) {
        const zn = cur.get(nb.to);
        if (zn != null) {
          sumW += nb.w;
          sumZ += nb.w * zn;
        }
      }
      const avg = sumW > 0 ? sumZ / sumW : z0;
      next.set(n.id, (1 - SMOOTH_ALPHA) * z0 + SMOOTH_ALPHA * avg);
    }
    cur = next;
  }
  return cur;
}

/**
 * 坡度物理限幅：对非台阶/非天桥边按最大坡度 16% 做投影钳制，
 * 避免免费 DEM 栅格噪点把短边变成假悬崖。返回被钳制过的边数。
 */
function clampNonStepGrades(nodes, edges, elevMap, maxGrade) {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const pairs = new Map();
  for (const e of edges) {
    if (e.highway === "steps" || e.isBridge || e.kind === "steps") continue;
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to)) continue;
    const key = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    const prev = pairs.get(key);
    const lengthM = Math.max(e.lengthM, 1.0);
    // 同一条无向边出现多次时取最严格（最短）长度
    if (!prev || lengthM < prev.lengthM) {
      pairs.set(key, { a: e.from, b: e.to, lengthM });
    }
  }
  const clampedKeys = new Set();
  for (let iter = 0; iter < GRADE_CLAMP_ITERATIONS; iter += 1) {
    let changed = false;
    for (const { a, b, lengthM } of pairs.values()) {
      const za = elevMap.get(a);
      const zb = elevMap.get(b);
      if (za == null || zb == null) continue;
      const limit = maxGrade * lengthM;
      const diff = zb - za;
      if (Math.abs(diff) <= limit + 1e-9) continue;
      const excess = Math.abs(diff) - limit;
      const sign = Math.sign(diff);
      const shift = (sign * excess) / 2;
      elevMap.set(a, za + shift);
      elevMap.set(b, zb - shift);
      changed = true;
      clampedKeys.add(a < b ? `${a}|${b}` : `${b}|${a}`);
    }
    if (!changed) break;
  }
  return clampedKeys.size;
}

async function loadNetwork(graphPath) {
  const raw = await fs.readFile(graphPath, "utf8");
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (parsed.type === "FeatureCollection") {
    const { buildCampusGraph } = await import("../src/kernel/campusGraph.ts");
    const graph = buildCampusGraph(parsed);
    const nodes = [...graph.nodes.values()]
      .filter((node) => node.layer === "outdoor")
      .map((node) => ({ id: node.id, lat: node.lat, lon: node.lon, x: node.x, y: node.y }));
    const edges = graph.edges
      .filter((edge) => edge.layer === "outdoor")
      .map((edge) => ({
        from: edge.src,
        to: edge.dst,
        lengthM: edge.lengthM,
        highway: edge.highway ?? (edge.kind === "steps" ? "steps" : ""),
        isBridge: Boolean(edge.isBridge),
        kind: edge.kind,
      }));
    const buildings = graph.buildings.map((building) => ({
      id: building.id,
      name: building.name,
      lat: building.centroid.lat,
      lon: building.centroid.lon,
      x: building.centroid.x,
      y: building.centroid.y,
    }));
    return { nodes, edges, buildings };
  }
  // 兼容规格中的预生成 campusGraph.json 形态
  const nodes = (parsed.nodes ?? []).map((n) => ({
    id: n.id,
    lat: n.lat,
    lon: n.lon,
    x: n.x ?? 0,
    y: n.y ?? 0,
  }));
  const edges = (parsed.edges ?? []).map((e) => ({
    from: e.from ?? e.src,
    to: e.to ?? e.dst,
    lengthM: e.lengthM ?? e.length ?? 1,
    highway: e.highway ?? e.kind ?? "",
    isBridge: Boolean(e.isBridge),
    kind: e.kind,
  }));
  const buildings = (parsed.buildings ?? []).map((b) => ({
    id: b.id,
    name: b.name,
    lat: b.centroid?.lat ?? b.lat,
    lon: b.centroid?.lon ?? b.lon,
    x: b.centroid?.x ?? b.x ?? 0,
    y: b.centroid?.y ?? b.y ?? 0,
  }));
  return { nodes, edges, buildings };
}

function quantileOf(sorted, p) {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const value = lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  return round2(value);
}

function summarizeQuantiles(values) {
  const abs = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  const sorted = [...abs].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p1: quantileOf(sorted, 0.01),
    p5: quantileOf(sorted, 0.05),
    p50: quantileOf(sorted, 0.5),
    p95: quantileOf(sorted, 0.95),
    p99: quantileOf(sorted, 0.99),
    max: quantileOf(sorted, 1),
  };
}

/**
 * 柔和截断校园外缘山体 / DEM 栅格噪点：
 * 以建筑群绝对高程 P99 为校园有效包络顶，超出部分用 tanh 软压缩进 band 区间，
 * 既消除 73m 级别畸形悬崖，又保留校内真实缓坡起伏（后续仍有 16% 坡度限幅兜底）。
 */
function buildSoftClamp(buildingAbsValues) {
  const sorted = [...buildingAbsValues].sort((a, b) => a - b);
  const p99 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.99))] : 0;
  const p5 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.05))] : 0;
  const capAbs = p99;
  const bandM = Math.max(4, 0.35 * (p99 - p5));
  const apply = (value) => {
    if (value <= capAbs) return value;
    const excess = value - capAbs;
    return capAbs + bandM * Math.tanh(excess / bandM);
  };
  return { capAbs, bandM, apply };
}

function buildTerrainGrid(nodes, buildings, elevAbsMap, buildingAbsMap, datumAbs, cellM = 32) {
  const points = [
    ...nodes.map((n) => ({ x: n.x, y: n.y, z: (elevAbsMap.get(n.id) ?? datumAbs) - datumAbs })),
    ...buildings.map((b) => ({ x: b.x, y: b.y, z: (buildingAbsMap.get(b.id) ?? datumAbs) - datumAbs })),
  ];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.floor(Math.min(...xs) / cellM) * cellM;
  const minZ = Math.floor(Math.min(...ys) / cellM) * cellM;
  const maxX = Math.ceil(Math.max(...xs) / cellM) * cellM;
  const maxZ = Math.ceil(Math.max(...ys) / cellM) * cellM;
  const cols = Math.round((maxX - minX) / cellM) + 1;
  const rows = Math.round((maxZ - minZ) / cellM) + 1;
  const values = [];
  for (let row = 0; row < rows; row += 1) {
    const z = minZ + row * cellM;
    for (let col = 0; col < cols; col += 1) {
      const x = minX + col * cellM;
      let sumW = 0;
      let sumZ = 0;
      for (const point of points) {
        const d2 = (point.x - x) ** 2 + (point.y - z) ** 2;
        const w = 1 / (d2 + 64);
        sumW += w;
        sumZ += w * point.z;
      }
      values.push(round2(sumW > 0 ? sumZ / sumW : 0));
    }
  }
  return { cellM, cols, rows, minX, minZ, values };
}

export async function bakeDem({ graphPath, outPath, cachePath = ".cache/dem-raw.json", overridesPath }) {
  const { nodes, edges, buildings } = await loadNetwork(graphPath);
  const points = [
    ...nodes.map((n) => ({ id: n.id, lat: n.lat, lon: n.lon, role: "node" })),
    ...buildings.map((b) => ({ id: b.id, lat: b.lat, lon: b.lon, role: "building" })),
  ];

  let rawCache = {};
  try {
    rawCache = JSON.parse(await fs.readFile(cachePath, "utf8"));
  } catch {
    /* no cache yet */
  }

  const missing = points.filter((p) => typeof rawCache[p.id] !== "number");
  console.log(
    `[DEM] 路网节点 ${nodes.length} + 建筑 ${buildings.length} = ${points.length} 点，待拉取 ${missing.length}`,
  );

  let lastSource = "";
  for (let i = 0; i < missing.length; i += BATCH_SIZE) {
    const batch = missing.slice(i, i + BATCH_SIZE);
    const { source, vals } = await queryBatchWithFallback(batch);
    lastSource = source;
    let missingInBatch = 0;
    batch.forEach((p, idx) => {
      if (typeof vals[idx] === "number" && Number.isFinite(vals[idx])) {
        rawCache[p.id] = round2(vals[idx]);
      } else {
        missingInBatch += 1;
      }
    });
    if (missingInBatch > 0) {
      throw new Error(
        `[DEM] 批次 ${i / BATCH_SIZE + 1} 仍有 ${missingInBatch} 个点无有效高程，已停止烘焙，不写入估算值。`,
      );
    }
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(cachePath, JSON.stringify(rawCache));
    console.log(
      `[DEM] ${Math.min(i + BATCH_SIZE, missing.length)}/${missing.length} (${source})`,
    );
    if (i + BATCH_SIZE < missing.length) {
      await sleep(source === "srtm30m" ? RATE_LIMIT_MS : OPEN_METEO_RATE_LIMIT_MS);
    }
  }
  if (!missing.length) console.log("[DEM] 全部命中断点缓存");

  let overrides = {};
  if (overridesPath) {
    try {
      overrides = JSON.parse(await fs.readFile(overridesPath, "utf8"));
    } catch {
      /* optional */
    }
  }

  const rawMap = new Map();
  for (const n of nodes) {
    const override = overrides[n.id];
    const cached = rawCache[n.id];
    if (typeof override !== "number" && typeof cached !== "number") {
      throw new Error(`[DEM] 节点 ${n.id} 缺少高程且无缓存，拒绝用中位数伪造`);
    }
    rawMap.set(n.id, typeof override === "number" ? override : cached);
  }

  const smoothedRaw = smoothGraphElevations(nodes, edges, rawMap);

  // 建筑基底高程取 footprint 质心 DEM 值（人工覆写优先）
  const buildingRawAbs = new Map();
  for (const b of buildings) {
    const override = overrides[b.id];
    const cached = rawCache[b.id];
    if (typeof override !== "number" && typeof cached !== "number") {
      throw new Error(`[DEM] 建筑 ${b.id} 缺少质心高程且无缓存，拒绝伪造`);
    }
    buildingRawAbs.set(b.id, typeof override === "number" ? override : cached);
  }

  const quantilesBefore = {
    all: summarizeQuantiles([...smoothedRaw.values(), ...buildingRawAbs.values()]),
    nodes: summarizeQuantiles([...smoothedRaw.values()]),
    buildings: summarizeQuantiles([...buildingRawAbs.values()]),
  };

  const softClamp = buildSoftClamp([...buildingRawAbs.values()]);
  const smoothed = new Map();
  for (const [id, z] of smoothedRaw.entries()) {
    smoothed.set(id, softClamp.apply(z));
  }
  const buildingAbs = new Map();
  for (const [id, z] of buildingRawAbs.entries()) {
    buildingAbs.set(id, softClamp.apply(z));
  }
  const clampedEdges = clampNonStepGrades(nodes, edges, smoothed, MAX_NON_STEP_GRADE);
  // 建筑基底同样不高于校园有效包络（已软压缩），再做一次与邻近道路的坡度协调
  for (const [id, z] of buildingAbs.entries()) {
    buildingAbs.set(id, Math.min(z, softClamp.capAbs + softClamp.bandM));
  }

  const allAbs = [...smoothed.values(), ...buildingAbs.values()];
  const minAbs = Math.min(...allAbs);
  const maxAbs = Math.max(...allAbs);

  const nodeElevationRel = {};
  for (const [id, z] of smoothed.entries()) {
    nodeElevationRel[id] = round2(Math.max(0, z - minAbs));
  }
  const buildingElevationRel = {};
  for (const [id, z] of buildingAbs.entries()) {
    buildingElevationRel[id] = round2(Math.max(0, z - minAbs));
  }

  const quantilesAfter = {
    all: summarizeQuantiles([...Object.values(nodeElevationRel), ...Object.values(buildingElevationRel)]),
    nodes: summarizeQuantiles(Object.values(nodeElevationRel)),
    buildings: summarizeQuantiles(Object.values(buildingElevationRel)),
  };
  const terrainGrid = buildTerrainGrid(nodes, buildings, smoothed, buildingAbs, minAbs);

  // 坡度分布与超限边统计
  let maxGrade = 0;
  let flaggedSteepNonStepEdges = 0;
  const seenEdges = new Set();
  for (const e of edges) {
    const za = nodeElevationRel[e.from];
    const zb = nodeElevationRel[e.to];
    if (za === undefined || zb === undefined) continue;
    const key = e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    const dz = zb - za;
    const grade = Math.abs(dz) / Math.max(e.lengthM, 1.0);
    if (grade > maxGrade) maxGrade = grade;
    if (e.highway !== "steps" && !e.isBridge && grade > MAX_NON_STEP_GRADE + 1e-6) {
      flaggedSteepNonStepEdges += 1;
    }
  }

  const artifact = {
    schemaVersion: "1.0.0",
    attribution: "SRTM 30m via Open Topo Data / Copernicus DEM GLO-90 via Open-Meteo",
    datumElevationM: round2(minAbs),
    elevationSpanM: round2(maxAbs - minAbs),
    nodeCount: nodes.length,
    buildingCount: buildings.length,
    maxObservedGrade: Number(maxGrade.toFixed(4)),
    steepEdgesClamped: clampedEdges,
    flaggedSteepNonStepEdges,
    lastSource,
    generatedAt: new Date().toISOString(),
    quantiles: {
      before: quantilesBefore,
      after: quantilesAfter,
    },
    cleanup: {
      method: "soft_tanh_clamp_campus_envelope",
      envelopeCapAbsM: round2(softClamp.capAbs),
      softBandM: round2(softClamp.bandM),
      note: "超出建筑群 P99 有效包络的外缘山体/栅格噪点用 tanh 柔和压缩，非台阶边 16% 坡度限幅继续生效",
    },
    terrainGrid,
    nodeElevationRel,
    buildingElevationRel,
  };

  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, JSON.stringify(artifact));
  console.log(
    `[DEM] 烘焙完成 -> ${outPath} | 基准面 ${artifact.datumElevationM}m | 高差跨度 ${artifact.elevationSpanM}m | 限幅边 ${clampedEdges} | 异常陡坡边 ${flaggedSteepNonStepEdges}`,
  );
  return artifact;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  // 直接 `node scripts/bake-campus-dem.mjs` 调用时自动加载仓库已有的 tsx（零新增依赖），
  // 以便复用 src/kernel/campusGraph.ts 的真实路网构建；Node 18+ 原生 fetch 负责 DEM 请求。
  if (!process.execArgv.includes("tsx") && process.env.DEM_BAKE_TSX !== "1") {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", fileURLToPath(import.meta.url), ...process.argv.slice(2)],
      { stdio: "inherit", env: { ...process.env, DEM_BAKE_TSX: "1" } },
    );
    process.exit(result.status ?? 1);
  }
  const args = parseArgs(process.argv.slice(2));
  bakeDem({
    graphPath: args.graph,
    outPath: args.out,
    cachePath: args.cache,
    overridesPath: args.overrides || undefined,
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
