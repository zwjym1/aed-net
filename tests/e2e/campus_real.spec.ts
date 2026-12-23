import { expect, test, type Page } from "@playwright/test";

async function waitCampusReady(page: Page): Promise<void> {
  await page.locator('#campus-real-view[data-ready="true"]').waitFor({ timeout: 60_000 });
  await page.locator(".campus-3d-canvas").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
}

async function clickProbeBuilding(page: Page): Promise<string> {
  const host = page.locator("#campus-3d-host");
  const canvas = page.locator(".campus-3d-canvas");
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error("3D canvas not laid out");
  }
  const probeBuilding = (await host.getAttribute("data-probe-building")) ?? "";
  const x = Number(await host.getAttribute("data-probe-x"));
  const y = Number(await host.getAttribute("data-probe-y"));
  expect(probeBuilding).not.toBe("");
  expect(Number.isFinite(x)).toBe(true);
  expect(Number.isFinite(y)).toBe(true);
  await page.mouse.click(box.x + x, box.y + y);
  await page.locator("#campus-building-card[data-building-id]").waitFor({ timeout: 10_000 });
  await page.waitForTimeout(250);
  return probeBuilding;
}

test("首屏第三个入口进入本校实景 3D，500 次蒙特卡洛数字块与 169 栋/60 候选点就绪", async ({
  page,
}) => {
  await page.goto("/#classic");
  await expect(page.locator("#open-campus-real")).toHaveText("本校实景 →");
  await page.locator("#open-campus-real").click();
  await waitCampusReady(page);

  await expect(page.locator("#campus-real-view")).toBeVisible();
  await expect(page.locator(".campus-3d-canvas")).toBeVisible();
  await expect(page.locator("#campus-mc-statement")).toHaveText(
    "500 次随机倒地，传统方案 403 次来不及，鲁棒方案 368 次来不及",
  );
  await expect(page.locator("#campus-mc-traditional-missed")).toHaveText("403");
  await expect(page.locator("#campus-mc-robust-missed")).toHaveText("368");
  await expect(page.locator("#campus-mc-traditional-rate")).toHaveText("19.4%");
  await expect(page.locator("#campus-mc-robust-rate")).toHaveText("26.4%");
  const nightRow = page.locator('[data-mc-period="night"]');
  await expect(nightRow.locator("td").nth(2)).toHaveText("121");
  await expect(nightRow.locator("td").nth(3)).toHaveText("75");

  const canvas = page.locator(".campus-3d-canvas");
  await expect(canvas).toHaveAttribute("data-buildings", "169");
  await expect(canvas).toHaveAttribute("data-candidates", "60");
  await expect(page.locator("[data-campus-period]")).toHaveCount(4);
  await expect(page.locator("#campus-fps")).toHaveText(/\d+ FPS/, { timeout: 15_000 });
});

test("点击真实建筑高亮并显示应急卡，四时段热力与视角切换可用", async ({ page }) => {
  await page.goto("/#campus");
  await waitCampusReady(page);

  await page.locator('[data-campus-view="oblique"]').click();
  await page.waitForTimeout(400);
  await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-view-mode", "oblique");
  const probeId = await clickProbeBuilding(page);
  await expect(page.locator("#campus-building-card")).toHaveAttribute("data-building-id", probeId);
  await expect(page.locator("#crv-card-name")).toHaveText("国家重点实验室");
  await expect(page.locator("#crv-card-stair")).toContainText("楼梯");
  await expect(page.locator("#crv-card-elevator")).toContainText("严禁等电梯");
  await expect(page.locator("#crv-card-response")).toContainText("175.0s");
  await expect(page.locator("#crv-card-response")).toContainText("室内");
  await expect(page.locator("#crv-card-night")).toContainText("室外立柱");
  await expect(page.locator(".campus-3d-canvas")).toHaveAttribute(
    "data-selected-building",
    probeId,
  );

  // 切换到深夜：热力转为宿舍群，室内 AED 不可达，应急卡改用户外 24h 立柱
  await page.locator('[data-campus-period="night"]').click();
  await page.waitForTimeout(400);
  await expect(page.locator("#campus-heat-period")).toContainText("深夜");
  await expect(page.locator("#campus-heat-top")).toContainText("宿舍群");
  await expect(page.locator("#crv-card-response")).toContainText("室外 24h");
  await expect(page.locator("#crv-card-response")).toContainText("室外立柱");
  await expect(page.locator(".campus-3d-canvas")).toHaveAttribute("data-period", "night");

  // 傍晚运动热力
  await page.locator('[data-campus-period="evening"]').click();
  await page.waitForTimeout(400);
  await expect(page.locator("#campus-heat-period")).toContainText("傍晚运动");
  await expect(page.locator("#campus-heat-top")).toContainText("运动场地");

  // 贴地跟跑：路线 HUD、真实道路/门洞/楼梯元信息与进度推进
  await page.locator('[data-campus-view="ground"]').click();
  await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-view-mode", "ground");
  await expect(page.locator("#campus-route-hud")).toBeVisible();
  await expect(page.locator("#campus-route-meta")).toContainText("沿真实道路");
  await expect(page.locator("#campus-route-meta")).toContainText("门洞");
  await expect(page.locator("#campus-route-meta")).toContainText("楼梯");
  await page.waitForTimeout(800);
  const progress = Number(
    await page.locator(".campus-3d-canvas").getAttribute("data-route-progress"),
  );
  expect(progress).toBeGreaterThan(0);

  // 俯视/斜 45° 与自由旋转入口保留
  await page.locator('[data-campus-view="top"]').click();
  await expect(page.locator("#campus-3d-host")).toHaveAttribute("data-view-mode", "top");
  await expect(page.locator("#campus-route-hud")).toBeHidden();
  await expect(page.locator("#campus-3d-hint")).toContainText("拖拽旋转");
});
