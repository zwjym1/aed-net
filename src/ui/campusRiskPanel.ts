import campusGeoRaw from "../../data/campus_qilu_changqing.geojson?raw";
import {
  buildCampusGraph,
  type CampusAedCandidate,
  type CampusGeoJson,
  type CampusGraph,
} from "../kernel/campusGraph";
import {
  solveCampusSpatiotemporalMclp,
  type PeriodCoverage,
  type PlanResult,
  type SpatiotemporalAnalysis,
} from "../kernel/spatiotemporalMclp";
import "./campusRiskPanel.css";

type Weather = "clear" | "rain_snow";

let panelEl: HTMLDivElement | null = null;
let bodyEl: HTMLDivElement | null = null;
let graph: CampusGraph | null = null;
let campusStats: {
  buildings: number;
  roads: number;
  barriers: number;
  waters: number;
  entrances: number;
} | null = null;
const analysisCache = new Map<Weather, SpatiotemporalAnalysis>();
let activeWeather: Weather = "clear";
let panelOpen = false;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function ensureGraph(): CampusGraph {
  if (graph) {
    return graph;
  }
  const parsed = JSON.parse(campusGeoRaw) as CampusGeoJson;
  const features = parsed.features ?? [];
  campusStats = {
    buildings: features.filter(
      (f) => typeof f.properties.building === "string" && f.properties.building !== "no",
    ).length,
    roads: features.filter(
      (f) => typeof f.properties.highway === "string" && f.geometry.type === "LineString",
    ).length,
    barriers: features.filter((f) => typeof f.properties.barrier === "string").length,
    waters: features.filter((f) => f.properties.natural === "water").length,
    entrances: features.filter((f) => f.properties.entrance).length,
  };
  graph = buildCampusGraph(parsed);
  return graph;
}

function ensurePanel(): void {
  if (panelEl) {
    return;
  }
  panelEl = document.createElement("div");
  panelEl.id = "campus-risk-panel";
  panelEl.hidden = true;
  panelEl.innerHTML = `
    <div class="cr-dialog" role="dialog" aria-modal="true" aria-labelledby="cr-title">
      <header class="cr-head">
        <div>
          <p class="cr-kicker">AED-NET · 真实校园路网</p>
          <h2 id="cr-title">长清校区 · 时空风险 MCLP</h2>
        </div>
        <button class="cr-close" type="button" aria-label="关闭校园时空风险面板" data-campus-risk-close>×</button>
      </header>
      <div class="cr-body" id="cr-body"></div>
    </div>`;
  document.body.append(panelEl);
  bodyEl = panelEl.querySelector<HTMLDivElement>("#cr-body");
  panelEl.addEventListener("click", (event) => {
    if (event.target === panelEl) {
      closePanel();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panelOpen) {
      event.stopPropagation();
      closePanel();
    }
  });
}

function closePanel(): void {
  if (!panelEl) {
    return;
  }
  panelEl.hidden = true;
  panelOpen = false;
}

function getAnalysis(weather: Weather): SpatiotemporalAnalysis {
  const cached = analysisCache.get(weather);
  if (cached) {
    return cached;
  }
  const analysis = solveCampusSpatiotemporalMclp(ensureGraph(), { weather });
  analysisCache.set(weather, analysis);
  return analysis;
}

function periodRows(periods: PeriodCoverage[], planKind: "traditional" | "robust"): string {
  return periods
    .map((p) => {
      const pct = Math.max(0, Math.min(100, p.coveragePct));
      const isNight = p.periodId === "night";
      return `
        <div class="cr-period-row">
          <b>${escapeHtml(p.label)}</b>
          <span class="cr-period-track"><span class="cr-period-fill${isNight ? " is-night" : ""}" style="width:${pct.toFixed(2)}%"></span></span>
          <span class="cr-period-value">${p.coveragePct.toFixed(2)}%</span>
        </div>`;
    })
    .join("");
}

function candidateList(
  plan: PlanResult,
  candidateById: Map<string, CampusAedCandidate>,
): string {
  return plan.selectedNodeIds
    .map((nodeId) => {
      const candidate = candidateById.get(nodeId);
      const kind = candidate?.kind === "outdoor" ? "outdoor" : "indoor";
      const label = candidate?.label ?? nodeId;
      return `<li><span class="cr-kind is-${kind}">${kind === "outdoor" ? "室外" : "室内"}</span><span>${escapeHtml(label)}</span></li>`;
    })
    .join("");
}

function planCard(
  plan: PlanResult,
  candidateById: Map<string, CampusAedCandidate>,
  weather: Weather,
): string {
  const night = plan.periodCoverage.find((p) => p.periodId === "night");
  const nightPct = night?.coveragePct ?? 0;
  const isTraditional = plan.kind === "traditional";
  const badge = isTraditional
    ? `<span class="cr-badge is-danger">深夜 ${nightPct.toFixed(2)}%</span>`
    : `<span class="cr-badge is-ok">深夜 ${nightPct.toFixed(2)}%</span>`;
  const title = isTraditional
    ? "传统方案 · 4 台全装教学楼大厅"
    : `鲁棒方案 · ${plan.indoorCount} 台室内 + ${plan.outdoorCount} 台室外 24h 立柱`;
  const sub = isTraditional
    ? "白天看似集中，夜间教学楼门禁关闭后室内 AED 不可达"
    : "多时段风险加权求解自动给出室内外混合点位";
  return `
    <article class="cr-card is-${isTraditional ? "traditional" : "robust"}" data-plan="${plan.kind}">
      <div class="cr-card-head">
        <div>
          <h3 class="cr-card-title">${escapeHtml(title)}</h3>
          <p class="cr-card-sub">${escapeHtml(sub)}</p>
        </div>
        ${badge}
      </div>
      <div class="cr-big">
        <span class="cr-big-value" id="cr-${plan.kind}-night">${nightPct.toFixed(2)}%</span>
        <span class="cr-big-label">深夜静默期覆盖率</span>
      </div>
      <div class="cr-composite">全时段风险加权综合覆盖率 <strong id="cr-${plan.kind}-composite">${plan.compositeCoveragePct.toFixed(2)}%</strong> · 天气：${weather === "clear" ? "晴朗" : "雨雪湿滑（室外 -25%）"}</div>
      <div class="cr-periods">${periodRows(plan.periodCoverage, isTraditional ? "traditional" : "robust")}</div>
      <ul class="cr-list">${candidateList(plan, candidateById)}</ul>
    </article>`;
}

function curveSvg(analysis: SpatiotemporalAnalysis): string {
  const curve = analysis.marginalCurve;
  if (curve.length === 0) {
    return "";
  }
  const width = 920;
  const height = 236;
  const left = 44;
  const right = 18;
  const top = 16;
  const bottom = 32;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const maxValue = Math.max(
    10,
    Math.ceil(
      Math.max(
        ...curve.map((p) => Math.max(p.compositeCoveragePct, p.nightCoveragePct)),
      ) / 10,
    ) * 10,
  );
  const xOf = (index: number): number =>
    left + (curve.length === 1 ? plotW / 2 : (plotW * index) / (curve.length - 1));
  const yOf = (value: number): number => top + plotH * (1 - value / maxValue);
  const compositePoints = curve
    .map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.compositeCoveragePct).toFixed(1)}`)
    .join(" ");
  const nightPoints = curve
    .map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.nightCoveragePct).toFixed(1)}`)
    .join(" ");
  const gridLines: string[] = [];
  for (let tick = 0; tick <= maxValue; tick += maxValue / 4) {
    const y = yOf(tick);
    gridLines.push(
      `<line class="cr-curve-axis" x1="${left}" y1="${y.toFixed(1)}" x2="${width - right}" y2="${y.toFixed(1)}"></line>`,
      `<text class="cr-curve-text" x="${left - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end">${Math.round(tick)}%</text>`,
    );
  }
  const xLabels = curve
    .map(
      (p, i) =>
        `<text class="cr-curve-text" x="${xOf(i).toFixed(1)}" y="${height - 10}" text-anchor="middle">K=${p.k}</text>`,
    )
    .join("");
  const compositeDots = curve
    .map(
      (p, i) =>
        `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(p.compositeCoveragePct).toFixed(1)}" r="3.2" fill="#0f9b78"></circle>`,
    )
    .join("");
  const nightDots = curve
    .map(
      (p, i) =>
        `<circle cx="${xOf(i).toFixed(1)}" cy="${yOf(p.nightCoveragePct).toFixed(1)}" r="2.8" fill="#e08a1e"></circle>`,
    )
    .join("");
  return `
    <svg class="cr-curve" id="cr-curve" viewBox="0 0 ${width} ${height}" role="img" aria-label="K=1 到 10 的边际收益曲线">
      ${gridLines.join("")}
      ${xLabels}
      <polyline class="cr-curve-line is-night" points="${nightPoints}"></polyline>
      <polyline class="cr-curve-line is-composite" points="${compositePoints}"></polyline>
      ${nightDots}
      ${compositeDots}
    </svg>`;
}

function render(analysis: SpatiotemporalAnalysis): void {
  if (!bodyEl || !graph || !campusStats) {
    return;
  }
  const candidateById = new Map(graph.candidates.map((c) => [c.nodeId, c]));
  const connectivity = graph.outdoorConnectivity;
  const elevator = analysis.elevatorTrap;
  const outdoor100ClearSec = 100 / graph.options.walkSpeedMps;
  const outdoor100RainSec = outdoor100ClearSec / 0.75;
  const curveTable = analysis.marginalCurve
    .map(
      (p) =>
        `<span class="cr-chip">K=${p.k}: <strong>${p.compositeCoveragePct.toFixed(2)}%</strong>（+${p.marginalGainPct.toFixed(2)}pp · 夜 ${p.nightCoveragePct.toFixed(1)}%）</span>`,
    )
    .join("");
  bodyEl.innerHTML = `
    <div class="cr-stats">
      <span class="cr-chip">真实建筑 <strong>${campusStats.buildings}</strong> 栋</span>
      <span class="cr-chip">真实道路 <strong>${campusStats.roads}</strong> 条</span>
      <span class="cr-chip">连通分量 <strong>${connectivity.componentCount}</strong> 个</span>
      <span class="cr-chip">最大分量占比 <strong>${connectivity.largestComponentSharePct.toFixed(2)}%</strong></span>
      <span class="cr-chip">barrier <strong>${campusStats.barriers}</strong> · 水体 <strong>${campusStats.waters}</strong></span>
      <span class="cr-chip">OSM 入口 <strong>${campusStats.entrances}</strong> · 室内候选 <strong>${analysis.indoorCandidateCount}</strong> · 室外立柱 <strong>${analysis.outdoorCandidateCount}</strong></span>
      <span class="cr-chip">电梯期望等待 <strong>${graph.options.elevatorWaitSec.toFixed(1)}s</strong>（45–90s）</span>
    </div>
    <div class="cr-toolbar">
      <span class="cr-toolbar-label">物理摩擦开关：雨雪湿滑使室外奔跑速度衰减 25%，台阶湿滑额外折损 15% · <strong id="cr-weather-impact">室外 100m 耗时 ${analysis.weather === "clear" ? `${outdoor100ClearSec.toFixed(1)}s（雨雪 ${outdoor100RainSec.toFixed(1)}s）` : `${outdoor100RainSec.toFixed(1)}s（晴天 ${outdoor100ClearSec.toFixed(1)}s，×1.33）`}</strong></span>
      <div class="cr-seg" role="group" aria-label="天气摩擦开关">
        <button type="button" id="cr-weather-clear" data-cr-weather="clear" aria-pressed="${analysis.weather === "clear"}">晴朗</button>
        <button type="button" id="cr-weather-rain" data-cr-weather="rain_snow" aria-pressed="${analysis.weather === "rain_snow"}">雨雪湿滑 · 室外 -25%</button>
      </div>
    </div>
    <div class="cr-plans">
      ${planCard(analysis.traditionalPlan, candidateById, analysis.weather)}
      ${planCard(analysis.robustPlan, candidateById, analysis.weather)}
    </div>
    <section class="cr-section">
      <div class="cr-section-head">
        <h3>K=1→10 预算边际收益曲线</h3>
        <span class="cr-section-note">四时段 × 潮汐人口 × 生理风险 × 门禁可达性 · Greedy + 2-opt</span>
      </div>
      <div class="cr-curve-legend">
        <span><i class="cr-legend-dot" style="background:#0f9b78"></i>全时段综合覆盖率</span>
        <span><i class="cr-legend-dot" style="background:#e08a1e"></i>深夜静默期覆盖率</span>
      </div>
      ${curveSvg(analysis)}
      <div class="cr-stats" style="margin-top:8px">${curveTable}</div>
    </section>
    <section class="cr-section">
      <div class="cr-section-head">
        <h3>真实物理摩擦 · 等电梯陷阱</h3>
        <span class="cr-section-note">楼梯上行 18s/层 · 电梯等待 ${graph.options.elevatorWaitSec.toFixed(1)}s + 5s/层</span>
      </div>
      <div class="cr-elevator">
        ${elevator
          .map(
            (e) => `
          <div class="cr-elevator-item ${e.stairsFaster ? "is-stairs" : "is-elevator"}">
            <strong>${e.floors} 层</strong>
            冲楼梯 ${e.stairsUpSec.toFixed(0)}s<br>
            等电梯 ${e.elevatorSec.toFixed(1)}s<br>
            ${e.stairsFaster ? `楼梯快 ${e.savedSec.toFixed(1)}s` : `电梯快 ${Math.abs(e.savedSec).toFixed(1)}s`}
          </div>`,
          )
          .join("")}
      </div>
    </section>
    <p class="cr-footer">数据源：OpenStreetMap via Overpass API（ODbL 1.0 © OpenStreetMap contributors）· 纯前端离线、确定性计算、零现金成本。夜间 22:30–06:30 教学楼/体育馆/食堂等室内 AED 门禁可用率归零，室外 24h 恒温立柱始终可用。</p>`;
}

async function showPanel(weather: Weather = activeWeather): Promise<void> {
  ensurePanel();
  if (!panelEl || !bodyEl) {
    return;
  }
  panelEl.hidden = false;
  panelOpen = true;
  activeWeather = weather;
  bodyEl.innerHTML = `<div class="cr-loading">正在编译三层耦合图并求解四时段风险 MCLP…</div>`;
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  const analysis = getAnalysis(weather);
  render(analysis);
  bodyEl.querySelectorAll<HTMLButtonElement>("[data-cr-weather]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.crWeather === "rain_snow" ? "rain_snow" : "clear";
      if (next !== activeWeather) {
        void showPanel(next);
      }
    });
  });
}

export function mountCampusRiskPanel(): void {
  ensurePanel();
  document.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (!target || typeof target.closest !== "function") {
      return;
    }
    const openTrigger = target.closest("[data-campus-risk-open]");
    if (openTrigger) {
      event.preventDefault();
      void showPanel();
      return;
    }
    const closeTrigger = target.closest("[data-campus-risk-close]");
    if (closeTrigger) {
      event.preventDefault();
      closePanel();
    }
  });
}
