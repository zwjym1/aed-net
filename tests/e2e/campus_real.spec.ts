import { expect, openApp, selectByLabel, test, waitCanvasReady } from "./support";

test.describe("长清校区实景沙盘（单画布）验收", () => {
  test("单画布就绪、Draw Calls ≤ 60、标注与室外资源约束", async ({ page }) => {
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

    await openApp(page, { animate: true });
    await waitCanvasReady(page);

    await expect(page.locator("canvas")).toHaveCount(1);
    const calls = Number(await page.locator("canvas").getAttribute("data-calls"));
    expect(Number.isFinite(calls)).toBe(true);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(60);

    const canvasBox = await page.locator("canvas").boundingBox();
    const viewport = page.viewportSize();
    expect(canvasBox).not.toBeNull();
    expect(viewport).not.toBeNull();
    if (canvasBox && viewport) {
      expect(Math.round(canvasBox.width)).toBe(viewport.width);
      expect(Math.round(canvasBox.height)).toBe(viewport.height);
    }

    await expect(page.locator("body")).not.toHaveClass(/\bnight\b/);
    await expect(page.locator("#pins .aed")).toHaveCount(4);
    const placeLabels = await page.locator("#pins .place").allTextContents();
    expect(placeLabels.length).toBeGreaterThan(10);
    expect(placeLabels).toContain("齐鲁图书馆");
    expect(placeLabels.filter((text) => /建筑\s*\d+/.test(text))).toEqual([]);

    // 选楼后聚焦该楼并出现 origin 标注
    await selectByLabel(page, "13号楼");
    await waitCanvasReady(page);
    await expect(page.locator("#pins .origin")).toHaveText("13号楼");
    await expect(page.locator("#pins .aed")).toHaveCount(1);

    expect(externalRequests).toEqual([]);
  });

  test("缩放、复位与拖拽旋转保持就绪并更新标注投影", async ({ page }) => {
    await openApp(page, { animate: true });
    await selectByLabel(page, "13号楼");
    await waitCanvasReady(page);
    await expect(page.locator("#pins .origin")).toHaveText("13号楼");
    const focusedPins = await page.locator("#pins").innerHTML();

    // 全景复位：镜头拉回全校，标注投影随之变化
    await page.locator("#home").dispatchEvent("click");
    await expect
      .poll(async () => page.locator("#pins").innerHTML(), { timeout: 30_000 })
      .not.toBe(focusedPins);
    await waitCanvasReady(page, 45_000);
    const homePins = await page.locator("#pins").innerHTML();
    expect(homePins).not.toBe(focusedPins);
    await expect(page.locator("canvas")).toHaveAttribute("data-ready", "true");

    // 放大 / 缩小
    await page.locator("#plus").dispatchEvent("click");
    await page.waitForTimeout(300);
    await page.locator("#minus").dispatchEvent("click");
    await page.waitForTimeout(300);
    await expect(page.locator("canvas")).toBeVisible();

    // 拖拽旋转视角：标注投影再次变化且保持零错误
    const canvasBox = await page.locator("canvas").boundingBox();
    expect(canvasBox).not.toBeNull();
    if (canvasBox) {
      const startX = canvasBox.x + canvasBox.width * 0.7;
      const startY = canvasBox.y + canvasBox.height * 0.55;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 140, startY + 24, { steps: 10 });
      await page.mouse.up();
    }
    await expect
      .poll(async () => page.locator("#pins").innerHTML(), { timeout: 30_000 })
      .not.toBe(homePins);
  });
});
