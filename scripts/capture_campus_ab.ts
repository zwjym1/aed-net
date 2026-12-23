import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots", "ab");
const PORT = 4186;
const BASE_URL = `http://127.0.0.1:${PORT}`;

type BackendId = "three" | "maplibre" | "osmbuildings";
const BACKENDS: BackendId[] = ["three", "maplibre", "osmbuildings"];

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

async function waitForServer(timeoutMs = 60_000): Promise<void> {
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

async function measureRafFps(page: Page, durationMs = 2500): Promise<number> {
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

async function waitBackendReady(page: Page, backend: BackendId): Promise<number> {
  const started = Date.now();
  await page.locator('#campus-real-view[data-ready="true"]').waitFor({ timeout: 90_000 });
  if (backend !== "three") {
    await page
      .locator('#campus-map-host[data-backend-ready="true"]')
      .waitFor({ timeout: 90_000 });
  }
  await page.locator(".campus-3d-canvas:visible").first().waitFor({ timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const badge = document.querySelector("#campus-fps")?.textContent ?? "";
      return /\d+\s*FPS/.test(badge) && !badge.startsWith("--");
    },
    undefined,
    { timeout: 20_000 },
  );
  const firstScreenMs = await page.evaluate(() => performance.now());
  await page.waitForTimeout(2400);
  return firstScreenMs;
}

async function sampleFps(page: Page): Promise<{ raf: number; badgeSamples: number[]; badgeMedian: number }> {
  const badgeSamples: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    await page.waitForTimeout(650);
    const text = (await page.locator("#campus-fps").textContent()) ?? "";
    const match = text.match(/(\d+)/);
    if (match) {
      badgeSamples.push(Number(match[1]));
    }
  }
  const raf = await measureRafFps(page);
  const sorted = [...badgeSamples].sort((a, b) => a - b);
  const badgeMedian = sorted.length
    ? sorted[Math.floor(sorted.length / 2)]
    : 0;
  return { raf: Number(raf.toFixed(1)), badgeSamples, badgeMedian };
}

async function collectContext(page: Page, backend: BackendId) {
  return page.evaluate(() => {
    const host = document.querySelector<HTMLElement>("#campus-real-view");
    const threeHost = document.querySelector<HTMLElement>("#campus-3d-host");
    const mapHost = document.querySelector<HTMLElement>("#campus-map-host");
    const canvas = Array.from(document.querySelectorAll<HTMLCanvasElement>(".campus-3d-canvas")).find(
      (item) => item.offsetParent !== null,
    );
    const info = (window as unknown as { __campusBackendInfo?: () => Record<string, unknown> })
      .__campusBackendInfo?.();
    return {
      activeBackend: host?.dataset.backend ?? "",
      backendReady: mapHost?.dataset.backendReady ?? threeHost?.dataset.backendReady ?? "",
      fpsBadge: document.querySelector("#campus-fps")?.textContent ?? "",
      canvasFps: canvas?.dataset.fps ?? "",
      hostFps: (mapHost?.dataset.fps || threeHost?.dataset.fps) ?? "",
      buildings: canvas?.dataset.buildings ?? "",
      candidates: canvas?.dataset.candidates ?? "",
      detailBuildings: canvas?.dataset.detailBuildings ?? "",
      blockBuildings: canvas?.dataset.blockBuildings ?? "",
      viewMode: canvas?.dataset.viewMode ?? "",
      district: canvas?.dataset.district ?? "",
      osmbFeatures: mapHost?.dataset.osmbFeatures ?? "",
      osmbTiles: mapHost?.dataset.osmbTiles ?? "",
      drawCalls: threeHost?.dataset.drawCalls ?? "",
      triangles: threeHost?.dataset.triangles ?? "",
      camera: info?.camera ?? null,
      canvasSize: canvas ? [canvas.clientWidth, canvas.clientHeight] : null,
    };
  });
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const server = startServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  const report: Record<string, unknown> = { generatedAt: new Date().toISOString(), backends: {} };

  try {
    await waitForServer();
    browser = await chromium.launch({ headless: true });

    for (const backend of BACKENDS) {
      const context = await browser.newContext({
        viewport: { width: 1920, height: 1080 },
        deviceScaleFactor: 1,
      });
      const page = await context.newPage();
      const errors: string[] = [];
      const tileFailures: string[] = [];
      page.on("response", (response) => {
        if (!response.url().includes("tiles/satellite")) {
          return;
        }
        const contentType = response.headers()["content-type"] ?? "";
        if (response.status() !== 200 || !contentType.startsWith("image/")) {
          tileFailures.push(`${response.status()} ${contentType} ${response.url().split("/tiles/satellite/")[1]}`);
        }
      });
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") {
          errors.push(message.text());
        }
      });
      const url = `${BASE_URL}/?backend=${backend}#campus`;
      const navStart = Date.now();
      const gotoPromise = page.goto(url, { waitUntil: "domcontentloaded" });
      await gotoPromise;
      const navDoneMs = Date.now() - navStart;
      const firstScreenMs = await waitBackendReady(page, backend);
      const readyWaitMs = Date.now() - navStart;

      // 1) 全校俯视 1920×1080
      const fpsTop = await sampleFps(page);
      const rafTop = fpsTop.raf;
      const allTopContext = await collectContext(page, backend);
      const allTopFile = `ab-all-top-${backend}-1920x1080.png`;
      await page.screenshot({ path: path.join(outDir, allTopFile) });

      // 2) 主教学区 · 同一机位（斜视）
      await page.locator('[data-campus-district="teaching"]').click();
      await page.waitForTimeout(800);
      await page.locator('[data-campus-view="oblique"]').click();
      await page.waitForTimeout(1500);
      const fpsTeaching = await sampleFps(page);
      const rafTeaching = fpsTeaching.raf;
      const teachingContext = await collectContext(page, backend);
      const teachingFile = `ab-teaching-oblique-${backend}-1920x1080.png`;
      await page.screenshot({ path: path.join(outDir, teachingFile) });

      // 3) 主教学区俯视（补充对照）
      await page.locator('[data-campus-view="top"]').click();
      await page.waitForTimeout(1200);
      const teachingTopFile = `ab-teaching-top-${backend}-1920x1080.png`;
      await page.screenshot({ path: path.join(outDir, teachingTopFile) });

      const backendReport = {
        url,
        navDoneMs,
        readyWaitMs,
        firstScreenMs: Number(firstScreenMs.toFixed(1)),
        rafTop: Number(rafTop.toFixed(1)),
        rafTeaching: Number(rafTeaching.toFixed(1)),
        fpsTop,
        fpsTeaching,
        allTop: allTopContext,
        teachingOblique: teachingContext,
        tileFailures: [...new Set(tileFailures)],
        errors,
        files: [allTopFile, teachingFile, teachingTopFile],
      };
      (report.backends as Record<string, unknown>)[backend] = backendReport;
      console.log(`=== ${backend} ===`);
      console.log(
        JSON.stringify(
          {
            firstScreenMs: backendReport.firstScreenMs,
            rafTop: backendReport.rafTop,
            rafTeaching: backendReport.rafTeaching,
            fpsTop,
            fpsTeaching,
            tileFailures: [...new Set(tileFailures)].slice(0, 10),
            allTop: allTopContext,
            teachingOblique: teachingContext,
            errors: errors.slice(0, 5),
          },
          null,
          2,
        ),
      );
      await context.close();
    }

    writeFileSync(path.join(outDir, "ab_report.json"), `${JSON.stringify(report, null, 2)}\n`);
    console.log(`Wrote ${path.relative(root, path.join(outDir, "ab_report.json"))}`);
  } finally {
    if (browser) {
      await browser.close();
    }
    stopServer(server);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
