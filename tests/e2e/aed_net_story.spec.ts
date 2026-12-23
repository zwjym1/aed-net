import { expect, test, type Page } from "@playwright/test";

const FORBIDDEN_TERMS = /覆盖率|pp|蒙特卡洛|2D|3D|最优|基线|节点|预设|MCLP|Mulberry32|WORLD|SCREEN/;

async function waitStoryReady(page: Page): Promise<void> {
  await page.goto("/#classic");
  await expect(page.locator("#story-screen")).toBeVisible();
  await expect(page.locator("#story-time")).toHaveText("4 分 12 秒");
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

interface StoryTransform {
  scale: number;
  panX: number;
  panY: number;
  boxX: number;
  boxY: number;
}

async function readStoryTransform(page: Page): Promise<StoryTransform> {
  const data = await page.locator("#story-canvas").evaluate((el) => {
    const canvas = el as HTMLCanvasElement;
    return {
      scale: canvas.dataset.scale ?? "",
      panX: canvas.dataset.panX ?? "",
      panY: canvas.dataset.panY ?? "",
    };
  });
  const box = await page.locator("#story-canvas").boundingBox();
  if (!box) {
    throw new Error("Story canvas not laid out");
  }
  return {
    scale: Number(data.scale),
    panX: Number(data.panX),
    panY: Number(data.panY),
    boxX: box.x,
    boxY: box.y,
  };
}

/** 把世界坐标换算成客户端坐标，再按住红点拖动到目标位置。 */
async function dragDotToWorld(page: Page, worldX: number, worldY: number): Promise<number> {
  const canvas = page.locator("#story-canvas");
  const dot = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    return { x: Number(c.dataset.dotX), y: Number(c.dataset.dotY) };
  });
  const t = await readStoryTransform(page);
  const fromX = t.boxX + dot.x;
  const fromY = t.boxY + dot.y;
  const toX = t.boxX + worldX * t.scale + t.panX;
  const toY = t.boxY + worldY * t.scale + t.panY;

  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  const startedAt = Date.now();
  await page.mouse.move(toX, toY, { steps: 8 });
  await page.mouse.up();
  return startedAt;
}

/** 拖动当前楼层上的蓝色 AED 到目标世界坐标。 */
async function dragAedToWorld(
  page: Page,
  aedIndex: number,
  worldX: number,
  worldY: number,
): Promise<void> {
  const canvas = page.locator("#story-canvas");
  const positions = await canvas.evaluate((el) => {
    const c = el as HTMLCanvasElement;
    return JSON.parse(c.dataset.aedPositions ?? "[]") as Array<{
      index: number;
      x: number;
      y: number;
    }>;
  });
  const marker = positions.find((item) => item.index === aedIndex) ?? positions[0];
  if (!marker) {
    throw new Error("No AED marker on story canvas");
  }
  const t = await readStoryTransform(page);
  const fromX = t.boxX + marker.x;
  const fromY = t.boxY + marker.y;
  const toX = t.boxX + worldX * t.scale + t.panX;
  const toY = t.boxY + worldY * t.scale + t.panY;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps: 10 });
  await page.mouse.up();
}

test.describe("首屏故事视图：实景蓝图 + 假安全圈 + 真实奔跑动线", () => {
  test("首屏只有到达秒数与判词，右侧叙事卡三块，不露出内部术语与第二层", async ({
    page,
  }) => {
    await waitStoryReady(page);

    await expect(page.locator(".story-lede")).toHaveText(
      "校园里有人倒下，AED 能不能在黄金四分钟内送到。",
    );
    await expect(page.locator("#story-time")).toHaveText("4 分 12 秒");
    await expect(page.locator("#story-time")).toHaveAttribute("data-state", "late");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，已经过了。");
    await expect(page.locator("#story-verdict")).toHaveClass(/is-late/);
    await expect(page.locator("#story-planar")).toHaveText("平面地图 100%");
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 51.53%");
    await expect(page.locator("#story-mc-note")).toHaveText("模拟 500 次突发倒地，259 次来不及");
    await expect(page.locator("#story-result")).toBeHidden();
    await expect(page.locator("#story-rearrange")).toHaveText("不加钱重排这 2 台");
    await expect(page.locator("#story-reset")).toBeHidden();
    await expect(page.locator("#open-engineer")).toHaveText("查看算法与改造明细 →");

    // 场景切换三句人话 + 灰色原副标
    const tabs = page.locator(".story-scenario-tab");
    await expect(tabs).toHaveCount(3);
    await expect(tabs.nth(0)).toContainText("围墙校园");
    await expect(tabs.nth(0)).toContainText("教学楼+围墙操场");
    await expect(tabs.nth(1)).toContainText("无电梯老小区");
    await expect(tabs.nth(1)).toContainText("无电梯老旧社区");
    await expect(tabs.nth(2)).toContainText("晚间锁门综合体");
    await expect(tabs.nth(2)).toContainText("晚间门禁综合体");
    await expect(tabs.nth(0)).toHaveClass(/is-active/);

    const storyText = await page.locator("#story-screen").innerText();
    expect(storyText).not.toMatch(FORBIDDEN_TERMS);

    // 第二层整体隐藏在首屏之下：约束输入、导出、导入、预设切换、指标与画布都不可见
    for (const selector of [
      "#constraint-input",
      "#export-png",
      "#export-worklist",
      "#import-scene",
      "#preset-tabs",
      "#metrics-panel",
      "#left-rail",
      "#blueprint-canvas",
      "#back-to-story",
    ]) {
      await expect(page.locator(selector)).toBeHidden();
    }
    await expect(page.locator("#app-shell")).toHaveAttribute("inert", "");
    await expect(page.locator("#app-shell")).toHaveAttribute("aria-hidden", "true");
  });

  test("真实奔跑动线的分段来自内核：开箱 30s / 绕墙 / 奔跑 / 返回，分段之和严格等于 252s", async ({
    page,
  }) => {
    await waitStoryReady(page);
    const data = await page.locator("#story-canvas").evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return {
        segments: JSON.parse(c.dataset.segments ?? "[]") as Array<{
          leg: string;
          kind: string;
          label: string;
          seconds: number;
        }>,
        sum: Number(c.dataset.segmentSum),
        offFloor: c.dataset.offFloorAed,
      };
    });
    const sum = data.segments.reduce((acc, seg) => acc + seg.seconds, 0);
    expect(sum).toBe(252);
    expect(data.sum).toBe(252);
    const labels = data.segments.map((seg) => seg.label);
    expect(labels).toContain("开箱 30s");
    expect(labels).toContain("绕墙 11s");
    expect(labels).toContain("奔跑 100s");
    expect(labels).toContain("返回 100s");
    const prep = data.segments.find((seg) => seg.leg === "prep");
    expect(prep?.seconds).toBe(30);
    // 默认落点最近的是同层 AED（教学楼 1 层西侧楼梯口）
    expect(data.offFloor).toBe("false");
  });

  test("拖动红点实时重算：1 分 50 秒来得及、5 分钟来不及、30 秒来得及", async ({ page }) => {
    await waitStoryReady(page);

    // 拖到走廊 x=60：内核 110s -> 1 分 50 秒
    await dragDotToWorld(page, 60, 0);
    await expect(page.locator("#story-time")).toHaveText("1 分 50 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，还来得及。");
    await expect(page.locator("#story-verdict")).toHaveClass(/is-ok/);
    await expect(page.locator("#story-time")).toHaveAttribute("data-state", "ok");
    await expect(page.locator("#story-time")).toHaveAttribute("data-seconds", "110");

    // 拖到操场北侧通道：内核 300s -> 5 分 00 秒
    await dragDotToWorld(page, 150, 37.3);
    await expect(page.locator("#story-time")).toHaveText("5 分 00 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，已经过了。");
    await expect(page.locator("#story-time")).toHaveAttribute("data-state", "late");
    await expect(page.locator("#story-time")).toHaveAttribute("data-seconds", "300");

    // 拖回 AED 所在位置：内核 30s -> 30 秒
    await dragDotToWorld(page, 0, 0);
    await expect(page.locator("#story-time")).toHaveText("30 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，还来得及。");
    await expect(page.locator("#story-time")).toHaveAttribute("data-seconds", "30");
  });

  test("按住红点拖动过程中秒数与判词在 1 秒内持续更新", async ({ page }) => {
    await waitStoryReady(page);
    const dot = await page.locator("#story-canvas").evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return { x: Number(c.dataset.dotX), y: Number(c.dataset.dotY) };
    });
    const t = await readStoryTransform(page);
    const fromX = t.boxX + dot.x;
    const fromY = t.boxY + dot.y;
    const toX = t.boxX + 60 * t.scale + t.panX;
    const toY = t.boxY + 0 * t.scale + t.panY;

    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    const startedAt = Date.now();
    await page.mouse.move((fromX + toX) / 2, (fromY + toY) / 2, { steps: 4 });
    await expect(page.locator("#story-time")).not.toHaveText("4 分 12 秒");
    await page.mouse.move(toX, toY, { steps: 4 });
    await expect(page.locator("#story-time")).toHaveText("1 分 50 秒");
    const elapsed = Date.now() - startedAt;
    await page.mouse.up();
    expect(elapsed).toBeLessThan(1000);

    const world = await page.locator("#story-canvas").evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return { x: Number(c.dataset.worldX), y: Number(c.dataset.worldY) };
    });
    expect(world.x).toBeCloseTo(60, 1);
    expect(world.y).toBeCloseTo(0, 1);
  });

  test("拖动蓝色 AED 到操场入口：覆盖率与来不及次数实时变化，恢复原方案回到基线", async ({
    page,
  }) => {
    await waitStoryReady(page);
    // 默认楼层上可见的 AED 是 A2（教学楼 1 层西侧楼梯口）
    await dragAedToWorld(page, 1, 60, 55);
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 65.76%");
    await expect(page.locator("#story-mc-note")).toHaveText("模拟 500 次突发倒地，157 次来不及");
    await expect(page.locator("#story-reset")).toBeVisible();
    const deployed = await page.locator("#story-canvas").evaluate((el) => {
      return JSON.parse((el as HTMLCanvasElement).dataset.deployed ?? "[]") as string[];
    });
    expect(deployed).toEqual(["TB_F6_X75", "PG_X60_Y55"]);

    await page.locator("#story-reset").click();
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 51.53%");
    await expect(page.locator("#story-mc-note")).toHaveText("模拟 500 次突发倒地，259 次来不及");
    await expect(page.locator("#story-reset")).toBeHidden();
  });

  test("点不加钱重排这 2 台：AED 移到最优两处，结果变成 86.24% 多救 191 次", async ({
    page,
  }) => {
    await waitStoryReady(page);
    await page.locator("#story-rearrange").click();
    await expect(page.locator("#story-result")).toBeVisible();
    await expect(page.locator("#story-result")).toHaveText(
      "86.24%（+34.71%）｜500 次模拟多救下 191 次",
    );
    await expect(page.locator("#story-real-headline")).toBeHidden();
    await expect(page.locator("#story-mc-note")).toBeHidden();
    await expect(page.locator("#story-rearrange")).toBeDisabled();
    await expect(page.locator("#story-rearrange")).toHaveText("已重排 · 还是这 2 台");
    await expect(page.locator("#story-reset")).toBeVisible();
    await expect(page.locator("#story-time")).toHaveText("1 分 52 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，还来得及。");

    const state = await page.locator("#story-canvas").evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return {
        rearranged: c.dataset.rearranged,
        deployed: JSON.parse(c.dataset.deployed ?? "[]") as string[],
        segments: JSON.parse(c.dataset.segments ?? "[]") as Array<{ label: string; seconds: number }>,
      };
    });
    expect(state.rearranged).toBe("true");
    expect(state.deployed).toEqual(["TB_F3_X150", "PG_X60_Y55"]);
    expect(state.segments.reduce((acc, seg) => acc + seg.seconds, 0)).toBe(112);
    const labels = state.segments.map((seg) => seg.label);
    expect(labels).toContain("上楼 36s");
    expect(labels).toContain("开箱 30s");
    expect(labels).toContain("下楼 24s");

    // 等重排动画完成后再恢复原方案
    await page.waitForTimeout(700);
    await page.locator("#story-reset").click();
    await expect(page.locator("#story-time")).toHaveText("4 分 12 秒");
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 51.53%");
    await expect(page.locator("#story-result")).toBeHidden();
  });

  test("切换到晚间锁门综合体：6 分 20 秒来不及，重排后 100% 多救 220 次", async ({ page }) => {
    await waitStoryReady(page);
    await page.locator('.story-scenario-tab[data-preset-id="preset_3"]').click();
    await expect(page.locator('.story-scenario-tab[data-preset-id="preset_3"]')).toHaveClass(
      /is-active/,
    );
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 53.85%");
    await expect(page.locator("#story-mc-note")).toHaveText("模拟 500 次突发倒地，234 次来不及");
    await expect(page.locator("#story-time")).toHaveText("6 分 20 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，已经过了。");
    await expect(page.locator("#story-plan-caption")).toContainText("晚间锁门综合体");
    await expect(page.locator("#story-plan-caption")).toContainText("2F");

    const labels = await page.locator("#story-canvas").evaluate((el) => {
      const c = el as HTMLCanvasElement;
      return (JSON.parse(c.dataset.segments ?? "[]") as Array<{ label: string }>).map(
        (seg) => seg.label,
      );
    });
    expect(labels).toContain("下楼 12s");
    expect(labels).toContain("开箱 30s");
    expect(labels).toContain("爬楼 18s");

    await page.locator("#story-rearrange").click();
    await expect(page.locator("#story-result")).toHaveText(
      "100%（+46.15%）｜500 次模拟多救下 220 次",
    );
    await expect(page.locator("#story-time")).toHaveText("3 分 40 秒");
    await expect(page.locator("#story-verdict")).toHaveText("黄金四分钟，还来得及。");

    // 切到无电梯老小区，再切回围墙校园
    await page.locator('.story-scenario-tab[data-preset-id="preset_2"]').click();
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 64.65%");
    await expect(page.locator("#story-mc-note")).toHaveText("模拟 500 次突发倒地，149 次来不及");
    await expect(page.locator("#story-time")).toHaveText("2 分 30 秒");
    await page.locator('.story-scenario-tab[data-preset-id="preset_1"]').click();
    await expect(page.locator("#story-time")).toHaveText("4 分 12 秒");
    await expect(page.locator("#story-real-headline")).toHaveText("真实 4 分钟内仅 51.53%");
  });

  test("查看算法与改造明细：第二层数字完整保留，可导出并复制/打印后勤改造单，返回首屏", async ({
    page,
  }) => {
    await waitStoryReady(page);
    await page.locator("#open-engineer").click();
    await expect(page.locator("#story-screen")).toBeHidden();
    await expect(page.locator("#app-shell")).not.toHaveAttribute("inert", "");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-planar2d")).toHaveText("100.00%");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#constraint-input")).toBeVisible();
    await expect(page.locator("#export-png")).toBeVisible();
    await expect(page.locator("#export-worklist")).toBeVisible();
    await expect(page.locator("#import-scene")).toBeVisible();
    await expect(page.locator("#preset-tabs")).toBeVisible();
    await expect(page.locator("#back-to-story")).toBeVisible();

    const shellText = await page.locator("#app-shell").innerText();
    expect(shellText).toContain("+34.71pp");
    expect(shellText).toContain("48.20% (241/500)");
    expect(shellText).toContain("86.40% (432/500)");
    expect(shellText).toContain("教学楼 3 层楼梯口");
    expect(shellText).toContain("操场入口");
    expect(shellText).toContain("TB_F3_X150");
    expect(shellText).toContain("PG_X60_Y55");

    // 导出后勤点位改造单
    await page.locator("#export-worklist").click();
    await expect(page.locator("#worklist-modal")).toBeVisible();
    const worklist = await page.locator("#worklist-text").innerText();
    expect(worklist).toContain("AED 点位改造单");
    expect(worklist).toContain("围墙校园");
    expect(worklist).toContain("不加设备，仍用 2 台");
    expect(worklist).toContain("平面地图显示 100.00%");
    expect(worklist).toContain("51.53%");
    expect(worklist).toContain("259 次来不及");
    expect(worklist).toContain(
      "把 A1 从 教学楼 6 层中部（TB_F6_X75 · F6）移到 教学楼 3 层楼梯口（TB_F3_X150 · F3）",
    );
    expect(worklist).toContain(
      "把 A2 从 教学楼 1 层西侧楼梯口（TB_F1_X0 · F1）移到 操场入口（PG_X60_Y55 · F1）",
    );
    expect(worklist).toContain("从 51.53% 变成 86.24%");
    expect(worklist).toContain("多救下 191 次");

    await page.locator("#worklist-copy").click();
    await expect(page.locator("#worklist-status")).toContainText("复制");

    await page.evaluate(() => {
      const w = window as unknown as { __printed?: number };
      w.__printed = 0;
      window.print = () => {
        w.__printed = (w.__printed ?? 0) + 1;
      };
    });
    await page.locator("#worklist-print").click();
    const printed = await page.evaluate(() => (window as unknown as { __printed?: number }).__printed);
    expect(printed).toBe(1);

    await page.keyboard.press("Escape");
    await expect(page.locator("#worklist-modal")).toBeHidden();

    await page.locator("#back-to-story").click();
    await expect(page.locator("#story-screen")).toBeVisible();
    await expect(page.locator("#story-time")).toHaveText("4 分 12 秒");
    await expect(page.locator("#app-shell")).toHaveAttribute("inert", "");
  });
});
