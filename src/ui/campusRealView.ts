import campusGeoRaw from "../../data/campus_qilu_changqing.geojson?raw";
import { changqingCampus, campusDistricts as CAMPUS_DISTRICTS } from "../data/changqingCampus";
import {
  type BuildingCategory,
  type CampusGeoJson,
  type CampusGraph,
} from "../kernel/campusGraph";
import {
  CAMPUS_PERIODS,
  type PeriodId,
} from "../kernel/spatiotemporalMclp";
import {
  createCampusRealModel,
  periodById,
  type CampusRealModel,
} from "../kernel/campusRealModel";
import {
  CampusRealScene3D,
  formatSeconds,
  type Campus3DDistrict,
  type Campus3DViewMode,
} from "../scene/CampusRealScene3D";
import {
  districtBounds,
  partitionBuildings,
} from "../kernel/campusDistricts";
import type {
  CampusMapBackend,
  CampusRenderBackendId,
} from "../scene/campusMapBackend";
import { EcgMonitor } from "../components/EcgMonitor";
import "./campusRealView.css";

const CATEGORY_LABEL: Record<BuildingCategory, string> = {
  teaching: "教学楼",
  dormitory: "宿舍",
  canteen: "食堂",
  sports: "体育馆",
  library: "图书馆",
  medical: "校医院",
  other: "其他建筑",
};

let initialized = false;
let scene: CampusRealScene3D | null = null;
let graph: CampusGraph | null = null;
let model: CampusRealModel | null = null;
let hostEl: HTMLElement | null = null;
let activePeriod: PeriodId = "morning";
let selectedBuildingId: string | null = null;
let activeView: Campus3DViewMode = "top";
let activeDistrict: Campus3DDistrict = "all";
let heatVisible = true;
let ecg: EcgMonitor | null = null;
let testing = false;
let previousProgress = 0;
let parsedGeo: CampusGeoJson | null = null;
let activeBackend: CampusRenderBackendId = "three";
let mapBackend: CampusMapBackend | null = null;
let backendToken = 0;
let probeBuildingId: string | null = null;
const BACKEND_LABEL: Record<CampusRenderBackendId, string> = {
  three: "自建 Three.js",
  maplibre: "MapLibre · 卫星体块",
  osmbuildings: "OSM Buildings · 体块",
};
const DEFAULT_HINT = "点击任意建筑查看高亮与应急卡 · 拖拽旋转 · 滚轮缩放";
declare const __CAMPUS_TILES_AVAILABLE__: boolean;
const CAMPUS_TILES_AVAILABLE =
  typeof __CAMPUS_TILES_AVAILABLE__ !== "undefined" && __CAMPUS_TILES_AVAILABLE__ === true;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function canvasEl(): HTMLCanvasElement | null {
  const canvases = hostEl?.querySelectorAll<HTMLCanvasElement>(".campus-3d-canvas") ?? [];
  for (const canvas of canvases) {
    if (canvas.offsetParent !== null) {
      return canvas;
    }
  }
  return canvases[0] ?? null;
}

function threeHostElRef(): HTMLElement | null {
  return hostEl?.querySelector<HTMLElement>("#campus-3d-host") ?? null;
}

function mapHostElRef(): HTMLElement | null {
  return hostEl?.querySelector<HTMLElement>("#campus-map-host") ?? null;
}

function syncCanvasDataset(): void {
  const canvas = canvasEl();
  if (!canvas || !hostEl) {
    return;
  }
  canvas.dataset.ready = "true";
  canvas.dataset.backend = activeBackend;
  canvas.dataset.period = activePeriod;
  canvas.dataset.viewMode = activeView;
  canvas.dataset.selectedBuilding = selectedBuildingId ?? "";
  canvas.dataset.buildings = String(graph?.buildings.length ?? 0);
  canvas.dataset.candidates = String(graph?.candidates.length ?? 0);
  canvas.dataset.district = activeDistrict;
  const threeHost = threeHostElRef() ?? hostEl;
  const activeHost =
    activeBackend === "three" ? threeHost : (mapHostElRef() ?? threeHost);
  if (threeHost.dataset.detailBuildings) {
    canvas.dataset.detailBuildings = threeHost.dataset.detailBuildings;
  }
  if (threeHost.dataset.blockBuildings) {
    canvas.dataset.blockBuildings = threeHost.dataset.blockBuildings;
  }
  if (activeHost.dataset.fps) {
    canvas.dataset.fps = activeHost.dataset.fps;
  }
  if (activeHost.dataset.routeProgress) {
    canvas.dataset.routeProgress = activeHost.dataset.routeProgress;
  }
  if (activeHost.dataset.probeX && activeHost.dataset.probeY) {
    canvas.dataset.probeX = activeHost.dataset.probeX;
    canvas.dataset.probeY = activeHost.dataset.probeY;
  }
  if (activeHost.dataset.backendReady) {
    canvas.dataset.backendReady = activeHost.dataset.backendReady;
  }
  canvas.dataset.probeBuilding = probeBuildingId ?? "";
}

function renderShell(parsed: CampusGeoJson, builtGraph: CampusGraph, realModel: CampusRealModel): void {
  if (!hostEl) {
    return;
  }
  const features = parsed.features ?? [];
  const roads = features.filter(
    (feature) =>
      typeof feature.properties.highway === "string" && feature.geometry.type === "LineString",
  ).length;
  const buildings = builtGraph.buildings.length;
  const indoorCount = builtGraph.candidates.filter((candidate) => candidate.kind === "indoor").length;
  const outdoorCount = builtGraph.candidates.filter((candidate) => candidate.kind === "outdoor").length;
  const mc = realModel.monteCarlo;
  const robust = realModel.analysis.robustPlan;
  const candidateById = new Map(builtGraph.candidates.map((candidate) => [candidate.nodeId, candidate]));
  const partition = partitionBuildings(builtGraph);
  const detailCount = partition.detail.length;
  const blockCount = partition.block.length;

  hostEl.innerHTML = `
    <header class="crv-header">
      <div class="crv-title">
        <strong>AED-NET</strong>
        <h1>齐鲁工业大学 · 长清校区</h1>
      </div>
      <div class="crv-periods" role="group" aria-label="四时段风险热力切换">
        ${CAMPUS_PERIODS.map(
          (period) => `
          <button type="button" class="crv-period-btn" data-campus-period="${period.id}" aria-pressed="${period.id === activePeriod}" title="${period.label} ${period.hours} · 风险 ×${period.riskMultiplier.toFixed(1)}">
            ${period.label.slice(0, 2)}
          </button>`,
        ).join("")}
      </div>
      <span class="crv-fps" id="campus-fps" title="实时渲染帧率">-- FPS</span>
      <button type="button" id="campus-home" title="一键回到全校 ${buildings} 栋俯视">回到全校</button>
      <button type="button" id="campus-mode" data-three-only aria-pressed="false" aria-keyshortcuts="T">战术 <kbd>T</kbd></button>
      <button type="button" id="campus-data" aria-expanded="false" aria-controls="campus-panel">数据与图层</button>
    </header>
    <main class="crv-main">
      <section class="crv-stage" id="crv-stage">
        <div class="campus-3d-host" id="campus-3d-host"></div>
        <div class="campus-map-host" id="campus-map-host" hidden></div>
        <div class="crv-dock" role="group" aria-label="校园操作">
          <div class="crv-view-switch" role="group" aria-label="三维相机视角">
            <button type="button" data-campus-view="top" aria-pressed="true" aria-keyshortcuts="1">主校区俯视 <kbd>1</kbd></button>
            <button type="button" data-campus-view="oblique" aria-pressed="false" aria-keyshortcuts="2">斜 45° <kbd>2</kbd></button>
            <button type="button" data-campus-view="ground" data-three-only aria-pressed="false" aria-keyshortcuts="3">贴地跟跑 <kbd>3</kbd></button>
          </div>
          <select id="campus-detail" data-three-only aria-label="校园近景">
            <option value="">校园近景</option>
            <option value="people">校园行人</option>
            <option value="gate">南门与校名石（示意）</option>
            <option value="aed">AED 设备柜（方案）</option>
          </select>
          <button type="button" id="campus-plan" data-three-only aria-pressed="false" title="切换平面与三维">2D / 3D</button>
          <button type="button" id="campus-explode" data-three-only aria-pressed="false" aria-keyshortcuts="E">爆炸分层 <kbd>E</kbd></button>
          <button type="button" id="campus-heat-toggle" aria-pressed="true">热力叠加</button>
          <button type="button" id="campus-test" data-three-only aria-pressed="false">倒地测试</button>
        </div>
        <section class="crv-section crv-emergency" id="campus-building-card" hidden></section>
      </section>
      <aside class="crv-side" id="campus-panel" aria-label="校园数据与图层" hidden>
        <nav class="crv-links" aria-label="视图切换">
          <button type="button" data-campus-risk-open>时空风险 MCLP →</button>
          <a href="#classic">叙事首屏</a>
          <a href="#engineer">工程师视图</a>
        </nav>
        <p class="crv-hint" id="campus-3d-hint">${DEFAULT_HINT}</p>
        ${
          CAMPUS_TILES_AVAILABLE
            ? `<div class="crv-backend-switch" role="group" aria-label="渲染后端切换（A/B 对比）">
          <span class="crv-backend-label">渲染后端</span>
          <button type="button" data-campus-backend="three" aria-pressed="true">自建 Three.js</button>
          <button type="button" data-campus-backend="maplibre" aria-pressed="false" title="MapLibre GL fill-extrusion + 离线卫星瓦片">MapLibre 卫星体块</button>
          <button type="button" data-campus-backend="osmbuildings" aria-pressed="false" title="OSMBuildings 4.x WebGL 体块">OSM Buildings 体块</button>
        </div>`
            : ""
        }
        <div class="crv-district-switch" role="group" aria-label="分级精度片区切换">
          <button type="button" data-campus-district="all" aria-pressed="true">全校园</button>
          ${CAMPUS_DISTRICTS.map(
            (district) =>
              `<button type="button" data-campus-district="${district.id}" aria-pressed="false">${district.name}</button>`,
          ).join("")}
        </div>
        <div class="crv-period-chip" id="campus-period-chip"></div>
        <p>真实 OSM 轮廓 ${buildings} 栋 · 道路 ${roads} 条 · 候选点 ${indoorCount + outdoorCount} 个</p>
        <div class="crv-map-legend" aria-label="图例">
          <span><i class="crv-marker is-indoor"></i>室内候选 ${indoorCount}</span>
          <span><i class="crv-marker is-outdoor"></i>24h 室外立柱 ${outdoorCount}</span>
          <span><i class="crv-ring"></i>鲁棒入选</span>
          <span class="crv-legend-tier"><i class="crv-marker is-detail"></i>高精度可进入 ${detailCount}</span>
          <span><i class="crv-marker is-block"></i>仅外观 ${blockCount}</span>
          <span class="crv-legend-cats">
            <i style="background:#d2e1ee;border-color:#7e9db8"></i>教学
            <i style="background:#f0dcc1;border-color:#b28a5f"></i>宿舍
            <i style="background:#f0c6b2;border-color:#bc6f50"></i>食堂
            <i style="background:#d2e7d0;border-color:#6f9c78"></i>体育
            <i style="background:#d9d6cc;border-color:#9b978c"></i>其他
          </span>
        </div>
        <section class="crv-section crv-districts-info">
          <div class="crv-section-head">
            <h2>分级精度 · 三个重点片区</h2>
            <span>${detailCount} 栋高精度 / ${blockCount} 栋仅外观</span>
          </div>
          <ul class="crv-district-list">
            ${CAMPUS_DISTRICTS.map((district) => {
              const bounds = districtBounds(district);
              const count =
                district.id === "teaching"
                  ? partition.teaching.length
                  : district.id === "living"
                    ? partition.living.length
                    : partition.sports.length;
              return `<li data-district-info="${district.id}">
                <span class="crv-district-dot" style="background:#${district.color.toString(16).padStart(6, "0")}"></span>
                <div>
                  <strong>${escapeHtml(district.name)} · ${count} 栋</strong>
                  <small>${escapeHtml(district.subtitle)}</small>
                  <em>${bounds.minLon.toFixed(4)}–${bounds.maxLon.toFixed(4)}E · ${bounds.minLat.toFixed(4)}–${bounds.maxLat.toFixed(4)}N</em>
                </div>
              </li>`;
            }).join("")}
          </ul>
          <p class="crv-section-note">高精度片区：真实层高、窗带分带、真实门洞、每层走廊与两端楼梯井可进入；其余楼宇为仅外观体块，不可进入。</p>
        </section>
        <section class="crv-section crv-mc">
          <div class="crv-section-head">
            <h2>真实校园 · 500 次随机倒地</h2>
            <span>seed ${mc.seed} · ${mc.tGoldenSec}s 判定</span>
          </div>
          <p class="crv-mc-statement" id="campus-mc-statement">500 次随机倒地，传统方案 ${mc.traditionalMissedTrials} 次来不及，鲁棒方案 ${mc.robustMissedTrials} 次来不及</p>
          <div class="crv-mc-grid">
            <article class="crv-mc-card is-traditional">
              <span class="crv-mc-label">传统 · 4 台教学楼大厅</span>
              <div class="crv-mc-number"><strong id="campus-mc-traditional-missed">${mc.traditionalMissedTrials}</strong><span>次来不及</span></div>
              <span class="crv-mc-sub">覆盖 ${mc.traditionalCoveredTrials}/500 · <b id="campus-mc-traditional-rate">${mc.traditionalCoverageRatePct.toFixed(1)}%</b></span>
            </article>
            <article class="crv-mc-card is-robust">
              <span class="crv-mc-label">鲁棒 · ${robust.indoorCount} 室内 + ${robust.outdoorCount} 室外 24h 立柱</span>
              <div class="crv-mc-number"><strong id="campus-mc-robust-missed">${mc.robustMissedTrials}</strong><span>次来不及</span></div>
              <span class="crv-mc-sub">覆盖 ${mc.robustCoveredTrials}/500 · <b id="campus-mc-robust-rate">${mc.robustCoverageRatePct.toFixed(1)}%</b></span>
            </article>
          </div>
          <div class="crv-mc-delta">同样 500 次随机倒地，鲁棒方案少错过 <strong>${mc.traditionalMissedTrials - mc.robustMissedTrials}</strong> 次</div>
          <table class="crv-mc-table" aria-label="分时段蒙特卡洛结果">
            <thead><tr><th>时段</th><th>抽样</th><th>传统错过</th><th>鲁棒错过</th></tr></thead>
            <tbody>
              ${mc.periodBreakdown
                .map(
                  (row) => `<tr data-mc-period="${row.periodId}">
                    <td>${escapeHtml(row.label.split(" / ")[0])}</td>
                    <td>${row.trials}</td>
                    <td class="is-danger">${row.traditionalMissed}</td>
                    <td class="is-ok">${row.robustMissed}</td>
                  </tr>`,
                )
                .join("")}
            </tbody>
          </table>
        </section>

        <section class="crv-section crv-heat">
          <div class="crv-section-head">
            <h2>四时段风险热力</h2>
            <span id="campus-heat-period"></span>
          </div>
          <p class="crv-section-note" id="campus-heat-note"></p>
          <div class="crv-heat-top" id="campus-heat-top"></div>
        </section>

        <section class="crv-section">
          <div class="crv-section-head">
            <h2>鲁棒方案入选 4 台</h2>
            <span>${robust.indoorCount} 室内 + ${robust.outdoorCount} 室外</span>
          </div>
          <ul class="crv-plan-list">
            ${robust.selectedNodeIds
              .map((nodeId) => {
                const candidate = candidateById.get(nodeId);
                const kind = candidate?.kind === "outdoor" ? "outdoor" : "indoor";
                return `<li><span class="crv-kind is-${kind}">${kind === "outdoor" ? "室外 24h" : "室内"}</span><span>${escapeHtml(candidate?.label ?? nodeId)}</span></li>`;
              })
              .join("")}
          </ul>
          <p class="crv-foot">体块高度按 building:levels × 3.4m（视觉纵向 ×3.0 便于远观）· 数据源 OpenStreetMap via Overpass API（ODbL 1.0）· 纯前端离线、确定性计算。</p>
        </section>
      </aside>
      <div class="crv-route-hud" id="campus-route-hud" hidden>
        <div id="campus-ecg"></div>
        <div class="crv-route-info">
          <strong id="campus-route-title"></strong>
          <div id="campus-route-meta"></div>
          <label class="crv-route-scrub">路线进度
            <input type="range" id="campus-route-scrub" min="0" max="100" value="0" aria-label="跑动路线进度" />
          </label>
        </div>
      </div>
    </main>`;
}

function renderPeriodChip(): void {
  if (!hostEl || !model) {
    return;
  }
  const period = periodById(activePeriod);
  const chip = hostEl.querySelector<HTMLDivElement>("#campus-period-chip");
  if (chip) {
    chip.innerHTML = `<strong>${escapeHtml(period.label)}</strong><span>${period.hours} · 风险 ×${period.riskMultiplier.toFixed(1)}</span>`;
  }
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-period]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.campusPeriod === activePeriod));
  });
  const heatPeriod = hostEl.querySelector<HTMLSpanElement>("#campus-heat-period");
  if (heatPeriod) {
    heatPeriod.textContent = `${period.label} ×${period.riskMultiplier.toFixed(1)}`;
  }
  const heatNote = hostEl.querySelector<HTMLParagraphElement>("#campus-heat-note");
  if (heatNote) {
    heatNote.textContent = `${period.hours} · 人口潮汐 × 风险权重地面染色`;
  }
  const heatTop = hostEl.querySelector<HTMLDivElement>("#campus-heat-top");
  if (heatTop && model) {
    const points = [...model.heatByPeriod[activePeriod]]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3);
    const maxWeight = points[0]?.weight ?? 1;
    heatTop.innerHTML = points
      .map(
        (point, index) => `
        <div class="crv-heat-row">
          <span class="crv-heat-rank">${index + 1}</span>
          <span class="crv-heat-label">${escapeHtml(point.label)}</span>
          <span class="crv-heat-track"><span style="width:${Math.max(6, (point.weight / maxWeight) * 100).toFixed(1)}%"></span></span>
        </div>`,
      )
      .join("");
  }
}

function renderBuildingCard(): void {
  if (!hostEl || !model) {
    return;
  }
  const container = hostEl.querySelector<HTMLElement>("#campus-building-card");
  if (!container) {
    return;
  }
  container.hidden = !selectedBuildingId;
  if (!selectedBuildingId) {
    delete container.dataset.buildingId;
    delete container.dataset.tier;
    delete container.dataset.enterable;
    container.replaceChildren();
    return;
  }
  const card = model.cardsByPeriod[activePeriod].get(selectedBuildingId);
  if (!card) {
    container.innerHTML = `<div class="crv-emergency-empty"><p>该建筑暂无应急卡数据。</p></div>`;
    return;
  }
  const period = periodById(activePeriod);
  const detail = scene?.getBuildingDetail(selectedBuildingId) ?? null;
  const districtName = detail?.district
    ? (CAMPUS_DISTRICTS.find((item) => item.id === detail.district)?.name ?? "")
    : "";
  const tierLabel = detail?.enterable
    ? `高精度 · 可进入 · ${districtName}`
    : "仅外观 · 不可进入";
  container.dataset.buildingId = card.buildingId;
  container.dataset.tier = detail?.enterable ? "detail" : "block";
  container.dataset.enterable = String(Boolean(detail?.enterable));
  const responseClass = card.coveredWithinGolden ? "is-ok" : "is-danger";
  const responseText = Number.isFinite(card.responseSec)
    ? `<strong class="${responseClass}">${formatSeconds(card.responseSec)}</strong> <span class="crv-kind is-${card.aedKind}">${card.aedKind === "outdoor" ? "室外 24h" : "室内"}</span> <span>${escapeHtml(card.aedLabel)}</span>`
    : `<strong class="is-danger">不可达</strong> <span class="crv-card-note">路网未连通，需人工确认</span>`;
  const elevatorText =
    card.cardFloor <= 1
      ? "1F 平层，无需电梯"
      : card.elevatorForbidden
        ? `<strong class="is-danger">严禁等电梯</strong> · 冲楼梯 ${card.stairsUpSec.toFixed(0)}s vs 电梯 ${card.elevatorSec.toFixed(1)}s（最坏 ${card.elevatorWorstSec.toFixed(1)}s）`
        : `<strong class="is-ok">可乘电梯</strong> · 电梯 ${card.elevatorSec.toFixed(1)}s 快于楼梯 ${card.stairsUpSec.toFixed(0)}s，但仍需等待 45–90s`;
  const stairText =
    card.stairSlot === "none"
      ? card.stairLabel
      : `${escapeHtml(card.stairLabel)} · 上楼约 ${card.stairTimeSec.toFixed(1)}s`;
  container.innerHTML = `
    <div class="crv-emergency-head">
      <div>
        <p class="crv-emergency-kicker">应急卡 · ${CATEGORY_LABEL[card.category]} <span class="crv-tier ${detail?.enterable ? "is-detail" : "is-block"}">${escapeHtml(tierLabel)}</span></p>
        <h2 id="crv-card-name">${escapeHtml(card.name)}</h2>
        <p class="crv-card-meta">${card.levels} 层 · 层高 ${(detail?.floorHeightM ?? 3.5).toFixed(1)}m · ${Math.round(card.areaM2)} m² · 典型楼层 F${card.cardFloor} · ${escapeHtml(period.label)}</p>
      </div>
      <button type="button" class="crv-card-close" id="campus-card-close" aria-label="关闭建筑应急卡">×</button>
    </div>
    <dl class="crv-card-rows">
      <div><dt>走哪个楼梯</dt><dd id="crv-card-stair">${stairText}</dd></div>
      <div><dt>等电梯判断</dt><dd id="crv-card-elevator">${elevatorText}</dd></div>
      <div><dt>预计往返秒数</dt><dd id="crv-card-response">${responseText}</dd></div>
      <div><dt>夜间锁门后</dt><dd id="crv-card-night">${escapeHtml(card.nightNote)}</dd></div>
    </dl>
    <p class="crv-card-foot">往返含 30s 开箱；当前时段 ${escapeHtml(period.label)}（${period.hours}）；夜间 22:30–06:30 室内 AED 不可达。${card.nightFallbackFromRobustPlan ? " 夜间替代点来自鲁棒方案室外 24h 立柱。" : ""}</p>`;
  container.querySelector<HTMLButtonElement>("#campus-card-close")?.addEventListener("click", () => {
    selectBuilding(null);
  });
}

function setPanel(open: boolean): void {
  if (!hostEl) return;
  hostEl.querySelector<HTMLElement>("#campus-panel")!.hidden = !open;
  hostEl.querySelector("#campus-data")!.setAttribute("aria-expanded", String(open));
}

function setTesting(enabled: boolean): void {
  if (!hostEl || !scene || !model) return;
  const scenario = scene.getRouteScenario();
  testing = enabled && Boolean(scenario);
  const button = hostEl.querySelector<HTMLButtonElement>("#campus-test")!;
  button.setAttribute("aria-pressed", String(testing));
  button.textContent = testing ? "结束测试" : "倒地测试";
  if (!testing || !scenario) {
    ecg?.hide();
    return;
  }
  setPanel(false);
  selectBuilding(null);
  previousProgress = 0;
  scene.setRouteProgress(0);
  setView("ground");
  ecg ??= new EcgMonitor(hostEl.querySelector<HTMLElement>("#campus-ecg")!, () => {}, () => setTesting(false));
  ecg.show(scenario.targetBuildingName, model.monteCarlo.tGoldenSec, false);
}

function renderRouteHud(): void {
  if (!hostEl || !scene) {
    return;
  }
  const hud = hostEl.querySelector<HTMLDivElement>("#campus-route-hud");
  if (!hud) {
    return;
  }
  const scenario = scene.getRouteScenario();
  if (!scenario || activeView !== "ground") {
    if (testing) setTesting(false);
    hud.hidden = true;
    return;
  }
  hud.hidden = false;
  const title = hud.querySelector<HTMLElement>("#campus-route-title");
  if (title) {
    title.textContent = scenario.title;
  }
  const meta = hud.querySelector<HTMLElement>("#campus-route-meta");
  if (meta) {
    meta.textContent = `沿真实道路 ${scenario.outdoorEdgeCount} 段 → 门洞 ${scenario.portalEdgeCount} 段 → ${scenario.stairLabel} · 单程 ${scenario.totalSec.toFixed(0)}s`;
  }
}

function handleFps(fps: number): void {
  if (!hostEl) {
    return;
  }
  const badge = hostEl.querySelector<HTMLSpanElement>("#campus-fps");
  if (badge) {
    badge.textContent = `${fps.toFixed(0)} FPS`;
  }
  const canvas = canvasEl();
  if (canvas) {
    canvas.dataset.fps = fps.toFixed(1);
  }
  if (activeBackend !== "three") {
    const mapHost = mapHostElRef();
    if (mapHost) {
      mapHost.dataset.fps = fps.toFixed(1);
    }
  }
}

function updateBackendUi(): void {
  if (!hostEl) {
    return;
  }
  hostEl.dataset.backend = activeBackend;
  hostEl.querySelectorAll<HTMLButtonElement>("[data-three-only]").forEach((button) => {
    button.disabled = activeBackend !== "three";
  });
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-backend]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.campusBackend === activeBackend));
  });
  const hint = hostEl.querySelector<HTMLElement>("#campus-3d-hint");
  if (hint) {
    hint.textContent =
      activeBackend === "three"
        ? DEFAULT_HINT
        : `${BACKEND_LABEL[activeBackend]} 后端 · 拖拽/滚轮缩放 · 点击建筑高亮 · 贴地跟跑请切回自建版`;
  }
}

function updateHint(message: string): void {
  const hint = hostEl?.querySelector<HTMLElement>("#campus-3d-hint");
  if (hint) {
    hint.textContent = message;
  }
}

function disposeMapBackend(): void {
  if (mapBackend) {
    try {
      mapBackend.dispose();
    } catch (error) {
      console.error(error);
    }
    mapBackend = null;
  }
  const mapHost = mapHostElRef();
  if (mapHost) {
    mapHost.innerHTML = "";
    delete mapHost.dataset.backendReady;
    delete mapHost.dataset.backendError;
    delete mapHost.dataset.fps;
  }
}

async function setBackend(id: CampusRenderBackendId): Promise<void> {
  if (!hostEl || !graph || !model || !parsedGeo) {
    return;
  }
  if (!CAMPUS_TILES_AVAILABLE && id !== "three") {
    return;
  }
  if (id === activeBackend && (id === "three" || mapBackend)) {
    return;
  }
  const threeHost = threeHostElRef();
  const mapHost = mapHostElRef();
  if (!threeHost || !mapHost) {
    return;
  }
  const token = ++backendToken;
  if (id === "three") {
    disposeMapBackend();
    activeBackend = "three";
    mapHost.hidden = true;
    threeHost.hidden = false;
    threeHost.dataset.backendReady = "true";
    scene?.resume();
    updateBackendUi();
    setView(activeView);
    return;
  }

  // 地图后端不支持贴地跟跑：从 ground 切入时先切到斜视。
  if (activeView === "ground") {
    setView("oblique");
  }

  activeBackend = id;
  scene?.suspend();
  threeHost.hidden = true;
  mapHost.hidden = false;
  disposeMapBackend();
  mapHost.innerHTML = `<div class="campus-map-loading">正在加载 ${BACKEND_LABEL[id]} 后端与本地卫星瓦片…</div>`;
  mapHost.dataset.backendReady = "false";
  updateBackendUi();

  try {
    const options = {
      onFps: handleFps,
      onPick: (buildingId: string | null) => selectBuilding(buildingId),
      onReady: () => {
        if (token !== backendToken || !hostEl) {
          return;
        }
        mapHost.querySelector(".campus-map-loading")?.remove();
        mapHost.dataset.backendReady = "true";
        hostEl.dataset.ready = "true";
        updateBackendUi();
        syncCanvasDataset();
        renderBuildingCard();
      },
      heightScale: 1,
    };
    const backend: CampusMapBackend =
      id === "maplibre"
        ? await (async () => {
            const { MapLibreCampusBackend } = await import("../scene/MapLibreCampusBackend");
            return new MapLibreCampusBackend({
              host: mapHost,
              graph: graph!,
              model: model!,
              geojson: parsedGeo!,
              options,
            });
          })()
        : await (async () => {
            const { OsmBuildingsCampusBackend } = await import(
              "../scene/OsmBuildingsCampusBackend"
            );
            return new OsmBuildingsCampusBackend({
              host: mapHost,
              graph: graph!,
              model: model!,
              geojson: parsedGeo!,
              options,
            });
          })();
    if (token !== backendToken) {
      backend.dispose();
      return;
    }
    mapBackend = backend;
    backend.onBuildingPick = (buildingId) => selectBuilding(buildingId);
    backend.setPeriod(activePeriod);
    backend.setDistrict(activeDistrict);
    backend.setViewMode(activeView);
    backend.setHeatVisible(heatVisible);
    backend.setSelectedBuilding(selectedBuildingId);
    backend.setProbeBuilding(probeBuildingId);
    updateBackendUi();
    syncCanvasDataset();
  } catch (error) {
    console.error(error);
    if (token !== backendToken) {
      return;
    }
    disposeMapBackend();
    activeBackend = "three";
    mapHost.hidden = true;
    threeHost.hidden = false;
    scene?.resume();
    updateBackendUi();
    updateHint(`可选后端加载失败，已回退自建 Three.js：${String(error)}`);
    syncCanvasDataset();
  }
}

function setView(mode: Campus3DViewMode): void {
  if (!hostEl || !scene) {
    return;
  }
  if (activeBackend !== "three" && mode === "ground") {
    updateHint("贴地跟跑仅自建 Three.js 后端支持，请切回「自建 Three.js」");
    return;
  }
  activeView = mode;
  scene.setViewMode(mode);
  if (activeBackend !== "three") {
    mapBackend?.setViewMode(mode);
  }
  syncViewUi(false);
}

function syncViewUi(plan: boolean): void {
  if (!hostEl) return;
  hostEl.querySelector("#campus-plan")!.ariaPressed = String(plan);
  hostEl.querySelector("#campus-explode")!.ariaPressed = threeHostElRef()?.dataset.exploded ?? "false";
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-view]").forEach((button) => {
    button.ariaPressed = String(button.dataset.campusView === activeView);
  });
  renderRouteHud();
  syncCanvasDataset();
}

function setPeriod(periodId: PeriodId): void {
  if (!hostEl || !scene) {
    return;
  }
  activePeriod = periodId;
  scene.setPeriod(periodId);
  if (activeBackend !== "three") {
    mapBackend?.setPeriod(periodId);
  }
  renderPeriodChip();
  renderBuildingCard();
  syncCanvasDataset();
}

function setDistrict(district: Campus3DDistrict): void {
  if (!hostEl || !scene) {
    return;
  }
  if (testing) setTesting(false);
  activeDistrict = district;
  scene.setDistrict(district);
  if (activeBackend !== "three") {
    mapBackend?.setDistrict(district);
  }
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-district]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.campusDistrict === district));
  });
  renderRouteHud();
  syncCanvasDataset();
}

function selectBuilding(buildingId: string | null): void {
  if (!hostEl || !scene) {
    return;
  }
  if (buildingId) setPanel(false);
  selectedBuildingId = buildingId;
  scene.setSelectedBuilding(buildingId);
  if (activeBackend !== "three") {
    mapBackend?.setSelectedBuilding(buildingId);
  }
  renderBuildingCard();
  syncCanvasDataset();
}

function bindEvents(): void {
  if (!hostEl || !scene || !model) {
    return;
  }
  const data = hostEl.querySelector<HTMLButtonElement>("#campus-data")!;
  data.onclick = () => setPanel(data.ariaExpanded !== "true");
  const mode = hostEl.querySelector<HTMLButtonElement>("#campus-mode")!;
  mode.onclick = () => {
    const tactical = document.documentElement.dataset.visualMode !== "tactical";
    scene?.setVisualMode(tactical ? "tactical" : "realistic");
    mode.ariaPressed = String(tactical);
  };
  const detail = hostEl.querySelector<HTMLSelectElement>("#campus-detail")!;
  detail.onchange = () => {
    const kind = detail.value;
    if (kind !== "gate" && kind !== "aed" && kind !== "people") return;
    setView("oblique");
    scene?.focusFixture(kind);
    detail.value = "";
  };
  const explode = hostEl.querySelector<HTMLButtonElement>("#campus-explode")!;
  explode.onclick = () => {
    if (activeView === "ground") setView("oblique");
    scene?.toggleExplode();
    syncViewUi(false);
  };
  const plan = hostEl.querySelector<HTMLButtonElement>("#campus-plan")!;
  plan.onclick = () => {
    scene?.togglePlan();
    activeView = threeHostElRef()?.dataset.viewMode === "top" ? "top" : "oblique";
    syncViewUi(activeView === "top");
  };
  hostEl.querySelector<HTMLButtonElement>("#campus-home")!.onclick = () => {
    setPanel(false);
    if (testing) setTesting(false);
    selectBuilding(null);
    setDistrict("all");
    setView("top");
  };
  hostEl.querySelector<HTMLButtonElement>("#campus-test")!.onclick = () => setTesting(!testing);
  window.addEventListener("keydown", (event) => {
    if (!hostEl || hostEl.hidden || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (document.querySelector("#campus-risk-panel:not([hidden])")) return;
    if (event.key === "Escape") {
      if (data.ariaExpanded === "true") setPanel(false);
      else if (selectedBuildingId) selectBuilding(null);
      else if (testing) setTesting(false);
      return;
    }
    if (event.target instanceof HTMLElement && event.target.matches("input,textarea,select,[contenteditable]")) return;
    const key = event.key.toUpperCase();
    if (["1", "2", "3", "T", "E"].includes(key)) {
      hostEl.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${key}"]`)?.click();
    }
  });
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-period]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.campusPeriod as PeriodId | undefined;
      if (next && next !== activePeriod) {
        setPeriod(next);
      }
    });
  });
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-view]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.campusView as Campus3DViewMode | undefined;
      if (next) {
        setView(next);
      }
    });
  });
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-district]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.campusDistrict as Campus3DDistrict | undefined;
      if (next) {
        setDistrict(next);
      }
    });
  });
  hostEl.querySelectorAll<HTMLButtonElement>("[data-campus-backend]").forEach((button) => {
    button.addEventListener("click", () => {
      const next = button.dataset.campusBackend as CampusRenderBackendId | undefined;
      if (next) {
        void setBackend(next);
      }
    });
  });
  const scrubber = hostEl.querySelector<HTMLInputElement>("#campus-route-scrub");
  scrubber?.addEventListener("input", () => {
    const value = Number(scrubber.value) / 100;
    previousProgress = value;
    scene?.setRouteProgress(value, true);
  });
  const heatToggle = hostEl.querySelector<HTMLButtonElement>("#campus-heat-toggle");
  heatToggle?.addEventListener("click", () => {
    heatVisible = !heatVisible;
    heatToggle.setAttribute("aria-pressed", String(heatVisible));
    scene?.setHeatVisible(heatVisible);
    if (activeBackend !== "three") {
      mapBackend?.setHeatVisible(heatVisible);
    }
  });
  scene.onBuildingPick = (buildingId) => {
    if (buildingId) {
      selectBuilding(buildingId);
    } else {
      selectBuilding(null);
    }
  };
}

function init(host: HTMLElement): void {
  hostEl = host;
  const { geojson: parsed, graph: campusGraph } = changqingCampus(campusGeoRaw);
  parsedGeo = parsed;
  graph = campusGraph;
  model = createCampusRealModel(graph);
  renderShell(parsed, graph, model);

  const mapHost = host.querySelector<HTMLDivElement>("#campus-3d-host");
  if (!mapHost) {
    throw new Error("3D campus host missing");
  }
  scene = new CampusRealScene3D(mapHost, graph, model, parsed, {
    onRouteProgress: (progress) => {
      // 贴地相机默认循环；单次倒地测试在终点停住，保留判定和手动回看。
      if (testing && previousProgress > 0.9 && progress < 0.1) {
        scene?.setRouteProgress(1, true);
        return;
      }
      previousProgress = progress;
      if (testing && ecg) {
        const scenario = scene?.getRouteScenario();
        if (scenario) ecg.update(scenario.totalSec * progress, "单程救援", progress >= 1, false);
      }
      const scrubber = host.querySelector<HTMLInputElement>("#campus-route-scrub");
      if (scrubber && document.activeElement !== scrubber) {
        scrubber.value = String(Math.round(progress * 100));
      }
      const canvas = canvasEl();
      if (canvas) {
        canvas.dataset.routeProgress = progress.toFixed(3);
      }
    },
    onFps: (fps) => {
      if (activeBackend === "three") {
        handleFps(fps);
      }
    },
  });
  (window as unknown as { __campusBackendInfo?: () => Record<string, unknown> }).__campusBackendInfo =
    () => ({
      backend: activeBackend,
      label: BACKEND_LABEL[activeBackend],
      camera: activeBackend === "three" ? null : (mapBackend?.getCameraInfo() ?? null),
      ready: host.dataset.ready ?? "",
    });
  const probeBuilding =
    graph.buildings.find((building) => building.name === "国家重点实验室") ??
    graph.buildings.find((building) => building.name === "教学楼") ??
    graph.buildings.find((building) => building.category === "teaching") ??
    graph.buildings[0];
  if (probeBuilding) {
    probeBuildingId = probeBuilding.id;
    scene.setProbeBuilding(probeBuilding.id);
  }

  bindEvents();
  renderPeriodChip();
  renderBuildingCard();
  renderRouteHud();
  if (activePeriod !== "morning") scene.setPeriod(activePeriod);
  updateBackendUi();

  const requested = new URLSearchParams(window.location.search).get("backend");
  const initialBackend: CampusRenderBackendId =
    CAMPUS_TILES_AVAILABLE && (requested === "maplibre" || requested === "osmbuildings")
      ? requested
      : "three";
  if (initialBackend === "three") {
    host.dataset.ready = "true";
    syncCanvasDataset();
  } else {
    // 直接以新后端首屏启动：等瓦片/体块就绪后由 onReady 置 data-ready。
    void setBackend(initialBackend);
  }
}

export function initCampusRealView(host: HTMLElement): void {
  if (initialized) {
    host.hidden = false;
    return;
  }
  initialized = true;
  host.hidden = false;
  host.innerHTML = `<div class="crv-loading">正在编译真实校园三维体块、三层路网与 500 次蒙特卡洛…</div>`;
  window.setTimeout(() => {
    try {
      init(host);
    } catch (error) {
      host.innerHTML = `<div class="crv-loading">三维校园启动失败：${escapeHtml(String(error))}</div>`;
      console.error(error);
    }
  }, 30);
}
