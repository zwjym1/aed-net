import { chromium } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 用 Chromium 以 file:// 直接打开 dist-single/index.html，实测单文件产物：
// 3D 单画布、三步工作流、台账编辑、预算/目标反推、导出下载与零控制台 error。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(root, "dist-single", "index.html");
const url = pathToFileURL(file).href;
const size = statSync(file).size;

const failures = [];
let passCount = 0;
function check(name, cond, detail = "") {
  if (cond) {
    passCount += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` :: ${detail}` : ""}`);
    console.log(`FAIL  ${name}${detail ? ` :: ${detail}` : ""}`);
  }
}

const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  acceptDownloads: true,
});
const page = await context.newPage();

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const allRequests = [];
page.on("console", (m) => {
  if (m.type() === "error") consoleErrors.push(m.text());
});
page.on("pageerror", (e) => pageErrors.push(e.message));
page.on("requestfailed", (r) => failedRequests.push(`${r.url()} :: ${r.failure()?.errorText}`));
page.on("request", (r) => allRequests.push(r.url()));

const click = (sel) => page.locator(sel).dispatchEvent("click");
const setInput = (sel, val) =>
  page.locator(sel).evaluate((el, next) => {
    el.value = next;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }, val);
const selectByValue = (sel, val) =>
  page.locator(sel).evaluate((el, next) => {
    el.value = next;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, val);
const selectByLabel = (label) =>
  page.locator("#building").evaluate((el, text) => {
    const option = Array.from(el.options).find((o) => o.textContent === text);
    if (!option) throw new Error(`找不到楼宇选项：${text}（实际 ${el.options.length} 项）`);
    el.value = option.value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, label);
const downloadByClick = async (sel) => {
  const [dl] = await Promise.all([
    page.waitForEvent("download", { timeout: 20_000 }),
    click(sel),
  ]);
  const p = await dl.path();
  const buf = p ? await readFile(p) : Buffer.alloc(0);
  return { name: dl.suggestedFilename(), buf, text: buf.toString("utf8") };
};

try {
  console.log(`FILE  ${file} (${size} bytes)`);
  await page.goto(url, { waitUntil: "load", timeout: 60_000 });

  // 1. 3D 单画布
  await page.locator("canvas").waitFor({ timeout: 30_000 });
  await page.locator('canvas[data-ready="true"]').waitFor({ timeout: 90_000 });
  await page.locator("main h1").waitFor({ timeout: 30_000 });
  check("首屏标题 = 四分钟能取回吗？", (await page.locator("main h1").innerText()) === "四分钟能取回吗？");
  check("仅 1 个 canvas", (await page.locator("canvas").count()) === 1);
  const canvasInfo = await page.locator("canvas").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      ready: el.dataset.ready,
      calls: Number(el.dataset.calls),
      box: `${Math.round(r.width)}x${Math.round(r.height)}`,
      webgl: Boolean(el.getContext("webgl2") || el.getContext("webgl")),
    };
  });
  console.log("CANVAS", JSON.stringify(canvasInfo));
  check("canvas data-ready=true 且已绘制", canvasInfo.ready === "true" && canvasInfo.calls > 0, JSON.stringify(canvasInfo));
  check("Draw Calls ≤ 60", canvasInfo.calls <= 60, `calls=${canvasInfo.calls}`);
  check("WebGL 上下文可用且铺满 1920x1080", canvasInfo.webgl && canvasInfo.box === "1920x1080", canvasInfo.box);
  check("初始 4 台 AED 标注", (await page.locator("#pins .aed").count()) === 4);
  const placeLabels = await page.locator("#pins .place").allTextContents();
  check("地名标注 >= 10 且含 齐鲁图书馆", placeLabels.length > 10 && placeLabels.includes("齐鲁图书馆"), `count=${placeLabels.length}`);

  // 2. 三步工作流 / 查盲区
  check("导航 3 步且默认 step1", (await page.locator("nav button").count()) === 3 && /\bon\b/.test((await page.locator('nav button[data-do="s1"]').getAttribute("class")) ?? ""));
  const small1 = await page.locator("main small").first().innerText();
  check("step1 早八 + 模拟现状 4 台", small1.includes("08:00–11:30") && small1.includes("模拟现状 · 4 台"), small1);
  const main1Text = await page.locator("main").innerText();
  check("step1 早八 1/50、49 超时、0 无可用路线", (await page.locator("main .metric strong").innerText()) === "1" && (await page.locator("main .metric").innerText()).includes("/ 50 栋能取回") && main1Text.includes("49 栋超时") && main1Text.includes("0 栋无可用路线"));
  check("#building 下拉 51 项", (await page.locator("#building option").count()) === 51);
  await click('#time button[data-do="night"]');
  check("深夜 → 0/50、50 栋无可用路线、4 个标注关闭", /\bnight\b/.test((await page.locator("body").getAttribute("class")) ?? "") && (await page.locator("main .metric strong").innerText()) === "0" && (await page.locator("main").innerText()).includes("50 栋无可用路线") && (await page.locator("#pins .off").count()) === 4);
  await click('#time button[data-do="morning"]');
  check("切回早八 → 1/50", (await page.locator("main .metric strong").innerText()) === "1");

  // 3. 第 1 步台账编辑
  await click('main button[data-do="edit"]');
  check("编辑态：完成编辑 + 隐藏下拉 + 初始 4 行", (await page.locator('main button[data-do="edit"]').innerText()).includes("完成编辑") && (await page.locator("#building").count()) === 0 && (await page.locator('[data-role="inventory"] .row').count()) === 4);
  await selectByValue("#aed-node", "out_607");
  await click('main button[data-do="add-aed"]');
  check("新增 out_607 → 5 台、5 行、早八 1→3、标注 5 个", (await page.locator("main small").first().innerText()).includes("模拟现状 · 5 台") && (await page.locator('[data-role="inventory"] .row').count()) === 5 && (await page.locator("main .metric strong").innerText()) === "3" && (await page.locator('[data-role="inventory"] [data-node="out_607"]').count()) === 1 && (await page.locator("#pins .aed, #pins .pillar").count()) === 5);
  await click('#time button[data-do="night"]');
  check("新增后深夜 0→1/50、23 栋无可用路线", (await page.locator("main .metric strong").innerText()) === "1" && (await page.locator("main").innerText()).includes("23 栋无可用路线"));
  await click('#time button[data-do="morning"]');
  await click('main button[data-do="rm:out_607"]');
  check("移除 out_607 → 回落 4 台、4 行、1/50", (await page.locator("main small").first().innerText()).includes("模拟现状 · 4 台") && (await page.locator('[data-role="inventory"] .row').count()) === 4 && (await page.locator("main .metric strong").innerText()) === "1");
  await click('main button[data-do="rm:b_1052917560_f1_mid"]');
  check("移除示范 1 台 → 3 台", (await page.locator("main small").first().innerText()).includes("模拟现状 · 3 台") && (await page.locator('[data-role="inventory"] .row').count()) === 3);
  await click('main button[data-do="reset-aed"]');
  check("恢复示范 → 4 台、1/50、下拉恢复、标注 4 个", (await page.locator("main small").first().innerText()).includes("模拟现状 · 4 台") && (await page.locator("main .metric strong").innerText()) === "1" && (await page.locator("#building").count()) === 1 && (await page.locator("#pins .aed, #pins .pillar").count()) === 4);

  // 4. 第 2 步预算 / 目标反推
  await click('nav button[data-do="s2"]');
  const step2Text = await page.locator("main").innerText();
  check("step2 标题 + 默认按预算 + 文案含 挪机 0 元/1.8 万/3.2 万", (await page.locator("main h1").innerText()) === "设备怎么摆？" && /\bon\b/.test((await page.locator('main button[data-do="mode-budget"]').getAttribute("class")) ?? "") && ["挪机 0 元", "1.8 万", "3.2 万"].every((t) => step2Text.includes(t)));
  await click('main button[data-do="budget:0"]');
  await click('main button[data-do="solve"]');
  const zero = page.locator("#plan-result");
  const zeroCosts = await zero.locator('[data-role="operations"] li').evaluateAll((els) => els.map((el) => el.getAttribute("data-cost")));
  check("预算 0 万 → 0.0/0.0、零元挪机 4 台、新购 0 台", (await zero.getAttribute("data-mode")) === "budget" && (await zero.locator('[data-role="spend"]').innerText()) === "0.0" && (await zero.locator('[data-role="remaining"]').innerText()) === "0.0" && (await zero.locator('[data-role="budget-counts"]').innerText()).includes("零元挪机 4 台 · 新购 0 台") && JSON.stringify(zeroCosts) === JSON.stringify(["0", "0", "0", "0"]), JSON.stringify(zeroCosts));
  await setInput("#budget", "3.6");
  await click('main button[data-do="solve"]');
  const b36 = page.locator("#plan-result");
  const b36Costs = await b36.locator('[data-role="operations"] li').evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-cost"))));
  const b36Sum = b36Costs.reduce((a, b) => a + b, 0);
  check("预算 3.6 万 → 4 挪机+2 新购、覆盖率 23.99%→65.73%、费用合计 3.6", (await b36.getAttribute("data-mode")) === "budget" && (await b36.locator('[data-role="spend"]').innerText()) === "3.6" && (await b36.locator('[data-role="remaining"]').innerText()) === "0.0" && (await b36.locator('[data-role="budget-counts"]').innerText()).includes("零元挪机 4 台 · 新购 2 台") && (await b36.innerText()).includes("综合覆盖率 23.99% → 65.73%") && b36Costs.length === 6 && Math.abs(b36Sum - 3.6) < 1e-6, JSON.stringify(b36Costs));
  await click('main button[data-do="mode-goal"]');
  await click('main button[data-do="solve"]');
  const goal = page.locator("#plan-result");
  const goalText = await goal.innerText();
  const phase1Costs = await goal.locator('[data-role="phase1"] li').evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-cost"))));
  const phase2 = await goal.locator('[data-role="phase2"] li').evaluateAll((els) => els.map((el) => ({ batch: Number(el.getAttribute("data-batch")), cost: Number(el.getAttribute("data-cost")), text: el.textContent ?? "" })));
  const phase2Sum = phase2.reduce((s, x) => s + x.cost, 0);
  check("目标 85% → 11 台/12.6 万/达成 85.79、一期 4 台 0 元、二期 7 批合计 12.6", /\bon\b/.test((await page.locator('main button[data-do="t:85"]').getAttribute("class")) ?? "") && (await goal.getAttribute("data-mode")) === "goal_seek" && (await goal.locator('[data-role="total-devices"]').innerText()) === "11" && (await goal.locator('[data-role="total-budget"]').innerText()) === "12.6" && (await goal.locator('[data-role="achieved"]').innerText()) === "85.79" && phase1Costs.length === 4 && phase1Costs.every((c) => c === 0) && phase2.length === 7 && Math.abs(phase2Sum - 12.6) < 1e-6 && goalText.includes("一期 · 0 元挪机（4 台）") && goalText.includes("二期 · 分批采购（7 台）") && (await goal.locator('[data-role="phase2-total"]').innerText()) === "12.6" && (await goal.locator('[data-role="budget-total"]').innerText()) === "12.6" && phase2[0].text.includes("第 1 批") && phase2[0].text.includes("国家重点实验室") && phase2[6].text.includes("第 7 批") && phase2[6].text.includes("累计 12.6 万元") && JSON.stringify(phase2.map((b) => b.batch)) === JSON.stringify([1, 2, 3, 4, 5, 6, 7]), JSON.stringify({ phase1Costs, phase2Costs: phase2.map((b) => b.cost), phase2Sum }));
  await click('main button[data-do="t:75"]');
  await click('main button[data-do="solve"]');
  const g75 = page.locator("#plan-result");
  const p2_75 = await g75.locator('[data-role="phase2"] li').evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-cost"))));
  const p2_75sum = p2_75.reduce((a, b) => a + b, 0);
  check("目标 75% → 9 台/9.0 万、二期 5 批合计 9.0", (await g75.locator('[data-role="total-devices"]').innerText()) === "9" && (await g75.locator('[data-role="total-budget"]').innerText()) === "9.0" && p2_75.length === 5 && Math.abs(p2_75sum - 9.0) < 1e-6, JSON.stringify(p2_75));
  await click('main button[data-do="t:85"]');
  await click('main button[data-do="solve"]');
  check("切回目标 85% → 11 台/12.6 万", (await page.locator('#plan-result [data-role="total-devices"]').innerText()) === "11" && (await page.locator('#plan-result [data-role="total-budget"]').innerText()) === "12.6");

  // 5. 第 3 步导出下载
  await click('nav button[data-do="s3"]');
  check("step3 建议单 + paper + 取机卡", (await page.locator("main h2").first().innerText()) === "后勤立项 · 布点建议单" && /\bpaper\b/.test((await page.locator("main").getAttribute("class")) ?? "") && (await page.locator("main article").innerText()).includes("本楼黄金四分钟取机指引卡"));
  const md = await downloadByClick('main button[data-do="md"]');
  check("导出 Markdown 建议单", md.name === "校园 AED 布点改造建议单.md" && md.text.includes("# 长清校区 · 校园 AED 布点改造建议单") && md.text.includes("按目标反推（目标 85%）：总台数 11 台，总预算 12.6 万元，达成 85.79%") && md.text.includes("## 二期 · 分批采购") && md.text.includes("第 7 批"), `name=${md.name} bytes=${md.buf.length}`);
  const cardMd = await downloadByClick('main button[data-do="card-md"]');
  check("导出取机卡 Markdown", cardMd.name === "本楼黄金四分钟取机指引卡.md" && cardMd.text.includes("本楼黄金四分钟取机指引卡") && cardMd.text.includes("不等电梯"), `name=${cardMd.name} bytes=${cardMd.buf.length}`);
  const isPng = (buf) => buf.length > 1000 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const reportPng = await downloadByClick('main button[data-do="report-png"]');
  check("导出建议单 PNG（PNG 签名）", reportPng.name === "校园 AED 布点改造建议单.png" && isPng(reportPng.buf), `name=${reportPng.name} bytes=${reportPng.buf.length}`);
  const cardPng = await downloadByClick('main button[data-do="card-png"]');
  check("导出取机卡 PNG（PNG 签名）", cardPng.name === "本楼黄金四分钟取机指引卡.png" && isPng(cardPng.buf), `name=${cardPng.name} bytes=${cardPng.buf.length}`);
  await selectByLabel("国家重点实验室");
  check("切换楼宇 → 取机卡标题同步", (await page.locator("main article h2").innerText()) === "国家重点实验室 · 本楼黄金四分钟取机指引卡");
  const html = await downloadByClick('main button[data-do="html"]');
  check("导出取机卡 HTML", html.name === "本楼黄金四分钟取机指引卡.html" && html.text.includes("<!doctype html>") && html.text.includes("国家重点实验室") && html.text.includes("不等电梯"), `name=${html.name} bytes=${html.buf.length}`);
  await page.evaluate(() => {
    window.__printed = 0;
    window.print = () => {
      window.__printed += 1;
    };
  });
  await click('main button[data-do="print"]');
  check("打印本卡触发 window.print 1 次", (await page.evaluate(() => window.__printed)) === 1);

  // 6. 高级抽屉
  await click("#expert");
  const drawerOk = (await page.locator("main h2").innerText()) === "计算依据与高级验证" && !/\bpaper\b/.test((await page.locator("main").getAttribute("class")) ?? "");
  await click('main button[data-do="stress"]');
  const stressText = (await page.locator("main").innerText()).match(/500 次中 (\d+) 次达标（当前方案）/)?.[0] ?? "";
  await setInput("#road", "封锁教学楼");
  await click('main button[data-do="block"]');
  const blockOk = (await page.locator("main").innerText()).includes("已封闭 218 条有向通行边");
  await click('main button[data-do="reset"]');
  const resetOk = (await page.locator("main").innerText()).includes("恢复全部道路");
  await click('main button[data-do="close"]');
  const closeOk = (await page.locator("main h2").first().innerText()) === "后勤立项 · 布点建议单";
  await click('nav button[data-do="s1"]');
  const backStep1Ok = (await page.locator("main h1").innerText()) === "四分钟能取回吗？" && (await page.locator("main .metric strong").innerText()) === "1";
  check("高级抽屉：打开 / 500 次压测 / 封路 218 边 / 恢复 / 关闭回查盲区", drawerOk && Boolean(stressText) && blockOk && resetOk && closeOk && backStep1Ok, JSON.stringify({ drawerOk, stressText, blockOk, resetOk, closeOk, backStep1Ok }));

  // 7. 网络与控制台
  const external = allRequests.filter((u) => !u.startsWith("file://") && !u.startsWith("data:") && !u.startsWith("blob:"));
  const extraFile = allRequests.filter((u) => u.startsWith("file://") && !u.startsWith(url));
  check("零外部请求（仅 file:// / data: / blob:）", external.length === 0, external.slice(0, 10).join(" | "));
  check("无额外 file:// 资源请求（真正自包含单文件）", extraFile.length === 0, extraFile.slice(0, 10).join(" | "));
  check("无 requestfailed", failedRequests.length === 0, failedRequests.slice(0, 10).join(" | "));
  check("console.error 为零", consoleErrors.length === 0, consoleErrors.join(" || "));
  check("pageerror 为零", pageErrors.length === 0, pageErrors.join(" || "));

  console.log("---- console.errors (verbatim) ----");
  console.log(consoleErrors.length ? consoleErrors.join("\n") : "(none)");
  console.log("---- pageerrors (verbatim) ----");
  console.log(pageErrors.length ? pageErrors.join("\n") : "(none)");
} catch (error) {
  failures.push("ABORTED: " + String(error));
  console.log("ABORTED: " + (error?.stack ?? String(error)));
  console.log("---- console.errors so far (verbatim) ----");
  console.log(consoleErrors.length ? consoleErrors.join("\n") : "(none)");
  console.log("---- pageerrors so far (verbatim) ----");
  console.log(pageErrors.length ? pageErrors.join("\n") : "(none)");
} finally {
  await browser.close();
  console.log(`\n==== file:// 实测：${passCount} passed, ${failures.length} failed ====`);
  if (failures.length) console.log("FAILURES:\n" + failures.join("\n"));
  process.exit(failures.length ? 1 : 0);
}
