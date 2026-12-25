import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { test as base, expect, type Page } from "@playwright/test";

/**
 * WebKit 会在控制台把 WebGL 驱动诊断（Three.js 数据纹理上传时的
 * FLIP_Y / PREMULTIPLY_ALPHA 提示）记为 error；Chromium 对同一条信息记为 warning。
 * 该提示来自锁定渲染文件与浏览器驱动，不是应用 JS 错误，仅对此条做白名单过滤。
 */
const IGNORABLE_CONSOLE_ERROR_PATTERNS = [
  /^WebGL: INVALID_OPERATION: texImage3D: FLIP_Y or PREMULTIPLY_ALPHA isn't allowed for uploading 3D textures$/,
];

type GuardFixtures = { consoleGuard: void };

export const test = base.extend<GuardFixtures>({
  consoleGuard: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (message) => {
        if (message.type() !== "error") {
          return;
        }
        const text = message.text();
        if (IGNORABLE_CONSOLE_ERROR_PATTERNS.some((pattern) => pattern.test(text))) {
          return;
        }
        errors.push(`console.error: ${text}`);
      });
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      await use();
      expect(errors, "页面控制台必须零 error").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export async function openApp(
  page: Page,
  options: { animate?: boolean; tour?: boolean; disableWebGL?: boolean; rafEveryMs?: number } = {},
): Promise<void> {
  if (options.disableWebGL) {
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        type: string,
        ...args: unknown[]
      ) {
        if (/^(webgl|webgl2|experimental-webgl)$/i.test(type)) {
          return null;
        }
        return (original as (...params: unknown[]) => unknown).call(this, type, ...args);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
  }
  if (!options.tour) {
    // 除引导专项用例外，默认标记已看过教程，避免首访遮罩干扰既有工作流用例。
    await page.addInitScript((key) => {
      try {
        localStorage.setItem(key, "1");
      } catch {
        // 隐私模式下不可写，忽略
      }
    }, "aed-net.onboarding-guide.v1");
  }
  if (!options.animate) {
    // 非 3D 渲染专项用例只验证交互与 DOM 口径：把后台 rAF 渲染限到约 2.5fps（可按用例调低），
    // 避免无头软件光栅化持续占满 CPU 拖慢点击与渲染，真实帧率仍由 campus_real 用例覆盖。
    await page.addInitScript((intervalMs) => {
      const nativeRaf = window.requestAnimationFrame.bind(window);
      let nextSlot = 0;
      window.requestAnimationFrame = (callback) => {
        const now = performance.now();
        const delay = Math.max(0, nextSlot - now);
        nextSlot = now + delay + intervalMs;
        return window.setTimeout(() => nativeRaf(callback), delay);
      };
    }, options.rafEveryMs ?? 400);
  }
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.locator("canvas")).toBeVisible();
  await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
}

export async function waitCanvasReady(page: Page, timeout = 30_000): Promise<void> {
  await page.locator('canvas[data-ready="true"]').waitFor({ timeout });
}

export async function selectPreset(
  page: Page,
  index: number,
  expectedText: string,
): Promise<void> {
  await page.locator("#campus").evaluate((el, value) => {
    const select = el as HTMLSelectElement;
    select.selectedIndex = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, index);
  await expect(page.locator("main")).toContainText(expectedText);
}

export async function clickStep(page: Page, step: 1 | 2 | 3): Promise<void> {
  await page.locator(`nav button[data-do="s${step}"]`).dispatchEvent("click");
}

export async function clickPeriod(
  page: Page,
  period: "morning" | "meal" | "evening" | "night",
): Promise<void> {
  await page.locator(`#time button[data-do="${period}"]`).dispatchEvent("click");
}

export async function openDrawer(page: Page): Promise<void> {
  await page.locator("#expert").dispatchEvent("click");
  await expect(page.locator("main h2")).toHaveText("计算依据与高级验证");
}

export async function closeDrawer(page: Page): Promise<void> {
  await page.locator('main button[data-do="close"]').dispatchEvent("click");
}

export async function setInput(page: Page, selector: string, value: string): Promise<void> {
  await page.locator(selector).evaluate((el, next) => {
    const input = el as HTMLInputElement;
    input.value = next;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

export async function selectByLabel(page: Page, label: string): Promise<void> {
  await page.locator("#building").evaluate((el, text) => {
    const select = el as HTMLSelectElement;
    const option = Array.from(select.options).find((item) => item.textContent === text);
    if (!option) {
      throw new Error(`找不到楼宇选项：${text}`);
    }
    select.value = option.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, label);
}

export async function selectByValue(page: Page, selector: string, value: string): Promise<void> {
  await page.locator(selector).evaluate((el, next) => {
    const select = el as HTMLSelectElement;
    select.value = next;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

export async function readDownloadText(
  download: import("@playwright/test").Download,
): Promise<string> {
  const filePath = await download.path();
  if (!filePath) {
    throw new Error("下载文件没有落盘路径");
  }
  return readFile(filePath, "utf8");
}

export async function readDownloadBuffer(
  download: import("@playwright/test").Download,
): Promise<Buffer> {
  const filePath = await download.path();
  if (!filePath) {
    throw new Error("下载文件没有落盘路径");
  }
  return readFile(filePath);
}

export function dataFile(relative: string): string {
  return fileURLToPath(new URL(`../../data/${relative}`, import.meta.url));
}

/**
 * 在页面上下文挂载同一份内核（Vite dev server 提供的 kernel 模块），
 * 用于把界面展示的净增人数、重叠比例、预算方案与内核返回值逐项对照。
 */
export async function installKernel(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const paths = {
      workflow: "/src/app/dispatchWorkflow.ts",
      campus: "/src/data/changqingCampus.ts",
      raw: "/data/campus_qilu_changqing.geojson?raw",
    };
    const workflow: any = await import(/* @vite-ignore */ paths.workflow);
    const campus: any = await import(/* @vite-ignore */ paths.campus);
    const rawModule: any = await import(/* @vite-ignore */ paths.raw);
    const { graph } = campus.changqingCampus(rawModule.default as string);
    (window as unknown as { __e2eKernel?: unknown }).__e2eKernel = {
      graph,
      Dispatch: workflow.Dispatch,
      kernel: new workflow.Dispatch(graph),
    };
  });
}
