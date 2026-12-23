import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, type Page } from "@playwright/test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "verify_shots");
const PORT = 4175;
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

async function readPanel(page: Page): Promise<Record<string, string>> {
  await page.locator("#cr-robust-night").waitFor({ timeout: 30_000 });
  return {
    traditionalNight: (await page.locator("#cr-traditional-night").textContent()) ?? "",
    robustNight: (await page.locator("#cr-robust-night").textContent()) ?? "",
    traditionalComposite: (await page.locator("#cr-traditional-composite").textContent()) ?? "",
    robustComposite: (await page.locator("#cr-robust-composite").textContent()) ?? "",
    weatherClear: (await page.locator("#cr-weather-clear").getAttribute("aria-pressed")) ?? "",
    weatherRain: (await page.locator("#cr-weather-rain").getAttribute("aria-pressed")) ?? "",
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
    await page.goto(BASE_URL);
    await page.locator("#campus-risk").waitFor({ timeout: 30_000 });
    await page.locator("#campus-risk").click();
    const clearValues = await readPanel(page);
    await page.waitForTimeout(400);
    const clearFile = "campus-risk-conclusions-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, clearFile) });

    await page.locator("#cr-weather-rain").click();
    await page.locator('#cr-weather-rain[aria-pressed="true"]').waitFor({ timeout: 30_000 });
    const rainValues = await readPanel(page);
    await page.waitForTimeout(400);
    const rainFile = "campus-risk-rain-toggle-1920x1080.png";
    await page.screenshot({ path: path.join(outDir, rainFile) });

    // 同时验证定稿首屏旁的入口可用
    const storyPage = await context.newPage();
    await storyPage.goto(`${BASE_URL}/#classic`);
    await storyPage.locator("#open-campus-risk").waitFor({ timeout: 30_000 });
    await storyPage.locator("#open-campus-risk").click();
    const storyValues = await readPanel(storyPage);
    await storyPage.waitForTimeout(300);
    const storyFile = "campus-risk-story-entry-1920x1080.png";
    await storyPage.screenshot({ path: path.join(outDir, storyFile) });

    console.log(
      JSON.stringify(
        { clearValues, rainValues, storyValues, files: [clearFile, rainFile, storyFile] },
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
