import {
  clickPeriod,
  clickStep,
  closeDrawer,
  expect,
  installKernel,
  openApp,
  openDrawer,
  readDownloadBuffer,
  readDownloadText,
  selectByLabel,
  selectByValue,
  selectPreset,
  setInput,
  test,
  waitCanvasReady,
} from "./support";

const PLACEHOLDER = /(运动场地\s*\d+|宿舍群\s*\d+|建筑\s*\d+)/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PERIOD_HOURS = {
  morning: "08:00–11:30",
  meal: "11:30–13:30",
  evening: "16:30–21:00",
  night: "22:30–06:30",
} as const;
const PREVIEW_TARGET = "b_1038721066_f1_mid";
const FACILITY_KIND_LABEL: Record<string, string> = {
  indoor_public: "▣ 室内壁挂",
  indoor_24h_staffed: "⌂ 宿管站 24h",
  outdoor_24h_pillar: "▥ 室外恒温立柱",
};

interface EvaluationView {
  coveredPeople: number;
  totalActivePeople: number;
  coveredPeoplePct: number;
  lateNightCoveredPeople: number;
}
interface FocusView {
  ownCoveredPeople: number;
  netAddedPeople: number;
  overlapPct: number;
  facilityType: string;
}
interface KpiView {
  reachableCount: number;
  timeoutCount: number;
  unavailableCount: number;
  activeBuildings: number;
}
interface BudgetView {
  mode: "budget";
  budgetWan: number;
  spendWan: number;
  remainingWan: number;
  totalDevices: number;
  operations: Array<{ action: string; costWan: number; nodeId: string; facilityType: string }>;
  purchases: Array<{ action: string; costWan: number; facilityType: string }>;
  beforeCoveredPeople: number;
  afterCoveredPeople: number;
  beforeComposite: number;
  afterComposite: number;
}
interface GoalView {
  mode: "goal_seek";
  targetCoveragePct: number;
  totalDevices: number;
  totalBudgetWan: number;
  achievedCoveragePct: number;
  beforeCoveredPeople: number;
  afterCoveredPeople: number;
  beforeNightPeople: number;
  afterNightPeople: number;
  phase1Relocations: Array<{ action: string; costWan: number; facilityType: string }>;
  phase2Procurement: Array<{
    batch: number;
    action: string;
    actionLabel: string;
    costWan: number;
    label: string;
    cumulativeWan: number;
  }>;
}
interface PlansView {
  budget0: BudgetView;
  budget36: BudgetView;
  goal85: GoalView;
  goal75: GoalView;
}

const fmtPeople = (value: number) => value.toLocaleString("en-US");
const fmtTime = (seconds: number) =>
  Number.isFinite(seconds)
    ? `${Math.floor(Math.ceil(seconds) / 60)}分${String(Math.ceil(seconds) % 60).padStart(2, "0")}秒`
    : "无可用路线";

let plansCache: PlansView | undefined;
async function loadPlans(page: import("@playwright/test").Page): Promise<PlansView> {
  if (plansCache) {
    return plansCache;
  }
  plansCache = await page.evaluate(() => {
    const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
    const kernel = bridge.kernel;
    const budgetSummary = (plan: any): BudgetView => ({
      mode: plan.mode,
      budgetWan: plan.budgetWan,
      spendWan: plan.spendWan,
      remainingWan: plan.remainingWan,
      totalDevices: plan.totalDevices,
      operations: plan.operations.map((op: any) => ({
        action: op.action,
        costWan: op.costWan,
        nodeId: op.nodeId,
        facilityType: op.facilityType,
      })),
      purchases: plan.purchases.map((op: any) => ({
        action: op.action,
        costWan: op.costWan,
        facilityType: op.facilityType,
      })),
      beforeCoveredPeople: plan.before.coveredPeople,
      afterCoveredPeople: plan.after.coveredPeople,
      beforeComposite: plan.before.compositeCoveragePct,
      afterComposite: plan.after.compositeCoveragePct,
    });
    const goalSummary = (plan: any): GoalView => ({
      mode: plan.mode,
      targetCoveragePct: plan.targetCoveragePct,
      totalDevices: plan.totalDevices,
      totalBudgetWan: plan.totalBudgetWan,
      achievedCoveragePct: plan.achievedCoveragePct,
      beforeCoveredPeople: plan.before.coveredPeople,
      afterCoveredPeople: plan.after.coveredPeople,
      beforeNightPeople: plan.before.lateNightCoveredPeople,
      afterNightPeople: plan.after.lateNightCoveredPeople,
      phase1Relocations: plan.phase1Relocations.map((op: any) => ({
        action: op.action,
        costWan: op.costWan,
        facilityType: op.facilityType,
      })),
      phase2Procurement: plan.phase2Procurement.map((item: any) => ({
        batch: item.batch,
        action: item.action,
        actionLabel: item.actionLabel,
        costWan: item.costWan,
        label: item.label,
        cumulativeWan: item.cumulativeWan,
      })),
    });
    return {
      budget0: budgetSummary(kernel.planByBudget(0, "all_day")),
      budget36: budgetSummary(kernel.planByBudget(3.6, "all_day")),
      goal85: goalSummary(kernel.planByGoalSeek(85, "all_day")),
      goal75: goalSummary(kernel.planByGoalSeek(75, "all_day")),
    };
  });
  return plansCache;
}

test.describe("AED-Net 一镜到底三步工作流验收", () => {
  test("首屏：覆盖人数 HUD、现役楼栋口径与本楼 2F 往返耗时 < 240s", async ({ page }) => {
    await openApp(page);
    await installKernel(page);

    await expect(page.locator("#campus")).toHaveValue("长清校区");
    await expect(page.locator("nav button")).toHaveCount(3);
    await expect(page.locator('nav button[data-do="s1"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator("main small").first()).toContainText("08:00–11:30");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 4 台");

    // 首屏 HUD 人数、楼栋口径与内核实时评估一致
    const facts = await page.evaluate(() => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      const kernel = bridge.kernel;
      const ids = kernel.getExistingInventory().map((item: any) => item.nodeId as string);
      const ev = kernel.evaluateLivePlacement(ids, -1, null, { periodId: "morning" });
      const kpi = kernel.getKpi("morning");
      const b8 = bridge.graph.buildings.find((b: any) => b.name === "八号楼");
      const t2 = bridge.graph.buildings.find((b: any) => b.name === "2#教学楼");
      const row8 = kernel.row(b8.id, "morning", ids);
      const row2 = kernel.row(t2.id, "morning", ids);
      return {
        baseCount: ids.length,
        frontCount: kernel.selectableBuildings().length,
        evaluation: {
          coveredPeople: ev.coveredPeople,
          totalActivePeople: ev.totalActivePeople,
          coveredPeoplePct: ev.coveredPeoplePct,
          lateNightCoveredPeople: ev.lateNightCoveredPeople,
        },
        kpi: {
          reachableCount: kpi.reachableCount,
          timeoutCount: kpi.timeoutCount,
          unavailableCount: kpi.unavailableCount,
        },
        eightRowSeconds: row8.seconds,
        teachingLevels: t2.levels,
        teachingSeconds: row2.seconds,
      };
    });
    const morning = facts.evaluation;
    expect(facts.frontCount).toBe(50);
    expect(morning.coveredPeople).toBeGreaterThan(0);
    await expect(page.locator("#coverage-hud")).toContainText(
      `当前覆盖 ${fmtPeople(morning.coveredPeople)} / ${fmtPeople(morning.totalActivePeople)} 人（${Math.round(morning.coveredPeoplePct)}%）`,
    );
    await expect(page.locator("#covered-people")).toHaveText(fmtPeople(morning.coveredPeople));
    await expect(page.locator("#total-people")).toHaveText(fmtPeople(morning.totalActivePeople));
    await expect(page.locator("#people-pct")).toHaveText(`${Math.round(morning.coveredPeoplePct)}%`);
    await expect(page.locator("#night-people")).toHaveText(fmtPeople(morning.lateNightCoveredPeople));

    // 楼栋口径与典型盲区
    await expect(page.locator("main .metric strong")).toHaveText(String(facts.kpi.reachableCount));
    await expect(page.locator("main .metric")).toContainText(`/ ${facts.frontCount} 栋能取回`);
    await expect(page.locator("main")).toContainText(`${facts.kpi.timeoutCount} 栋超时`);
    await expect(page.locator("main")).toContainText(`${facts.kpi.unavailableCount} 栋无可用路线`);
    await expect(page.locator("#building option")).toHaveCount(facts.frontCount + 1);
    await expect(page.locator("#pins [data-node]")).toHaveCount(facts.baseCount);
    const demos = page.locator('main button[data-do^="b:"]');
    await expect(demos).toHaveCount(3);
    await expect(demos.first()).toContainText("八号楼");
    await expect(demos.first()).toContainText(fmtTime(facts.eightRowSeconds));

    // 直线画圈对比开关
    const ring = page.locator('main button[data-do="ring"]');
    await ring.dispatchEvent("click");
    await expect(ring).toHaveClass(/\bon\b/);
    await ring.dispatchEvent("click");
    await expect(ring).not.toHaveClass(/\bon\b/);

    // 本楼 2F：2#教学楼（≥3 层，默认从 2 楼出发）到本楼一楼大厅 AED 往返 < 240s
    expect(facts.teachingLevels).toBeGreaterThanOrEqual(3);
    expect(facts.teachingSeconds).toBeGreaterThanOrEqual(85);
    expect(facts.teachingSeconds).toBeLessThan(240);
    await selectByLabel(page, "2#教学楼");
    const detail = page.locator("main .detail");
    await expect(detail).toContainText(`往返 ${fmtTime(facts.teachingSeconds)}`);
    await expect(detail).toContainText("四分钟内能取回 · 2#教学楼 · 一楼 大厅");
    await expect(detail).toContainText("深夜：无可用路线");

    // 取机卡同步标注“从 2 楼走楼梯下一楼”，往返耗时与首屏一致
    await clickStep(page, 3);
    const card = page.locator("main article");
    await expect(card).toContainText("从 2 楼走楼梯下一楼");
    await expect(card).toContainText(`预计往返 ${fmtTime(facts.teachingSeconds)}`);
  });

  test("四时段切换：人群分布与覆盖人数实时更新，深夜门禁同步", async ({ page }) => {
    await openApp(page);
    await installKernel(page);

    // 内核四时段人群分布确实不同（早八教学楼、深夜宿舍聚集）
    const population = await page.evaluate(() => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      const model = bridge.kernel.getPopulationModel();
      const slots = ["morning_rush", "noon_peak", "evening_sport", "late_night"];
      return {
        signatures: slots.map((slot: string) =>
          model.byTimeSlot[slot].dots
            .slice(0, 16)
            .map((dot: any) => `${dot.x.toFixed(1)},${dot.z.toFixed(1)}`)
            .join("|"),
        ),
        nightDormShare: model.byTimeSlot.late_night.categorySharePct.dormitory,
      };
    });
    expect(new Set(population.signatures).size).toBe(4);
    expect(population.nightDormShare).toBeGreaterThanOrEqual(95);

    await expect(page.locator('#time button[data-do="morning"]')).toHaveClass(/\bon\b/);
    // 页面不刷新标记：切换时段必须是同一页面实时重算
    await page.evaluate(() => {
      (window as unknown as { __e2eMarker?: number }).__e2eMarker = 20261225;
    });

    const seenCovered: number[] = [];
    for (const period of ["morning", "meal", "evening", "night"] as const) {
      const snapshot = await page.evaluate((periodId) => {
        const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
        const kernel = bridge.kernel;
        const ids = kernel.getExistingInventory().map((item: any) => item.nodeId as string);
        const ev = kernel.evaluateLivePlacement(ids, -1, null, { periodId });
        const kpi = kernel.getKpi(periodId);
        return {
          baseCount: ids.length,
          coveredPeople: ev.coveredPeople,
          totalActivePeople: ev.totalActivePeople,
          coveredPeoplePct: ev.coveredPeoplePct,
          lateNightCoveredPeople: ev.lateNightCoveredPeople,
          reachableCount: kpi.reachableCount,
          timeoutCount: kpi.timeoutCount,
          unavailableCount: kpi.unavailableCount,
          activeBuildings: kpi.activeBuildings,
        };
      }, period);
      seenCovered.push(snapshot.coveredPeople);

      await clickPeriod(page, period);
      await expect(page.locator(`#time button[data-do="${period}"]`)).toHaveClass(/\bon\b/);
      await expect(page.locator("main small").first()).toContainText(PERIOD_HOURS[period]);
      await expect(page.locator("#coverage-hud")).toContainText(
        `当前覆盖 ${fmtPeople(snapshot.coveredPeople)} / ${fmtPeople(snapshot.totalActivePeople)} 人（${Math.round(snapshot.coveredPeoplePct)}%）`,
      );
      await expect(page.locator("#covered-people")).toHaveText(fmtPeople(snapshot.coveredPeople));
      await expect(page.locator("#people-pct")).toHaveText(`${Math.round(snapshot.coveredPeoplePct)}%`);
      await expect(page.locator("#night-people")).toHaveText(
        fmtPeople(snapshot.lateNightCoveredPeople),
      );
      await expect(page.locator("main .metric strong")).toHaveText(String(snapshot.reachableCount));
      await expect(page.locator("main .metric")).toContainText(
        `/ ${snapshot.activeBuildings} 栋能取回`,
      );
      await expect(page.locator("main .row")).toContainText(`${snapshot.timeoutCount} 栋超时`);
      await expect(page.locator("main .row")).toContainText(
        `${snapshot.unavailableCount} 栋无可用路线`,
      );
      expect(
        await page.evaluate(
          () => (window as unknown as { __e2eMarker?: number }).__e2eMarker,
        ),
      ).toBe(20261225);

      if (period === "night") {
        await expect(page.locator("body")).toHaveClass(/\bnight\b/);
        await expect(page.locator("main")).toContainText(
          "22:30 起普通室内点位关闭，需找 24h 宿管站、岗亭或室外立柱。",
        );
        await expect(page.locator("#pins .off")).toHaveCount(snapshot.baseCount);
        expect(await page.locator("#pins .lock").count()).toBeGreaterThan(0);
        await expect(page.locator('main button[data-do^="b:"]')).toHaveCount(0);
      } else {
        await expect(page.locator("body")).not.toHaveClass(/\bnight\b/);
      }
    }
    // 四个时段覆盖人数互不相同（4,800 / 1,080 / 1,160 / 0）且随切换实时刷新
    expect(new Set(seenCovered).size).toBe(4);
    expect(seenCovered).toEqual([4800, 1080, 1160, 0]);
  });

  test("预设 1/2/3 切换：指标、校园标注与工作流状态复位", async ({ page }) => {
    await openApp(page);

    await selectPreset(page, 1, "1 / 1 栋能取回");
    await expect(page.locator("#campus")).toHaveValue("预设 1 · 教学楼与操场");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 1 台");
    await expect(page.locator("main")).toContainText("0 栋超时");
    await expect(page.locator("main")).toContainText("0 栋无可用路线");
    await expect(page.locator("#building option")).toHaveCount(2);
    await expect(page.locator('main button[data-do^="b:"]')).toHaveCount(0);
    await expect(page.locator("#pins [data-node]")).toHaveCount(1);

    await clickPeriod(page, "night");
    await expect(page.locator("body")).toHaveClass(/\bnight\b/);
    await selectPreset(page, 2, "3 / 3 栋能取回");
    await expect(page.locator("#campus")).toHaveValue("预设 2 · 老旧社区");
    await expect(page.locator("body")).not.toHaveClass(/\bnight\b/);
    await expect(page.locator('#time button[data-do="morning"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 3 台");
    await expect(page.locator("main")).toContainText("0 栋超时");
    await expect(page.locator("#building option")).toHaveCount(4);
    await expect(page.locator("#pins [data-node]")).toHaveCount(3);

    await selectPreset(page, 3, "1 / 1 栋能取回");
    await expect(page.locator("#campus")).toHaveValue("预设 3 · 门禁综合体");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 1 台");
    await expect(page.locator("#building option")).toHaveCount(2);
    await expect(page.locator("#pins [data-node]")).toHaveCount(1);
    await clickPeriod(page, "meal");
    await expect(page.locator("main .metric strong")).toHaveText("1");

    await clickStep(page, 2);
    await expect(page.locator("main h1")).toHaveText("设备怎么摆？");
    await selectPreset(page, 0, "4 / 50 栋能取回");
    await expect(page.locator("#campus")).toHaveValue("长清校区");
    await expect(page.locator('nav button[data-do="s1"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator("main .metric strong")).toHaveText("4");
    await expect(page.locator("#building option")).toHaveCount(51);
  });

  test("第 1 步编辑现有 AED 台账：增删实时重算覆盖人数与夜间可达", async ({ page }) => {
    await openApp(page);
    await installKernel(page);
    const morning = await page.evaluate(() => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      const ids = bridge.kernel.getExistingInventory().map((item: any) => item.nodeId as string);
      const ev = bridge.kernel.evaluateLivePlacement(ids, -1, null, { periodId: "morning" });
      return {
        coveredPeople: ev.coveredPeople,
        lateNightCoveredPeople: ev.lateNightCoveredPeople,
      };
    });
    await expect(page.locator("#covered-people")).toHaveText(fmtPeople(morning.coveredPeople));
    await expect(page.locator("main .metric strong")).toHaveText("4");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 4 台");

    await page.locator('main button[data-do="edit"]').dispatchEvent("click");
    await expect(page.locator('main button[data-do="edit"]')).toContainText("完成编辑");
    await expect(page.locator("#building")).toHaveCount(0);
    await expect(page.locator('[data-role="inventory"] .row')).toHaveCount(4);

    const picked = await page.locator("#aed-node option").evaluateAll((els) => {
      const option = els.find((el) => /宿管站 24h|室外恒温柱/.test(el.textContent ?? ""));
      return option
        ? { value: (option as HTMLOptionElement).value, text: option.textContent ?? "" }
        : null;
    });
    expect(picked, "应存在 24h 宿管站或室外恒温柱候选点").not.toBeNull();
    const afterAdd = await page.evaluate((nodeId) => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      const editKernel = new bridge.Dispatch(bridge.graph);
      editKernel.addExistingAed(nodeId);
      const morning = editKernel.evaluateLivePlacement(editKernel.base, -1, null, {
        periodId: "morning",
      });
      const night = editKernel.getKpi("night");
      return {
        coveredPeople: morning.coveredPeople,
        totalActivePeople: morning.totalActivePeople,
        coveredPeoplePct: morning.coveredPeoplePct,
        lateNightCoveredPeople: morning.lateNightCoveredPeople,
        nightReachable: night.reachableCount,
      };
    }, picked!.value);

    await selectByValue(page, "#aed-node", picked!.value);
    await page.locator('main button[data-do="add-aed"]').dispatchEvent("click");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 5 台");
    await expect(page.locator('[data-role="inventory"] .row')).toHaveCount(5);
    await expect(
      page.locator(`[data-role="inventory"] [data-node="${picked!.value}"]`),
    ).toHaveCount(1);
    await expect(page.locator("#coverage-hud")).toContainText(
      `当前覆盖 ${fmtPeople(afterAdd.coveredPeople)} / ${fmtPeople(afterAdd.totalActivePeople)} 人（${Math.round(afterAdd.coveredPeoplePct)}%）`,
    );
    await expect(page.locator("#night-people")).toHaveText(
      fmtPeople(afterAdd.lateNightCoveredPeople),
    );

    await clickPeriod(page, "night");
    await expect(page.locator("main .metric strong")).toHaveText(String(afterAdd.nightReachable));
    expect(afterAdd.lateNightCoveredPeople).toBeGreaterThan(morning.lateNightCoveredPeople);
    await expect(page.locator("#night-people")).toHaveText(
      fmtPeople(afterAdd.lateNightCoveredPeople),
    );
    await clickPeriod(page, "morning");
    await expect(page.locator("#covered-people")).toHaveText(fmtPeople(afterAdd.coveredPeople));

    await page.locator(`main button[data-do="rm:${picked!.value}"]`).dispatchEvent("click");
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 4 台");
    await expect(page.locator('[data-role="inventory"] .row')).toHaveCount(4);
    await expect(page.locator("#covered-people")).toHaveText(fmtPeople(morning.coveredPeople));
    await expect(page.locator("main .metric strong")).toHaveText("4");

    await page.locator('main button[data-do="reset-aed"]').dispatchEvent("click");
    await expect(page.locator('[data-role="inventory"]')).toHaveCount(0);
    await expect(page.locator("main")).toContainText("示范 4 台");
    await expect(page.locator("#building")).toHaveCount(1);
  });

  test("单台 AED 悬停与拖拽预览：净增人数与重叠比例与内核返回一致", async ({ page }) => {
    // 无头软件光栅化下持续 rAF 会阻塞输入事件；悬停/拖拽只需标注投影稳定，
    // 因此沿用后台 2.5fps 节流并等待相机就位，真实帧率由 campus_real 用例覆盖。
    await openApp(page);
    await installKernel(page);
    await waitCanvasReady(page, 120_000);
    const bubble = page.locator(".coverage-bubble");

    // 1) 依次悬停 4 台现有 AED：气泡文案与内核 evaluateLivePlacement 一致
    const hoverExpectations = (await page.evaluate(() => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      const kernel = bridge.kernel;
      const ids = kernel.getExistingInventory().map((item: any) => item.nodeId as string);
      return ids.map((id: string, index: number) => {
        const ev = kernel.evaluateLivePlacement(ids, index, null, { periodId: "morning" });
        return {
          id,
          coveredPeople: ev.coveredPeople,
          baseCount: ids.length,
          focus: {
            ownCoveredPeople: ev.focusMetrics.ownCoveredPeople,
            netAddedPeople: ev.focusMetrics.netAddedPeople,
            overlapPct: ev.focusMetrics.overlapPct,
            facilityType: ev.focusMetrics.facilityType,
          } as FocusView,
        };
      });
    })) as Array<{ id: string; coveredPeople: number; baseCount: number; focus: FocusView }>;
    const baseIds = hoverExpectations.map((item) => item.id);
    expect(baseIds).toHaveLength(4);
    for (const item of hoverExpectations) {
      const pin = page.locator(`#pins [data-node="${item.id}"]`);
      const box = await pin.boundingBox();
      expect(box, `AED ${item.id} 应在视野内`).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await expect(bubble).toBeVisible();
      await expect(bubble).toContainText(`本台覆盖 ${fmtPeople(item.focus.ownCoveredPeople)} 人`);
      await expect(bubble).toContainText(`独立覆盖 +${fmtPeople(item.focus.netAddedPeople)} 人`);
      await expect(bubble).toContainText(`与隔壁重叠 ${Math.round(item.focus.overlapPct)}%`);
      await expect(page.locator("#covered-people")).toHaveText(fmtPeople(item.coveredPeople));
    }
    await page.mouse.move(8, 8);
    await expect(bubble).toBeHidden();

    // 2) 拖拽第一台 AED 到 1#公共教学楼候选点：气泡与 HUD 显示预览值（未落账）
    const preview = await page.evaluate(
      ([fromIndex, previewId]) => {
        const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
        const kernel = bridge.kernel;
        const ids = kernel.getExistingInventory().map((item: any) => item.nodeId as string);
        const ev = kernel.evaluateLivePlacement(ids, fromIndex, previewId, {
          periodId: "morning",
        });
        return {
          coveredPeople: ev.coveredPeople,
          totalActivePeople: ev.totalActivePeople,
          coveredPeoplePct: ev.coveredPeoplePct,
          lateNightCoveredPeople: ev.lateNightCoveredPeople,
          focus: {
            ownCoveredPeople: ev.focusMetrics.ownCoveredPeople,
            netAddedPeople: ev.focusMetrics.netAddedPeople,
            overlapPct: ev.focusMetrics.overlapPct,
            facilityType: ev.focusMetrics.facilityType,
          } as FocusView,
        };
      },
      [0, PREVIEW_TARGET] as [number, string],
    );
    const previewKind = FACILITY_KIND_LABEL[preview.focus.facilityType];
    expect(preview.focus.ownCoveredPeople).toBeGreaterThan(preview.focus.netAddedPeople);
    expect(preview.focus.overlapPct).toBeGreaterThan(0);

    async function startDragFromFirstPin(): Promise<void> {
      const pinBox = await page.locator(`#pins [data-node="${baseIds[0]}"]`).boundingBox();
      expect(pinBox).not.toBeNull();
      const cx = pinBox!.x + pinBox!.width / 2;
      const cy = pinBox!.y + pinBox!.height / 2;
      await page.mouse.move(cx, cy);
      await expect(bubble).toContainText(
        `本台覆盖 ${fmtPeople(hoverExpectations[0].focus.ownCoveredPeople)} 人`,
      );
      await page.mouse.down();
      await expect(page.locator(".snap-point")).not.toHaveCount(0);
      const style = await page
        .locator(`.snap-point[data-node-id="${PREVIEW_TARGET}"]`)
        .evaluate((el) => (el as HTMLElement).style.transform);
      const match = style.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
      expect(match, "候选点投影坐标应可解析").not.toBeNull();
      const x = Number(match![1]);
      const y = Number(match![2]);
      // 指针捕获后直接投到候选点中心即触发最近点吸附，避免多余 pointermove 触发重算
      await page.mouse.move(x, y);
      await expect(page.locator(".snap-point.snap")).toHaveAttribute(
        "data-node-id",
        PREVIEW_TARGET,
      );
    }

    await startDragFromFirstPin();
    await expect(bubble).toContainText(
      `${previewKind} · 本台覆盖 ${fmtPeople(preview.focus.ownCoveredPeople)} 人`,
    );
    await expect(bubble).toContainText(`独立覆盖 +${fmtPeople(preview.focus.netAddedPeople)} 人`);
    await expect(bubble).toContainText(`与隔壁重叠 ${Math.round(preview.focus.overlapPct)}%`);
    await expect(page.locator("#coverage-hud")).toContainText(
      `当前覆盖 ${fmtPeople(preview.coveredPeople)} / ${fmtPeople(preview.totalActivePeople)} 人（${Math.round(preview.coveredPeoplePct)}%）`,
    );
    await expect(page.locator("#night-people")).toHaveText(
      fmtPeople(preview.lateNightCoveredPeople),
    );

    // 3) Escape 取消：不落账，台账、HUD 与标注全部还原
    await page.keyboard.press("Escape");
    await expect(bubble).toBeHidden();
    await expect(page.locator(".snap-point")).toHaveCount(0);
    await expect(page.locator("#pins .dragging")).toHaveCount(0);
    await expect(page.locator("#covered-people")).toHaveText(
      fmtPeople(hoverExpectations[0].coveredPeople),
    );
    await expect(page.locator("main")).toContainText("示范 4 台");
    expect(
      await page
        .locator("#pins .aed")
        .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.node)),
    ).toEqual(baseIds);
    // 释放物理鼠标按键：WebKit 在按键仍按下时会忽略后续 pointerdown；再移出标注区重置 hover 态
    await page.mouse.up();
    await page.mouse.move(8, 8);
    await expect(bubble).toBeHidden();

    // 4) 再次拖拽并松手确认：保留台账顺序与数量，结果与内核移机后一致
    await startDragFromFirstPin();
    await page.mouse.up();
    const moved = await page.evaluate(
      ([from, to]) => {
        const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
        const movedKernel = new bridge.Dispatch(bridge.graph);
        movedKernel.moveExistingAed(from, to);
        const ev = movedKernel.evaluateLivePlacement(movedKernel.base, -1, null, {
          periodId: "morning",
        });
        return {
          base: movedKernel.base as string[],
          coveredPeople: ev.coveredPeople,
          totalActivePeople: ev.totalActivePeople,
          coveredPeoplePct: ev.coveredPeoplePct,
          lateNightCoveredPeople: ev.lateNightCoveredPeople,
        };
      },
      [baseIds[0], PREVIEW_TARGET] as [string, string],
    );
    await expect(page.locator("main")).toContainText("已登记 4 台");
    expect(moved.base).toHaveLength(baseIds.length);
    await expect
      .poll(async () =>
        page
          .locator("#pins .aed")
          .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.node)),
      )
      .toEqual(moved.base);
    await expect(page.locator("#coverage-hud")).toContainText(
      `当前覆盖 ${fmtPeople(moved.coveredPeople)} / ${fmtPeople(moved.totalActivePeople)} 人（${Math.round(moved.coveredPeoplePct)}%）`,
    );
    await expect(page.locator("#night-people")).toHaveText(
      fmtPeople(moved.lateNightCoveredPeople),
    );
  });

  test("第 2 步预算与目标反推：零元挪机、分批采购与金额汇总", async ({ page }) => {
    await openApp(page);
    await installKernel(page);
    await clickStep(page, 2);

    await expect(page.locator("main h1")).toHaveText("设备怎么摆？");
    await expect(page.locator("main small").first()).toContainText("现有 4 台");
    await expect(page.locator('main button[data-do="mode-budget"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("main")).toContainText("同档挪宿管站 0 元");
    await expect(page.locator("main")).toContainText("升级室外立柱 +1.4 万");
    await expect(page.locator("main")).toContainText("新购 1.8 / 3.2 万");

    // 预算 0 万元 = 纯零元挪机
    await page.locator('main button[data-do="budget:0"]').dispatchEvent("click");
    await expect(page.locator('main button[data-do="budget:0"]')).toHaveClass(/\bon\b/);
    const plans = await loadPlans(page);
    const zeroPlan = plans.budget0;
    const zeroResult = page.locator("#plan-result");
    await expect(zeroResult).toHaveAttribute("data-mode", "budget");
    await expect(zeroResult.locator('[data-role="spend"]')).toHaveText(zeroPlan.spendWan.toFixed(1));
    await expect(zeroResult.locator('[data-role="remaining"]')).toHaveText(
      zeroPlan.remainingWan.toFixed(1),
    );
    const zeroRelocations = zeroPlan.operations.filter((o) => o.action === "relocate").length;
    await expect(zeroResult.locator('[data-role="budget-counts"]')).toContainText(
      `零元挪机 ${zeroRelocations} 台 · 新购 ${zeroPlan.purchases.length} 台`,
    );
    const zeroCosts = await zeroResult
      .locator('[data-role="operations"] li')
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-cost")));
    expect(zeroCosts).toEqual(zeroPlan.operations.map((op) => String(op.costWan)));
    expect(
      zeroPlan.operations.every(
        (op) => (op.action === "relocate" || op.action === "keep") && op.costWan === 0,
      ),
    ).toBe(true);
    expect(zeroPlan.operations.every((op) => op.facilityType !== "outdoor_24h_pillar")).toBe(true);
    await expect(zeroResult).toContainText(
      `预算 ${zeroPlan.budgetWan.toFixed(1)} 万元：零元挪机 ${zeroRelocations} 台，新购 0 台`,
    );
    await expect(page.locator("#covered-people")).toHaveText(
      fmtPeople(zeroPlan.afterCoveredPeople),
    );

    // 预算 3.6 万元：0 元同档迁移 + 1.4 万升级室外柱 / 1.8 万新购宿管站，花费不超预算
    await setInput(page, "#budget", "3.6");
    await page.locator('main button[data-do="solve"]').dispatchEvent("click");
    const budgetPlan = plans.budget36;
    await expect(page.locator("#plan-result")).toHaveAttribute("data-mode", "budget");
    await expect(page.locator('[data-role="spend"]')).toHaveText(budgetPlan.spendWan.toFixed(1));
    await expect(page.locator('[data-role="remaining"]')).toHaveText(
      budgetPlan.remainingWan.toFixed(1),
    );
    const budgetRelocations = budgetPlan.operations.filter((o) => o.action === "relocate").length;
    const budgetUpgrades = budgetPlan.operations.filter((o) => o.action === "upgrade").length;
    await expect(page.locator('[data-role="budget-counts"]')).toContainText(
      `零元挪机 ${budgetRelocations} 台${budgetUpgrades ? ` · 升级室外立柱 ${budgetUpgrades} 台` : ""} · 新购 ${budgetPlan.purchases.length} 台`,
    );
    await expect(page.locator("#plan-result")).toContainText(
      `综合风险加权覆盖率 ${budgetPlan.beforeComposite.toFixed(2)}% → ${budgetPlan.afterComposite.toFixed(2)}%`,
    );
    const budgetCosts = await page
      .locator('[data-role="operations"] li')
      .evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-cost"))));
    expect(budgetCosts).toHaveLength(budgetPlan.operations.length);
    expect(budgetCosts.reduce((sum, value) => sum + value, 0)).toBeCloseTo(budgetPlan.spendWan, 5);
    expect(budgetPlan.spendWan).toBeLessThanOrEqual(3.6 + 1e-9);
    expect(budgetPlan.remainingWan).toBeGreaterThanOrEqual(0);
    for (const op of budgetPlan.operations) {
      if (op.action === "upgrade") {
        expect(op.facilityType).toBe("outdoor_24h_pillar");
        expect(op.costWan).toBeCloseTo(1.4, 6);
      }
      expect(op.facilityType === "outdoor_24h_pillar" && op.costWan === 0).toBe(false);
    }
    for (const purchase of budgetPlan.purchases) {
      expect(purchase.action).toBe("buy");
      expect(purchase.costWan).toBeGreaterThanOrEqual(1.8);
    }
    await expect(page.locator("#covered-people")).toHaveText(
      fmtPeople(budgetPlan.afterCoveredPeople),
    );

    // 按目标反推 85%：一期 0 元挪机 + 二期按性价比分批采购
    await page.locator('main button[data-do="mode-goal"]').dispatchEvent("click");
    await expect(page.locator('main button[data-do="mode-goal"]')).toHaveClass(/\bon\b/);
    await expect(page.locator('main button[data-do="t:75"]')).toHaveCount(1);
    await expect(page.locator('main button[data-do="t:85"]')).toHaveClass(/\bon\b/);
    await expect(page.locator('main button[data-do="t:90"]')).toHaveCount(1);
    await page.locator('main button[data-do="solve"]').dispatchEvent("click");

    const target = plans.goal85;
    const goalResult = page.locator("#plan-result");
    await expect(goalResult).toHaveAttribute("data-mode", "goal_seek");
    await expect(goalResult.locator('[data-role="total-devices"]')).toHaveText(
      String(target.totalDevices),
    );
    await expect(goalResult.locator('[data-role="total-budget"]')).toHaveText(
      target.totalBudgetWan.toFixed(1),
    );
    await expect(goalResult.locator('[data-role="achieved"]')).toHaveText(
      target.achievedCoveragePct.toFixed(2),
    );
    await expect(goalResult).toContainText(
      `一期 · 0 元挪机（${target.phase1Relocations.length} 台）`,
    );
    await expect(goalResult).toContainText(
      `二期 · 分批采购与升级（${target.phase2Procurement.length} 项）`,
    );
    const rows = goalResult.locator('.periods tbody tr');
    await expect(rows.locator('th')).toHaveText(['早八', '午晚', '傍晚', '深夜']);
    for (const [row, before, after] of [
      [rows.first(), target.beforeCoveredPeople, target.afterCoveredPeople],
      [rows.last(), target.beforeNightPeople, target.afterNightPeople],
    ] as const) {
      await expect(row.locator('td').nth(0)).toHaveText(fmtPeople(before));
      await expect(row.locator('td').nth(1)).toHaveText(fmtPeople(after));
      await expect(row.locator('td').last()).toHaveText(`${(100 * after / 14000).toFixed(2)}%`);
    }
    await expect(goalResult).toContainText('综合值不代表各时段人口覆盖率');
    await expect(goalResult).toContainText('模型估算，40 人粒度');
    await expect(page.locator("#covered-people")).toHaveText(
      fmtPeople(target.afterCoveredPeople),
    );

    const phase1 = goalResult.locator('[data-role="phase1"] li');
    await expect(phase1).toHaveCount(target.phase1Relocations.length);
    const phase1Actions = await phase1.evaluateAll((els) =>
      els.map((el) => el.getAttribute("data-action")),
    );
    expect(phase1Actions.every((action) => action !== "buy")).toBe(true);
    const phase1Costs = await phase1.evaluateAll((els) =>
      els.map((el) => Number(el.getAttribute("data-cost"))),
    );
    expect(phase1Costs.every((cost) => cost === 0)).toBe(true);

    const phase2 = goalResult.locator('[data-role="phase2"] li');
    await expect(phase2).toHaveCount(target.phase2Procurement.length);
    const batches = await phase2.evaluateAll((els) =>
      els.map((el) => ({
        batch: Number(el.getAttribute("data-batch")),
        cost: Number(el.getAttribute("data-cost")),
        text: el.textContent ?? "",
      })),
    );
    expect(batches.map((item) => item.batch)).toEqual(
      target.phase2Procurement.map((item) => item.batch),
    );
    expect(batches.reduce((sum, item) => sum + item.cost, 0)).toBeCloseTo(
      target.totalBudgetWan,
      5,
    );
    await expect(goalResult.locator('[data-role="phase2-total"]')).toHaveText(
      target.totalBudgetWan.toFixed(1),
    );
    await expect(goalResult.locator('[data-role="budget-total"]')).toHaveText(
      target.totalBudgetWan.toFixed(1),
    );
    expect(batches[0].text).toContain("第 1 批");
    expect(batches[0].text).toContain(target.phase2Procurement[0].label);
    expect(batches[0].text).toContain(target.phase2Procurement[0].actionLabel);
    expect(batches.at(-1)!.text).toContain(`第 ${batches.length} 批`);
    expect(batches.at(-1)!.text).toContain(`${target.totalBudgetWan.toFixed(1)} 万元`);
    expect(batches.at(-1)!.text).toContain(`累计 ${target.totalBudgetWan.toFixed(1)} 万元`);
    expect(target.phase2Procurement.some((item) => item.action === "upgrade")).toBe(true);
    expect(
      target.phase2Procurement
        .filter((item) => item.action === "upgrade")
        .every((item) => item.costWan === 1.4 && item.actionLabel === "升级室外柱 +1.4万"),
    ).toBe(true);

    // 快捷目标 75%：更少台数 / 更低预算，仍拆分为一期零元挪机 + 二期分批
    const smaller = plans.goal75;
    await page.locator('main button[data-do="t:75"]').dispatchEvent("click");
    await expect(page.locator('[data-role="total-devices"]')).toHaveText(
      String(smaller.totalDevices),
    );
    await expect(page.locator('[data-role="total-budget"]')).toHaveText(
      smaller.totalBudgetWan.toFixed(1),
    );
    await expect(page.locator('[data-role="achieved"]')).toHaveText(
      smaller.achievedCoveragePct.toFixed(2),
    );
    await expect(page.locator('[data-role="phase2"] li')).toHaveCount(
      smaller.phase2Procurement.length,
    );
    expect(smaller.phase1Relocations.every((op) => op.costWan === 0)).toBe(true);
    const smallerSum = await page
      .locator('[data-role="phase2"] li')
      .evaluateAll((els) =>
        els.reduce((sum, el) => sum + Number(el.getAttribute("data-cost")), 0),
      );
    expect(smallerSum).toBeCloseTo(smaller.totalBudgetWan, 5);
    expect(smaller.totalDevices).toBeLessThan(target.totalDevices);
  });

  test("第 3 步六种导出：建议单/取机卡文本、PNG、HTML 与打印", async ({ page }) => {
    await openApp(page);
    await installKernel(page);
    await clickStep(page, 2);
    await page.locator('main button[data-do="mode-goal"]').dispatchEvent("click");
    await expect(page.locator("#plan-result")).toHaveAttribute("data-mode", "goal_seek");
    await clickStep(page, 3);

    const target = (await loadPlans(page)).goal85;
    await expect(page.locator("main h2").first()).toHaveText("后勤立项 · 布点建议单");
    await expect(page.locator("main")).toContainText(/改造后当前时段四分钟内可取回 \d+ 栋/);
    await expect(page.locator("main")).toContainText(
      `按目标反推（综合风险加权覆盖率目标 ${target.targetCoveragePct}%）：总台数 ${target.totalDevices} 台，总预算 ${target.totalBudgetWan.toFixed(1)} 万元，达成 ${target.achievedCoveragePct.toFixed(2)}%`,
    );
    for (const key of ["md", "report-png", "card-md", "card-png", "html", "print"]) {
      await expect(page.locator(`main button[data-do="${key}"]`)).toHaveCount(1);
    }

    // 导出 1：建议单 Markdown
    const [reportDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="md"]').dispatchEvent("click"),
    ]);
    expect(reportDownload.suggestedFilename()).toBe("校园 AED 布点改造建议单.md");
    const report = await readDownloadText(reportDownload);
    expect(report).toContain("# 长清校区 · 校园 AED 布点改造建议单");
    expect(report).toContain(
      `按目标反推（综合风险加权覆盖率目标 ${target.targetCoveragePct}%）：总台数 ${target.totalDevices} 台，总预算 ${target.totalBudgetWan.toFixed(1)} 万元，达成 ${target.achievedCoveragePct.toFixed(2)}%`,
    );
    expect(report).toContain(
      `| 覆盖人数（主口径时段） | ${fmtPeople(target.beforeCoveredPeople)} 人 | ${fmtPeople(target.afterCoveredPeople)} 人 |`,
    );
    expect(report).toContain(
      `| 深夜覆盖人数（22:30 后） | ${fmtPeople(target.beforeNightPeople)} 人 | ${fmtPeople(target.afterNightPeople)} 人 |`,
    );
    expect(report).toContain("| 时段 | 现状四分钟内可取回楼数 | 方案四分钟内可取回楼数 | 现役楼宇数 |");
    expect(report).toContain("## 点位清单");
    expect(report).toContain("## 一期 · 保留与零元挪机");
    expect(report).toContain("## 二期 · 分批采购");
    expect(report).toContain("一期费用合计：0.0 万元");
    expect(report).toContain(`二期费用合计：${target.totalBudgetWan.toFixed(1)} 万元`);
    expect(report).toContain(
      `总预算：${target.totalBudgetWan.toFixed(1)} 万元（一期 0.0 + 二期 ${target.totalBudgetWan.toFixed(1)}）`,
    );
    expect(report).toContain("升级室外柱 +1.4万");
    expect(report).toContain("迁出：");
    expect(report).toContain("室外恒温柜供电与维护责任人");
    expect(report).toContain("## 实地秒表复核对照");
    expect(report).toContain(
      "调研背景：校医院公开材料称学校已配备 9 套 AED、覆盖教学楼与体育馆等关键区域，但未单列长清校区校医院或体育馆各自台数；系统默认以 4 台示范台账推演，支持点地图录入真实台账。",
    );
    expect(report).toContain("| 路线 | 时段 | 实测秒数 | 系统预测 | 绝对误差 | 备注 |");
    expect(report).toContain(
      "| 2#教学楼 2F 中部教室门口 ↔ 1F 大厅 AED | 课间常规（晴） | 88.2 | 78.7 | 9.5 |",
    );
    expect(report).toContain(
      "| 11 栋 6F 宿舍门口 ↔ 1F 宿管值班室 | 早八高峰 | 183.9 | 233.4 | 49.4 |",
    );
    expect(report).not.toContain(
      "| 操场跑道内侧 ↔ 绕东门至最近教学楼大门 ↔ 折返 | 早八高峰 |",
    );
    expect(report).toContain("| 平均误差 | — | — | — | 35.04 秒 | 平均 24.05% |");
    expect(report).toContain("平均绝对误差：35.04 秒；平均百分比误差：24.05%。");
    expect(report).toContain(
      "额外观察：操场跑道内侧绕东门至最近教学楼折返，实测课间 187.45 秒、早八 255.11 秒，早八已超出 240 秒黄金窗口，用于说明绕围墙带来的超时。",
    );
    expect(report).not.toMatch(PLACEHOLDER);

    // 导出 2：建议单 PNG
    const [reportPng] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="report-png"]').dispatchEvent("click"),
    ]);
    expect(reportPng.suggestedFilename()).toBe("校园 AED 布点改造建议单.png");
    const reportBuffer = await readDownloadBuffer(reportPng);
    expect(reportBuffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(reportBuffer.length).toBeGreaterThan(1_000);
    // 秒表对照表与调研背景已写入建议单，PNG 画布高度应随长文明显增加
    expect(reportBuffer.readUInt32BE(20)).toBeGreaterThan(1_500);

    // 切换到指定楼宇，验证取机卡导出内容与标题
    await selectByLabel(page, "国家重点实验室");
    const card = page.locator("main article");
    await expect(card.locator("h2")).toHaveText("国家重点实验室 · 本楼黄金四分钟取机指引卡");
    await expect(card).toContainText("02　22:30 后 · 仅找 24h 点位");
    expect(await card.innerText()).not.toMatch(PLACEHOLDER);

    // 导出 3：取机卡 Markdown
    const [cardMd] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="card-md"]').dispatchEvent("click"),
    ]);
    expect(cardMd.suggestedFilename()).toBe("本楼黄金四分钟取机指引卡.md");
    const cardMarkdown = await readDownloadText(cardMd);
    expect(cardMarkdown).toContain("取机规划稿");
    expect(cardMarkdown).toContain("室内路线与门禁为模拟");
    expect(cardMarkdown).toContain("国家重点实验室 · 本楼黄金四分钟取机指引卡");
    expect(cardMarkdown).toContain("不等电梯");
    expect(cardMarkdown).not.toMatch(PLACEHOLDER);

    // 导出 4：取机卡 PNG
    const [cardPng] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="card-png"]').dispatchEvent("click"),
    ]);
    expect(cardPng.suggestedFilename()).toBe("本楼黄金四分钟取机指引卡.png");
    const cardBuffer = await readDownloadBuffer(cardPng);
    expect(cardBuffer.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
    expect(cardBuffer.length).toBeGreaterThan(1_000);

    // 导出 5：取机卡 HTML
    const [htmlDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.locator('main button[data-do="html"]').dispatchEvent("click"),
    ]);
    expect(htmlDownload.suggestedFilename()).toBe("本楼黄金四分钟取机指引卡.html");
    const cardHtml = await readDownloadText(htmlDownload);
    expect(cardHtml.startsWith("<!doctype html>")).toBe(true);
    expect(cardHtml).toContain("国家重点实验室");
    expect(cardHtml).toContain("本楼黄金四分钟取机指引卡");
    expect(cardHtml).toContain("不等电梯");
    expect(cardHtml).not.toMatch(PLACEHOLDER);

    // 导出 6：打印本卡
    await page.evaluate(() => {
      const w = window as unknown as { __printed?: number };
      w.__printed = 0;
      window.print = () => {
        w.__printed = (w.__printed ?? 0) + 1;
      };
    });
    await page.locator('main button[data-do="print"]').dispatchEvent("click");
    expect(
      await page.evaluate(() => (window as unknown as { __printed?: number }).__printed),
    ).toBe(1);

    // 高级抽屉打开时取消 paper 专属打印态
    await openDrawer(page);
    await expect(page.locator("main h2")).toHaveText("计算依据与高级验证");
    await expect(page.locator("main")).not.toHaveClass(/\bpaper\b/);
    await closeDrawer(page);
    await expect(page.locator("main")).toHaveClass(/\bpaper\b/);
    await expect(page.locator("main article h2")).toHaveText(
      "国家重点实验室 · 本楼黄金四分钟取机指引卡",
    );
  });

  test("计算依据与高级验证：K=1…10 收益、500 次压测与自然语言临时封路", async ({ page }) => {
    await openApp(page);
    await installKernel(page);
    const expected = await page.evaluate(() => {
      const bridge = (window as unknown as { __e2eKernel: any }).__e2eKernel;
      return {
        curve: bridge.kernel.curve("all") as number[],
        stress: bridge.kernel.stress("morning") as number,
      };
    });
    await openDrawer(page);

    await expect(page.locator("nav button.on")).toHaveCount(0);
    await expect(page.locator("main")).toContainText("physicsV2 · 实验楼");
    await expect(page.locator("main")).toContainText(/当前 .*旧口径/);
    await expect(page.locator("main")).toContainText("累计爬升");
    await expect(page.locator("main .curve div")).toHaveCount(10);
    await expect(page.locator("main .curve div").first().locator("small")).toHaveText(
      expected.curve[0].toFixed(0),
    );
    await expect(page.locator("main .curve div").last().locator("small")).toHaveText(
      expected.curve[9].toFixed(0),
    );
    await expect(page.locator("main")).toContainText("柱高为加权覆盖率（%）。");
    await expect(page.locator("main")).toContainText("地形来自离线 DEM，坡度与人流为模型估算。");
    await expect(page.locator("main")).toContainText("实地秒表复核");
    await expect(page.locator("main")).not.toContainText("暂无实地秒表记录，现场复核后自动生成对照表。");
    await expect(page.locator("main table.field-validation tbody tr")).toHaveCount(4);
    await expect(page.locator("main table.field-validation")).toContainText(
      "2#教学楼 2F 中部教室门口 ↔ 1F 大厅 AED",
    );
    await expect(page.locator("main table.field-validation")).toContainText(
      "11 栋 6F 宿舍门口 ↔ 1F 宿管值班室",
    );
    await expect(page.locator("main table.field-validation")).not.toContainText(
      "操场跑道内侧",
    );
    await expect(page.locator("main table.field-validation")).toContainText("平均误差");
    await expect(page.locator("main")).toContainText(
      "平均绝对误差 35.04 秒 · 平均百分比误差 24.05%",
    );
    await expect(page.locator("main .field-validation-observation")).toHaveText(
      "额外观察：操场跑道内侧绕东门至最近教学楼折返，实测课间 187.45 秒、早八 255.11 秒，早八已超出 240 秒黄金窗口，用于说明绕围墙带来的超时。",
    );
    await expect(page.locator("main")).toContainText(
      "校医院公开材料称学校已配备 9 套 AED",
    );
    await expect(page.locator("main")).toContainText(
      "系统默认以 4 台示范台账推演，支持点地图录入真实台账",
    );

    await page.locator('main button[data-do="stress"]').dispatchEvent("click");
    await expect(page.locator("main")).toContainText(
      `500 次中 ${expected.stress} 次达标（当前方案）`,
    );

    await setInput(page, "#road", "不存在的乱码");
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "未识别地点，请指定建筑附近道路或楼梯，原路网未变。",
    );

    await setInput(page, "#road", "封锁教学楼");
    await page.locator('main button[data-do="block"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "已封闭 218 条有向通行边；早高峰重算后 4/50 栋可在 240 秒内完成施救准备。",
    );

    await page.locator('main button[data-do="reset"]').dispatchEvent("click");
    await expect(page.locator("main p").last()).toHaveText(
      "恢复全部道路；早高峰重算后 4/50 栋可在 240 秒内完成施救准备。",
    );
    await closeDrawer(page);
    await expect(page.locator("main h1")).toHaveText("四分钟能取回吗？");
    await expect(page.locator("main .metric strong")).toHaveText("4");
  });

  test("全局零“建筑 XX”占位名：下拉框、盲区榜、地图标注与 50 栋取机卡全量扫描", async ({ page }) => {
    await openApp(page);
    const auxiliary = ["西北区配楼A", "北区配楼A", "西区配楼A"];

    for (const period of ["morning", "meal", "evening", "night"] as const) {
      await clickPeriod(page, period);
      const options = await page
        .locator("#building option")
        .evaluateAll((els) => els.map((el) => el.textContent ?? ""));
      expect(options.length).toBe(51);
      expect(options.filter((text) => PLACEHOLDER.test(text))).toEqual([]);
      const blindButtons = await page
        .locator('main button[data-do^="b:"]')
        .evaluateAll((els) => els.map((el) => el.textContent ?? ""));
      expect(blindButtons.filter((text) => PLACEHOLDER.test(text))).toEqual([]);
      expect(await page.locator("main").innerText()).not.toMatch(PLACEHOLDER);
      expect(await page.locator("#pins").textContent()).not.toMatch(PLACEHOLDER);
      const pinTitles = await page
        .locator("#pins [title]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("title") ?? ""));
      expect(pinTitles.filter((text) => PLACEHOLDER.test(text))).toEqual([]);
    }
    await clickPeriod(page, "morning");

    const optionTexts = await page
      .locator("#building option")
      .evaluateAll((els) => els.map((el) => (el.textContent ?? "").trim()));
    for (const name of auxiliary) {
      expect(optionTexts).not.toContain(name);
    }

    await clickStep(page, 3);
    const values = await page
      .locator("#building option")
      .evaluateAll((els) =>
        els.map((el) => (el as HTMLOptionElement).value).filter((value) => value.length > 0),
      );
    expect(values).toHaveLength(50);
    const scanned = await page.evaluate(async (ids) => {
      const rows: Array<{ name: string; title: string }> = [];
      for (const id of ids) {
        const select = document.querySelector<HTMLSelectElement>("#building");
        if (!select) throw new Error("找不到楼宇下拉框");
        select.value = id;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        const name = select.selectedOptions[0]?.textContent ?? "";
        const title = document.querySelector("main article h2")?.textContent ?? "";
        rows.push({ name, title });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      return rows;
    }, values);
    for (const row of scanned) {
      expect(row.name).not.toMatch(PLACEHOLDER);
      expect(row.title).toContain("本楼黄金四分钟取机指引卡");
      expect(row.title).not.toMatch(PLACEHOLDER);
      expect(row.title.startsWith("建筑")).toBe(false);
    }
    expect(await page.locator("main").innerText()).not.toMatch(PLACEHOLDER);
  });

  test("30 秒演示：启动、阶段推进、自动退出与手动退出均还原原有状态", async ({ page }) => {
    await openApp(page, { rafEveryMs: 600_000 });
    await clickStep(page, 2);
    await clickPeriod(page, "meal");
    await expect(page.locator("main h1")).toHaveText("设备怎么摆？");
    await expect(page.locator('#time button[data-do="meal"]')).toHaveClass(/\bon\b/);
    const beforeMain = await page.locator("main").innerText();
    const beforeHud = await page.locator("#coverage-hud").innerText();
    const demo = page.locator("#demo");
    await expect(demo).toHaveText("▶ 30 秒演示");

    // 用可控时钟推进 30 秒演示，避免软件渲染耗时导致阶段被真实时钟跳过
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1_000);
    await demo.dispatchEvent("click");
    await expect(demo).toHaveClass(/\bon\b/);
    await expect(demo).toContainText(/退出演示 · (30|29) 秒/);
    await expect(page.locator("main")).toContainText("模拟演示 · 不改变台账");
    await expect(page.locator("main")).toContainText("圈内都能在四分钟内取回 AED 吗？");
    await expect(page.locator("main")).toContainText("按人数优化，而非按栋数画圈");
    await expect(page.locator("main")).toContainText("现状早八覆盖 4,800 人、深夜 0 人");
    expect(await page.locator("main").innerText()).not.toMatch(PLACEHOLDER);

    await page.clock.runFor(4_600);
    await expect(page.locator("main")).toContainText("教学区 · 看看重复覆盖");
    await expect(page.locator("#time button.on")).toHaveAttribute("data-do", "morning");

    await page.clock.runFor(3_500);
    await expect(page.locator("main")).toContainText("深夜，教学楼锁门了");
    await expect(page.locator("#time button.on")).toHaveAttribute("data-do", "night");
    await expect(page.locator("body")).toHaveClass(/\bnight\b/);

    await page.clock.runFor(3_500);
    await expect(page.locator("main")).toContainText("先移到 24 小时宿管站");
    expect(await page.locator("#night-people").innerText()).not.toBe("0");

    await page.clock.runFor(4_000);
    await expect(page.locator("main")).toContainText("再移到室外立柱");

    await page.clock.runFor(4_200);
    await expect(page.locator("main")).toContainText("后勤立项 · 布点建议单");
    // 结果幕固定呈现人数优先主张与前后对比（不增加阶段、不拉长总时长）
    await expect(page.locator("main")).toContainText("按人数优化，而非按栋数画圈");
    await expect(page.locator("main")).toContainText(/早八覆盖 4,800 → [\d,]+ 人；深夜覆盖 0 → [\d,]+ 人/);

    await page.clock.runFor(4_700);
    await expect(page.locator("main article h2")).toContainText("本楼黄金四分钟取机指引卡");
    await expect(page.locator("main")).toContainText("按人数优化，而非按栋数画圈");
    await expect(page.locator("main")).toContainText(/早八覆盖 4,800 → [\d,]+ 人；深夜覆盖 0 → [\d,]+ 人/);
    expect(await page.locator("main").innerText()).not.toMatch(PLACEHOLDER);

    // 30 秒自动结束：退出演示并恢复进入前的步骤、时段、台账与 HUD
    await page.clock.runFor(6_000);
    await expect(demo).toHaveText("▶ 30 秒演示");
    await expect(demo).not.toHaveClass(/\bon\b/);
    await expect(page.locator('#time button[data-do="meal"]')).toHaveClass(/\bon\b/);
    await expect(page.locator("body")).not.toHaveClass(/\bnight\b/);
    await expect.poll(async () => page.locator("main").innerText()).toBe(beforeMain);
    await expect.poll(async () => page.locator("#coverage-hud").innerText()).toBe(beforeHud);

    // 演示不改变原台账：切到第 1 步仍为示范 4 台
    await clickStep(page, 1);
    await expect(page.locator("main small").first()).toContainText("模拟现状 · 4 台");
    await expect(page.locator("#pins [data-node]")).toHaveCount(4);
    await expect(page.locator("main")).toContainText("示范 4 台");

    // 手动退出：再次启动并在演示中点击退出，立即恢复
    const manualMain = await page.locator("main").innerText();
    const manualHud = await page.locator("#coverage-hud").innerText();
    await demo.dispatchEvent("click");
    await expect(demo).toHaveClass(/\bon\b/);
    await expect(page.locator("main")).toContainText("模拟演示 · 不改变台账");
    await demo.dispatchEvent("click");
    await expect(demo).toHaveText("▶ 30 秒演示");
    await expect(demo).not.toHaveClass(/\bon\b/);
    await expect.poll(async () => page.locator("main").innerText(), { timeout: 15_000 }).toBe(
      manualMain,
    );
    await expect.poll(async () => page.locator("#coverage-hud").innerText(), { timeout: 15_000 }).toBe(
      manualHud,
    );
    await expect(page.locator('#time button[data-do="meal"]')).toHaveClass(/\bon\b/);
  });
});
