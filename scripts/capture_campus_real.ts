import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots");
const PORT = 4176;
const boundaryShots = process.argv.includes("--boundary");
const BASE_URL = `http://127.0.0.1:${boundaryShots ? 5186 : PORT}`;

function startServer(): ChildProcess {
  return spawn(
    "npx",
    [
      "vite",
      ...(process.argv.includes("--production") ? ["preview", "--bypass-lock"] : ["--bypass-lock"]),
      "--host",
      "127.0.0.1",
      "--port",
      String(PORT),
      "--strictPort",
    ],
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
  const server = boundaryShots ? null : startServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    await waitForServer();
    browser = await chromium.launch({headless:true,channel:'chromium',args:['--enable-gpu','--ignore-gpu-blocklist','--use-angle=d3d11']});
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    if (!boundaryShots) {
      page.on('pageerror', error=>console.error(error));
      page.on('console', msg=>{if(msg.type()==='error')console.error(msg.text())});
      await page.goto(BASE_URL);
      const snap=async (name:string)=>{
        await page.locator('canvas[data-ready=true]').waitFor({timeout:15000});
        const stats=await page.locator('canvas').evaluate(c=>{const gl=c.getContext('webgl2')!,ext=gl.getExtension('WEBGL_debug_renderer_info');return {calls:c.dataset.calls, gpu:ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}});
        console.log(name,stats,'FPS', (await measureRafFps(page,2000)).toFixed(1));
        await page.screenshot({path:path.join(outDir,`verify_${name}.png`)});
      };
      const click=(key:string)=>page.locator(`[data-do="${key}"]`).first().click();
      await snap('01_step1_day_overview');
      await page.locator('button[data-do^="b:"]').first().click();
      await snap('02_dual_route_slope_crowd');
      await click('s2');await click('night');await click('f2');await click('solve');
      await snap('03_step2_night_24h_dispatch');
      await click('morning');await click('s3');
      await snap('04_step3_export_preview');
      return;
    }
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("console", (message) => {
      if (message.type() === "error") {
        errors.push(message.text());
      }
    });

    if (boundaryShots) {
      // 在独立页面挂载原生 Three 校区，避免沙盘首页的其他渲染器占用 GPU。
      await page.route(`${BASE_URL}/campus-boundary.html`, route => route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><meta charset="utf-8"><div id="campus-real-view"></div>
          <script type="module">
            import '/src/ui/styles.css';
            import { initCampusRealView } from '/src/ui/campusRealView.ts';
            initCampusRealView(document.getElementById('campus-real-view'));
          </script>`,
      }));
    }
    await page.goto(`${BASE_URL}/${boundaryShots ? 'campus-boundary.html' : ''}#campus`);
    try {
      await waitReady(page);
    } catch (failure) {
      console.error(errors.slice(0, 3));
      throw failure;
    }
    const summary = await readSummary(page);
    if (boundaryShots) {
      for (const view of ["top", "oblique", "people"]) {
        if (view === "people") await page.locator("#campus-detail").selectOption("people");
        if (view === "oblique") {
          await page.locator("#campus-heat-toggle").click();
          await page.keyboard.press("2");
          await page.waitForTimeout(2000);
        }
        const host = page.locator('#campus-3d-host');
        await page.locator('#campus-3d-host[data-cached="true"]').waitFor({ timeout: 8000 });
        const fps = await measureRafFps(page);
        console.log(view, fps.toFixed(1), await host.evaluate(el => ({
          calls: el.dataset.drawCalls, alternateCalls: el.dataset.alternateCalls,
          scale: el.dataset.resolutionScale, particles: el.dataset.particles,
        })));
        const file = path.join(outDir, `changqing-fit-${view}-1920x1080.png`);
        await page.screenshot({ path: file });
        console.log(file);
      }
      console.log({ summary, errors });
      if (errors.length || summary.buildings !== "75") throw new Error("校界场景检查失败");
      return;
    }
    const rafFpsTop = await measureRafFps(page);

    const topFile = "campus-real-top-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, topFile) });

    const metrics = () =>
      page.locator("#campus-3d-host").evaluate((el) => ({
        firstFrameMs: el.dataset.firstFrameMs,
        nextFrameMs: el.dataset.nextFrameMs,
        calls: Math.max(Number(el.dataset.drawCalls), Number(el.dataset.alternateCalls ?? 0)),
        triangles: el.dataset.triangles,
        danger: el.dataset.dangerCount,
        fps: el.dataset.fps,
        scale: el.dataset.resolutionScale,
        cached: el.dataset.cached,
        mode: el.dataset.visualMode,
      }));
    const realistic = await metrics();
    await page.keyboard.press("t");
    const transitionFps = await measureRafFps(page, 700);
    await page.locator('#campus-3d-host[data-mix="1.000"]').waitFor({ timeout: 8000 });
    const tacticalFps = await measureRafFps(page);
    await page.screenshot({ path: path.join(outDir, "campus-tactical-top.png") });
    console.log({ realistic, tactical: await metrics(), tacticalFps, transitionFps });
    await page.keyboard.press("t");
    await page.locator('#campus-3d-host[data-mix="0.000"]').waitFor({ timeout: 8000 });
    for (const kind of ["gate", "aed"]) {
      await page.locator("#campus-detail").selectOption(kind);
      await page.waitForTimeout(900);
      await page.screenshot({ path: path.join(outDir, `campus-detail-${kind}.png`) });
      console.log(kind, await metrics());
    }
    await page.keyboard.press("1");
    await page.keyboard.press("e");
    await page.locator('#campus-3d-host[data-exploded="true"]').waitFor({ timeout: 8000 });
    await page.screenshot({ path: path.join(outDir, "campus-hero.png") });
    await page.keyboard.press("e");
    await page.locator("#campus-plan").click();
    await page.locator('#campus-plan[aria-pressed="true"]').waitFor();
    await page.keyboard.press("2");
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
    await page.keyboard.press("3");
    const movingFps = await measureRafFps(page);
    console.log({ movingFps, street: await metrics() });
    if (process.argv.includes("--profile-route")) {
      const segments = await page.evaluate(async () => {
        const canvas = document.querySelector<HTMLCanvasElement>(".campus-3d-canvas")!;
        const samples: number[] = [];
        const scales: number[] = [];
        const scaleSamples: number[] = [];
        const start = performance.now();
        let last = start;
        let progress = Number(canvas.dataset.routeProgress);
        for (const end of [0.3, 0.5, 0.7, 0.9, 0.99]) {
          let frames = 0;
          while (progress < end && performance.now() - start < 25000) {
            await new Promise(requestAnimationFrame);
            scaleSamples.push(Number(document.querySelector("#campus-3d-host")?.getAttribute("data-resolution-scale")));
            const next = Number(canvas.dataset.routeProgress);
            if (next < progress) throw new Error("跟跑采样提前回绕");
            frames++;
            progress = next;
          }
          if (!frames || progress < end) throw new Error("跟跑采样未覆盖目标路段");
          const now = performance.now();
          samples.push(Math.round((frames * 1000) / (now - last)));
          scales.push(canvas.width / canvas.clientWidth);
          last = now;
        }
        const sortedScales = scaleSamples.slice().sort((a, b) => a - b);
        return {
          samples,
          scales,
          scaleMin: sortedScales[0],
          scaleMedian: sortedScales[Math.floor(sortedScales.length / 2)],
          scaleMax: sortedScales.at(-1),
          progress,
          elapsed: last - start,
        };
      });
      console.log({ segments });
    }
    await page.waitForTimeout(500);
    await page.evaluate(`(() => {
      const el = document.querySelector("#campus-route-scrub");
      if (el) {
        el.value = "30";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })()`);
    await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    const movingFile = "campus-real-moving.png";
    await page.screenshot({ path: path.join(outDir, movingFile) });
    const routeInfo = {
      title: (await page.locator("#campus-route-title").textContent()) ?? "",
      meta: (await page.locator("#campus-route-meta").textContent()) ?? "",
      progress: (await page.locator(".campus-3d-canvas").getAttribute("data-route-progress")) ?? "",
    };
    const rafFpsGround = await measureRafFps(page);
    const groundFile = movingFile;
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

    await page.keyboard.press("1");
    await page.locator("#campus-test").click();
    await page.locator("#campus-ecg canvas").waitFor({ timeout: 8000 });
    await page.screenshot({ path: path.join(outDir, "campus-ecg.png") });
    // 验证首屏第三个入口
    const storyPage = await context.newPage();
    await storyPage.goto(`${BASE_URL}/#classic`);
    await storyPage.locator("#open-campus-real").waitFor({ timeout: 30_000 });
    await storyPage.locator("#open-campus-real").click();
    await waitReady(storyPage);
    const storyEntryOk = await storyPage.locator('#campus-real-view[data-ready="true"]').isVisible();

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
          files: [
            topFile,
            obliqueFile,
            cardFile,
            eveningFile,
            nightFile,
            movingFile,
            groundDoorFile,
            groundStairsFile,
          ],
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
    if (server) stopServer(server);
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
