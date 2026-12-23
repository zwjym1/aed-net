import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

import { buildCampusGraph, type CampusGeoJson } from "../src/kernel/campusGraph";
import {
  CAMPUS_DISTRICTS,
  buildBuildingDetailMeta,
  computeDetailedDoor,
  districtBounds,
  partitionBuildings,
} from "../src/kernel/campusDistricts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots");
const PORT = 4177;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function startServer(): ChildProcess {
  return spawn(
    "npx",
    ["vite", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort", "--bypass-lock"],
    { cwd: root, shell: true, stdio: "ignore" },
  );
}

function stopServer(child: ChildProcess): void {
  if (!child.pid) {
    return;
  }
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already exited
    }
  } else {
    child.kill("SIGTERM");
  }
}

async function waitForServer(timeoutMs = 30_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(BASE_URL);
      if (response.ok) {
        return;
      }
    } catch {
      // not ready
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Vite dev server not ready at ${BASE_URL}`);
}

async function waitReady(page: Page): Promise<void> {
  await page.locator('#campus-real-view[data-ready="true"]').waitFor({ timeout: 60_000 });
  await page.locator(".campus-3d-canvas").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2200);
}

async function measureRafFps(page: Page, durationMs = 2000): Promise<number> {
  return page.evaluate(
    `new Promise((resolve) => {
      let frames = 0;
      const start = performance.now();
      const tick = (now) => {
        frames += 1;
        if (now - start >= ${durationMs}) {
          resolve((frames * 1000) / (now - start));
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })`,
  );
}

async function setScrub(page: Page, value: number): Promise<void> {
  await page.evaluate(`(() => {
    const el = document.querySelector("#campus-route-scrub");
    if (el) {
      el.value = "${value}";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })()`);
  await page.waitForTimeout(650);
}

async function readPerf(page: Page): Promise<Record<string, string>> {
  const host = page.locator("#campus-3d-host");
  const canvas = page.locator(".campus-3d-canvas");
  return {
    badge: (await page.locator("#campus-fps").textContent()) ?? "",
    hostFps: (await host.getAttribute("data-fps")) ?? "",
    canvasFps: (await canvas.getAttribute("data-fps")) ?? "",
    resolutionScale: (await host.getAttribute("data-resolution-scale")) ?? "",
    drawCalls: (await host.getAttribute("data-draw-calls")) ?? "",
    triangles: (await host.getAttribute("data-triangles")) ?? "",
  };
}

function buildDistrictReport(): Record<string, unknown> {
  const geojson = JSON.parse(
    readFileSync(path.join(root, "data", "campus_qilu_changqing.geojson"), "utf8"),
  ) as CampusGeoJson;
  const graph = buildCampusGraph(geojson);
  const partition = partitionBuildings(graph);
  const meta = buildBuildingDetailMeta(graph, geojson);
  return {
    generatedAt: new Date().toISOString(),
    totalBuildings: graph.buildings.length,
    detailBuildings: partition.detail.length,
    blockBuildings: partition.block.length,
    candidates: graph.candidates.length,
    districts: CAMPUS_DISTRICTS.map((district) => {
      const bounds = districtBounds(district);
      const buildings = partition[district.id].map((building) => {
        const detail = meta.get(building.id);
        const door = computeDetailedDoor(graph, building);
        return {
          id: building.id,
          name: building.name,
          category: building.category,
          levels: building.levels,
          floorHeightM: detail?.floorHeightM ?? null,
          lon: Number(building.centroid.lon.toFixed(6)),
          lat: Number(building.centroid.lat.toFixed(6)),
          doorSource: door?.source ?? null,
          door: door ? { x: Number(door.x.toFixed(2)), y: Number(door.y.toFixed(2)) } : null,
        };
      });
      return {
        id: district.id,
        name: district.name,
        subtitle: district.subtitle,
        bbox: bounds,
        bboxes: district.bboxes,
        buildingCount: buildings.length,
        buildings,
      };
    }),
  };
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const server = startServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    await waitForServer();
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") {
        errors.push(message.text());
      }
    });

    await page.goto(`${BASE_URL}/#campus`);
    await waitReady(page);

    const perf: Record<string, unknown> = {};
    const files: string[] = [];

    // 1) 全校俯视
    await page.waitForTimeout(900);
    perf["all-top"] = {
      raf: Number((await measureRafFps(page)).toFixed(1)),
      ...(await readPerf(page)),
    };
    const allTop = "campus-districts-all-top-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, allTop) });
    files.push(allTop);

    // 片区细节截图关闭热力叠加，便于看清立面窗带/楼层分带与室内；热力开关本身默认开启。
    await page.locator("#campus-heat-toggle").click();
    await page.waitForTimeout(250);

    // 2) 三个重点片区：俯视 / 斜 45° / 贴地跟跑
    for (const district of CAMPUS_DISTRICTS) {
      await page.locator(`[data-campus-district="${district.id}"]`).click();
      await page.waitForTimeout(1400);
      perf[`${district.id}-top`] = {
        raf: Number((await measureRafFps(page)).toFixed(1)),
        ...(await readPerf(page)),
      };
      if (district.id !== "teaching") {
        const topFile = `campus-districts-${district.id}-top-1920x1080.png`;
        await page.screenshot({ path: path.join(outDir, topFile) });
        files.push(topFile);
      }

      await page.locator('[data-campus-view="oblique"]').click();
      await page.waitForTimeout(1400);
      perf[`${district.id}-oblique`] = {
        raf: Number((await measureRafFps(page)).toFixed(1)),
        ...(await readPerf(page)),
      };
      const obliqueFile = `campus-districts-${district.id}-oblique-1920x1080.png`;
      await page.screenshot({ path: path.join(outDir, obliqueFile) });
      files.push(obliqueFile);

      await page.locator('[data-campus-view="ground"]').click();
      await page.waitForTimeout(1200);
      perf[`${district.id}-ground`] = {
        raf: Number((await measureRafFps(page)).toFixed(1)),
        ...(await readPerf(page)),
      };
      if (district.id === "teaching") {
        await setScrub(page, 77);
        const approachFile = "campus-districts-teaching-ground-approach-1920x1080.png";
        await page.screenshot({ path: path.join(outDir, approachFile) });
        files.push(approachFile);

        await setScrub(page, 80);
        const doorFile = "campus-districts-teaching-ground-door-1920x1080.png";
        await page.screenshot({ path: path.join(outDir, doorFile) });
        files.push(doorFile);

        await setScrub(page, 85);
        const corridorFile = "campus-districts-interior-corridor-1920x1080.png";
        await page.screenshot({ path: path.join(outDir, corridorFile) });
        files.push(corridorFile);

        await setScrub(page, 88);
        const stairwellFile = "campus-districts-interior-stairwell-1920x1080.png";
        await page.screenshot({ path: path.join(outDir, stairwellFile) });
        files.push(stairwellFile);

        await setScrub(page, 90);
        const stairsFile = "campus-districts-interior-stairs-1920x1080.png";
        await page.screenshot({ path: path.join(outDir, stairsFile) });
        files.push(stairsFile);
      } else {
        await setScrub(page, 35);
        const groundFile = `campus-districts-${district.id}-ground-1920x1080.png`;
        await page.screenshot({ path: path.join(outDir, groundFile) });
        files.push(groundFile);
      }
      await page.locator('[data-campus-view="top"]').click();
      await page.waitForTimeout(300);
    }

    await page.locator('[data-campus-district="all"]').click();
    await page.waitForTimeout(800);
    await page.locator('[data-campus-view="top"]').click();
    await page.waitForTimeout(800);

    const report = {
      ...buildDistrictReport(),
      screenshots: files,
      fps: perf,
      errors,
    };
    writeFileSync(
      path.join(outDir, "campus_districts_report.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      "utf8",
    );
    console.log(
      JSON.stringify(
        {
          totalBuildings: report.totalBuildings,
          detailBuildings: report.detailBuildings,
          blockBuildings: report.blockBuildings,
          districts: (report.districts as { id: string; buildingCount: number; bbox: unknown }[]).map(
            (district) => ({
              id: district.id,
              buildingCount: district.buildingCount,
              bbox: district.bbox,
            }),
          ),
          fps: perf,
          errors,
          files,
        },
        null,
        2,
      ),
    );
    await context.close();
  } finally {
    if (browser) {
      await browser.close();
    }
    stopServer(server);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
