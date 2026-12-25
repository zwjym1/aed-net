import type { Locator, Page } from "@playwright/test";

import { clickStep, expect, openApp, test } from "./support";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function boxOf(locator: Locator, name: string): Promise<Rect> {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`${name} 未完成布局`);
  }
  return box;
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

async function assertPanelsDisjoint(page: Page): Promise<void> {
  const header = await boxOf(page.locator("header"), "header");
  const main = await boxOf(page.locator("main"), "main");
  const time = await boxOf(page.locator("#time"), "time");
  const aside = await boxOf(page.locator("aside"), "aside");
  const panels: Array<[string, Rect]> = [
    ["header", header],
    ["main", main],
    ["time", time],
    ["aside", aside],
  ];
  for (let i = 0; i < panels.length; i += 1) {
    for (let j = i + 1; j < panels.length; j += 1) {
      expect(
        overlaps(panels[i][1], panels[j][1]),
        `${panels[i][0]} 与 ${panels[j][0]} 不应重叠`,
      ).toBe(false);
    }
  }
}

test.describe("AED-Net 一镜到底界面层级与响应式", () => {
  test("首屏只有单画布与三步工作流，底部导演条已取消，30 秒演示与高级抽屉分居右上 / 右下", async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.protocol === "data:" || url.protocol === "blob:") {
        return;
      }
      if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
        externalRequests.push(request.url());
      }
    });

    await openApp(page);

    await expect(page.locator("canvas")).toHaveCount(1);
    for (const legacySelector of [
      "#story-screen",
      "#app-shell",
      "#open-engineer",
      "#blueprint-canvas",
      "#metrics-panel",
      "#preset-tabs",
      "#constraint-input",
      "#export-worklist",
      "#import-scene",
      "#boot-screen",
    ]) {
      await expect(page.locator(legacySelector)).toHaveCount(0);
    }

    // 取消常驻底部导演条（footer 移除）
    await expect(page.locator("footer")).toHaveCount(0);

    await expect(page.locator("header strong")).toContainText("AED-Net");
    await expect(page.locator("header select#campus")).toBeVisible();
    await expect(page.locator("nav button")).toHaveCount(3);
    await expect(page.locator('nav button[data-do="s1"]')).toContainText("查盲区");
    await expect(page.locator('nav button[data-do="s2"]')).toContainText("定方案");
    await expect(page.locator('nav button[data-do="s3"]')).toContainText("导出用");

    // 右上角 30 秒演示
    const viewport = page.viewportSize();
    expect(viewport).not.toBeNull();
    const demo = page.locator("#demo");
    await expect(demo).toContainText("30 秒演示");
    await expect(page.locator("header #demo")).toHaveCount(1);
    const demoScreenBox = await boxOf(demo, "demo");
    const headerBox = await boxOf(page.locator("header"), "header");
    // 相对关系：演示按钮位于 header 右半区、完整落在 header 内，而非写死像素阈值
    expect(demoScreenBox.x).toBeGreaterThan(headerBox.x + headerBox.width / 2);
    expect(demoScreenBox.x + demoScreenBox.width).toBeLessThanOrEqual(
      headerBox.x + headerBox.width,
    );
    expect(demoScreenBox.y).toBeGreaterThanOrEqual(headerBox.y);
    expect(demoScreenBox.y + demoScreenBox.height).toBeLessThanOrEqual(
      headerBox.y + headerBox.height,
    );

    // 右下角高级验证抽屉入口
    const expert = page.locator("#expert");
    await expect(expert).toContainText("计算依据与高级验证");
    await expect(page.locator("aside #expert")).toHaveCount(1);
    const expertBox = await boxOf(expert, "expert");
    // 相对关系：抽屉入口在视口右下象限、完整可见，而非写死像素阈值
    expect(expertBox.x).toBeGreaterThan(viewport!.width / 2);
    expect(expertBox.x + expertBox.width).toBeLessThanOrEqual(viewport!.width);
    expect(expertBox.y).toBeGreaterThan(viewport!.height / 2);
    expect(expertBox.y + expertBox.height).toBeLessThanOrEqual(viewport!.height);

    // 底部时段条含四时段 + 雨雪开关
    for (const label of ["早八上课", "午晚就餐", "傍晚运动", "深夜", "雨雪天"]) {
      await expect(page.locator("#time")).toContainText(label);
    }
    await expect(page.locator("#time button")).toHaveCount(5);
    await expect(page.locator("#time button.on")).toHaveCount(1);
    await expect(page.locator("aside button")).toHaveCount(4);

    expect(externalRequests).toEqual([]);
  });

  test("桌面 1920×1080 / 1440×900 与移动 390×844：操作卡、时段条、导航互不遮挡", async ({
    page,
  }) => {
    await openApp(page);
    await assertPanelsDisjoint(page);

    const viewport = page.viewportSize();
    if (viewport && viewport.width > 1200) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForTimeout(500);
      await assertPanelsDisjoint(page);
      await expect(page.locator("#demo")).toBeVisible();
      await expect(page.locator("#expert")).toBeVisible();
    }

    // 小屏：操作卡在底部时段条上方，高级抽屉在操作卡右上方，均不越界
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(500);
    await expect(page.locator("header")).toBeVisible();
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("#time")).toBeVisible();
    await expect(page.locator("aside")).toBeVisible();
    await expect(page.locator("footer")).toHaveCount(0);
    await assertPanelsDisjoint(page);

    const mobileViewport = page.viewportSize()!;
    const header = await boxOf(page.locator("header"), "header");
    const main = await boxOf(page.locator("main"), "main");
    const time = await boxOf(page.locator("#time"), "time");
    const aside = await boxOf(page.locator("aside"), "aside");
    for (const [name, rect] of [
      ["header", header],
      ["main", main],
      ["time", time],
      ["aside", aside],
    ] as Array<[string, Rect]>) {
      expect(rect.x, `${name} 不应超出左边界`).toBeGreaterThanOrEqual(0);
      expect(rect.y, `${name} 不应超出上边界`).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width, `${name} 不应超出右边界`).toBeLessThanOrEqual(mobileViewport.width);
      expect(rect.y + rect.height, `${name} 不应超出下边界`).toBeLessThanOrEqual(mobileViewport.height);
    }
    expect(main.y, "操作卡不应压住顶栏").toBeGreaterThan(header.y + header.height);
    expect(time.y, "时段条应位于底部且不压住操作卡").toBeGreaterThan(main.y);
    expect(aside.y + aside.height, "抽屉入口应位于操作卡上方").toBeLessThanOrEqual(main.y);
  });

  test("三步导航与高级抽屉互斥，场景选择与时段条常驻", async ({ page }) => {
    await openApp(page);

    await clickStep(page, 2);
    await expect(page.locator('nav button[data-do="s2"]')).toHaveClass(/\bon\b/);
    await expect(page.locator('nav button[data-do="s1"]')).not.toHaveClass(/\bon\b/);
    await expect(page.locator("#campus")).toBeVisible();
    await expect(page.locator("#time")).toBeVisible();
    await expect(page.locator("#demo")).toBeVisible();
    await expect(page.locator("#expert")).toBeVisible();

    await clickStep(page, 3);
    await expect(page.locator('nav button[data-do="s3"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main h2").first()).toHaveText("后勤立项 · 布点建议单");

    // 打开抽屉：步骤高亮全部让位，标题变为计算依据
    await page.locator("#expert").dispatchEvent("click");
    await expect(page.locator("main h2")).toHaveText("计算依据与高级验证");
    await expect(page.locator("nav button.on")).toHaveCount(0);
    await expect(page.locator("#campus")).toBeVisible();
    await expect(page.locator("#time")).toBeVisible();

    // 点击步骤按钮即退出抽屉并切到对应步骤
    await clickStep(page, 1);
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator('nav button[data-do="s1"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main")).not.toContainText("计算依据与高级验证");
  });

  test("右上角 30 秒演示：进入演示态、自动推进场景与再次点击停止", async ({ page }) => {
    await openApp(page);
    await expect(page.locator('#time button[data-do="morning"]')).toHaveClass(/\bon\b/);

    const demo = page.locator("#demo");
    await expect(demo).toContainText("30 秒演示");
    await demo.dispatchEvent("click");
    await expect(demo).toHaveClass(/\bon\b/);
    await expect(demo).toContainText(/退出演示 · \d+ 秒/);
    await expect(page.locator("main")).toContainText("模拟演示 · 不改变台账");

    await expect
      .poll(async () => page.locator("#time button.on").getAttribute("data-do"), {
        timeout: 20_000,
      })
      .not.toBe("morning");

    await demo.dispatchEvent("click");
    await expect(demo).not.toHaveClass(/\bon\b/);
    await expect(demo).toContainText("30 秒演示");
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator('#time button[data-do="morning"]')).toHaveClass(/\bon\b/);
  });
});
