import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

import type { AedPresetPayload } from "../src/types/aed";
import { buildSiteLayout } from "../src/ui/blueprintLayout";
import { designTokens } from "../src/ui/designTokens";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots");
const payload = JSON.parse(
  readFileSync(path.join(root, "data", "aed_net_presets_payload.json"), "utf8"),
) as AedPresetPayload;

const PORT = 4174;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const VIEWPORTS = [
  { name: "1920x1080", width: 1920, height: 1080 },
  { name: "1440x900", width: 1440, height: 900 },
] as const;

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
      execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      // 进程可能已退出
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
      // 服务尚未就绪
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Vite dev server not ready at ${BASE_URL}`);
}

async function settle(page: Page, extraMs = 600): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  await page.waitForTimeout(extraMs);
}

async function nodeClientPoint(
  page: Page,
  presetId: string,
  nodeId: string,
): Promise<{ x: number; y: number }> {
  const preset = payload.presets.find((item) => item.presetId === presetId);
  if (!preset) {
    throw new Error(`Unknown preset ${presetId}`);
  }
  const node = preset.nodes.find((item) => item.nodeId === nodeId);
  if (!node) {
    throw new Error(`Unknown node ${nodeId}`);
  }
  const layout = buildSiteLayout(preset);
  const shell = await page.locator("#canvas-shell").boundingBox();
  const canvas = await page.locator("#blueprint-canvas").boundingBox();
  if (!shell || !canvas) {
    throw new Error("Canvas not laid out");
  }
  const pad = designTokens.canvas.fitPaddingPx;
  const bounds = layout.viewBounds;
  const worldWidth = Math.max(1e-6, bounds.maxX - bounds.minX);
  const worldHeight = Math.max(1e-6, bounds.maxY - bounds.minY);
  const scale = Math.min(
    Math.max(1, shell.width - pad * 2) / worldWidth,
    Math.max(1, shell.height - pad * 2) / worldHeight,
  );
  const panX = (shell.width - worldWidth * scale) / 2 - bounds.minX * scale;
  const panY = (shell.height - worldHeight * scale) / 2 - bounds.minY * scale;
  return {
    x: canvas.x + (node.x * scale + panX) * (canvas.width / shell.width),
    y: canvas.y + (node.y * scale + panY) * (canvas.height / shell.height),
  };
}

async function captureViewport(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  viewport: (typeof VIEWPORTS)[number],
): Promise<string[]> {
  const written: string[] = [];
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  await page.goto(BASE_URL);
  await page.locator("#metric-optimal3d").waitFor();
  await page.waitForFunction(
    () => document.querySelector("#metric-optimal3d")?.textContent === "86.24%",
  );
  await settle(page);

  const shot = async (stage: string): Promise<void> => {
    const file = `${stage}-${viewport.name}.png`;
    await page.screenshot({ path: path.join(outDir, file) });
    written.push(file);
  };

  // 阶段 1：2D 假象（2D 100.00% 与全绿画布）
  await page.locator('#mode-switch [data-mode="2d"]').click();
  await settle(page);
  await shot("01_2d-falsehood");

  // 阶段 2：3D 真实（基线 51.53% 与离散 4 档）
  await page.locator('#mode-switch [data-mode="3d"]').click();
  await settle(page);
  await shot("02_3d-real");

  // 阶段 3：拖拽重算（A1 拖至 PG_X60_Y55，磁吸预览 77.06%）
  const cardBox = await page.locator('.aed-card[data-slot="0"]').boundingBox();
  if (!cardBox) {
    throw new Error("AED card not visible");
  }
  const target = await nodeClientPoint(page, "preset_1", "PG_X60_Y55");
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await page.waitForFunction(
    () => document.querySelector("#metric-current3d")?.textContent === "77.06%",
  );
  await page.waitForTimeout(320);
  await shot("03_drag-recalc");

  // 阶段 4：最优对照（松手落位，最优虚影与右栏对照恢复实线）
  await page.mouse.up();
  await page.waitForFunction(
    () => document.querySelector("#metric-current3d")?.textContent === "77.06%",
  );
  await settle(page, 760);
  await shot("04_optimal-compare");

  await context.close();
  return written;
}

async function main(): Promise<void> {
  mkdirSync(outDir, { recursive: true });
  const server = startServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    await waitForServer();
    browser = await chromium.launch({ headless: true });
    const files: string[] = [];
    for (const viewport of VIEWPORTS) {
      files.push(...(await captureViewport(browser, viewport)));
    }
    console.log(`verify_shots ready (${files.length} files):`);
    for (const file of files) {
      console.log(`  ${file}`);
    }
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
