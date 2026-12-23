import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots");
const PORT = 4176;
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
  await page.waitForTimeout(2600);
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

async function readSummary(page: Page): Promise<Record<string, string>> {
  const host = page.locator("#campus-3d-host");
  const canvas = page.locator(".campus-3d-canvas");
  return {
    statement: (await page.locator("#campus-mc-statement").textContent()) ?? "",
    traditionalMissed: (await page.locator("#campus-mc-traditional-missed").textContent()) ?? "",
    robustMissed: (await page.locator("#campus-mc-robust-missed").textContent()) ?? "",
    traditionalRate: (await page.locator("#campus-mc-traditional-rate").textContent()) ?? "",
    robustRate: (await page.locator("#campus-mc-robust-rate").textContent()) ?? "",
    fpsBadge: (await page.locator("#campus-fps").textContent()) ?? "",
    hostFps: (await host.getAttribute("data-fps")) ?? "",
    canvasFps: (await canvas.getAttribute("data-fps")) ?? "",
    buildings: (await canvas.getAttribute("data-buildings")) ?? "",
    candidates: (await canvas.getAttribute("data-candidates")) ?? "",
    probeBuilding: (await host.getAttribute("data-probe-building")) ?? "",
  };
}

async function clickProbeBuilding(page: Page): Promise<void> {
  const host = page.locator("#campus-3d-host");
  const canvas = page.locator(".campus-3d-canvas");
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error("3D canvas not laid out");
  }
  const x = Number(await host.getAttribute("data-probe-x"));
  const y = Number(await host.getAttribute("data-probe-y"));
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error("Probe building coordinates unavailable");
  }
  await page.mouse.click(box.x + x, box.y + y);
  await page.locator("#campus-building-card[data-building-id]").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(350);
}

async function readCard(page: Page): Promise<Record<string, string>> {
  return {
    name: (await page.locator("#crv-card-name").textContent()) ?? "",
    stair: (await page.locator("#crv-card-stair").textContent()) ?? "",
    elevator: (await page.locator("#crv-card-elevator").textContent()) ?? "",
    response: (await page.locator("#crv-card-response").textContent()) ?? "",
    night: (await page.locator("#crv-card-night").textContent()) ?? "",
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
    const summary = await readSummary(page);
    const rafFpsTop = await measureRafFps(page);

    const topFile = "campus-real-top-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, topFile) });

    await page.locator('[data-campus-view="oblique"]').click();
    await page.waitForTimeout(700);
    const rafFpsOblique = await measureRafFps(page);
    const obliqueFile = "campus-real-oblique-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, obliqueFile) });

    await clickProbeBuilding(page);
    const card = await readCard(page);
    const cardFile = "campus-real-card-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, cardFile) });

    await page.locator("#campus-card-close").click();
    await page.locator('[data-campus-period="evening"]').click();
    await page.waitForTimeout(600);
    const eveningFile = "campus-real-heat-evening-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, eveningFile) });

    await page.locator('[data-campus-period="night"]').click();
    await page.waitForTimeout(600);
    const nightFile = "campus-real-heat-night-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, nightFile) });

    await page.locator('[data-campus-period="morning"]').click();
    await page.locator('[data-campus-view="ground"]').click();
    await page.waitForTimeout(500);
    await page.evaluate(`(() => {
      const el = document.querySelector("#campus-route-scrub");
      if (el) {
        el.value = "30";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await page.waitForTimeout(500);
    const groundFile = "campus-real-ground-route-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, groundFile) });
    const routeInfo = {
      title: (await page.locator("#campus-route-title").textContent()) ?? "",
      meta: (await page.locator("#campus-route-meta").textContent()) ?? "",
      progress: (await page.locator(".campus-3d-canvas").getAttribute("data-route-progress")) ?? "",
    };
    const rafFpsGround = await measureRafFps(page);
    await page.evaluate(`(() => {
      const el = document.querySelector("#campus-route-scrub");
      if (el) {
        el.value = "72";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await page.waitForTimeout(500);
    const groundDoorFile = "campus-real-ground-door-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, groundDoorFile) });
    const routeDoorInfo = {
      progress: (await page.locator(".campus-3d-canvas").getAttribute("data-route-progress")) ?? "",
    };
    await page.evaluate(`(() => {
      const el = document.querySelector("#campus-route-scrub");
      if (el) {
        el.value = "91";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await page.waitForTimeout(500);
    const groundStairsFile = "campus-real-ground-stairs-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, groundStairsFile) });
    const routeStairsInfo = {
      progress: (await page.locator(".campus-3d-canvas").getAttribute("data-route-progress")) ?? "",
    };
    const finalFpsBadge = (await page.locator("#campus-fps").textContent()) ?? "";

    // 验证首屏第三个入口
    const storyPage = await context.newPage();
    await storyPage.goto(`${BASE_URL}/#classic`);
    await storyPage.locator("#open-campus-real").waitFor({ timeout: 30_000 });
    await storyPage.locator("#open-campus-real").click();
    await waitReady(storyPage);
    const storyEntryOk = await storyPage
      .locator('#campus-real-view[data-ready="true"]')
      .isVisible();

    console.log(
      JSON.stringify(
        {
          summary,
          card,
          routeInfo,
          routeDoorInfo,
          routeStairsInfo,
          storyEntryOk,
          fps: {
            badgeInitial: summary.fpsBadge,
            badgeFinal: finalFpsBadge,
            rafTop: Number(rafFpsTop.toFixed(1)),
            rafOblique: Number(rafFpsOblique.toFixed(1)),
            rafGround: Number(rafFpsGround.toFixed(1)),
          },
          errors,
          files: [topFile, obliqueFile, cardFile, eveningFile, nightFile, groundFile, groundDoorFile, groundStairsFile],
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
  process.exitCode = 1;
});
