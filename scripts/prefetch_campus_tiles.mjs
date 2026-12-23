#!/usr/bin/env node
/**
 * 离线预取校园卫星底图瓦片（XYZ 标准切片，y 自北向南）。
 *
 * 用法:
 *   node scripts/prefetch_campus_tiles.mjs
 *   node scripts/prefetch_campus_tiles.mjs --zooms=13-17 --force
 *
 * 数据源默认 Esri World Imagery（在线依赖）。脚本只负责一次性预取，
 * 运行时 MapLibre / OSMBuildings 只读取 public/tiles/satellite 下的本地瓦片，
 * 不访问外网。生产使用前请自行确认瓦片服务商条款（见 manifest.json 的 licenseNotice）。
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const geoPath = path.join(root, "data", "campus_qilu_changqing.geojson");
const outRoot = path.join(root, "public", "tiles", "satellite");

const SOURCE = {
  id: "esri-world-imagery",
  name: "Esri World Imagery",
  url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  attribution:
    "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
  licenseNotice:
    "Esri World Imagery 受 Esri 服务条款约束；此处仅用于内部 A/B 试装评估，缓存瓦片不得再分发。生产环境请替换为已获授权的底图服务（自有航拍/天地图/MapTiler/Mapbox 等）并遵守其缓存条款。",
};

function parseZooms(argv) {
  const raw = argv.find((arg) => arg.startsWith("--zooms="))?.slice("--zooms=".length) ?? "13-18";
  const [from, to = from] = raw.split("-").map(Number);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) {
    throw new Error(`Invalid --zooms value: ${raw}`);
  }
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

function parseBuffer(argv) {
  const raw = argv.find((arg) => arg.startsWith("--buffer="))?.slice("--buffer=".length) ?? "4";
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid --buffer value: ${raw}`);
  }
  return Math.floor(value);
}

function lonToX(lon, z) {
  return Math.floor(((lon + 180) / 360) * 2 ** z);
}

function latToY(lat, z) {
  const rad = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * 2 ** z);
}

async function fileSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return -1;
  }
}

async function fetchTile(job) {
  const file = path.join(outRoot, String(job.z), String(job.x), `${job.y}.jpg`);
  if (!job.force) {
    const existing = await fileSize(file);
    if (existing > 500) {
      return { bytes: existing, skipped: true };
    }
  }
  const url = SOURCE.url
    .replace("{z}", String(job.z))
    .replace("{x}", String(job.x))
    .replace("{y}", String(job.y));
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": "aed-net-campus-tile-prefetch/0.1", Accept: "image/jpeg,image/*" },
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < 500) {
        throw new Error(`suspiciously small tile (${buffer.length} bytes)`);
      }
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, buffer);
      return { bytes: buffer.length, skipped: false };
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 250 * attempt));
    }
  }
  throw new Error(`Tile z${job.z}/${job.x}/${job.y} failed: ${lastError?.message ?? lastError}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const zooms = parseZooms(argv);
  const buffer = parseBuffer(argv);
  const force = argv.includes("--force");
  const geojson = JSON.parse(await readFile(geoPath, "utf8"));
  const [minLon, minLat, maxLon, maxLat] = geojson.bbox;
  const jobs = [];
  const byZoom = {};
  for (const z of zooms) {
    const maxTile = 2 ** z - 1;
    const x0 = Math.max(0, lonToX(minLon, z) - buffer);
    const x1 = Math.min(maxTile, lonToX(maxLon, z) + buffer);
    const y0 = Math.max(0, latToY(maxLat, z) - buffer);
    const y1 = Math.min(maxTile, latToY(minLat, z) + buffer);
    let count = 0;
    for (let x = x0; x <= x1; x += 1) {
      for (let y = y0; y <= y1; y += 1) {
        jobs.push({ z, x, y, force });
        count += 1;
      }
    }
    byZoom[z] = { x0, x1, y0, y1, count };
  }

  console.log(`Prefetch ${jobs.length} tiles (z${zooms[0]}–z${zooms[zooms.length - 1]}) → ${path.relative(root, outRoot)}`);
  let next = 0;
  let done = 0;
  let downloaded = 0;
  let skipped = 0;
  let bytes = 0;
  const concurrency = 8;
  const failures = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < jobs.length) {
        const job = jobs[next];
        next += 1;
        try {
          const result = await fetchTile(job);
          bytes += result.bytes;
          if (result.skipped) skipped += 1;
          else downloaded += 1;
        } catch (error) {
          failures.push(String(error.message ?? error));
        }
        done += 1;
        if (done % 50 === 0 || done === jobs.length) {
          console.log(`  ${done}/${jobs.length} tiles · downloaded ${downloaded} · skipped ${skipped} · ${(bytes / 1048576).toFixed(2)} MB`);
        }
      }
    }),
  );

  if (failures.length) {
    console.error(`Failures (${failures.length}):\n${failures.slice(0, 10).join("\n")}`);
    process.exitCode = 1;
    return;
  }

  // 统计本地实际占用（含此前已存在、本次跳过的瓦片）
  let totalBytes = 0;
  let totalFiles = 0;
  for (const z of zooms) {
    for (let x = byZoom[z].x0; x <= byZoom[z].x1; x += 1) {
      for (let y = byZoom[z].y0; y <= byZoom[z].y1; y += 1) {
        const size = await fileSize(path.join(outRoot, String(z), String(x), `${y}.jpg`));
        if (size > 0) {
          totalBytes += size;
          totalFiles += 1;
        }
      }
    }
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    kind: "raster-xyz-jpeg",
    onlineDependency: true,
    runtimeNetworkRequired: false,
    source: SOURCE,
    campus: { name: geojson.name, bbox: geojson.bbox, dataLicense: geojson.license },
    zooms,
    tileRanges: byZoom,
    bufferTiles: buffer,
    fileCount: totalFiles,
    totalBytes,
    totalMB: Number((totalBytes / 1048576).toFixed(2)),
  };
  await writeFile(path.join(outRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  await writeFile(
    path.join(outRoot, "ATTRIBUTION.txt"),
    `${SOURCE.attribution}\n${SOURCE.licenseNotice}\n`,
  );
  console.log(`Done: ${totalFiles} tiles, ${(totalBytes / 1048576).toFixed(2)} MB, manifest → public/tiles/satellite/manifest.json`);
}

await main();
