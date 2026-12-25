import { dataFile, expect, openApp, selectPreset, test } from "./support";

async function chooseLocalFile(page: import("@playwright/test").Page): Promise<import("@playwright/test").FileChooser> {
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.locator("#campus").selectOption({ index: 4 }),
  ]);
  return chooser;
}

test.describe("AED-Net 本地地图导入验收", () => {
  test("非法文件弹窗告警且保持当前场景不变", async ({ page }) => {
    await openApp(page);

    const chooser = await chooseLocalFile(page);
    const dialogPromise = page.waitForEvent("dialog");
    await chooser.setFiles({
      name: "broken.json",
      mimeType: "application/json",
      buffer: Buffer.from("{ not valid json"),
    });
    const dialog = await dialogPromise;
    expect(dialog.message()).toBe("地图无法读取，请检查经纬度、建筑轮廓和道路数据。");
    await dialog.dismiss();

    await expect(page.locator("#campus")).toHaveValue("长清校区");
    await expect(page.locator("main .metric strong")).toHaveText("4");
    await expect(page.locator("main")).toContainText("46 栋超时");
    await expect(page.locator("#building option")).toHaveCount(51);
    await expect(page.locator("#covered-people")).toHaveText("4,800");

    // 合法 JSON 但缺少建筑与路网，同样拒绝
    const chooser2 = await chooseLocalFile(page);
    const dialogPromise2 = page.waitForEvent("dialog");
    await chooser2.setFiles({
      name: "empty.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ type: "FeatureCollection", features: [] })),
    });
    const dialog2 = await dialogPromise2;
    expect(dialog2.message()).toBe("地图无法读取，请检查经纬度、建筑轮廓和道路数据。");
    await dialog2.dismiss();
    await expect(page.locator("#campus")).toHaveValue("长清校区");
    await expect(page.locator("main .metric strong")).toHaveText("4");
  });

  test("导入校区原图 GeoJSON：按 113 栋现役楼重算，再切回内置预设", async ({ page }) => {
    await openApp(page);

    const chooser = await chooseLocalFile(page);
    await chooser.setFiles(dataFile("campus_qilu_changqing.geojson"));

    await expect(page.locator("#campus")).toHaveValue("导入本地地图…", { timeout: 30_000 });
    await expect(page.locator("main")).toContainText("5 / 113 栋能取回", {
      timeout: 45_000,
    });
    await expect(page.locator("main")).toContainText("104 栋超时");
    await expect(page.locator("main")).toContainText("4 栋无可用路线");
    await expect(page.locator("#building option")).toHaveCount(114);
    await expect(page.locator("#pins [data-node]")).toHaveCount(4);
    await expect(page.locator("#covered-people")).toHaveText("2,480");
    await expect(page.locator("#total-people")).toHaveText("14,000");
    const optionTexts = await page
      .locator("#building option")
      .evaluateAll((els) => els.map((el) => el.textContent ?? ""));
    expect(optionTexts.filter((text) => /建筑\s*\d+/.test(text))).toEqual([]);

    // 本地地图同样可进入导出用卡片
    await page.locator('nav button[data-do="s3"]').dispatchEvent("click");
    await expect(page.locator("main article")).toContainText("取机规划稿　 /　本地地图");

    // 切回内置预设：标记复位、统计按预设重算
    await selectPreset(page, 2, "3 / 3 栋能取回");
    await expect(page.locator("#campus")).toHaveValue("预设 2 · 老旧社区");
    await expect(page.locator("#building option")).toHaveCount(4);
    await expect(page.locator("#pins [data-node]")).toHaveCount(3);
  });
});
