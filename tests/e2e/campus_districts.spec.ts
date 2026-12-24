import { expect, test, type Page } from "@playwright/test";

async function waitCampusReady(page: Page): Promise<void> {
  await page.locator('#campus-real-view[data-ready="true"]').waitFor({ timeout: 60_000 });
  await page.locator(".campus-3d-canvas").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1400);
}

async function setRouteProgress(page: Page, value: number): Promise<void> {
  await page.evaluate(`(() => {
    const el = document.querySelector("#campus-route-scrub");
    if (el) {
      el.value = "${value}";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })()`);
  await page.waitForTimeout(250);
}

test("分级精度：169 栋全保留，三个重点片区可切换且高精度/仅外观标注清晰", async ({ page }) => {
  await page.goto("/#campus");
  await waitCampusReady(page);
  // 数据与图层侧栏现默认收起，片区切换与片区信息卡需先展开侧栏
  await page.locator("#campus-data").click();

  const canvas = page.locator(".campus-3d-canvas");
  await expect(canvas).toHaveAttribute("data-buildings", "169");
  await expect(canvas).toHaveAttribute("data-candidates", "60");
  await expect(canvas).toHaveAttribute("data-detail-buildings", "102");
  await expect(canvas).toHaveAttribute("data-block-buildings", "67");
  await expect(page.locator("[data-campus-district]")).toHaveCount(4);

  // 三个片区信息卡列出真实经纬度范围与楼栋数
  await expect(page.locator('[data-district-info="teaching"]')).toContainText("40 栋");
  await expect(page.locator('[data-district-info="living"]')).toContainText("56 栋");
  await expect(page.locator('[data-district-info="sports"]')).toContainText("6 栋");
  await expect(page.locator('[data-district-info="teaching"]')).toContainText("116.7990–116.8130E");

  for (const district of ["teaching", "living", "sports"]) {
    await page.locator(`[data-campus-district="${district}"]`).click();
    await page.waitForTimeout(350);
    await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-district", district);
    await expect(canvas).toHaveAttribute("data-district", district);
    await expect(page.locator(`[data-campus-district="${district}"]`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }

  // 回到全校园开关
  await page.locator('[data-campus-district="all"]').click();
  await page.waitForTimeout(250);
  await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-district", "all");
});

test("高精度楼与仅外观楼在应急卡上明确区分，高精度楼显示真实层高", async ({ page }) => {
  await page.goto("/#campus");
  await waitCampusReady(page);

  const host = page.locator("#campus-3d-host");
  const canvas = page.locator(".campus-3d-canvas");
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  if (!box) {
    return;
  }

  // 高精度楼：国家重点实验室（主教学区）
  await page.locator('[data-campus-view="oblique"]').click();
  await page.waitForTimeout(500);
  const probeId = (await host.getAttribute("data-probe-building")) ?? "";
  const x = Number(await host.getAttribute("data-probe-x"));
  const y = Number(await host.getAttribute("data-probe-y"));
  expect(probeId).not.toBe("");
  await page.mouse.click(box.x + x, box.y + y);
  await page.locator("#campus-building-card[data-building-id]").waitFor({ timeout: 10_000 });
  await expect(page.locator("#campus-building-card")).toHaveAttribute("data-tier", "detail");
  await expect(page.locator("#campus-building-card")).toHaveAttribute("data-enterable", "true");
  await expect(page.locator("#campus-building-card")).toContainText("高精度 · 可进入");
  await expect(page.locator(".crv-card-meta")).toContainText("层高");
  await page.locator("#campus-card-close").click();

  // 仅外观楼：在全校园俯视里点一栋非片区建筑
  await page.locator('[data-campus-view="top"]').click();
  await page.waitForTimeout(500);
  const block = await page.evaluate(() => {
    const scene = (window as unknown as { __campusScene?: any }).__campusScene;
    if (!scene) {
      return null;
    }
    const width = scene.host.clientWidth;
    const height = scene.host.clientHeight;
    let best: { id: string; x: number; y: number; area: number } | null = null;
    for (const info of scene.buildingInfos.values()) {
      if (info.enterable) {
        continue;
      }
      const point = scene.getBuildingScreenPoint(info.id);
      // 数据与图层侧栏默认收起，俯视全屏可点击，只需避开四周窄边距
      if (!point || point.x < 80 || point.x > width - 80 || point.y < 120 || point.y > height - 80) {
        continue;
      }
      const building = scene.graph.buildings.find((item: any) => item.id === info.id);
      const area = building?.areaM2 ?? 0;
      if (!best || area > best.area) {
        best = { id: info.id, x: point.x, y: point.y, area };
      }
    }
    return best ? { id: best.id, x: best.x, y: best.y } : null;
  });
  expect(block).not.toBeNull();
  if (!block) {
    return;
  }
  await page.mouse.click(box.x + block.x, box.y + block.y);
  await page.locator("#campus-building-card[data-building-id]").waitFor({ timeout: 10_000 });
  await expect(page.locator("#campus-building-card")).toHaveAttribute("data-tier", "block");
  await expect(page.locator("#campus-building-card")).toHaveAttribute("data-enterable", "false");
  await expect(page.locator("#campus-building-card")).toContainText("仅外观 · 不可进入");
});

test("三个重点片区的贴地跟跑路线均可用：真实道路、门洞、室内走廊与楼梯", async ({ page }) => {
  await page.goto("/#campus");
  await waitCampusReady(page);
  // 片区切换按钮在默认收起的“数据与图层”侧栏内，先展开再操作
  await page.locator("#campus-data").click();

  const expected: Record<string, string> = {
    teaching: "实验楼",
    living: "第二食堂",
    sports: "艺体中心",
  };
  for (const [district, target] of Object.entries(expected)) {
    await page.locator(`[data-campus-district="${district}"]`).click();
    await page.waitForTimeout(300);
    await page.locator('[data-campus-view="ground"]').click();
    await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-view-mode", "ground");
    await expect(page.locator("#campus-route-hud")).toBeVisible();
    await expect(page.locator("#campus-route-title")).toContainText(target);
    await expect(page.locator("#campus-route-meta")).toContainText("沿真实道路");
    await expect(page.locator("#campus-route-meta")).toContainText("门洞");
    await expect(page.locator("#campus-route-meta")).toContainText("楼梯");

    await setRouteProgress(page, 85);
    const progress = Number(
      await page.locator(".campus-3d-canvas").getAttribute("data-route-progress"),
    );
    expect(progress).toBeGreaterThan(0.8);
    await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-district", district);

    await page.locator('[data-campus-view="top"]').click();
    await page.waitForTimeout(250);
  }
});
