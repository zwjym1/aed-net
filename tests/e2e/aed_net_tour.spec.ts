import type { Page } from "@playwright/test";

import { expect, openApp, test } from "./support";

const SEEN_KEY = "aed-net.onboarding-guide.v1";
const STEP1 = "先看四分钟取机覆盖人数，切换时段查盲区。点一栋楼，核对模拟路线与往返秒数。";
const STEP2 = "第 2 步定方案：0 元挪宿管站，或按目标反推分批升级与采购。";
const STEP3 = "第 3 步导出用：下载建议单和取机卡规划稿，现场核验后再张贴。";

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const rectOf = (page: Page, selector: string): Promise<Rect> =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`missing ${sel}`);
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, selector);

const overlaps = (a: Rect, b: Rect) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function assertHoleCovers(page: Page, selector: string): Promise<void> {
  const hole = await rectOf(page, ".tour-hole");
  const target = await rectOf(page, selector);
  expect(hole.left).toBeLessThanOrEqual(target.left);
  expect(hole.top).toBeLessThanOrEqual(target.top);
  expect(hole.right).toBeGreaterThanOrEqual(target.right);
  expect(hole.bottom).toBeGreaterThanOrEqual(target.bottom);
}

async function assertCardSafe(page: Page): Promise<void> {
  const viewport = page.viewportSize()!;
  const card = await rectOf(page, ".tour-card");
  expect(card.left).toBeGreaterThanOrEqual(0);
  expect(card.top).toBeGreaterThanOrEqual(0);
  expect(card.right).toBeLessThanOrEqual(viewport.width);
  expect(card.bottom).toBeLessThanOrEqual(viewport.height);
  const overflow = await page.evaluate(() => {
    const el = document.querySelector(".tour-card")!;
    return el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
  });
  expect(overflow).toBe(false);
  for (const selector of ["header", "main", "#coverage-hud", "#time", "aside"]) {
    const target = await rectOf(page, selector);
    expect(overlaps(card, target), `引导卡不应遮挡关键操作区 ${selector}`).toBe(false);
  }
  const metrics = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    scrollH: document.documentElement.scrollHeight,
  }));
  expect(metrics.scrollW).toBeLessThanOrEqual(viewport.width);
  expect(metrics.scrollH).toBeLessThanOrEqual(viewport.height);
}

test("三步聚光灯引导：首次出现、可跳过、刷新不再出现、? 教程可重开且 Esc 关闭", async ({ page }) => {
  await openApp(page, { tour: true });
  await expect(page.locator(".tour-layer")).toBeVisible();
  await expect(page.locator(".tour-text")).toHaveText(STEP1);
  await expect(page.locator(".tour-step-label")).toHaveText("第 1 / 3 步");
  await expect(page.locator(".tour-skip")).toHaveText("跳过");
  await expect(page.locator(".tour-prev")).toBeDisabled();
  await expect(page.locator(".tour-next")).toHaveText("下一步");
  await assertHoleCovers(page, "main");
  await assertCardSafe(page);

  await page.locator(".tour-next").click();
  await expect(page.locator(".tour-text")).toHaveText(STEP2);
  await expect(page.locator(".tour-step-label")).toHaveText("第 2 / 3 步");
  await expect(page.locator(".tour-prev")).toBeEnabled();
  await assertHoleCovers(page, 'nav button[data-do="s2"]');
  await assertCardSafe(page);

  await page.locator(".tour-prev").click();
  await expect(page.locator(".tour-text")).toHaveText(STEP1);
  await page.locator(".tour-next").click();
  await page.locator(".tour-next").click();
  await expect(page.locator(".tour-text")).toHaveText(STEP3);
  await expect(page.locator(".tour-next")).toHaveText("开始");
  await assertHoleCovers(page, 'nav button[data-do="s3"]');
  await assertCardSafe(page);

  const original = page.viewportSize()!;
  await page.setViewportSize({ width: original.width - 120, height: original.height - 60 });
  await expect.poll(async () => {
    const hole = await rectOf(page, ".tour-hole");
    const target = await rectOf(page, 'nav button[data-do="s3"]');
    return (
      hole.left <= target.left &&
      hole.top <= target.top &&
      hole.right >= target.right &&
      hole.bottom >= target.bottom
    );
  }).toBe(true);
  await assertCardSafe(page);
  await page.setViewportSize(original);
  await expect.poll(async () => {
    const hole = await rectOf(page, ".tour-hole");
    const target = await rectOf(page, 'nav button[data-do="s3"]');
    return (
      hole.left <= target.left &&
      hole.top <= target.top &&
      hole.right >= target.right &&
      hole.bottom >= target.bottom
    );
  }).toBe(true);

  await page.locator(".tour-skip").click();
  await expect(page.locator(".tour-layer")).toHaveCount(0);
  await expect(page.locator(".tour-hole")).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), SEEN_KEY)).toBe("1");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
  await page.waitForTimeout(700);
  await expect(page.locator(".tour-layer")).toHaveCount(0);

  await page.locator("#tour-help").click();
  await expect(page.locator(".tour-layer")).toBeVisible();
  await expect(page.locator(".tour-text")).toHaveText(STEP1);
  await page.keyboard.press("Escape");
  await expect(page.locator(".tour-layer")).toHaveCount(0);
  await expect(page.locator(".tour-hole")).toHaveCount(0);
  await expect(page.locator(".tour-card")).toHaveCount(0);

  await page.locator("#tour-help").click();
  await expect(page.locator(".tour-layer")).toBeVisible();
  await page.locator(".tour-next").click();
  await page.locator(".tour-next").click();
  await expect(page.locator(".tour-next")).toHaveText("开始");
  await page.locator(".tour-next").click();
  await expect(page.locator(".tour-layer")).toHaveCount(0);
  await expect(page.locator(".tour-hole")).toHaveCount(0);
});
