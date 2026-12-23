import payloadJson from "../../data/aed_net_presets_payload.json";
import { compileConstraintsAsync } from "../ai/constraintCompiler";
import {
  finalizeCompiledConstraints,
  validateConstraintDraft,
} from "../ai/constraintValidation";
import { downloadCoveragePng, exportCoveragePng } from "../export/coveragePng";
import type {
  AedConstraints,
  AedEdge,
  AedNode,
  AedPreset,
  AedPresetPayload,
  PhysicsConfig,
} from "../types/aed";
import { buildSiteLayout, type SiteLayout } from "./blueprintLayout";
import {
  evaluatePlan,
  preparePresetRuntime,
  recomputeOptimal,
  type PlanEvaluation,
  type PlanMode2D3D,
  type PresetRuntime,
} from "./coverageEngine";
import { applyDesignTokens, designTokens } from "./designTokens";
import {
  armDrag,
  cancelDrag,
  createDragState,
  moveDrag,
  releaseDrag,
  type DragSource,
  type DragState,
} from "./dragMachine";
import { humanNodeLabel, presetDisplay } from "./humanLabels";
import { MetricsPanel, formatPct, type PlanMode } from "./metricsPanel";
import { BlueprintRenderer, type DegradationLevel, type RenderFrame } from "./renderer";
import { MAX_SCENE_IMPORT_CHARS, validateSceneText } from "./sceneImport";
import { createStoryModel } from "./storyModel";
import { StoryView, type StoryScenario } from "./storyView";
import { buildWorklistText } from "./worklist";
import {
  clientToScreen,
  fitTransform,
  panBy,
  pickNearestNode,
  pickSnapCandidate,
  screenToWorld,
  zoomAt,
  type Point,
  type ViewTransform,
} from "./viewport";

const payload = payloadJson as unknown as AedPresetPayload;
const T = designTokens;

function requireEl<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing element #${id}`);
  }
  return element as T;
}

const presetTabs = requireEl<HTMLDivElement>("preset-tabs");
const modeSwitch = requireEl<HTMLDivElement>("mode-switch");
const resetBaselineButton = requireEl<HTMLButtonElement>("reset-baseline");
const drawerToggle = requireEl<HTMLButtonElement>("drawer-toggle");
const drawerCount = requireEl<HTMLSpanElement>("drawer-count");
const budgetBadge = requireEl<HTMLSpanElement>("budget-badge");
const constraintForm = requireEl<HTMLFormElement>("constraint-form");
const constraintInput = requireEl<HTMLInputElement>("constraint-input");
const exportPngButton = requireEl<HTMLButtonElement>("export-png");
const storyScreen = requireEl<HTMLDivElement>("story-screen");
const appShell = requireEl<HTMLDivElement>("app-shell");
const openEngineerButton = requireEl<HTMLButtonElement>("open-engineer");
const backToStoryButton = requireEl<HTMLButtonElement>("back-to-story");
const storyPlanCaption = requireEl<HTMLDivElement>("story-plan-caption");
const storyPlanar = requireEl<HTMLElement>("story-planar");
const storyRealHeadline = requireEl<HTMLDivElement>("story-real-headline");
const storyMcNote = requireEl<HTMLDivElement>("story-mc-note");
const storyResult = requireEl<HTMLDivElement>("story-result");
const storyRearrangeButton = requireEl<HTMLButtonElement>("story-rearrange");
const storyResetButton = requireEl<HTMLButtonElement>("story-reset");
const storyScenarioTabs = requireEl<HTMLDivElement>("story-scenario-tabs");
const exportWorklistButton = requireEl<HTMLButtonElement>("export-worklist");
const worklistModal = requireEl<HTMLDivElement>("worklist-modal");
const worklistCloseButton = requireEl<HTMLButtonElement>("worklist-close");
const worklistCopyButton = requireEl<HTMLButtonElement>("worklist-copy");
const worklistPrintButton = requireEl<HTMLButtonElement>("worklist-print");
const worklistText = requireEl<HTMLPreElement>("worklist-text");
const worklistStatus = requireEl<HTMLDivElement>("worklist-status");
const customSceneBadge = requireEl<HTMLSpanElement>("custom-scene-badge");
const importSceneButton = requireEl<HTMLButtonElement>("import-scene");
const importModal = requireEl<HTMLDivElement>("import-modal");
const importCloseButton = requireEl<HTMLButtonElement>("import-close");
const importCancelButton = requireEl<HTMLButtonElement>("import-cancel");
const importSubmitButton = requireEl<HTMLButtonElement>("import-submit");
const importFileInput = requireEl<HTMLInputElement>("import-file");
const importFileName = requireEl<HTMLSpanElement>("import-file-name");
const importJsonInput = requireEl<HTMLTextAreaElement>("import-json");
const importErrors = requireEl<HTMLDivElement>("import-errors");

const leftRail = requireEl<HTMLElement>("left-rail");
const aedCards = requireEl<HTMLDivElement>("aed-cards");
const placedCount = requireEl<HTMLSpanElement>("placed-count");
const candidateList = requireEl<HTMLDivElement>("candidate-list");
const candidateCount = requireEl<HTMLSpanElement>("candidate-count");

const canvasShell = requireEl<HTMLDivElement>("canvas-shell");
const canvas = requireEl<HTMLCanvasElement>("blueprint-canvas");
const floorTabs = requireEl<HTMLDivElement>("floor-tabs");
const scaleBarLine = requireEl<HTMLSpanElement>("scale-bar-line");
const scaleBarLabel = requireEl<HTMLSpanElement>("scale-bar-label");
const coordWorld = requireEl<HTMLSpanElement>("coord-world");
const coordScreen = requireEl<HTMLSpanElement>("coord-screen");
const coordNode = requireEl<HTMLSpanElement>("coord-node");

const ctx = canvas.getContext("2d");
if (!ctx) {
  throw new Error("Canvas 2D context unavailable");
}
const renderer = new BlueprintRenderer();

// ---------- 运行时状态 ----------

let runtime: PresetRuntime | null = null;
let layout: SiteLayout | null = null;
/** 当前场景的物理参数（内置预设用 payload 默认值，自定义场景可覆盖）。 */
let scenePhysics: PhysicsConfig = payload.physicsConfig;
/** 当前是否处于导入的自定义场景。 */
let customSceneActive = false;
let importModalOpen = false;
/** 当前选中的原始预设；约束应用始终以它为基准，避免多次提交叠加。 */
let basePreset: AedPreset | null = null;
let activeConstraints: AedConstraints | null = null;
let constraintBusy = false;
let exportBusy = false;
let worklistOpen = false;
let storyView: StoryView | null = null;
let storyVisible = true;
let workingAeds: string[] = [];
let activeFloor = 1;
let selectedNodeId: string | null = null;
let hoverNodeId: string | null = null;
let hoverAedId: string | null = null;
let pointerOverCanvas = false;
let pointerScreen: Point | null = null;
let lastPointerClient: Point | null = null;

let mode: PlanMode2D3D = "3d";
let displayedEvaluation: PlanEvaluation | null = null;
/** 真实 3D 评估（右栏指标与 L10 读数始终取自内核 3D 口径，不随 2D 假象模式变化）。 */
let realEvaluation: PlanEvaluation | null = null;
let previousEvaluation: PlanEvaluation | null = null;
let modeTransitionStart = -Infinity;
let modeTransitionActive = false;

let view: ViewTransform = { scale: 1, panX: 0, panY: 0 };
let baseScale = 1;
let cssWidth = 0;
let cssHeight = 0;
let viewInitialized = false;
let viewAnimation: {
  from: ViewTransform;
  to: ViewTransform;
  start: number;
  duration: number;
} | null = null;

let drag: DragState = createDragState();
let dragFrameRafId: number | null = null;
let renderRafId: number | null = null;
let panState: { pointerId: number; lastX: number; lastY: number } | null = null;
let lastPreviewKey = "";

let floorTransitionStart = -Infinity;
let floorTransitionActive = false;

let optimalRevealFrom = 0;
let optimalRevealStart = -Infinity;
let optimalRevealActive = false;

let degradation: DegradationLevel = "normal";
let dragFrameTimes: number[] = [];
let dprDegradedHold = false;
let dprRestoreTimer: number | null = null;

let drawerOpen = false;
let metricsPanel: MetricsPanel;
let lockedMetric: "planar" | "real" | "optimal" | null = null;

const metricsPanelEl = requireEl<HTMLElement>("metrics-panel");
const planarValueEl = requireEl<HTMLElement>("metric-planar2d");
const current3dValueEl = requireEl<HTMLElement>("metric-current3d");
const optimal3dValueEl = requireEl<HTMLElement>("metric-optimal3d");

// ---------- 缓动 ----------

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function makeCubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  return (t: number) => {
    if (t <= 0) {
      return 0;
    }
    if (t >= 1) {
      return 1;
    }
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 22; i += 1) {
      const mid = (lo + hi) / 2;
      const x =
        3 * (1 - mid) * (1 - mid) * mid * x1 +
        3 * (1 - mid) * mid * mid * x2 +
        mid * mid * mid;
      if (x < t) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    const u = (lo + hi) / 2;
    return (
      3 * (1 - u) * (1 - u) * u * y1 +
      3 * (1 - u) * u * u * y2 +
      u * u * u
    );
  };
}

const easeStandard = makeCubicBezier(0.2, 0, 0, 1);

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ---------- DOM 渲染 ----------

function populatePresetTabs(): void {
  presetTabs.replaceChildren();
  for (const preset of payload.presets) {
    const display = presetDisplay(preset);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preset-tab";
    button.dataset.presetId = preset.presetId;
    const name = document.createElement("span");
    name.className = "preset-name";
    name.textContent = display.title;
    const subFull = document.createElement("span");
    subFull.className = "preset-sub preset-sub-full";
    subFull.textContent = `${preset.nodes.length} 节点`;
    const subShort = document.createElement("span");
    subShort.className = "preset-sub preset-sub-short";
    subShort.textContent = `${preset.nodes.length}N`;
    button.title = `${display.title} · ${display.subtitle}`;
    button.append(name, subFull, subShort);
    presetTabs.append(button);
  }
}

function updatePresetTabs(activePresetId: string): void {
  for (const button of presetTabs.querySelectorAll<HTMLButtonElement>(".preset-tab")) {
    const active = button.dataset.presetId === activePresetId;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", active ? "true" : "false");
  }
}

function updateCustomSceneBadge(): void {
  customSceneBadge.hidden = !customSceneActive;
}

function updateModeButtons(): void {
  for (const button of modeSwitch.querySelectorAll<HTMLButtonElement>("[data-mode]")) {
    button.classList.toggle("is-active", button.dataset.mode === mode);
  }
}

function updateFloorTabs(): void {
  if (!layout) {
    return;
  }
  floorTabs.replaceChildren();
  for (const floor of layout.floors) {
    const floorLayout = layout.floorLayouts.get(floor);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "floor-tab";
    button.role = "tab";
    button.dataset.floor = String(floor);
    button.setAttribute("aria-selected", floor === activeFloor ? "true" : "false");
    button.title = `F${floor} · ${floorLayout?.nodes.length ?? 0} 节点`;
    button.textContent = `F${floor}`;
    floorTabs.append(button);
  }
}

function updateCounts(): void {
  if (!runtime) {
    return;
  }
  const budget = runtime.preset.budgetK;
  placedCount.textContent = `${workingAeds.length} / ${budget}`;
  drawerCount.textContent = `(${workingAeds.length}/${budget})`;
  candidateCount.textContent = `${runtime.preset.candidateNodeIds.length}`;
  budgetBadge.textContent = `K=${budget}`;
}

function renderAedCards(): void {
  const activeRuntime = runtime;
  if (!activeRuntime) {
    return;
  }
  aedCards.replaceChildren();
  workingAeds.forEach((nodeId, index) => {
    const node = activeRuntime.nodeById.get(nodeId);
    const card = document.createElement("div");
    card.className = "aed-card";
    card.dataset.nodeId = nodeId;
    card.dataset.slot = String(index);
    card.title = `按住拖动 ${nodeId} 换位`;

    const icon = document.createElement("span");
    icon.className = "aed-card-icon";
    icon.setAttribute("aria-hidden", "true");

    const main = document.createElement("div");
    main.className = "aed-card-main";
    const top = document.createElement("div");
    top.className = "aed-card-top";
    const slot = document.createElement("span");
    slot.className = "aed-slot";
    slot.textContent = `A${index + 1}`;
    const id = document.createElement("span");
    id.className = "aed-node-id";
    id.textContent = humanNodeLabel(activeRuntime.preset, nodeId);
    top.append(slot, id);
    const meta = document.createElement("div");
    meta.className = "aed-card-meta";
    meta.textContent = node ? `${nodeId} · F${node.z}` : "—";
    main.append(top, meta);

    card.append(icon, main);
    aedCards.append(card);
  });
}

function renderCandidateList(): void {
  const activeRuntime = runtime;
  if (!activeRuntime) {
    return;
  }
  candidateList.replaceChildren();
  const fragment = document.createDocumentFragment();
  for (const nodeId of activeRuntime.preset.candidateNodeIds) {
    const node = activeRuntime.nodeById.get(nodeId);
    if (!node) {
      continue;
    }
    const slotIndex = workingAeds.indexOf(nodeId);
    const row = document.createElement("div");
    row.className = "candidate-row";
    row.dataset.nodeId = nodeId;
    row.dataset.dragOrigin = nodeId;
    if (slotIndex >= 0) {
      row.classList.add("is-occupied");
    }
    const humanLabel = humanNodeLabel(activeRuntime.preset, nodeId);
    row.title = `${humanLabel} · ${nodeId} · F${node.z} · ${node.zone} · 按住拖入画布部署`;

    const main = document.createElement("span");
    main.className = "candidate-row-main";
    const id = document.createElement("span");
    id.className = "candidate-row-id";
    id.textContent = humanLabel;
    const sub = document.createElement("span");
    sub.className = "candidate-row-id-sub";
    sub.textContent = nodeId;
    main.append(id, sub);
    const floor = document.createElement("span");
    floor.className = "candidate-row-floor";
    floor.textContent = `F${node.z}`;
    const zone = document.createElement("span");
    zone.className = "candidate-row-zone";
    zone.textContent = node.zone;
    zone.title = node.zone;
    const occupied = document.createElement("span");
    occupied.className = "candidate-row-occupied";
    occupied.textContent = slotIndex >= 0 ? `A${slotIndex + 1}` : "";
    row.append(main, floor, zone, occupied);
    fragment.append(row);
  }
  candidateList.append(fragment);
}

function updateLeftPanelStates(): void {
  for (const card of aedCards.querySelectorAll<HTMLElement>(".aed-card")) {
    const nodeId = card.dataset.nodeId;
    card.classList.toggle("is-selected", nodeId === selectedNodeId);
    card.classList.toggle(
      "is-dragging",
      drag.phase !== "idle" && drag.source?.kind === "placed" && drag.source.nodeId === nodeId,
    );
  }
  for (const row of candidateList.querySelectorAll<HTMLElement>(".candidate-row")) {
    const nodeId = row.dataset.nodeId;
    row.classList.toggle("is-selected", nodeId === selectedNodeId);
    row.classList.toggle(
      "is-dragging",
      drag.phase !== "idle" &&
        drag.source?.kind === "new" &&
        drag.source.originNodeId === nodeId,
    );
  }
}

function renderLegend(): void {
  const legend = requireEl<HTMLDivElement>("legend");
  legend.replaceChildren();
  for (const band of T.coverageScale) {
    const item = document.createElement("span");
    item.className = "legend-item";
    item.title = band.desc;
    const dot = document.createElement("span");
    dot.className = `legend-dot legend-dot--${band.id}`;
    const text = document.createElement("span");
    text.textContent = `${band.rangeLabel} ${band.label}`;
    item.append(dot, text);
    legend.append(item);
  }
}

// ---------- 视口与坐标 ----------

function updateScaleBar(): void {
  const candidates = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500];
  let chosen = candidates[0];
  for (const candidate of candidates) {
    if (candidate * view.scale <= T.canvas.scaleBarTargetPx) {
      chosen = candidate;
    }
  }
  const pixelLength = Math.max(8, chosen * view.scale);
  scaleBarLine.style.width = `${pixelLength}px`;
  scaleBarLabel.textContent = `${chosen} m`;
}

function updateCoordHud(world: Point | null, screen: Point | null, node: AedNode | null): void {
  if (!world || !screen) {
    coordWorld.textContent = "WORLD —, —";
    coordScreen.textContent = "SCREEN —, —";
    coordNode.textContent = `— · F${activeFloor}`;
    return;
  }
  coordWorld.textContent = `WORLD ${world.x.toFixed(1)}, ${world.y.toFixed(1)}`;
  coordScreen.textContent = `SCREEN ${screen.x.toFixed(0)}, ${screen.y.toFixed(0)}`;
  coordNode.textContent = node ? `${node.nodeId} · F${node.z}` : `— · F${activeFloor}`;
}

function resizeCanvas(): void {
  const rect = canvasShell.getBoundingClientRect();
  const nextWidth = rect.width > 0 ? rect.width : canvasShell.clientWidth;
  const nextHeight = rect.height > 0 ? rect.height : canvasShell.clientHeight;
  if (nextWidth <= 0 || nextHeight <= 0) {
    return;
  }
  const oldCenter =
    viewInitialized && cssWidth > 0 && cssHeight > 0
      ? screenToWorld({ x: cssWidth / 2, y: cssHeight / 2 }, view)
      : null;
  const prevBaseScale = baseScale;

  cssWidth = nextWidth;
  cssHeight = nextHeight;

  if (layout) {
    const fit = fitTransform(layout.viewBounds, cssWidth, cssHeight, T.canvas.fitPaddingPx);
    baseScale = fit.scale;
    if (!viewInitialized) {
      view = fit;
      viewInitialized = true;
    } else if (oldCenter) {
      const zoom = prevBaseScale > 0 ? view.scale / prevBaseScale : 1;
      const nextScale = clamp(
        baseScale * zoom,
        baseScale * T.canvas.zoomMin,
        baseScale * T.canvas.zoomMax,
      );
      view = {
        scale: nextScale,
        panX: cssWidth / 2 - oldCenter.x * nextScale,
        panY: cssHeight / 2 - oldCenter.y * nextScale,
      };
    }
  }
  updateScaleBar();
  scheduleRender();
}

function animateViewTo(target: ViewTransform, duration: number): void {
  viewAnimation = {
    from: { ...view },
    to: target,
    start: performance.now(),
    duration,
  };
}

// ---------- 渲染循环 ----------

function needsAnimationFrame(): boolean {
  return (
    viewAnimation !== null ||
    modeTransitionActive ||
    floorTransitionActive ||
    optimalRevealActive
  );
}

function scheduleRender(): void {
  if (renderRafId !== null) {
    return;
  }
  renderRafId = requestAnimationFrame(() => {
    renderRafId = null;
    renderNow();
  });
}

function renderNow(): void {
  if (!runtime || !layout || !displayedEvaluation) {
    return;
  }
  const floorLayout = layout.floorLayouts.get(activeFloor);
  if (!floorLayout || cssWidth <= 0 || cssHeight <= 0) {
    return;
  }
  const now = performance.now();

  if (viewAnimation) {
    const t = clamp((now - viewAnimation.start) / viewAnimation.duration, 0, 1);
    const e = easeStandard(t);
    view = {
      scale: lerp(viewAnimation.from.scale, viewAnimation.to.scale, e),
      panX: lerp(viewAnimation.from.panX, viewAnimation.to.panX, e),
      panY: lerp(viewAnimation.from.panY, viewAnimation.to.panY, e),
    };
    if (t >= 1) {
      viewAnimation = null;
    }
    updateScaleBar();
  }

  let modeTransition = 1;
  if (modeTransitionActive) {
    modeTransition = easeStandard(
      clamp((now - modeTransitionStart) / T.motion.duration.fast, 0, 1),
    );
    if (modeTransition >= 1) {
      modeTransitionActive = false;
      previousEvaluation = null;
    }
  }

  let floorTransition = 1;
  if (floorTransitionActive) {
    floorTransition = easeStandard(
      clamp((now - floorTransitionStart) / T.motion.duration.fast, 0, 1),
    );
    if (floorTransition >= 1) {
      floorTransitionActive = false;
    }
  }

  let optimalOpacity = 1;
  if (drag.phase === "dragging") {
    optimalOpacity = lockedMetric === "optimal" ? 1 : 0.4;
  } else if (optimalRevealActive) {
    const p = clamp((now - optimalRevealStart) / T.motion.duration.base, 0, 1);
    optimalOpacity = optimalRevealFrom + (1 - optimalRevealFrom) * easeStandard(p);
    if (p >= 1) {
      optimalRevealActive = false;
    }
  }

  const maxDpr = Math.min(window.devicePixelRatio || 1, T.canvas.dprMax);
  const useDegradedDpr =
    degradation === "extreme" && (drag.phase === "dragging" || dprDegradedHold);
  const effectiveDpr = useDegradedDpr
    ? Math.min(T.canvas.dprDragDegraded, maxDpr)
    : maxDpr;

  const frame: RenderFrame = {
    cssWidth,
    cssHeight,
    dpr: effectiveDpr,
    transform: view,
    zoom: baseScale > 0 ? view.scale / baseScale : 1,
    baseScale,
    layout,
    floorLayout,
    preset: runtime.preset,
    nodeById: runtime.nodeById,
    tGoldenSec: runtime.physics.tGoldenSec,
    stairUpSec: runtime.physics.tStairUpSec,
    stairDownSec: runtime.physics.tStairDownSec,
    evaluation: displayedEvaluation,
    readingEvaluation: realEvaluation ?? displayedEvaluation,
    previousEvaluation,
    modeTransition,
    deployedAedIds: workingAeds,
    optimalNodeIds: runtime.optimal.selectedNodeIds,
    optimalOpacity,
    hoverNodeId,
    hoverAedId,
    selectedNodeId,
    drag,
    pointerScreen,
    pointerOverCanvas,
    floorTransition,
    degradation,
  };

  renderer.render(ctx as CanvasRenderingContext2D, frame);

  if (needsAnimationFrame()) {
    scheduleRender();
  }
}

// ---------- 指标与计划 ----------

function samePlan(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((id, index) => id === sortedB[index]);
}

function planModeFor(aeds: readonly string[]): PlanMode {
  if (!runtime) {
    return "baseline";
  }
  return samePlan(aeds, runtime.preset.baselineAeds) ? "baseline" : "current";
}

/** 同时计算展示口径（2D/3D 画布）与真实 3D 口径（右栏与 L10 读数）。 */
function evaluatePlanPair(aeds: readonly string[]): { display: PlanEvaluation; real: PlanEvaluation } {
  if (!runtime) {
    throw new Error("Runtime not ready");
  }
  const real = evaluatePlan(runtime, aeds, "3d");
  const display = mode === "3d" ? real : evaluatePlan(runtime, aeds, "2d");
  return { display, real };
}

function restoreDisplayedWorking(): void {
  if (!runtime) {
    return;
  }
  const pair = evaluatePlanPair(workingAeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setLive(pair.real, runtime, planModeFor(workingAeds));
  scheduleRender();
}

function commitWorkingPlan(reason: string, revealFrom: number = 0.4): void {
  if (!runtime) {
    return;
  }
  const optimal = recomputeOptimal(runtime);
  const pair = evaluatePlanPair(workingAeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setRuntime(runtime, payload.kernel);
  const planMode = planModeFor(workingAeds);
  metricsPanel.setLive(pair.real, runtime, planMode);
  metricsPanel.setStatus(`${reason} · 最优 ${formatPct(optimal.coveragePct)}`, "ok");
  optimalRevealFrom = revealFrom;
  optimalRevealStart = performance.now();
  optimalRevealActive = true;
  renderAedCards();
  renderCandidateList();
  updateCounts();
  updateLeftPanelStates();
  scheduleRender();
}

function setMode(nextMode: PlanMode2D3D): void {
  if (nextMode === mode || !runtime) {
    return;
  }
  previousEvaluation = displayedEvaluation;
  modeTransitionStart = performance.now();
  modeTransitionActive = true;
  mode = nextMode;
  metricsPanel.setMode(mode);
  updateModeButtons();
  const aeds = drag.phase === "dragging" ? drag.previewAedIds : workingAeds;
  const pair = evaluatePlanPair(aeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setLive(
    pair.real,
    runtime,
    drag.phase === "dragging" ? "drag" : planModeFor(aeds),
  );
  scheduleRender();
}

function setMetricLock(lock: "planar" | "real" | "optimal" | null): void {
  lockedMetric = lock;
  planarValueEl.classList.toggle("is-locked", lock === "planar");
  current3dValueEl.classList.toggle("is-locked", lock === "real");
  optimal3dValueEl.classList.toggle("is-locked", lock === "optimal");
  metricsPanelEl.classList.toggle("is-optimal-locked", lock === "optimal");
  scheduleRender();
}

// ---------- 自然语言约束与 PNG 导出 ----------

function zoneMatchesKey(zone: string, key: string): boolean {
  if (zone === key) {
    return true;
  }
  const z = zone.toLowerCase();
  const k = key.toLowerCase();
  if (k === "complex") {
    return z.startsWith("floor_") || z.includes("complex");
  }
  if (k === "community") {
    return z.startsWith("building") || z.includes("community");
  }
  if (k === "teaching_building") {
    return z.startsWith("teaching");
  }
  return false;
}

export function buildEffectiveScene(
  base: AedPreset,
  constraints: AedConstraints | null,
  scenePhysics: PhysicsConfig = payload.physicsConfig,
): { preset: AedPreset; physics: PhysicsConfig; layoutPreset: AedPreset } {
  if (!constraints) {
    return { preset: base, physics: scenePhysics, layoutPreset: base };
  }

  const basePhysics = scenePhysics;
  const physics: PhysicsConfig = { ...basePhysics, ...constraints.physicsPatch };

  // 慢速/物理补丁映射到路径耗时：平地按 vFlat 比例、楼梯按上下行耗时比例缩放边权
  const flatRatio = physics.vFlatMps > 0 ? basePhysics.vFlatMps / physics.vFlatMps : 1;
  const upRatio =
    physics.tStairUpSec > 0 ? physics.tStairUpSec / basePhysics.tStairUpSec : 1;
  const downRatio =
    physics.tStairDownSec > 0 ? physics.tStairDownSec / basePhysics.tStairDownSec : 1;
  const scaledEdges: AedEdge[] =
    flatRatio === 1 && upRatio === 1 && downRatio === 1
      ? base.edges
      : base.edges.map((edge) => {
          const ratio =
            edge.kind === "stair_up"
              ? upRatio
              : edge.kind === "stair_down"
                ? downRatio
                : flatRatio;
          return ratio === 1 ? edge : { ...edge, costSec: edge.costSec * ratio };
        });

  const lockedRules = constraints.lockedEdges;
  const edges =
    lockedRules.length === 0
      ? scaledEdges
      : scaledEdges.filter((edge) => {
          const edgeId = `${edge.src}->${edge.dst}:${edge.kind}`;
          return !lockedRules.some(
            (rule) =>
              rule.edgeId === edgeId ||
              (rule.src === edge.src && rule.dst === edge.dst && rule.kind === edge.kind),
          );
        });

  const overrideEntries = Object.entries(constraints.weightOverrides).filter(
    ([, value]) => Number.isFinite(value) && value > 0,
  );
  const nodes =
    overrideEntries.length === 0
      ? base.nodes
      : base.nodes.map((node) => {
          let factor = 1;
          for (const [zoneKey, value] of overrideEntries) {
            if (zoneMatchesKey(node.zone, zoneKey)) {
              factor = Math.max(factor, value);
            }
          }
          return factor === 1 ? node : { ...node, weight: node.weight * factor };
        });

  const budgetK = Math.max(0, Math.floor(constraints.budgetK));
  const preset: AedPreset = { ...base, budgetK, edges, nodes };
  // 拓扑图元（楼梯/门禁标注）仍按原始建筑绘制，封锁只影响路径与覆盖计算；物理缩放同步到楼梯标牌
  const layoutPreset: AedPreset = { ...preset, edges: scaledEdges };
  return { preset, physics, layoutPreset };
}

function applyConstraintsScene(constraints: AedConstraints | null): void {
  if (!basePreset) {
    return;
  }
  cancelActiveDrag(false);
  endPan();
  viewAnimation = null;
  cancelDprRestore();

  const effective = buildEffectiveScene(basePreset, constraints, scenePhysics);
  runtime = preparePresetRuntime(effective.preset, effective.physics);
  layout = buildSiteLayout(effective.layoutPreset);

  const budget = runtime.preset.budgetK;
  const baseline = runtime.preset.baselineAeds;
  workingAeds =
    budget >= baseline.length ? [...baseline] : baseline.slice(0, Math.max(0, budget));
  if (layout && !layout.floors.includes(activeFloor)) {
    activeFloor = layout.defaultFloor;
  }

  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  pointerOverCanvas = false;
  pointerScreen = null;
  previousEvaluation = null;
  modeTransitionActive = false;
  floorTransitionActive = false;

  const pair = evaluatePlanPair(workingAeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setRuntime(runtime, payload.kernel);
  metricsPanel.setMode(mode);
  metricsPanel.setLive(pair.real, runtime, planModeFor(workingAeds));

  updatePresetTabs(basePreset.presetId);
  updateModeButtons();
  updateFloorTabs();
  renderAedCards();
  renderCandidateList();
  updateCounts();
  updateLeftPanelStates();
  updateCoordHud(null, null, null);

  optimalRevealFrom = 0;
  optimalRevealStart = performance.now();
  optimalRevealActive = true;
  scheduleRender();
}

function setConstraintInputInvalid(invalid: boolean): void {
  constraintInput.classList.toggle("is-invalid", invalid);
  if (invalid) {
    constraintInput.setAttribute("aria-invalid", "true");
  } else {
    constraintInput.removeAttribute("aria-invalid");
  }
}

async function applyConstraintText(rawText: string): Promise<void> {
  if (!basePreset || !runtime || constraintBusy) {
    return;
  }
  const text = rawText.trim();
  if (text.length === 0) {
    activeConstraints = null;
    setConstraintInputInvalid(false);
    applyConstraintsScene(null);
    metricsPanel.setStatus("已清除约束 · 恢复原始场景", "idle");
    return;
  }

  const draft = validateConstraintDraft(text);
  if (!draft.ok) {
    setConstraintInputInvalid(true);
    metricsPanel.setStatus(draft.message, "error");
    return;
  }

  constraintBusy = true;
  metricsPanel.setStatus("约束编译中…", "live");
  try {
    const env = import.meta.env as Record<string, string | undefined>;
    const apiKey = env.VITE_CONSTRAINT_API_KEY?.trim() || undefined;
    const endpoint = env.VITE_CONSTRAINT_ENDPOINT?.trim() || undefined;
    const compiled = await compileConstraintsAsync(text, {
      preset: basePreset,
      apiKey,
      endpoint,
    });
    const result = finalizeCompiledConstraints(text, compiled, basePreset);
    if (result.kind === "rejected" || !result.constraints) {
      setConstraintInputInvalid(true);
      metricsPanel.setStatus(result.message, "error");
      return;
    }
    setConstraintInputInvalid(false);
    activeConstraints = result.constraints;
    applyConstraintsScene(result.constraints);
    metricsPanel.setStatus(result.message, result.tone);
  } catch {
    setConstraintInputInvalid(true);
    metricsPanel.setStatus("约束编译失败 · 已保持当前场景", "error");
  } finally {
    constraintBusy = false;
  }
}

function formatExportStamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

async function exportCurrentPng(): Promise<void> {
  if (!runtime || !realEvaluation || exportBusy) {
    return;
  }
  exportBusy = true;
  try {
    const stamp = formatExportStamp(new Date());
    const filename = `aed-net-${runtime.preset.presetId}-F${activeFloor}-${stamp}.png`;
    const result = await exportCoveragePng(
      {
        runtime,
        evaluation: realEvaluation,
        deployedAedIds: workingAeds,
        activeFloor,
        projectName: payload.project,
        kernelName: payload.kernel,
      },
      { width: 1440, height: 900, pixelRatio: 1, filename },
    );
    downloadCoveragePng(result, filename);
    metricsPanel.setStatus(`已导出 PNG · ${runtime.preset.presetId} · ${stamp}`, "ok");
  } catch {
    metricsPanel.setStatus("PNG 导出失败 · 请重试", "idle");
  } finally {
    exportBusy = false;
  }
}

// ---------- 后勤点位改造单 ----------

function openWorklistModal(): void {
  if (!runtime) {
    return;
  }
  worklistText.textContent = buildWorklistText(runtime, workingAeds, payload.kernel);
  worklistStatus.textContent = "";
  worklistOpen = true;
  worklistModal.hidden = false;
  worklistCopyButton.focus();
}

function closeWorklistModal(): void {
  worklistOpen = false;
  worklistModal.hidden = true;
}

async function copyWorklistText(): Promise<void> {
  const text = worklistText.textContent ?? "";
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      worklistStatus.textContent = "已复制到剪贴板";
      return;
    }
  } catch {
    // 降级到 execCommand
  }
  try {
    const helper = document.createElement("textarea");
    helper.value = text;
    helper.style.position = "fixed";
    helper.style.opacity = "0";
    document.body.append(helper);
    helper.select();
    const ok = document.execCommand("copy");
    helper.remove();
    worklistStatus.textContent = ok ? "已复制到剪贴板" : "复制失败 · 请手动选择文本";
  } catch {
    worklistStatus.textContent = "复制失败 · 请手动选择文本";
  }
}

function printWorklist(): void {
  worklistStatus.textContent = "正在打开打印预览…";
  window.print();
}

function selectPreset(presetId: string): void {
  const preset: AedPreset | undefined =
    payload.presets.find((item) => item.presetId === presetId) ?? payload.presets[0];
  if (!preset) {
    return;
  }

  cancelActiveDrag(false);
  endPan();
  viewAnimation = null;
  cancelDprRestore();

  basePreset = preset;
  scenePhysics = payload.physicsConfig;
  customSceneActive = false;
  activeConstraints = null;
  constraintInput.value = "";
  setConstraintInputInvalid(false);
  runtime = preparePresetRuntime(preset, scenePhysics);
  layout = buildSiteLayout(preset);
  workingAeds = [...preset.baselineAeds];
  activeFloor = layout.defaultFloor;
  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  pointerOverCanvas = false;
  pointerScreen = null;
  previousEvaluation = null;
  modeTransitionActive = false;
  floorTransitionActive = false;

  const pair = evaluatePlanPair(workingAeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setRuntime(runtime, payload.kernel);
  metricsPanel.setMode(mode);
  metricsPanel.setLive(pair.real, runtime, "baseline");
  metricsPanel.setStatus(
    `预设已切换 · 最优 ${formatPct(runtime.optimal.coveragePct)} · 蒙特卡洛已重算`,
    "idle",
  );
  setMetricLock(null);

  updatePresetTabs(preset.presetId);
  updateCustomSceneBadge();
  updateModeButtons();
  updateFloorTabs();
  renderAedCards();
  renderCandidateList();
  updateCounts();
  updateLeftPanelStates();
  updateCoordHud(null, null, null);

  if (layout && cssWidth > 0 && cssHeight > 0) {
    const fit = fitTransform(layout.viewBounds, cssWidth, cssHeight, T.canvas.fitPaddingPx);
    baseScale = fit.scale;
    if (!viewInitialized) {
      view = fit;
      viewInitialized = true;
    } else {
      animateViewTo(fit, T.motion.duration.base);
    }
  }

  optimalRevealFrom = 0;
  optimalRevealStart = performance.now();
  optimalRevealActive = true;
  scheduleRender();

  // 首屏与工程师视图共享同一个内置场景选择
  if (storyView && storyView.getPresetId() !== preset.presetId) {
    storyView.setModel(createStoryModel(preset, payload.physicsConfig));
  }
}

/** 事务式应用导入场景：先完成校验与全部计算，成功后再一次性切换状态。 */
function applyImportedScene(preset: AedPreset, physics: PhysicsConfig): string | null {
  let nextRuntime: PresetRuntime;
  let nextLayout: SiteLayout;
  try {
    nextRuntime = preparePresetRuntime(preset, physics);
    nextLayout = buildSiteLayout(preset);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `场景初始化失败：${message}`;
  }

  cancelActiveDrag(false);
  endPan();
  viewAnimation = null;
  cancelDprRestore();
  setMetricLock(null);

  basePreset = preset;
  scenePhysics = physics;
  customSceneActive = true;
  activeConstraints = null;
  constraintInput.value = "";
  setConstraintInputInvalid(false);
  runtime = nextRuntime;
  layout = nextLayout;

  const budget = runtime.preset.budgetK;
  const baseline = runtime.preset.baselineAeds;
  workingAeds =
    budget >= baseline.length ? [...baseline] : baseline.slice(0, Math.max(0, budget));
  activeFloor = layout.defaultFloor;

  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  pointerOverCanvas = false;
  pointerScreen = null;
  previousEvaluation = null;
  modeTransitionActive = false;
  floorTransitionActive = false;
  lastPreviewKey = "";

  const pair = evaluatePlanPair(workingAeds);
  displayedEvaluation = pair.display;
  realEvaluation = pair.real;
  metricsPanel.setRuntime(runtime, payload.kernel);
  metricsPanel.setMode(mode);
  metricsPanel.setLive(pair.real, runtime, planModeFor(workingAeds));
  metricsPanel.setStatus(
    `已导入自定义场景 · 最优 ${formatPct(runtime.optimal.coveragePct)} · 蒙特卡洛已重算`,
    "ok",
  );

  updatePresetTabs(preset.presetId);
  updateCustomSceneBadge();
  updateModeButtons();
  updateFloorTabs();
  renderAedCards();
  renderCandidateList();
  updateCounts();
  updateLeftPanelStates();
  updateCoordHud(null, null, null);

  // 重置视口到新场景包围盒
  if (cssWidth > 0 && cssHeight > 0) {
    const fit = fitTransform(layout.viewBounds, cssWidth, cssHeight, T.canvas.fitPaddingPx);
    baseScale = fit.scale;
    view = fit;
    viewInitialized = true;
    updateScaleBar();
  } else {
    viewInitialized = false;
  }

  optimalRevealFrom = 0;
  optimalRevealStart = performance.now();
  optimalRevealActive = true;
  scheduleRender();
  return null;
}

function showImportErrors(errors: string[]): void {
  importErrors.replaceChildren();
  if (errors.length === 0) {
    importErrors.hidden = true;
    return;
  }
  const list = document.createElement("ul");
  for (const message of errors) {
    const item = document.createElement("li");
    item.textContent = message;
    list.append(item);
  }
  importErrors.append(list);
  importErrors.hidden = false;
}

function openImportModal(): void {
  importModalOpen = true;
  importModal.hidden = false;
  importFileInput.value = "";
  importFileName.textContent = "未选择文件";
  showImportErrors([]);
  importJsonInput.focus();
}

function closeImportModal(): void {
  importModalOpen = false;
  importModal.hidden = true;
}

function submitImportedScene(): void {
  const result = validateSceneText(importJsonInput.value, payload.physicsConfig);
  if (!result.ok) {
    showImportErrors(result.errors);
    return;
  }
  const failure = applyImportedScene(result.preset, result.physics);
  if (failure) {
    showImportErrors([failure]);
    return;
  }
  showImportErrors([]);
  closeImportModal();
}

function setFloor(floor: number): void {
  if (!layout || !layout.floors.includes(floor) || floor === activeFloor) {
    return;
  }
  if (drag.phase !== "idle") {
    cancelActiveDrag(true);
  }
  endPan();
  floorTransitionActive = true;
  floorTransitionStart = performance.now();
  activeFloor = floor;
  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  updateFloorTabs();
  updateLeftPanelStates();
  updateCoordHud(null, null, null);
  metricsPanel.setStatus(
    `切换至 F${floor} · ${layout.floorLayouts.get(floor)?.nodes.length ?? 0} 节点`,
    "idle",
  );
  scheduleRender();
}

function resetBaseline(): void {
  if (!runtime || drag.phase !== "idle") {
    return;
  }
  const budget = runtime.preset.budgetK;
  const baseline = runtime.preset.baselineAeds;
  workingAeds =
    budget >= baseline.length ? [...baseline] : baseline.slice(0, Math.max(0, budget));
  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  previousEvaluation = null;
  modeTransitionActive = false;
  commitWorkingPlan("重置为基线", 0.5);
}

// ---------- 拖拽状态机 ----------

function isClientInsideCanvas(clientX: number, clientY: number): boolean {
  const rect = canvas.getBoundingClientRect();
  return (
    clientX >= rect.left &&
    clientX <= rect.right &&
    clientY >= rect.top &&
    clientY <= rect.bottom
  );
}

function pickPlacedAedAt(world: Point, maxScreenPx: number): AedNode | null {
  if (!runtime) {
    return null;
  }
  let best: AedNode | null = null;
  let bestScreenDist = maxScreenPx;
  for (const nodeId of workingAeds) {
    const node = runtime.nodeById.get(nodeId);
    if (!node || node.z !== activeFloor) {
      continue;
    }
    const screenDist = Math.hypot(node.x - world.x, node.y - world.y) * view.scale;
    if (screenDist <= bestScreenDist) {
      best = node;
      bestScreenDist = screenDist;
    }
  }
  return best;
}

function cancelDragFrame(): void {
  if (dragFrameRafId !== null) {
    cancelAnimationFrame(dragFrameRafId);
    dragFrameRafId = null;
  }
}

function scheduleDragFrame(): void {
  if (dragFrameRafId !== null) {
    return;
  }
  dragFrameRafId = requestAnimationFrame(() => {
    dragFrameRafId = null;
    if (drag.phase === "idle") {
      return;
    }
    const start = performance.now();
    processDragAtPointer();
    renderNow();
    const cost = performance.now() - start;
    dragFrameTimes.push(cost);
    if (dragFrameTimes.length > 3) {
      dragFrameTimes.shift();
    }
    const avg = dragFrameTimes.reduce((sum, value) => sum + value, 0) / dragFrameTimes.length;
    const nextDegradation: DegradationLevel =
      avg > 16 ? "extreme" : avg >= 12 ? "light" : "normal";
    if (nextDegradation !== degradation) {
      degradation = nextDegradation;
      scheduleRender();
    }
  });
}

function processDragAtPointer(): void {
  if (!runtime || !layout || !drag.source || !lastPointerClient) {
    return;
  }
  const client = lastPointerClient;
  const overCanvas = isClientInsideCanvas(client.x, client.y);
  let snapTargetId: string | null = null;
  let screenPoint: Point | null = null;
  let worldPoint: Point | null = null;
  let targetNode: AedNode | null = null;

  if (overCanvas) {
    const rect = canvas.getBoundingClientRect();
    screenPoint = clientToScreen(client.x, client.y, rect, cssWidth, cssHeight);
    worldPoint = screenToWorld(screenPoint, view);
    const floorNodes = layout.floorLayouts.get(activeFloor)?.nodes ?? [];
    const candidate = pickSnapCandidate(
      worldPoint,
      floorNodes,
      view.scale,
      T.canvas.snapRadiusPx,
    );
    if (candidate) {
      snapTargetId = candidate.nodeId;
      targetNode = candidate;
    }
    updateCoordHud(worldPoint, screenPoint, targetNode);
  } else {
    updateCoordHud(null, null, null);
  }

  pointerOverCanvas = overCanvas;
  pointerScreen = screenPoint;

  const wasDragging = drag.phase === "dragging";
  const sourceKind = drag.source.kind;
  drag = moveDrag(
    drag,
    {
      client,
      overCanvas,
      snapTargetId,
      workingAeds,
      budgetK: runtime.preset.budgetK,
    },
    T.canvas.dragThresholdPx,
  );

  if (drag.phase === "dragging") {
    // 离散吸附门控重算：仅当磁吸候选点变化（预览方案变化）时才重算覆盖
    const previewKey = drag.previewAedIds.join("|");
    if (previewKey !== lastPreviewKey || displayedEvaluation === null) {
      lastPreviewKey = previewKey;
      const pair = evaluatePlanPair(drag.previewAedIds);
      displayedEvaluation = pair.display;
      realEvaluation = pair.real;
      metricsPanel.setLive(pair.real, runtime, "drag");
    }
    if (!wasDragging) {
      metricsPanel.setStatus("拖动中 · 28px 内磁吸候选点 · 松手后求解", "live");
      updateLeftPanelStates();
    }
    if (drag.snapTargetId) {
      const action =
        sourceKind === "placed"
          ? "换位"
          : workingAeds.length >= runtime.preset.budgetK
            ? "满额替换 A1"
            : "部署";
      metricsPanel.setStatus(`拖动中 → ${drag.snapTargetId} · ${action}`, "live");
    }
  }
}

function startDrag(source: DragSource, event: PointerEvent): void {
  if (drag.phase !== "idle" || !runtime || !layout) {
    return;
  }
  endPan();
  viewAnimation = null;
  cancelDprRestore();
  dprDegradedHold = false;
  degradation = "normal";
  dragFrameTimes = [];
  lastPreviewKey = "";

  drag = armDrag(
    createDragState(),
    source,
    event.pointerId,
    { x: event.clientX, y: event.clientY },
    workingAeds,
  );
  lastPointerClient = { x: event.clientX, y: event.clientY };
  canvasShell.classList.add("is-dragging");
  hoverNodeId = null;
  hoverAedId = null;
  updateLeftPanelStates();
  scheduleDragFrame();
}

function cancelActiveDrag(restore: boolean): void {
  cancelDragFrame();
  const result = cancelDrag(drag);
  drag = result.state;
  canvasShell.classList.remove("is-dragging");
  pointerOverCanvas = false;
  pointerScreen = null;
  updateLeftPanelStates();
  if (restore) {
    restoreDisplayedWorking();
    metricsPanel.setStatus("已取消拖动 · 保持当前部署", "idle");
    scheduleRender();
  }
}

function handleDragClick(source: DragSource): void {
  if (!runtime) {
    return;
  }
  if (source.kind === "placed") {
    const node = runtime.nodeById.get(source.nodeId);
    if (node && node.z !== activeFloor) {
      setFloor(node.z);
    }
    selectedNodeId = source.nodeId;
    metricsPanel.setStatus(`已选中 ${source.nodeId} · 按住拖动可换位`, "idle");
  } else if (source.originNodeId) {
    const node = runtime.nodeById.get(source.originNodeId);
    if (node && node.z !== activeFloor) {
      setFloor(node.z);
    }
    selectedNodeId = source.originNodeId;
    metricsPanel.setStatus(`已选中候选点 ${source.originNodeId} · 按住拖动可部署`, "idle");
  }
  updateLeftPanelStates();
  scheduleRender();
}

function finishDrag(event: PointerEvent): void {
  if (!runtime || drag.phase === "idle") {
    return;
  }
  cancelDragFrame();
  lastPointerClient = { x: event.clientX, y: event.clientY };
  processDragAtPointer();

  const releaseInput = {
    client: lastPointerClient,
    overCanvas: pointerOverCanvas,
    snapTargetId: drag.snapTargetId,
    workingAeds,
    budgetK: runtime.preset.budgetK,
  };
  const { state, event: releaseEvent } = releaseDrag(drag, releaseInput);
  drag = state;
  canvasShell.classList.remove("is-dragging");
  pointerOverCanvas = false;
  pointerScreen = null;
  updateLeftPanelStates();
  scheduleDprRestore();

  if (releaseEvent.type === "commit") {
    workingAeds = [...releaseEvent.previewAedIds];
    commitWorkingPlan(`松手提交 → ${releaseEvent.targetNodeId}`);
  } else if (releaseEvent.type === "cancel") {
    restoreDisplayedWorking();
    metricsPanel.setStatus("已取消拖动 · 保持当前部署", "idle");
    scheduleRender();
  } else if (releaseEvent.type === "click") {
    restoreDisplayedWorking();
    handleDragClick(releaseEvent.source);
    scheduleRender();
  }
}

// ---------- DPR 降级恢复 ----------

function cancelDprRestore(): void {
  if (dprRestoreTimer !== null) {
    window.clearTimeout(dprRestoreTimer);
    dprRestoreTimer = null;
  }
  dprDegradedHold = false;
}

function scheduleDprRestore(): void {
  if (dprRestoreTimer !== null) {
    window.clearTimeout(dprRestoreTimer);
    dprRestoreTimer = null;
  }
  if (degradation === "normal") {
    return;
  }
  if (degradation === "extreme") {
    dprDegradedHold = true;
  }
  dprRestoreTimer = window.setTimeout(() => {
    dprRestoreTimer = null;
    dprDegradedHold = false;
    degradation = "normal";
    scheduleRender();
  }, 100);
}

// ---------- 指针 / 滚轮 / 悬停 ----------

function updateHoverAt(clientX: number, clientY: number): void {
  if (!runtime || !layout) {
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const screen = clientToScreen(clientX, clientY, rect, cssWidth, cssHeight);
  const world = screenToWorld(screen, view);
  const floorNodes = layout.floorLayouts.get(activeFloor)?.nodes ?? [];
  const node = pickNearestNode(world, floorNodes, view.scale, T.canvas.hitRadiusPx + 3);
  hoverNodeId = node ? node.nodeId : null;
  hoverAedId = pickPlacedAedAt(world, T.canvas.aedSymbolSize / 2 + 4)?.nodeId ?? null;
  pointerOverCanvas = true;
  pointerScreen = screen;
  updateCoordHud(world, screen, node);
  scheduleRender();
}

function onCanvasPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || drag.phase !== "idle" || !runtime || !layout) {
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const screen = clientToScreen(event.clientX, event.clientY, rect, cssWidth, cssHeight);
  const world = screenToWorld(screen, view);

  const placedNode = pickPlacedAedAt(world, T.canvas.aedSymbolSize / 2 + 4);
  if (placedNode) {
    event.preventDefault();
    startDrag({ kind: "placed", nodeId: placedNode.nodeId }, event);
    return;
  }

  const floorNodes = layout.floorLayouts.get(activeFloor)?.nodes ?? [];
  const candidate = pickNearestNode(
    world,
    floorNodes.filter((node) => node.canPlace),
    view.scale,
    T.canvas.candidateReticleSize / 2 + 3,
  );
  if (candidate) {
    event.preventDefault();
    startDrag({ kind: "new", originNodeId: candidate.nodeId }, event);
    return;
  }

  const ordinary = pickNearestNode(world, floorNodes, view.scale, T.canvas.hitRadiusPx + 3);
  if (ordinary) {
    event.preventDefault();
    selectedNodeId = ordinary.nodeId;
    updateLeftPanelStates();
    metricsPanel.setStatus(`已选中 ${ordinary.nodeId} · ${ordinary.zone}`, "idle");
    scheduleRender();
    return;
  }

  event.preventDefault();
  selectedNodeId = null;
  hoverNodeId = null;
  hoverAedId = null;
  updateLeftPanelStates();
  viewAnimation = null;
  panState = {
    pointerId: event.pointerId,
    lastX: event.clientX,
    lastY: event.clientY,
  };
  canvasShell.classList.add("is-panning");
  try {
    canvas.setPointerCapture(event.pointerId);
  } catch {
    // 某些环境不支持 pointer capture，window 监听仍然有效
  }
  scheduleRender();
}

function onCanvasPointerMove(event: PointerEvent): void {
  if (drag.phase !== "idle" || panState) {
    return;
  }
  updateHoverAt(event.clientX, event.clientY);
}

function onCanvasPointerLeave(): void {
  if (drag.phase !== "idle" || panState) {
    return;
  }
  hoverNodeId = null;
  hoverAedId = null;
  pointerOverCanvas = false;
  pointerScreen = null;
  updateCoordHud(null, null, null);
  scheduleRender();
}

function onCanvasWheel(event: WheelEvent): void {
  if (!runtime || !layout) {
    return;
  }
  event.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const screen = clientToScreen(event.clientX, event.clientY, rect, cssWidth, cssHeight);
  const factor = event.deltaY < 0 ? T.canvas.wheelZoomStep : 1 / T.canvas.wheelZoomStep;
  const currentZoom = baseScale > 0 ? view.scale / baseScale : 1;
  const nextZoom = clamp(currentZoom * factor, T.canvas.zoomMin, T.canvas.zoomMax);
  const absoluteFactor = nextZoom / Math.max(1e-6, currentZoom);
  viewAnimation = null;
  view = zoomAt(
    view,
    screen,
    absoluteFactor,
    baseScale * T.canvas.zoomMin,
    baseScale * T.canvas.zoomMax,
  );
  updateScaleBar();
  if (drag.phase === "idle" && !panState) {
    updateHoverAt(event.clientX, event.clientY);
  }
  scheduleRender();
}

function endPan(): void {
  if (!panState) {
    return;
  }
  const pointerId = panState.pointerId;
  panState = null;
  canvasShell.classList.remove("is-panning");
  try {
    if (canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
  } catch {
    // ignore
  }
}

function onWindowPointerMove(event: PointerEvent): void {
  if (drag.phase !== "idle") {
    if (drag.pointerId === null || event.pointerId === drag.pointerId) {
      lastPointerClient = { x: event.clientX, y: event.clientY };
      if (drawerOpen) {
        const drawerRect = leftRail.getBoundingClientRect();
        if (event.clientX > drawerRect.right + 2) {
          closeDrawer();
        }
      }
      scheduleDragFrame();
    }
    return;
  }
  if (panState && event.pointerId === panState.pointerId) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? cssWidth / rect.width : 1;
    const scaleY = rect.height > 0 ? cssHeight / rect.height : 1;
    const dx = (event.clientX - panState.lastX) * scaleX;
    const dy = (event.clientY - panState.lastY) * scaleY;
    panState.lastX = event.clientX;
    panState.lastY = event.clientY;
    view = panBy(view, dx, dy);
    updateCoordHud(null, null, null);
    scheduleRender();
  }
}

function onWindowPointerUp(event: PointerEvent): void {
  if (drag.phase !== "idle") {
    if (drag.pointerId === null || event.pointerId === drag.pointerId) {
      finishDrag(event);
    }
    return;
  }
  if (panState && event.pointerId === panState.pointerId) {
    endPan();
  }
}

function onWindowPointerCancel(event: PointerEvent): void {
  if (drag.phase !== "idle") {
    if (drag.pointerId === null || event.pointerId === drag.pointerId) {
      cancelActiveDrag(true);
      scheduleDprRestore();
    }
  }
  if (panState && event.pointerId === panState.pointerId) {
    endPan();
  }
}

function onWindowBlur(): void {
  if (drag.phase !== "idle") {
    cancelActiveDrag(true);
    scheduleDprRestore();
  }
  endPan();
}

function onKeyDown(event: KeyboardEvent): void {
  if (storyVisible) {
    return;
  }
  if (worklistOpen && event.key === "Escape") {
    event.preventDefault();
    closeWorklistModal();
    return;
  }
  if (importModalOpen && event.key === "Escape") {
    event.preventDefault();
    closeImportModal();
    return;
  }
  const target = event.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
    return;
  }
  if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[0-6]$/.test(event.key)) {
    const floor = Number(event.key);
    if (layout?.floors.includes(floor)) {
      event.preventDefault();
      setFloor(floor);
      return;
    }
  }
  if (event.key === "Escape") {
    if (drag.phase !== "idle") {
      cancelActiveDrag(true);
      scheduleDprRestore();
    } else if (drawerOpen) {
      closeDrawer();
    } else if (selectedNodeId) {
      selectedNodeId = null;
      updateLeftPanelStates();
      scheduleRender();
    }
  }
}

// ---------- 抽屉 ----------

function openDrawer(): void {
  drawerOpen = true;
  leftRail.classList.add("is-open");
  drawerToggle.setAttribute("aria-expanded", "true");
}

function closeDrawer(): void {
  if (!drawerOpen) {
    return;
  }
  drawerOpen = false;
  leftRail.classList.remove("is-open");
  drawerToggle.setAttribute("aria-expanded", "false");
}

// ---------- 事件绑定与启动 ----------

function bindEvents(): void {
  presetTabs.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-preset-id]");
    if (button?.dataset.presetId) {
      selectPreset(button.dataset.presetId);
    }
  });

  modeSwitch.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-mode]");
    const next = button?.dataset.mode;
    if (next === "2d" || next === "3d") {
      setMode(next);
    }
  });

  resetBaselineButton.addEventListener("click", () => resetBaseline());

  constraintForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void applyConstraintText(constraintInput.value);
  });

  exportPngButton.addEventListener("click", () => {
    void exportCurrentPng();
  });

  exportWorklistButton.addEventListener("click", () => openWorklistModal());
  worklistCloseButton.addEventListener("click", () => closeWorklistModal());
  worklistCopyButton.addEventListener("click", () => {
    void copyWorklistText();
  });
  worklistPrintButton.addEventListener("click", () => printWorklist());
  worklistModal.addEventListener("click", (event) => {
    if (event.target === worklistModal) {
      closeWorklistModal();
    }
  });

  importSceneButton.addEventListener("click", () => openImportModal());
  importCloseButton.addEventListener("click", () => closeImportModal());
  importCancelButton.addEventListener("click", () => closeImportModal());
  importSubmitButton.addEventListener("click", () => submitImportedScene());
  importModal.addEventListener("click", (event) => {
    if (event.target === importModal) {
      closeImportModal();
    }
  });

  importFileInput.addEventListener("change", () => {
    const file = importFileInput.files?.[0];
    if (!file) {
      importFileName.textContent = "未选择文件";
      return;
    }
    importFileName.textContent = file.name;
    if (file.size > MAX_SCENE_IMPORT_CHARS) {
      showImportErrors([
        `文件过大：${file.size} 字节，超过上限 ${MAX_SCENE_IMPORT_CHARS} 字节`,
      ]);
      return;
    }
    void file
      .text()
      .then((text) => {
        importJsonInput.value = text;
        showImportErrors([]);
      })
      .catch(() => {
        showImportErrors([`文件读取失败：${file.name}`]);
      });
  });

  metricsPanelEl.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-lock]");
    const lock = target?.dataset.lock;
    if (lock === "planar") {
      setMode("2d");
      setMetricLock("planar");
    } else if (lock === "real") {
      setMode("3d");
      setMetricLock("real");
    } else if (lock === "optimal") {
      setMetricLock(lockedMetric === "optimal" ? null : "optimal");
    }
  });

  drawerToggle.addEventListener("click", () => {
    if (drawerOpen) {
      closeDrawer();
    } else {
      openDrawer();
    }
  });

  floorTabs.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-floor]");
    if (!target) {
      return;
    }
    const floor = Number(target.dataset.floor);
    if (Number.isFinite(floor)) {
      setFloor(floor);
    }
  });

  aedCards.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    const card = (event.target as HTMLElement).closest<HTMLElement>("[data-node-id]");
    if (!card?.dataset.nodeId) {
      return;
    }
    event.preventDefault();
    startDrag({ kind: "placed", nodeId: card.dataset.nodeId }, event);
  });

  candidateList.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-drag-origin]");
    if (!row?.dataset.dragOrigin) {
      return;
    }
    event.preventDefault();
    startDrag({ kind: "new", originNodeId: row.dataset.dragOrigin }, event);
  });

  canvas.addEventListener("pointerdown", onCanvasPointerDown);
  canvas.addEventListener("pointermove", onCanvasPointerMove);
  canvas.addEventListener("pointerleave", onCanvasPointerLeave);
  canvas.addEventListener("wheel", onCanvasWheel, { passive: false });

  window.addEventListener("pointermove", onWindowPointerMove);
  window.addEventListener("pointerup", onWindowPointerUp);
  window.addEventListener("pointercancel", onWindowPointerCancel);
  window.addEventListener("blur", onWindowBlur);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("resize", () => resizeCanvas());

  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => resizeCanvas());
    observer.observe(canvasShell);
  }

  let dprMedia: MediaQueryList | null = null;
  const handleDprChange = () => {
    resizeCanvas();
    watchDpr();
  };
  const watchDpr = () => {
    if (dprMedia) {
      dprMedia.removeEventListener("change", handleDprChange);
    }
    dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    dprMedia.addEventListener("change", handleDprChange);
  };
  watchDpr();
}

function setStoryVisible(visible: boolean): void {
  storyVisible = visible;
  if (visible) {
    closeWorklistModal();
    appShell.classList.add("is-behind-story");
    appShell.setAttribute("inert", "");
    appShell.setAttribute("aria-hidden", "true");
    storyScreen.hidden = false;
    storyView?.setActive(true);
    storyView?.refresh();
  } else {
    storyScreen.hidden = true;
    appShell.classList.remove("is-behind-story");
    appShell.removeAttribute("inert");
    appShell.removeAttribute("aria-hidden");
    storyView?.setActive(false);
    resizeCanvas();
    scheduleRender();
  }
}

function initStoryView(): void {
  const storyPreset = payload.presets[0];
  if (!storyPreset) {
    return;
  }
  const model = createStoryModel(storyPreset, payload.physicsConfig);
  const scenarios: StoryScenario[] = payload.presets.map((preset) => {
    const display = presetDisplay(preset);
    return { presetId: preset.presetId, title: display.title, subtitle: display.subtitle };
  });
  storyView = new StoryView({
    canvas: requireEl<HTMLCanvasElement>("story-canvas"),
    timeEl: requireEl<HTMLDivElement>("story-time"),
    verdictEl: requireEl<HTMLDivElement>("story-verdict"),
    planCaptionEl: storyPlanCaption,
    planarEl: storyPlanar,
    realHeadlineEl: storyRealHeadline,
    mcNoteEl: storyMcNote,
    resultEl: storyResult,
    rearrangeButton: storyRearrangeButton,
    resetButton: storyResetButton,
    scenarioTabsEl: storyScenarioTabs,
    scenarios,
    model,
    onSelectScenario: (presetId) => selectPreset(presetId),
  });
  openEngineerButton.addEventListener("click", () => setStoryVisible(false));
  backToStoryButton.addEventListener("click", () => setStoryVisible(true));
  setStoryVisible(true);
}

export function initApp(): void {
  applyDesignTokens(document.documentElement);
  metricsPanel = new MetricsPanel();
  updateCustomSceneBadge();
  populatePresetTabs();
  renderLegend();
  bindEvents();
  resizeCanvas();
  const firstPreset = payload.presets[0];
  if (firstPreset) {
    selectPreset(firstPreset.presetId);
  }
  initStoryView();
  scheduleRender();
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const bootScreen = document.getElementById("boot-screen");
      if (bootScreen) {
        bootScreen.classList.add("is-done");
        bootScreen.setAttribute("aria-hidden", "true");
      }
    });
  });
}
