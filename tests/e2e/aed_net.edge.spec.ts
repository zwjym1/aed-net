import { readFileSync } from "node:fs";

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
  return {
    x: canvas.x + (node.x * scale + panX) * (canvas.width / shell.width),
    y: canvas.y + (node.y * scale + panY) * (canvas.height / shell.height),
  };
}

async function submitConstraint(page: Page, text: string): Promise<void> {
  await page.locator("#constraint-input").fill(text);
  await page.locator(".btn-constraint").click();
}

test.describe("AED-Net 边界与异常验收", () => {
  test("约束异常输入：空/0台/乱码/超长均有明确反馈且不破坏 K", async ({ page }) => {
    await openApp(page);

    // 先施加一个有效约束，再验证空输入恢复
    await submitConstraint(page, "放3台");
    await expect(page.locator("#budget-badge")).toHaveText("K=3");
    await expect(page.locator("#solve-status")).toContainText("K=3");
    await submitConstraint(page, "");
    await expect(page.locator("#solve-status")).toHaveText("已清除约束 · 恢复原始场景");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#constraint-input")).not.toHaveAttribute("aria-invalid", "true");

    // 放0台：拒绝，保持 K=2 与原场景
    await submitConstraint(page, "放0台");
    await expect(page.locator("#solve-status")).toHaveText(
      "K 必须 ≥ 1（收到 K=0）· 已保持当前场景",
    );
    await expect(page.locator("#solve-status")).toHaveAttribute("data-tone", "error");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#placed-count")).toHaveText("2 / 2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#constraint-input")).toHaveAttribute("aria-invalid", "true");

    // 乱码：明确提示未识别，不改变场景
    await submitConstraint(page, "!!!??? 火星文乱码 @@@");
    await expect(page.locator("#solve-status")).toHaveText(
      "未识别到约束规则 · 已保持当前场景",
    );
    await expect(page.locator("#solve-status")).toHaveAttribute("data-tone", "error");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#constraint-input")).toHaveAttribute("aria-invalid", "true");

    // 超长输入：给出字数与上限
    const longText = "乱码".repeat(120);
    await submitConstraint(page, longText);
    await expect(page.locator("#solve-status")).toHaveText(
      `输入过长（${longText.length} 字，上限 200 字）· 已忽略`,
    );
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#constraint-input")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#constraint-input")).toHaveValue(longText);

    // 放99台：K 截断为候选上限 48，明确反馈且无 NaN/溢出
    await submitConstraint(page, "放99台");
    await expect(page.locator("#solve-status")).toContainText("K 99→48（候选上限）");
    await expect(page.locator("#solve-status")).toHaveAttribute("data-tone", "live");
    await expect(page.locator("#constraint-input")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#budget-badge")).toHaveText("K=48");
    await expect(page.locator("#placed-count")).toHaveText("2 / 48");
    await expect(page.locator("#metric-optimal3d")).toHaveText("100.00%");
    await expect(page.locator("#metric-mc-opt")).toHaveText("100.00% (500/500)");
    await expect(page.locator("#optimal-list .node-tag")).toHaveCount(5);
    await expect(page.locator("#optimal-list .node-tag--more")).toHaveText("+44");
    await expect(page.locator("#metrics-panel")).not.toContainText("NaN");
    await expect(page.locator("#metrics-panel")).not.toContainText("Infinity");
    const panelOverflow = await page.locator("#metrics-panel").evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(panelOverflow.scrollHeight).toBeLessThanOrEqual(panelOverflow.clientHeight + 1);
  });

  test("几何极端：封锁全部楼梯后的覆盖率与可达性呈现", async ({ page }) => {
    await openApp(page);

    await submitConstraint(page, "楼梯不可用");
    await expect(page.locator("#solve-status")).toContainText("封锁20边");
    await expect(page.locator("#metric-planar2d")).toHaveText("100.00%");
    await expect(page.locator("#metric-current3d")).toHaveText("14.82%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("51.76%");
    await expect(page.locator("#metric-netgain")).toHaveText("+36.94pp");
    await expect(page.locator("#metric-mc-base")).toHaveText("16.00% (80/500)");
    await expect(page.locator("#metric-mc-opt")).toHaveText("51.60% (258/500)");
    await expect(page.locator("#optimal-list")).toContainText("PG_X90_Y55");
    await expect(page.locator("#optimal-list")).toContainText("TB_F2_X0");
    await expect(page.locator("#metrics-panel")).not.toContainText("NaN");
    await expect(page.locator("#metrics-panel")).not.toContainText("Infinity");
  });

  test("几何极端：拖到不可放置节点、拖出画布、Esc 取消后重拖", async ({ page }) => {
    await openApp(page);
    const card = page.locator('.aed-card[data-slot="0"]');
    const cardBox = await card.boundingBox();
    const shell = await page.locator("#canvas-shell").boundingBox();
    if (!cardBox || !shell) {
      throw new Error("Layout unavailable");
    }
    const cardCenter = { x: cardBox.x + cardBox.width / 2, y: cardBox.y + cardBox.height / 2 };

    // 1) 拖到不可放置节点 PG_X0_Y100（canPlace=false，超出 28px 磁吸半径）
    const nonPlaceable = await nodeClientPoint(page, "preset_1", "PG_X0_Y100");
    await page.mouse.move(cardCenter.x, cardCenter.y);
    await page.mouse.down();
    await page.mouse.move(nonPlaceable.x, nonPlaceable.y, { steps: 12 });
    await expect(page.locator("#solve-status")).toContainText("拖动中");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await page.mouse.up();
    await expect(page.locator("#solve-status")).toContainText("已取消拖动 · 保持当前部署");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(card).toHaveAttribute("data-node-id", "TB_F6_X75");
    await expect(page.locator("#placed-count")).toHaveText("2 / 2");

    // 2) 拖出画布边界（移到右侧指标栏上方）后松手
    await page.mouse.move(cardCenter.x, cardCenter.y);
    await page.mouse.down();
    await page.mouse.move(shell.x + shell.width + 60, shell.y + 200, { steps: 12 });
    await expect(page.locator("#solve-status")).toContainText("拖动中");
    await page.mouse.up();
    await expect(page.locator("#solve-status")).toContainText("已取消拖动 · 保持当前部署");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(card).toHaveAttribute("data-node-id", "TB_F6_X75");

    // 3) 拖拽中途按 Esc 取消，再次拖拽仍可正常落位
    const target = await nodeClientPoint(page, "preset_1", "PG_X60_Y55");
    await page.mouse.move(cardCenter.x, cardCenter.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 12 });
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await page.keyboard.press("Escape");
    await expect(page.locator("#solve-status")).toContainText("已取消拖动");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await page.mouse.up();
    await expect(card).toHaveAttribute("data-node-id", "TB_F6_X75");

    await page.mouse.move(cardCenter.x, cardCenter.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 12 });
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await page.mouse.up();
    await expect(page.locator("#solve-status")).toContainText("松手提交 → PG_X60_Y55");
    await expect(page.locator("#metric-current3d")).toHaveText("77.06%");
    await expect(card).toHaveAttribute("data-node-id", "PG_X60_Y55");
    await expect(page.locator('.aed-card[data-slot="1"]')).toHaveAttribute(
      "data-node-id",
      "TB_F1_X0",
    );
  });

  test("数据边界：K=1、K 大于候选点数、切预设清空约束", async ({ page }) => {
    await openApp(page);

    // K=1：只保留 A1（TB_F6_X75），指标按单台重算
    await submitConstraint(page, "K=1");
    await expect(page.locator("#budget-badge")).toHaveText("K=1");
    await expect(page.locator("#placed-count")).toHaveText("1 / 1");
    await expect(page.locator(".aed-card")).toHaveCount(1);
    await expect(page.locator('.aed-card[data-slot="0"]')).toHaveAttribute(
      "data-node-id",
      "TB_F6_X75",
    );
    await expect(page.locator("#metric-current3d")).toHaveText("25.76%");
    await expect(page.locator("#metric-current-gain")).toHaveText("-25.76pp");
    // K=1 时求解器按单台预算重算最优，最优为 50.94%，距最优 -25.18pp
    await expect(page.locator("#metric-optimal3d")).toHaveText("50.94%");
    await expect(page.locator("#metric-netgain")).toHaveText("-0.59pp");
    await expect(page.locator("#metric-current-gap")).toHaveText("-25.18pp");
    await expect(page.locator("#solve-status")).toContainText("K=1");

    // K=99 大于候选点数 48：按候选上限应用，最优列表折叠为 4 个 + 余量
    await submitConstraint(page, "K=99");
    await expect(page.locator("#budget-badge")).toHaveText("K=48");
    await expect(page.locator("#solve-status")).toContainText("K 99→48（候选上限）");
    await expect(page.locator("#metric-optimal3d")).toHaveText("100.00%");
    await expect(page.locator("#optimal-list .node-tag:not(.node-tag--more)")).toHaveCount(4);
    await expect(page.locator("#optimal-list .node-tag--more")).toHaveText("+44");

    // 切预设：约束输入清空、K 回到新预设值、场景重置
    await submitConstraint(page, "放3台");
    await expect(page.locator("#budget-badge")).toHaveText("K=3");
    await page.locator('.preset-tab[data-preset-id="preset_3"]').click();
    await expect(page.locator("#constraint-input")).toHaveValue("");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#placed-count")).toHaveText("2 / 2");
    await expect(page.locator("#metric-optimal3d")).toHaveText("100.00%");
    await expect(page.locator("#metric-current3d")).toHaveText("53.85%");
    await expect(page.locator("#solve-status")).toContainText("预设已切换");
    await expect(page.locator("#constraint-input")).not.toHaveAttribute("aria-invalid", "true");

    await page.locator('.preset-tab[data-preset-id="preset_1"]').click();
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#constraint-input")).toHaveValue("");
  });

  test("弱网首屏：静态资源延迟 3 秒时展示可理解的加载态而非白屏", async ({ page }) => {
    await page.route("**/*", async (route) => {
      const request = route.request();
      if (request.resourceType() !== "document") {
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      await route.continue();
    });

    const start = Date.now();
    const nav = page.goto("/#classic", { waitUntil: "commit" });

    const bootScreen = page.locator("#boot-screen");
    await expect(bootScreen).toBeVisible();
    await expect(bootScreen).toContainText("AED-NET · 三维响应覆盖蓝图");
    await expect(bootScreen).toContainText("正在加载场景与求解器");
    const bootStyle = await bootScreen.evaluate((el) => {
      const style = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return {
        background: style.backgroundColor,
        width: rect.width,
        height: rect.height,
      };
    });
    expect(bootStyle.background).toBe("rgb(247, 247, 244)");
    expect(bootStyle.width).toBeGreaterThan(0);
    expect(bootStyle.height).toBeGreaterThan(0);
    // 静态资源尚在延迟中：应用未就绪，指标仍为占位符
    await expect(page.locator("#metric-optimal3d")).toHaveText("—");

    await nav;
    await expect(bootScreen).toBeHidden({ timeout: 60_000 });
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%", { timeout: 60_000 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(3000);
  });
});
