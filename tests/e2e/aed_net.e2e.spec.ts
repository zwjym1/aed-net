import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import type { AedPresetPayload } from "../../src/types/aed";
import { buildSiteLayout } from "../../src/ui/blueprintLayout";
import { designTokens } from "../../src/ui/designTokens";

const payload = JSON.parse(
  readFileSync(new URL("../../data/aed_net_presets_payload.json", import.meta.url), "utf8"),
) as AedPresetPayload;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function waitSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts?.ready;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
  // 覆盖 240ms 视口居中 / 最优虚影显隐与 150ms 楼层/模式过渡
  await page.waitForTimeout(520);
}

async function openApp(page: Page): Promise<void> {
  await page.goto("/#classic");
  // `/` 现为校园实景 3D；旧版蓝图故事视图从 `#classic` 进入，再进入工程师视图验证原有蓝图界面
  await page.locator("#open-engineer").click();
  await expect(page.locator("#story-screen")).toBeHidden();
  await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
  await waitSettled(page);
}

/** 按 app 的 fitTransform 口径复算当前世界 -> 客户端坐标。 */
async function nodeClientPoint(
  page: Page,
  presetId: string,
  nodeId: string,
): Promise<{ x: number; y: number }> {
  const preset = payload.presets.find((item) => item.presetId === presetId);
  if (!preset) {
    throw new Error(`Unknown preset ${presetId}`);
  }
  const node = preset.nodes.find((item) => item.nodeId === nodeId);
  if (!node) {
    throw new Error(`Unknown node ${nodeId}`);
  }
  const layout = buildSiteLayout(preset);
  const shell: Box | null = await page.locator("#canvas-shell").boundingBox();
  const canvas: Box | null = await page.locator("#blueprint-canvas").boundingBox();
  if (!shell || !canvas) {
    throw new Error("Canvas not laid out");
  }
  const pad = designTokens.canvas.fitPaddingPx;
  const bounds = layout.viewBounds;
  const worldWidth = Math.max(1e-6, bounds.maxX - bounds.minX);
  const worldHeight = Math.max(1e-6, bounds.maxY - bounds.minY);
  const scale = Math.min(
    Math.max(1, shell.width - pad * 2) / worldWidth,
    Math.max(1, shell.height - pad * 2) / worldHeight,
  );
  const panX = (shell.width - worldWidth * scale) / 2 - bounds.minX * scale;
  const panY = (shell.height - worldHeight * scale) / 2 - bounds.minY * scale;
  const screenX = node.x * scale + panX;
  const screenY = node.y * scale + panY;
  return {
    x: canvas.x + screenX * (canvas.width / shell.width),
    y: canvas.y + screenY * (canvas.height / shell.height),
  };
}

async function dragCardToNode(
  page: Page,
  slot: number,
  presetId: string,
  nodeId: string,
  release = true,
): Promise<void> {
  const card = page.locator(`.aed-card[data-slot="${slot}"]`);
  const cardBox = await card.boundingBox();
  if (!cardBox) {
    throw new Error(`Card slot ${slot} not visible`);
  }
  const target = await nodeClientPoint(page, presetId, nodeId);
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 12 });
  if (release) {
    await page.mouse.up();
  }
}

test.describe("AED-Net 无头验收", () => {
  test("三套预设切换后指标数字正确", async ({ page }) => {
    await openApp(page);

    // 预设 1：锁定数字
    await expect(page.locator("#metric-planar2d")).toHaveText("100.00%");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-netgain")).toHaveText("+34.71pp");
    await expect(page.locator("#metric-mc-base")).toHaveText("48.20% (241/500)");
    await expect(page.locator("#metric-mc-opt")).toHaveText("86.40% (432/500)");
    await expect(page.locator("#metric-current-gap")).toHaveText("-34.71pp");
    await expect(page.locator("#optimal-list")).toContainText("TB_F3_X150");
    await expect(page.locator("#optimal-list")).toContainText("PG_X60_Y55");
    // 顶栏预设分段控件应贴合三个按钮，不被 flex 拉伸成横跨顶栏的空框
    const tabsBox = await page.locator("#preset-tabs").boundingBox();
    expect(tabsBox).toBeTruthy();
    expect((tabsBox as Box).width).toBeLessThan(520);

    // 预设 2：无电梯老旧社区 55 节点
    await page.locator('.preset-tab[data-preset-id="preset_2"]').click();
    await expect(page.locator('.preset-tab[data-preset-id="preset_2"]')).toHaveClass(/is-active/);
    await expect(page.locator("#candidate-count")).toHaveText("19");
    await expect(page.locator("#metric-optimal3d")).not.toHaveText("86.24%");
    await expect(page.locator("#optimal-list .node-tag")).toHaveCount(2);
    await expect(page.locator("#optimal-list")).not.toContainText("TB_F3_X150");
    await waitSettled(page);

    // 预设 3：晚间门禁综合体 25 节点，100.00% 且选址固定
    await page.locator('.preset-tab[data-preset-id="preset_3"]').click();
    await expect(page.locator('.preset-tab[data-preset-id="preset_3"]')).toHaveClass(/is-active/);
    await expect(page.locator("#candidate-count")).toHaveText("25");
    await expect(page.locator("#metric-planar2d")).toHaveText("100.00%");
    await expect(page.locator("#metric-current3d")).toHaveText("53.85%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("100.00%");
    await expect(page.locator("#optimal-list")).toContainText("CM_F0_X120");
    await expect(page.locator("#optimal-list")).toContainText("CM_F3_X120");
    await expect(page.locator("#optimal-list .node-tag")).toHaveCount(2);
    await waitSettled(page);

    // 切回预设 1，指标恢复
    await page.locator('.preset-tab[data-preset-id="preset_1"]').click();
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-mc-base")).toHaveText("48.20% (241/500)");
    await expect(page.locator("#metric-mc-opt")).toHaveText("86.40% (432/500)");
  });

  test("楼层切换：点击楼层条与键盘 0–6", async ({ page }) => {
    await openApp(page);

    await expect(page.locator(".floor-tab")).toHaveCount(6);
    await expect(page.locator('.floor-tab[data-floor="1"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 点击 F3
    await page.locator('.floor-tab[data-floor="3"]').click();
    await expect(page.locator('.floor-tab[data-floor="3"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator('.floor-tab[data-floor="1"]')).toHaveAttribute(
      "aria-selected",
      "false",
    );
    await expect(page.locator("#solve-status")).toContainText("切换至 F3");

    // 键盘 5 -> F5，键盘 6 -> F6
    await page.keyboard.press("5");
    await expect(page.locator('.floor-tab[data-floor="5"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("6");
    await expect(page.locator('.floor-tab[data-floor="6"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 预设 1 无 F0，按 0 应保持 F6
    await page.keyboard.press("0");
    await expect(page.locator('.floor-tab[data-floor="6"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 预设 3 有 F0–F4，按 0 切至 F0
    await page.locator('.preset-tab[data-preset-id="preset_3"]').click();
    await expect(page.locator(".floor-tab")).toHaveCount(5);
    await waitSettled(page);
    await page.keyboard.press("0");
    await expect(page.locator('.floor-tab[data-floor="0"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("#solve-status")).toContainText("切换至 F0");
  });

  test("拖拽落位后指标重算（满额 K=2 替换 A1）", async ({ page }) => {
    await openApp(page);
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "TB_F6_X75",
    );

    await dragCardToNode(page, 0, "preset_1", "PG_X60_Y55", false);

    // 拖拽中：实时预览 + 蓝色虚线下划线态
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await expect(page.locator("#metric-current3d")).toHaveClass(/is-preview/);
    await expect(page.locator("#current-mode")).toHaveText("拖动预览");
    await expect(page.locator("#solve-status")).toContainText("拖动中 → PG_X60_Y55");

    await page.mouse.up();

    // 松手提交后：最终指标与卡片落点同步
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await expect(page.locator("#current-mode")).toHaveText("当前方案");
    await expect(page.locator("#solve-status")).toContainText("松手提交 → PG_X60_Y55");
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "PG_X60_Y55",
    );
    await expect(page.locator('.aed-card[data-slot="1"]')).toHaveAttribute(
      "data-node-id",
      "TB_F1_X0",
    );
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-netgain")).toHaveText("+34.71pp");
    await expect(page.locator("#metric-current-gain")).toHaveText("+25.53pp");

    // 重置基线恢复 51.53%
    await page.locator("#reset-baseline").click();
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "TB_F6_X75",
    );
  });

  test("约束输入生效：台数预算与楼梯封锁", async ({ page }) => {
    await openApp(page);

    await page.locator("#constraint-input").fill("放3台");
    await page.locator(".btn-constraint").click();
    await expect(page.locator("#budget-badge")).toHaveText("K=3");
    await expect(page.locator("#placed-count")).toHaveText("2 / 3");
    await expect(page.locator("#solve-status")).toContainText("本地正则降级");
    await expect(page.locator("#solve-status")).toContainText("K=3");
    await waitSettled(page);

    await page.locator("#constraint-input").fill("封锁东侧楼梯");
    await page.locator(".btn-constraint").click();
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#solve-status")).toContainText("封锁10边");
    await expect(page.locator("#metric-current3d")).toHaveText("42.35%");
    await waitSettled(page);

    // 清空输入提交恢复原始场景
    await page.locator("#constraint-input").fill("");
    await page.locator(".btn-constraint").click();
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#solve-status")).toContainText("已清除约束");
  });

  test("PNG 导出触发下载且文件有效", async ({ page }) => {
    await openApp(page);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#export-png").click(),
    ]);
    const filename = download.suggestedFilename();
    expect(filename).toMatch(/^aed-net-preset_1-F1-\d{8}-\d{6}\.png$/);
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const info = await stat(filePath as string);
    expect(info.size).toBeGreaterThan(5000);
    const bytes = await readFile(filePath as string);
    expect(Array.from(bytes.subarray(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    await expect(page.locator("#solve-status")).toContainText("已导出 PNG");
  });

  test("Esc 取消拖拽并保持当前部署", async ({ page }) => {
    await openApp(page);

    await dragCardToNode(page, 0, "preset_1", "PG_X60_Y55", false);
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await expect(page.locator("#solve-status")).toContainText("拖动中");

    await page.keyboard.press("Escape");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#solve-status")).toContainText("已取消拖动");
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "TB_F6_X75",
    );
    await expect(page.locator("#current-mode")).toHaveText("基线");

    // 拖拽取消后鼠标松开不应产生落位
    await page.mouse.up();
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "TB_F6_X75",
    );
  });
});
