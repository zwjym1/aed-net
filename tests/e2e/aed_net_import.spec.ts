import { readFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import type { AedPreset, AedPresetPayload } from "../../src/types/aed";
import { preparePresetRuntime } from "../../src/ui/coverageEngine";

const payload = JSON.parse(
  readFileSync(new URL("../../data/aed_net_presets_payload.json", import.meta.url), "utf8"),
) as AedPresetPayload;
const sampleJson = JSON.parse(
  readFileSync(new URL("../../docs/sample-custom-scenario.json", import.meta.url), "utf8"),
) as AedPreset;
const samplePreset = sampleJson;
const sampleRuntime = preparePresetRuntime(samplePreset, payload.physicsConfig);

function pct(value: number): string {
  return `${value.toFixed(2)}%`;
}

function mcText(rate: number, covered: number, trials: number): string {
  return `${pct(rate)} (${covered}/${trials})`;
}

const expected = {
  planar2d: pct(sampleRuntime.baseline2D.coveragePct),
  current3d: pct(sampleRuntime.baseline3D.coveragePct),
  optimal3d: pct(sampleRuntime.optimal.coveragePct),
  mcBase: mcText(
    sampleRuntime.monteCarlo.baselineCoverageRatePct,
    sampleRuntime.monteCarlo.baselineCoveredTrials,
    sampleRuntime.monteCarlo.trials,
  ),
  mcOpt: mcText(
    sampleRuntime.monteCarlo.optimizedCoverageRatePct,
    sampleRuntime.monteCarlo.optimizedCoveredTrials,
    sampleRuntime.monteCarlo.trials,
  ),
};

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

async function submitJson(page: Page, text: string): Promise<void> {
  await page.locator("#import-scene").click();
  await expect(page.locator("#import-modal")).toBeVisible();
  await page.locator("#import-json").fill(text);
  await page.locator("#import-submit").click();
}

test.describe("AED-Net 自定义场景导入", () => {
  test("导入示例场景 → 指标重算 → 切回内置预设", async ({ page }) => {
    await openApp(page);
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));

    await submitJson(page, JSON.stringify(samplePreset));

    // 导入成功后关闭弹窗并标记自定义场景
    await expect(page.locator("#import-modal")).toBeHidden();
    await expect(page.locator("#custom-scene-badge")).toBeVisible();
    await expect(page.locator("#custom-scene-badge")).toHaveText("自定义场景");
    await expect(page.locator(".preset-tab.is-active")).toHaveCount(0);

    // 场景结构与指标均按自定义场景重算
    await expect(page.locator("#candidate-count")).toHaveText("5");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#placed-count")).toHaveText("1 / 2");
    await expect(page.locator(".floor-tab")).toHaveCount(2);
    await expect(page.locator('.floor-tab[data-floor="1"]')).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.locator("#metric-planar2d")).toHaveText(expected.planar2d);
    await expect(page.locator("#metric-current3d")).toHaveText(expected.current3d);
    await expect(page.locator("#metric-optimal3d")).toHaveText(expected.optimal3d);
    await expect(page.locator("#metric-mc-base")).toHaveText(expected.mcBase);
    await expect(page.locator("#metric-mc-opt")).toHaveText(expected.mcOpt);
    await expect(page.locator("#solve-status")).toContainText("已导入自定义场景");
    await waitSettled(page);

    // 2D/3D 切换仍可用
    await page.locator('.mode-btn[data-mode="2d"]').click();
    await expect(page.locator('.mode-btn[data-mode="2d"]')).toHaveClass(/is-active/);
    await expect(page.locator("#metric-current3d")).toHaveText(expected.current3d);
    await page.locator('.mode-btn[data-mode="3d"]').click();
    await expect(page.locator('.mode-btn[data-mode="3d"]')).toHaveClass(/is-active/);

    // 切回内置预设：标记消失，指标恢复
    await page.locator('.preset-tab[data-preset-id="preset_1"]').click();
    await expect(page.locator("#custom-scene-badge")).toBeHidden();
    await expect(page.locator('.preset-tab[data-preset-id="preset_1"]')).toHaveClass(
      /is-active/,
    );
    await expect(page.locator("#candidate-count")).toHaveText("48");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-mc-base")).toHaveText("48.20% (241/500)");
    await expect(page.locator("#metric-mc-opt")).toHaveText("86.40% (432/500)");

    // 其余内置预设仍可切换
    await page.locator('.preset-tab[data-preset-id="preset_2"]').click();
    await expect(page.locator("#candidate-count")).toHaveText("19");
    await expect(page.locator("#custom-scene-badge")).toBeHidden();

    expect(consoleErrors).toEqual([]);
  });

  test("导入失败给出字段级错误且事务式保持当前场景", async ({ page }) => {
    await openApp(page);

    const invalid = structuredClone(sampleJson) as unknown as Record<string, unknown>;
    const edges = invalid.edges as Array<Record<string, unknown>>;
    edges[2].dst = "TB_F9_X0";

    await submitJson(page, JSON.stringify(invalid));

    // 弹窗保持打开并展示具体错误
    await expect(page.locator("#import-modal")).toBeVisible();
    await expect(page.locator("#import-errors")).toBeVisible();
    await expect(page.locator("#import-errors")).toContainText("第 3 条边");
    await expect(page.locator("#import-errors")).toContainText("TB_F9_X0");

    // 当前内置场景完全未变
    await expect(page.locator("#custom-scene-badge")).toBeHidden();
    await expect(page.locator('.preset-tab[data-preset-id="preset_1"]')).toHaveClass(
      /is-active/,
    );
    await expect(page.locator("#candidate-count")).toHaveText("48");
    await expect(page.locator("#budget-badge")).toHaveText("K=2");
    await expect(page.locator("#metric-current3d")).toHaveText("51.53%");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");
    await expect(page.locator("#metric-mc-base")).toHaveText("48.20% (241/500)");

    // 空内容同样拒绝且不改变场景
    await page.locator("#import-json").fill("   ");
    await page.locator("#import-submit").click();
    await expect(page.locator("#import-errors")).toContainText("导入内容为空");
    await expect(page.locator("#metric-optimal3d")).toHaveText("86.24%");

    // 通过本地文件选择导入成功
    await page.locator("#import-file").setInputFiles({
      name: "sample-custom-scenario.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(sampleJson), "utf8"),
    });
    await expect(page.locator("#import-file-name")).toHaveText(
      "sample-custom-scenario.json",
    );
    await expect(page.locator("#import-json")).toHaveValue(/sample_campus/);
    await page.locator("#import-submit").click();
    await expect(page.locator("#import-modal")).toBeHidden();
    await expect(page.locator("#custom-scene-badge")).toBeVisible();
    await expect(page.locator("#metric-optimal3d")).toHaveText(expected.optimal3d);

    // 自定义场景生效后，再导入非法内容仍保持自定义场景不变
    await submitJson(page, "{ not valid json");
    await expect(page.locator("#import-errors")).toContainText("JSON 解析失败");
    await expect(page.locator("#custom-scene-badge")).toBeVisible();
    await expect(page.locator("#candidate-count")).toHaveText("5");
    await expect(page.locator("#metric-optimal3d")).toHaveText(expected.optimal3d);
    await expect(page.locator("#metric-mc-opt")).toHaveText(expected.mcOpt);

    // Esc 关闭弹窗
    await page.keyboard.press("Escape");
    await expect(page.locator("#import-modal")).toBeHidden();
  });
});
