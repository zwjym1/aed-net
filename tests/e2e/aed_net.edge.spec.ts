import {
  clickPeriod,
  closeDrawer,
  expect,
  openApp,
  openDrawer,
  readDownloadBuffer,
  readDownloadText,
  selectByLabel,
  setInput,
  test,
} from "./support";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

test.describe("AED-Net 边界与异常验收", () => {
  test("自然语言临时封路：长输入与乱码反馈、应用反馈、恢复通行", async ({ page }) => {
    await openApp(page);
    await selectByLabel(page, "20号楼");
    await expect(page.locator("main .detail")).toContainText("往返 7分35秒");
    await expect(page.locator("main .detail")).toContainText(
      "超时 3分35秒 · 2#公共教学楼 · 一楼 大厅",
    );

    await openDrawer(page);
    await expect(page.locator("main")).toContainText("physicsV2 · 20号楼");

    // 乱码：明确提示未识别地点，原路网未变
    await setInput(page, "#road", "!!!??? 火星文乱码 @@@");
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "未识别地点，请指定建筑附近道路或楼梯，原路网未变。",
    );

    // 超长输入：不崩溃，保留原文并给出未识别反馈
    const longText = "乱码".repeat(120);
    await setInput(page, "#road", longText);
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "未识别地点，请指定建筑附近道路或楼梯，原路网未变。",
    );
    await expect(page.locator("main")).not.toContainText("NaN");
    await expect(page.locator("main")).not.toContainText("Infinity");

    // 有效自然语言封路：反馈封闭边数与重算达标楼数
    await setInput(page, "#road", "封闭国家重点实验室附近道路");
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    const blockedNotice = await page.locator("main p").last().innerText();
    expect(blockedNotice).toMatch(
      /^已封闭 \d+ 条有向通行边；早高峰重算后 \d+\/50 栋可在 240 秒内完成施救准备。$/,
    );
    expect(Number(blockedNotice.match(/已封闭 (\d+) 条/)![1])).toBeGreaterThan(0);

    // 恢复通行还原路网
    await page.locator('main button[data-do="reset"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "恢复全部道路；早高峰重算后 4/50 栋可在 240 秒内完成施救准备。",
    );
    await closeDrawer(page);
    await expect(page.locator("main .detail")).toContainText("往返 7分35秒");
    await expect(page.locator("main .detail")).toContainText(
      "超时 3分35秒 · 2#公共教学楼 · 一楼 大厅",
    );
  });

  test("封路阻断：封锁教学楼后目标楼宇无可用路线，恢复后重新可达", async ({ page }) => {
    await openApp(page);
    await selectByLabel(page, "20号楼");
    await expect(page.locator("main .detail")).toContainText("往返 7分35秒");

    await openDrawer(page);
    await setInput(page, "#road", "封锁教学楼");
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "已封闭 218 条有向通行边；早高峰重算后 4/50 栋可在 240 秒内完成施救准备。",
    );
    await closeDrawer(page);

    await expect(page.locator("main .detail")).toContainText("往返 无可用路线");
    await expect(page.locator("main .detail")).toContainText("无法到达开放的取机点。");
    await expect(page.locator("main .detail")).toContainText("深夜：无可用路线");

    // 切到午间同样不可达
    await clickPeriod(page, "meal");
    await expect(page.locator("main .detail")).toContainText("往返 无可用路线");

    // 恢复通行后早高峰时间还原
    await openDrawer(page);
    await page.locator('main button[data-do="reset"]').dispatchEvent("click");
    await closeDrawer(page);
    await clickPeriod(page, "morning");
    await expect(page.locator("main .detail")).toContainText("往返 7分35秒");
  });

  test("深夜门禁：普通室内点位关闭、24h 点位提示与取机卡 120 提示", async ({ page }) => {
    await openApp(page);
    await clickPeriod(page, "night");

    await expect(page.locator("body")).toHaveClass(/\bnight\b/);
    await expect(page.locator("main .metric strong")).toHaveText("0");
    await expect(page.locator("main")).toContainText("50 栋无可用路线");
    await expect(page.locator("main")).toContainText(
      "22:30 起普通室内点位关闭，需找 24h 宿管站、岗亭或室外立柱。",
    );
    await expect(page.locator("#pins .off")).toHaveCount(4);
    expect(await page.locator("#pins .lock").count()).toBeGreaterThan(0);
    await expect(page.locator("#coverage-hud")).toContainText("当前覆盖 0 / 14,000 人（0%）");
    await expect(page.locator("#night-people")).toHaveText("0");

    await page.locator('nav button[data-do="s3"]').dispatchEvent("click");
    await expect(page.locator("main article")).toContainText("02　22:30 后 · 仅找 24h 点位");
    await expect(page.locator("main article")).toContainText(
      "当前无可达的 24h 宿管站、岗亭或室外立柱。请拨打 120，按调度员指引施救。",
    );
    await expect(page.locator("main")).toContainText("当前为模拟现状，尚未优化。");
  });

  test("WebGL 不可用时：保留覆盖人数等核心统计、基本说明与明确兼容性提示", async ({ page }) => {
    await openApp(page, { disableWebGL: true });
    // 核心统计与首屏说明不被渲染器创建失败阻断
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator("#covered-people")).toHaveText("4,800");
    await expect(page.locator("#total-people")).toHaveText("14,000");
    await expect(page.locator("#people-pct")).toHaveText("34%");
    await expect(page.locator("#night-people")).toHaveText("0");
    await expect(page.locator("main .metric strong")).toHaveText("4");
    await expect(page.locator("main")).toContainText("46 栋超时");
    await expect(page.locator("main")).toContainText("当前为示范 4 台");
    await expect(page.locator("main")).toContainText("四分钟能取回吗？");
    const notice = page.locator('[data-role="webgl-fallback"]');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("当前浏览器或设备未启用 WebGL");
    await expect(notice).toContainText("覆盖人数、楼栋统计、方案计算与文字路线仍可正常使用");

    // 切换时段仍实时更新数字，基础说明与导出路径可用
    await clickPeriod(page, "night");
    await expect(page.locator("#covered-people")).toHaveText("0");
    await expect(page.locator("main")).toContainText(
      "22:30 起普通室内点位关闭，需找 24h 宿管站、岗亭或室外立柱。",
    );
    await clickPeriod(page, "morning");
    await expect(page.locator("#covered-people")).toHaveText("4,800");
    await expect(page.locator("main")).toContainText("典型盲区");
  });

  test("雨雪天气与 PNG / Markdown 导出", async ({ page }) => {
    await openApp(page);

    // 雨雪天气开关：开启后取机卡元信息标注雨雪湿滑，关闭后恢复晴天
    const weather = page.locator('#time button[data-do="weather"]');
    await weather.dispatchEvent("click");
    await expect(weather).toHaveClass(/\bon\b/);
    await page.locator('nav button[data-do="s3"]').dispatchEvent("click");
    await expect(page.locator("main article")).toContainText("长清校区 · 雨雪湿滑 · 模拟现状");
    await weather.dispatchEvent("click");
    await expect(weather).not.toHaveClass(/\bon\b/);
    await expect(page.locator("main article")).toContainText("长清校区 · 晴天 · 模拟现状");
    await expect(page.locator("main")).not.toContainText("NaN");

    const [reportPng] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="report-png"]').dispatchEvent("click"),
    ]);
    expect(reportPng.suggestedFilename()).toBe("校园 AED 布点改造建议单.png");
    const reportBuffer = await readDownloadBuffer(reportPng);
    expect(reportBuffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(reportBuffer.length).toBeGreaterThan(1_000);

    const [cardPng] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="card-png"]').dispatchEvent("click"),
    ]);
    expect(cardPng.suggestedFilename()).toBe("本楼黄金四分钟取机指引卡.png");
    const cardBuffer = await readDownloadBuffer(cardPng);
    expect(cardBuffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(cardBuffer.length).toBeGreaterThan(1_000);

    const [cardMd] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="card-md"]').dispatchEvent("click"),
    ]);
    expect(cardMd.suggestedFilename()).toBe("本楼黄金四分钟取机指引卡.md");
    const cardMarkdown = await readDownloadText(cardMd);
    expect(cardMarkdown).toContain("取机规划稿");
    expect(cardMarkdown).toContain("张贴前须现场核对点位和通行条件");
    expect(cardMarkdown).toContain("本楼黄金四分钟取机指引卡");
    expect(cardMarkdown).toContain("不等电梯");
  });
});
