import {
  clickStep,
  expect,
  openApp,
  readDownloadText,
  test,
} from "./support";

test.describe("界面统计口径与打印布局回归", () => {
  test("校界裁剪口径：界面统计与导出使用校内 50 栋现役楼，不混用原图 169 栋", async ({
    page,
  }) => {
    await openApp(page);

    await expect(page.locator("main .metric")).toContainText("/ 50 栋能取回");
    await expect(page.locator("main")).not.toContainText("169");
    await expect(page.locator("#building option")).toHaveCount(51);

    await clickStep(page, 3);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="md"]').dispatchEvent("click"),
    ]);
    const report = await readDownloadText(download);
    expect(report).toContain("| 时段 | 现状四分钟内可取回楼数 | 方案四分钟内可取回楼数 | 现役楼宇数 |");
    expect(report).toContain("| 08:00–11:30 | 4 | 4 | 50 |");
    expect(report).toContain("| 22:30–06:30 | 0 | 0 | 50 |");
    expect(report).not.toContain("169");
  });

  test("打印样式：取机指引卡 article 可见，顶栏与高级抽屉隐藏", async ({ page }) => {
    await openApp(page);
    await clickStep(page, 3);
    await expect(page.locator("main article")).toBeVisible();

    await page.emulateMedia({ media: "print" });
    await expect(page.locator("header")).toBeHidden();
    await expect(page.locator("aside")).toBeHidden();
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("main article")).toBeVisible();
    const printBackground = await page.evaluate(
      () => getComputedStyle(document.body).backgroundColor,
    );
    expect(printBackground).toBe("rgb(255, 255, 255)");

    await page.emulateMedia({ media: "screen" });
    await expect(page.locator("header")).toBeVisible();
    await expect(page.locator("main article")).toBeVisible();
  });
});
