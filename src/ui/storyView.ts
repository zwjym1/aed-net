import { designTokens as T } from "./designTokens";
import {
  formatStoryPct,
  humanNodeLabel,
  presetDisplay,
  storyDefaultPointForPreset,
} from "./humanLabels";
import type { PlanEvaluation } from "./coverageEngine";
import {
  applyStoryDeployment,
  clampStoryPoint,
  computeStoryArrival,
  sameStoryPlan,
  type StoryArrival,
  type StoryModel,
  type StoryPoint,
  type StorySegment,
} from "./storyModel";

export interface StoryScenario {
  presetId: string;
  title: string;
  subtitle: string;
}

export interface StoryViewElements {
  canvas: HTMLCanvasElement;
  timeEl: HTMLElement;
  verdictEl: HTMLElement;
  planCaptionEl: HTMLElement;
  planarEl: HTMLElement;
  realHeadlineEl: HTMLElement;
  mcNoteEl: HTMLElement;
  resultEl: HTMLElement;
  rearrangeButton: HTMLButtonElement;
  resetButton: HTMLButtonElement;
  scenarioTabsEl: HTMLElement;
  scenarios: StoryScenario[];
  model: StoryModel;
  initialPoint?: StoryPoint;
  onSelectScenario: (presetId: string) => void;
}

interface StoryTransform {
  scale: number;
  panX: number;
  panY: number;
}

type DragState =
  | { mode: "victim" }
  | {
      mode: "aed";
      index: number;
      offset: StoryPoint;
      world: StoryPoint;
      candidateId: string | null;
    };

const FONT_MONO = T.font.family.mono;
const FONT_SANS = T.font.family.sans;

function monoFont(size: number, weight: number = T.font.weight.regular): string {
  return `${weight} ${size}px ${FONT_MONO}`;
}

function sansFont(size: number, weight: number = T.font.weight.medium): string {
  return `${weight} ${size}px ${FONT_SANS}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((ch) => ch + ch).join("") : value;
  const num = Number.parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixColor(from: string, to: string, t: number): string {
  if (t <= 0) return from;
  if (t >= 1) return to;
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

function tierColor(tier: number): string {
  const band = T.coverageScale[Math.max(0, Math.min(T.coverageScale.length - 1, tier - 1))];
  return band.color;
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.min(width, height) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function polylineMidpoint(points: StoryPoint[]): { x: number; y: number; nx: number; ny: number } {
  if (points.length === 0) {
    return { x: 0, y: 0, nx: 0, ny: -1 };
  }
  if (points.length === 1) {
    return { x: points[0].x, y: points[0].y, nx: 0, ny: -1 };
  }
  let total = 0;
  const lengths: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    lengths.push(len);
    total += len;
  }
  let target = total / 2;
  for (let i = 1; i < points.length; i += 1) {
    const len = lengths[i - 1];
    if (target <= len || i === points.length - 1) {
      const ratio = len > 0 ? clamp(target / len, 0, 1) : 0;
      const a = points[i - 1];
      const b = points[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const norm = Math.hypot(dx, dy) || 1;
      return {
        x: a.x + dx * ratio,
        y: a.y + dy * ratio,
        nx: -dy / norm,
        ny: dx / norm,
      };
    }
    target -= len;
  }
  const last = points[points.length - 1];
  return { x: last.x, y: last.y, nx: 0, ny: -1 };
}

/**
 * 首屏故事视图：校园实景蓝图 + 假安全圈 + 真实奔跑动线 + 巨大到达秒数。
 * 右侧叙事卡三块：戳破假象 / 唯一主 CTA / 场景切换。所有数值来自内核。
 */
export class StoryView {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly timeEl: HTMLElement;
  private readonly verdictEl: HTMLElement;
  private readonly planCaptionEl: HTMLElement;
  private readonly planarEl: HTMLElement;
  private readonly realHeadlineEl: HTMLElement;
  private readonly mcNoteEl: HTMLElement;
  private readonly resultEl: HTMLElement;
  private readonly rearrangeButton: HTMLButtonElement;
  private readonly resetButton: HTMLButtonElement;
  private readonly scenarioTabsEl: HTMLElement;
  private readonly scenarios: StoryScenario[];
  private readonly onSelectScenario: (presetId: string) => void;

  private model: StoryModel;
  private point: StoryPoint;
  private arrival: StoryArrival;
  private transform: StoryTransform = { scale: 1, panX: 0, panY: 0 };
  private cssWidth = 0;
  private cssHeight = 0;
  private dpr = 1;
  private drag: DragState | null = null;
  private active = true;
  private readonly reducedMotion: boolean;

  private pulseRaf: number | null = null;
  private lastPulseDraw = 0;
  private pulsePhase = 0;

  private animating = false;
  private animStart = 0;
  private animDuration = 560;
  private animRaf: number | null = null;
  private previousEvaluation: PlanEvaluation | null = null;
  private fromDeployed: string[] = [];
  private toDeployed: string[] = [];

  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private placedLabels: Array<{ x: number; y: number; w: number; h: number }> = [];

  constructor(elements: StoryViewElements) {
    this.canvas = elements.canvas;
    this.timeEl = elements.timeEl;
    this.verdictEl = elements.verdictEl;
    this.planCaptionEl = elements.planCaptionEl;
    this.planarEl = elements.planarEl;
    this.realHeadlineEl = elements.realHeadlineEl;
    this.mcNoteEl = elements.mcNoteEl;
    this.resultEl = elements.resultEl;
    this.rearrangeButton = elements.rearrangeButton;
    this.resetButton = elements.resetButton;
    this.scenarioTabsEl = elements.scenarioTabsEl;
    this.scenarios = elements.scenarios;
    this.onSelectScenario = elements.onSelectScenario;
    this.model = elements.model;
    this.reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Story canvas 2D context unavailable");
    }
    this.ctx = ctx;
    this.point = clampStoryPoint(
      this.model,
      elements.initialPoint ?? storyDefaultPointForPreset(this.model.preset),
    );
    this.arrival = computeStoryArrival(this.model, this.point);

    this.canvas.addEventListener("pointerdown", this.onPointerDown);
    this.canvas.addEventListener("pointermove", this.onPointerMove);
    this.canvas.addEventListener("pointerup", this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerUp);
    window.addEventListener("resize", this.onWindowResize);
    this.scenarioTabsEl.addEventListener("click", this.onScenarioClick);
    this.rearrangeButton.addEventListener("click", () => this.rearrangeToOptimal());
    this.resetButton.addEventListener("click", () => this.resetToBaseline());
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.scheduleResize());
      this.resizeObserver.observe(this.canvas);
    }

    this.renderScenarioTabs();
    this.resize();
    this.updateReadout();
    this.draw();
    this.startPulse();
  }

  getPresetId(): string {
    return this.model.preset.presetId;
  }

  getArrival(): StoryArrival {
    return this.arrival;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active) {
      this.startPulse();
      this.refresh();
    } else {
      this.stopPulse();
    }
  }

  /** 切换场景：重置红点到该场景默认落点，并回到基线部署。 */
  setModel(model: StoryModel): void {
    this.cancelAnimation();
    this.drag = null;
    this.canvas.classList.remove("is-dragging");
    this.model = model;
    this.point = clampStoryPoint(model, storyDefaultPointForPreset(model.preset));
    this.arrival = computeStoryArrival(model, this.point);
    this.previousEvaluation = null;
    this.renderScenarioTabs();
    this.resize();
    this.updateReadout();
    this.draw();
  }

  refresh(): void {
    this.resize();
    this.updateReadout();
    this.draw();
  }

  private renderScenarioTabs(): void {
    this.scenarioTabsEl.replaceChildren();
    for (const scenario of this.scenarios) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "story-scenario-tab";
      button.dataset.presetId = scenario.presetId;
      button.setAttribute("role", "tab");
      const active = scenario.presetId === this.model.preset.presetId;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
      const title = document.createElement("span");
      title.className = "story-scenario-title";
      title.textContent = scenario.title;
      const sub = document.createElement("span");
      sub.className = "story-scenario-sub";
      sub.textContent = scenario.subtitle;
      button.append(title, sub);
      this.scenarioTabsEl.append(button);
    }
  }

  private onScenarioClick = (event: MouseEvent): void => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-preset-id]");
    const presetId = target?.dataset.presetId;
    if (presetId && presetId !== this.model.preset.presetId) {
      this.onSelectScenario(presetId);
    }
  };

  private scheduleResize(): void {
    if (this.rafId !== null) {
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.resize();
      this.draw();
    });
  }

  private onWindowResize = (): void => {
    this.scheduleResize();
  };

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : this.canvas.clientWidth;
    const height = rect.height > 0 ? rect.height : this.canvas.clientHeight;
    if (width <= 0 || height <= 0) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, T.canvas.dprMax);
    this.cssWidth = width;
    this.cssHeight = height;
    this.dpr = dpr;
    const backingW = Math.max(1, Math.round(width * dpr));
    const backingH = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== backingW || this.canvas.height !== backingH) {
      this.canvas.width = backingW;
      this.canvas.height = backingH;
    }

    const bounds = this.model.worldBounds;
    const worldW = Math.max(1e-6, bounds.maxX - bounds.minX);
    const worldH = Math.max(1e-6, bounds.maxY - bounds.minY);
    const padX = Math.max(18, Math.min(42, width * 0.035));
    const padTop = Math.max(32, Math.min(52, height * 0.06));
    const padBottom = Math.max(20, Math.min(38, height * 0.045));
    const availW = Math.max(1, width - padX * 2);
    const availH = Math.max(1, height - padTop - padBottom);
    const scale = Math.min(availW / worldW, availH / worldH);
    const panX = (width - worldW * scale) / 2 - bounds.minX * scale;
    const panY = padTop + (availH - worldH * scale) / 2 - bounds.minY * scale;
    this.transform = { scale, panX, panY };
  }

  private worldToScreen(point: StoryPoint): StoryPoint {
    const { scale, panX, panY } = this.transform;
    return { x: point.x * scale + panX, y: point.y * scale + panY };
  }

  private screenToWorld(point: StoryPoint): StoryPoint {
    const { scale, panX, panY } = this.transform;
    return { x: (point.x - panX) / scale, y: (point.y - panY) / scale };
  }

  private eventToWorld(clientX: number, clientY: number): StoryPoint {
    const rect = this.canvas.getBoundingClientRect();
    const screen = { x: clientX - rect.left, y: clientY - rect.top };
    return clampStoryPoint(this.model, this.screenToWorld(screen));
  }

  private pickAedAt(world: StoryPoint): number {
    let best = -1;
    let bestDist = 16;
    this.model.deployedAedIds.forEach((nodeId, index) => {
      const node = this.model.nodeById.get(nodeId);
      if (!node || node.z !== this.model.floor) return;
      const p = this.worldToScreen(node);
      const wp = this.worldToScreen(world);
      const dist = Math.hypot(p.x - wp.x, p.y - wp.y);
      if (dist <= bestDist) {
        best = index;
        bestDist = dist;
      }
    });
    return best;
  }

  private nearestCandidate(world: StoryPoint): string | null {
    let best: string | null = null;
    let bestDist = 34;
    for (const node of this.model.floorLayout.nodes) {
      if (!node.canPlace) continue;
      const p = this.worldToScreen(node);
      const wp = this.worldToScreen(world);
      const dist = Math.hypot(p.x - wp.x, p.y - wp.y);
      if (dist <= bestDist) {
        best = node.nodeId;
        bestDist = dist;
      }
    }
    return best;
  }

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    const world = this.eventToWorld(event.clientX, event.clientY);
    const aedIndex = this.pickAedAt(world);
    if (aedIndex >= 0) {
      const nodeId = this.model.deployedAedIds[aedIndex];
      const node = this.model.nodeById.get(nodeId);
      if (node) {
        const nodeWorld = { x: node.x, y: node.y };
        this.drag = {
          mode: "aed",
          index: aedIndex,
          offset: { x: nodeWorld.x - world.x, y: nodeWorld.y - world.y },
          world: nodeWorld,
          candidateId: nodeId,
        };
      }
    } else {
      this.drag = { mode: "victim" };
      this.point = world;
      this.arrival = computeStoryArrival(this.model, world);
      this.updateReadout();
    }
    this.canvas.classList.add("is-dragging");
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // 忽略不支持 pointer capture 的环境
    }
    this.draw();
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.drag) {
      return;
    }
    event.preventDefault();
    const world = this.eventToWorld(event.clientX, event.clientY);
    if (this.drag.mode === "victim") {
      this.point = world;
      this.arrival = computeStoryArrival(this.model, world);
      this.updateReadout();
      this.draw();
      return;
    }
    const target = clampStoryPoint(this.model, {
      x: world.x + this.drag.offset.x,
      y: world.y + this.drag.offset.y,
    });
    this.drag.world = target;
    this.drag.candidateId = this.nearestCandidate(target);
    this.draw();
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.drag) {
      return;
    }
    const drag = this.drag;
    this.drag = null;
    this.canvas.classList.remove("is-dragging");
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // ignore
    }
    if (drag.mode === "aed") {
      const candidateId = drag.candidateId;
      if (candidateId) {
        const next = [...this.model.deployedAedIds];
        const oldId = next[drag.index];
        const otherIndex = next.findIndex((id, index) => index !== drag.index && id === candidateId);
        if (otherIndex >= 0 && oldId) {
          next[otherIndex] = oldId;
        }
        next[drag.index] = candidateId;
        if (!sameStoryPlan(next, this.model.deployedAedIds)) {
          this.applyDeploymentImmediate(next);
        }
      }
    }
    this.draw();
  };

  private applyDeploymentImmediate(aedIds: readonly string[]): void {
    this.cancelAnimation();
    this.previousEvaluation = null;
    this.model = applyStoryDeployment(this.model, aedIds);
    this.arrival = computeStoryArrival(this.model, this.point);
    this.updateReadout();
    this.draw();
  }

  private cancelAnimation(): void {
    if (this.animRaf !== null) {
      cancelAnimationFrame(this.animRaf);
      this.animRaf = null;
    }
    this.animating = false;
    this.previousEvaluation = null;
  }

  rearrangeToOptimal(): void {
    this.animateDeployment(this.model.runtime.optimal.selectedNodeIds);
  }

  resetToBaseline(): void {
    this.animateDeployment(this.model.preset.baselineAeds);
  }

  private animateDeployment(targetIds: readonly string[]): void {
    if (sameStoryPlan(targetIds, this.model.deployedAedIds)) {
      return;
    }
    this.cancelAnimation();
    const fromModel = this.model;
    const toModel = applyStoryDeployment(fromModel, targetIds);
    this.previousEvaluation = fromModel.evaluation;
    this.fromDeployed = [...fromModel.deployedAedIds];
    this.toDeployed = [...targetIds];
    this.model = toModel;
    this.arrival = computeStoryArrival(toModel, this.point);
    this.updateReadout();
    if (this.reducedMotion) {
      this.previousEvaluation = null;
      this.draw();
      return;
    }
    this.animating = true;
    this.animStart = performance.now();
    this.animDuration = 560;
    const tick = (now: number) => {
      if (!this.animating) {
        return;
      }
      if (now - this.animStart >= this.animDuration) {
        this.animating = false;
        this.previousEvaluation = null;
        this.animRaf = null;
        this.draw();
        return;
      }
      this.draw();
      this.animRaf = requestAnimationFrame(tick);
    };
    this.draw();
    this.animRaf = requestAnimationFrame(tick);
  }

  private animationProgress(now: number = performance.now()): number {
    if (!this.animating) return 1;
    const raw = clamp((now - this.animStart) / Math.max(1, this.animDuration), 0, 1);
    return 1 - Math.pow(1 - raw, 3);
  }

  private startPulse(): void {
    if (this.pulseRaf !== null || this.reducedMotion) {
      return;
    }
    const tick = (now: number) => {
      if (!this.active) {
        this.pulseRaf = null;
        return;
      }
      this.pulsePhase = (now % 1600) / 1600;
      if (now - this.lastPulseDraw >= 33) {
        this.lastPulseDraw = now;
        this.draw();
      }
      this.pulseRaf = requestAnimationFrame(tick);
    };
    this.pulseRaf = requestAnimationFrame(tick);
  }

  private stopPulse(): void {
    if (this.pulseRaf !== null) {
      cancelAnimationFrame(this.pulseRaf);
      this.pulseRaf = null;
    }
  }

  private updateReadout(): void {
    const arrival = this.arrival;
    const model = this.model;
    const runtime = model.runtime;
    const currentPct = model.evaluation.coverage.coveragePct;
    const planarPct = model.baseline2D.coveragePct;
    const optimalIds = runtime.optimal.selectedNodeIds;
    const isOptimal = sameStoryPlan(model.deployedAedIds, optimalIds);
    const isBaseline = sameStoryPlan(model.deployedAedIds, model.preset.baselineAeds);
    const trials = model.currentMonteCarlo.trials;
    const currentCovered = model.currentMonteCarlo.baselineCoveredTrials;
    const missed = trials - currentCovered;

    this.timeEl.textContent = arrival.timeText;
    this.timeEl.classList.toggle("is-late", !arrival.covered);
    this.timeEl.classList.toggle("is-ok", arrival.covered);
    this.timeEl.dataset.seconds = String(arrival.seconds);
    this.timeEl.dataset.state = arrival.tone;
    this.verdictEl.textContent = arrival.verdict;
    this.verdictEl.classList.toggle("is-late", !arrival.covered);
    this.verdictEl.classList.toggle("is-ok", arrival.covered);

    this.planarEl.textContent = `平面地图 ${formatStoryPct(planarPct)}`;
    this.realHeadlineEl.textContent = `真实 4 分钟内仅 ${formatStoryPct(currentPct)}`;
    this.mcNoteEl.textContent = `模拟 ${trials} 次突发倒地，${missed} 次来不及`;

    if (isOptimal) {
      const gain = currentPct - model.baseline3D.coveragePct;
      const saved =
        runtime.monteCarlo.optimizedCoveredTrials - runtime.monteCarlo.baselineCoveredTrials;
      const sign = gain >= 0 ? "+" : "";
      this.resultEl.textContent = `${formatStoryPct(currentPct)}（${sign}${gain.toFixed(
        2,
      )}%）｜${trials} 次模拟多救下 ${saved} 次`;
      this.resultEl.hidden = false;
      this.realHeadlineEl.hidden = true;
      this.mcNoteEl.hidden = true;
    } else {
      this.resultEl.hidden = true;
      this.realHeadlineEl.hidden = false;
      this.mcNoteEl.hidden = false;
    }
    this.rearrangeButton.disabled = isOptimal;
    this.rearrangeButton.textContent = isOptimal
      ? "已重排 · 还是这 2 台"
      : `不加钱重排这 ${optimalIds.length} 台`;
    this.resetButton.hidden = isBaseline;

    const display = presetDisplay(model.preset);
    this.planCaptionEl.textContent = `${display.title} · ${model.floor}F`;

    this.canvas.setAttribute(
      "aria-label",
      `${display.title}平面图：最近的 AED 到达红点需要 ${arrival.timeText}，${arrival.verdict} 拖动红点可更换位置，拖动蓝色 AED 可换位。`,
    );
    this.canvas.dataset.presetId = model.preset.presetId;
    this.canvas.dataset.rearranged = String(isOptimal);
    this.canvas.dataset.deployed = JSON.stringify(model.deployedAedIds);
    this.canvas.dataset.currentCoverage = currentPct.toFixed(4);
    this.canvas.dataset.baselineMissed = String(
      runtime.monteCarlo.trials - runtime.monteCarlo.baselineCoveredTrials,
    );
    this.canvas.dataset.optimalSaved = String(
      runtime.monteCarlo.optimizedCoveredTrials - runtime.monteCarlo.baselineCoveredTrials,
    );
    this.canvas.dataset.segments = JSON.stringify(
      arrival.segments.map((seg) => ({
        leg: seg.leg,
        kind: seg.kind,
        label: seg.label,
        seconds: seg.seconds,
      })),
    );
    this.canvas.dataset.segmentSum = String(
      arrival.segments.reduce((sum, seg) => sum + seg.seconds, 0),
    );
  }

  private draw(): void {
    if (this.cssWidth <= 0 || this.cssHeight <= 0) {
      return;
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    ctx.fillStyle = T.color.bg.canvas;
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);
    this.placedLabels = [];

    this.drawGrid(ctx);
    this.drawFakeCoverage(ctx);
    this.drawPlaygrounds(ctx);
    this.drawBuildings(ctx);
    this.drawWalls(ctx);
    this.drawStairs(ctx);
    this.drawCoverageNodes(ctx);
    this.drawRoutes(ctx);
    this.drawSegments(ctx);
    this.drawAeds(ctx);
    this.drawVictim(ctx);

    const dot = this.worldToScreen(this.point);
    this.canvas.dataset.dotX = dot.x.toFixed(2);
    this.canvas.dataset.dotY = dot.y.toFixed(2);
    this.canvas.dataset.scale = this.transform.scale.toFixed(6);
    this.canvas.dataset.panX = this.transform.panX.toFixed(3);
    this.canvas.dataset.panY = this.transform.panY.toFixed(3);
    this.canvas.dataset.worldX = this.point.x.toFixed(3);
    this.canvas.dataset.worldY = this.point.y.toFixed(3);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const minor = 20;
    const major = 100;
    ctx.save();
    ctx.lineWidth = 1;
    for (let x = 0; x <= this.cssWidth; x += minor) {
      const isMajor = Math.round(x) % major === 0;
      ctx.strokeStyle = isMajor ? T.color.grid.major : T.color.grid.minor;
      ctx.globalAlpha = isMajor ? 0.45 : 0.38;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, this.cssHeight);
      ctx.stroke();
    }
    for (let y = 0; y <= this.cssHeight; y += minor) {
      const isMajor = Math.round(y) % major === 0;
      ctx.strokeStyle = isMajor ? T.color.grid.major : T.color.grid.minor;
      ctx.globalAlpha = isMajor ? 0.45 : 0.38;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(this.cssWidth, Math.round(y) + 0.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawFakeCoverage(ctx: CanvasRenderingContext2D): void {
    const radius = this.model.runtime.physics.rPlanar2dM;
    ctx.save();
    ctx.strokeStyle = T.color.accent.optimal;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 6]);
    ctx.globalAlpha = 0.28;
    for (const nodeId of this.model.deployedAedIds) {
      const node = this.model.nodeById.get(nodeId);
      if (!node) continue;
      const center = this.worldToScreen(node);
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius * this.transform.scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    const planarPct = Math.round(this.model.baseline2D.coveragePct);
    const text = `传统 ${radius}m 平面覆盖圈 · 地图显示 ${planarPct}% 达标`;
    ctx.save();
    ctx.font = monoFont(11, T.font.weight.medium);
    const width = ctx.measureText(text).width + 14;
    const x = Math.max(12, this.cssWidth - width - 14);
    const y = 10;
    ctx.fillStyle = T.color.bg.canvas;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(x, y, width, 20);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = T.color.border.hairline;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, width - 1, 19);
    ctx.fillStyle = T.color.ink.muted;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + 7, y + 10.5);
    ctx.restore();
  }

  private drawPlaygrounds(ctx: CanvasRenderingContext2D): void {
    for (const zone of this.model.floorLayout.zoneFrames) {
      if (zone.kind !== "playground") continue;
      const tl = this.worldToScreen({ x: zone.rect.minX, y: zone.rect.minY });
      const br = this.worldToScreen({ x: zone.rect.maxX, y: zone.rect.maxY });
      const x = tl.x;
      const y = tl.y;
      const w = br.x - tl.x;
      const h = br.y - tl.y;
      const outerR = Math.min(w, h) * 0.32;
      const inset = Math.max(8, Math.min(14, w * 0.035));
      const innerInset = inset * 2;

      ctx.save();
      roundedRect(ctx, x, y, w, h, outerR);
      ctx.fillStyle = T.color.bg.surfaceSubtle;
      ctx.fill();
      ctx.strokeStyle = T.color.border.default;
      ctx.lineWidth = 1.25;
      ctx.stroke();

      roundedRect(ctx, x + inset, y + inset, w - inset * 2, h - inset * 2, Math.max(4, outerR - inset));
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = T.color.ghost.floor;
      ctx.globalAlpha = 0.55;
      ctx.stroke();
      ctx.setLineDash([]);

      roundedRect(ctx, x + innerInset, y + innerInset, w - innerInset * 2, h - innerInset * 2, Math.max(3, outerR - innerInset));
      ctx.fillStyle = T.color.bg.canvas;
      ctx.fill();
      ctx.strokeStyle = T.color.ghost.floor;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      ctx.stroke();

      // 内场中线与中圈（淡灰底纹）
      ctx.globalAlpha = 0.45;
      const midX = x + w / 2;
      ctx.beginPath();
      ctx.moveTo(midX, y + innerInset + 4);
      ctx.lineTo(midX, y + h - innerInset - 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(midX, y + h / 2, Math.min(w, h) * 0.13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawBuildings(ctx: CanvasRenderingContext2D): void {
    const floorLayout = this.model.floorLayout;
    for (const building of floorLayout.buildings) {
      const rect = building.rect;
      const tl = this.worldToScreen({ x: rect.minX, y: rect.minY });
      const br = this.worldToScreen({ x: rect.maxX, y: rect.maxY });
      const x = tl.x;
      const y = tl.y;
      const w = br.x - tl.x;
      const h = br.y - tl.y;

      ctx.save();
      ctx.fillStyle = T.color.bg.surface;
      ctx.fillRect(x, y, w, h);

      // 浅灰斜线填充
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.clip();
      ctx.strokeStyle = T.color.grid.major;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 1;
      const step = 9;
      for (let offset = -h; offset < w + h; offset += step) {
        ctx.beginPath();
        ctx.moveTo(x + offset, y + h);
        ctx.lineTo(x + offset + h, y);
        ctx.stroke();
      }
      ctx.restore();

      // 双实线外墙
      ctx.strokeStyle = T.color.ink.secondary;
      ctx.lineWidth = 1.8;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      ctx.strokeStyle = T.color.border.default;
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 3.5, y + 3.5, w - 7, h - 7);

      // 走廊与房间隔墙
      const zoneFrame = floorLayout.zoneFrames.find((zone) => zone.zone === building.zone);
      const zoneNodes = floorLayout.nodes.filter((node) => node.zone === building.zone);
      if (zoneFrame && zoneNodes.length > 0) {
        const zoneRect = zoneFrame.rect;
        const horizontal = zoneRect.maxX - zoneRect.minX >= zoneRect.maxY - zoneRect.minY;
        ctx.strokeStyle = T.color.border.default;
        ctx.lineWidth = 1;
        if (horizontal) {
          const corridorTop = this.worldToScreen({ x: zoneRect.minX, y: -5 });
          const corridorBottom = this.worldToScreen({ x: zoneRect.minX, y: 5 });
          const start = this.worldToScreen({ x: zoneRect.minX, y: 0 });
          const end = this.worldToScreen({ x: zoneRect.maxX, y: 0 });
          ctx.beginPath();
          ctx.moveTo(start.x, corridorTop.y);
          ctx.lineTo(end.x, corridorTop.y);
          ctx.moveTo(start.x, corridorBottom.y);
          ctx.lineTo(end.x, corridorBottom.y);
          ctx.stroke();
          const xs = [...new Set(zoneNodes.map((node) => node.x))].sort((a, b) => a - b);
          for (const wx of xs) {
            const top = this.worldToScreen({ x: wx, y: zoneRect.minY });
            const midTop = this.worldToScreen({ x: wx, y: -5 });
            const midBottom = this.worldToScreen({ x: wx, y: 5 });
            const bottom = this.worldToScreen({ x: wx, y: zoneRect.maxY });
            ctx.beginPath();
            ctx.moveTo(top.x, top.y);
            ctx.lineTo(midTop.x, midTop.y);
            ctx.moveTo(midBottom.x, midBottom.y);
            ctx.lineTo(bottom.x, bottom.y);
            ctx.stroke();
          }
        } else {
          const corridorLeft = this.worldToScreen({ x: -5, y: zoneRect.minY });
          const corridorRight = this.worldToScreen({ x: 5, y: zoneRect.minY });
          const start = this.worldToScreen({ x: 0, y: zoneRect.minY });
          const end = this.worldToScreen({ x: 0, y: zoneRect.maxY });
          ctx.beginPath();
          ctx.moveTo(corridorLeft.x, start.y);
          ctx.lineTo(corridorLeft.x, end.y);
          ctx.moveTo(corridorRight.x, start.y);
          ctx.lineTo(corridorRight.x, end.y);
          ctx.stroke();
          const ys = [...new Set(zoneNodes.map((node) => node.y))].sort((a, b) => a - b);
          for (const wy of ys) {
            const left = this.worldToScreen({ x: zoneRect.minX, y: wy });
            const midLeft = this.worldToScreen({ x: -5, y: wy });
            const midRight = this.worldToScreen({ x: 5, y: wy });
            const right = this.worldToScreen({ x: zoneRect.maxX, y: wy });
            ctx.beginPath();
            ctx.moveTo(left.x, left.y);
            ctx.lineTo(midLeft.x, midLeft.y);
            ctx.moveTo(midRight.x, midRight.y);
            ctx.lineTo(right.x, right.y);
            ctx.stroke();
          }
        }
      }

      // 楼名标签
      const label =
        building.kind === "building"
          ? building.label.replace(/^B(\d+)/, "$1 号楼")
          : building.label;
      ctx.fillStyle = T.color.ink.secondary;
      ctx.font = monoFont(11, T.font.weight.medium);
      ctx.textAlign = "left";
      ctx.textBaseline = "bottom";
      ctx.fillText(`${label} ${floorLayout.floor}F`, x + 2, y - 6);
      ctx.restore();
    }
  }

  private drawWalls(ctx: CanvasRenderingContext2D): void {
    const floorLayout = this.model.floorLayout;
    ctx.save();
    ctx.strokeStyle = T.color.ink.primary;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "butt";
    ctx.globalAlpha = 0.92;
    for (const wall of floorLayout.walls) {
      const a = this.worldToScreen({ x: wall.x1, y: wall.y1 });
      const b = this.worldToScreen({ x: wall.x2, y: wall.y2 });
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();

    // 门禁/围墙出入口缺口标记
    for (const gate of floorLayout.gates) {
      const src = this.model.nodeById.get(gate.edge.src);
      const dst = this.model.nodeById.get(gate.edge.dst);
      if (!src || !dst) continue;
      const mid = this.worldToScreen(gate.midpoint);
      const edgeVertical = Math.abs(dst.y - src.y) >= Math.abs(dst.x - src.x);
      const half = 15 * this.transform.scale;
      ctx.save();
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (edgeVertical) {
        ctx.moveTo(mid.x - half, mid.y - 5);
        ctx.lineTo(mid.x - half, mid.y + 5);
        ctx.moveTo(mid.x + half, mid.y - 5);
        ctx.lineTo(mid.x + half, mid.y + 5);
      } else {
        ctx.moveTo(mid.x - 5, mid.y - half);
        ctx.lineTo(mid.x + 5, mid.y - half);
        ctx.moveTo(mid.x - 5, mid.y + half);
        ctx.lineTo(mid.x + 5, mid.y + half);
      }
      ctx.stroke();
      ctx.restore();
      this.drawPill(ctx, "出入口", mid.x + (edgeVertical ? 0 : 10), mid.y + (edgeVertical ? -13 : -2), {
        border: T.color.ink.secondary,
        color: T.color.ink.primary,
        font: monoFont(10, T.font.weight.semibold),
        align: "center",
      });
    }

    // 小区大门（围墙外圈缺口）
    for (const courtyard of floorLayout.courtyards) {
      const center = {
        x: (courtyard.rect.minX + courtyard.rect.maxX) / 2,
        y: (courtyard.rect.minY + courtyard.rect.maxY) / 2,
      };
      const b = this.model.layout.wallBounds;
      const candidates: Array<{ edge: "left" | "right" | "top" | "bottom"; dist: number }> = [
        { edge: "left", dist: Math.abs(center.x - b.minX) },
        { edge: "right", dist: Math.abs(b.maxX - center.x) },
        { edge: "top", dist: Math.abs(center.y - b.minY) },
        { edge: "bottom", dist: Math.abs(b.maxY - center.y) },
      ];
      candidates.sort((a, c) => a.dist - c.dist);
      const nearest = candidates[0]?.edge ?? "left";
      const vertical = nearest === "left" || nearest === "right";
      const wallX = nearest === "left" ? b.minX : nearest === "right" ? b.maxX : center.x;
      const wallY = nearest === "top" ? b.minY : nearest === "bottom" ? b.maxY : center.y;
      const openingCenter = vertical ? center.y : center.x;
      const half = 15 * this.transform.scale;
      const p = this.worldToScreen({ x: wallX, y: wallY });
      const c = this.worldToScreen({ x: vertical ? wallX : openingCenter, y: vertical ? openingCenter : wallY });
      ctx.save();
      ctx.strokeStyle = T.color.ink.primary;
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (vertical) {
        ctx.moveTo(p.x - 5, c.y - half);
        ctx.lineTo(p.x + 5, c.y - half);
        ctx.moveTo(p.x - 5, c.y + half);
        ctx.lineTo(p.x + 5, c.y + half);
      } else {
        ctx.moveTo(c.x - half, p.y - 5);
        ctx.lineTo(c.x - half, p.y + 5);
        ctx.moveTo(c.x + half, p.y - 5);
        ctx.lineTo(c.x + half, p.y + 5);
      }
      ctx.stroke();
      ctx.restore();
      this.drawPill(ctx, "出入口", c.x + (vertical ? 12 : 0), c.y + (vertical ? -14 : 12), {
        border: T.color.ink.secondary,
        color: T.color.ink.primary,
        font: monoFont(10, T.font.weight.semibold),
        align: "center",
      });
    }
  }

  private drawStairs(ctx: CanvasRenderingContext2D): void {
    for (const stair of this.model.floorLayout.stairs) {
      if (!stair.up && !stair.down) continue;
      const p = this.worldToScreen(stair.node);
      ctx.save();
      ctx.strokeStyle = T.color.stair.arrow;
      ctx.fillStyle = T.color.stair.arrow;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = 0.85;
      // 4–5 道短平行阶梯线
      for (let i = 0; i < 5; i += 1) {
        const y = p.y - 8 + i * 4;
        ctx.beginPath();
        ctx.moveTo(p.x - 9, y);
        ctx.lineTo(p.x + 9, y);
        ctx.stroke();
      }
      const drawArrow = (x: number, fromY: number, toY: number) => {
        ctx.beginPath();
        ctx.moveTo(x, fromY);
        ctx.lineTo(x, toY);
        ctx.stroke();
        const dir = toY < fromY ? -1 : 1;
        ctx.beginPath();
        ctx.moveTo(x, toY);
        ctx.lineTo(x - 2.6, toY - dir * 5);
        ctx.lineTo(x + 2.6, toY - dir * 5);
        ctx.closePath();
        ctx.fill();
      };
      if (stair.up) {
        drawArrow(p.x + 14, p.y + 9, p.y - 9);
      }
      if (stair.down) {
        drawArrow(p.x - 14, p.y - 9, p.y + 9);
      }
      ctx.restore();
    }
  }

  private drawCoverageNodes(ctx: CanvasRenderingContext2D): void {
    const progress = this.animationProgress();
    for (const node of this.model.floorLayout.nodes) {
      const p = this.worldToScreen(node);
      const state = this.model.evaluation.stateByNode.get(node.nodeId);
      const current = tierColor(state?.tier ?? 4);
      let color = current;
      if (this.previousEvaluation && progress < 1) {
        const prevState = this.previousEvaluation.stateByNode.get(node.nodeId);
        color = mixColor(tierColor(prevState?.tier ?? 4), current, progress);
      }
      const radius = node.canPlace ? 4.2 : 3.2;
      ctx.save();
      ctx.fillStyle = color;
      ctx.strokeStyle = T.color.bg.surface;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawRoutes(ctx: CanvasRenderingContext2D): void {
    const outbound = this.arrival.outboundPath.map((point) => this.worldToScreen(point));
    const returnPath = this.arrival.returnPath.map((point) => this.worldToScreen(point));
    const color = this.arrival.covered ? T.color.accent.aed : T.color.accent.danger;

    const strokePolyline = (
      points: StoryPoint[],
      lineWidth: number,
      strokeStyle: string,
      dash: number[],
      alpha: number,
    ) => {
      if (points.length < 2) return;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = lineWidth;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i += 1) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
      ctx.restore();
    };

    // 白色衬边
    strokePolyline(returnPath, 6, T.color.bg.surface, [], 0.95);
    strokePolyline(outbound, 5, T.color.bg.surface, [], 0.85);
    // 回程实线 + 去程虚线
    strokePolyline(returnPath, 2.6, color, [], 1);
    strokePolyline(outbound, 2, color, [6, 4], 0.65);

    const drawArrow = (points: StoryPoint[], fraction: number, arrowColor: string) => {
      if (points.length < 2) return;
      const mid = polylineMidpoint(points);
      const anchor = { x: mid.x + (mid.x - (points[0].x + points[points.length - 1].x) / 2) * 0, y: mid.y };
      // 找到中点所在线段方向
      let bestIndex = 1;
      let bestLen = 0;
      for (let i = 1; i < points.length; i += 1) {
        const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
        if (len > bestLen) {
          bestLen = len;
          bestIndex = i;
        }
      }
      const a = points[bestIndex - 1];
      const b = points[bestIndex];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const norm = Math.hypot(dx, dy) || 1;
      const ux = dx / norm;
      const uy = dy / norm;
      const px = a.x + dx * fraction;
      const py = a.y + dy * fraction;
      const size = 6;
      ctx.save();
      ctx.fillStyle = arrowColor;
      ctx.beginPath();
      ctx.moveTo(px + ux * size, py + uy * size);
      ctx.lineTo(px - uy * size * 0.7 - ux * size * 0.4, py + ux * size * 0.7 - uy * size * 0.4);
      ctx.lineTo(px + uy * size * 0.7 - ux * size * 0.4, py - ux * size * 0.7 - uy * size * 0.4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      void anchor;
    };
    drawArrow(returnPath, 0.35, color);
    drawArrow(outbound, 0.35, color);

    if (this.arrival.offFloorAed && this.arrival.aedFloor !== null) {
      const anchor = outbound[outbound.length - 1] ?? returnPath[0];
      if (anchor) {
        this.drawPill(
          ctx,
          `AED 在 ${this.arrival.aedFloor}F`,
          anchor.x + 12,
          anchor.y - 22,
          {
            border: T.color.accent.aed,
            color: T.color.accent.aed,
            font: monoFont(10, T.font.weight.semibold),
            align: "left",
          },
        );
      }
    }
  }

  private drawPill(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    options: {
      border: string;
      color: string;
      font: string;
      align?: "left" | "center";
      fill?: string;
      background?: string;
      avoid?: boolean;
    },
  ): void {
    ctx.save();
    ctx.font = options.font;
    const textWidth = ctx.measureText(text).width;
    const paddingX = 6;
    const height = 18;
    const width = textWidth + paddingX * 2;
    const align = options.align ?? "left";
    let left = align === "center" ? x - width / 2 : x;
    let top = y - height / 2;
    left = clamp(left, 6, Math.max(6, this.cssWidth - width - 6));
    top = clamp(top, 6, Math.max(6, this.cssHeight - height - 6));
    if (options.avoid !== false) {
      const offsets = [0, -20, 20, -40, 40, -60, 60, -80, 80];
      for (const dy of offsets) {
        const candidate = clamp(top + dy, 6, Math.max(6, this.cssHeight - height - 6));
        const overlaps = this.placedLabels.some(
          (rect) =>
            !(
              left + width + 3 < rect.x ||
              left > rect.x + rect.w + 3 ||
              candidate + height + 3 < rect.y ||
              candidate > rect.y + rect.h + 3
            ),
        );
        if (!overlaps) {
          top = candidate;
          break;
        }
      }
    }
    this.placedLabels.push({ x: left, y: top, w: width, h: height });
    ctx.fillStyle = options.background ?? T.color.bg.surface;
    ctx.globalAlpha = 0.94;
    ctx.fillRect(left, top, width, height);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = options.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(left + 0.5, top + 0.5, width - 1, height - 1);
    ctx.fillStyle = options.color;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(text, left + paddingX, top + height / 2 + 0.5);
    ctx.restore();
  }

  private drawSegments(ctx: CanvasRenderingContext2D): void {
    const routeColor = this.arrival.covered ? T.color.accent.aed : T.color.accent.danger;
    for (const segment of this.arrival.segments) {
      if (segment.seconds <= 0 && segment.leg !== "prep") {
        continue;
      }
      let points = segment.points.map((point) => this.worldToScreen(point));
      if (segment.leg === "prep" && points.length === 0) {
        const anchor =
          this.arrival.outboundPath[this.arrival.outboundPath.length - 1] ??
          this.arrival.returnPath[0] ??
          this.arrival.target;
        points = [this.worldToScreen(anchor)];
      }
      if (points.length === 0) {
        continue;
      }
      const mid = polylineMidpoint(points);
      const offset = this.segmentOffset(segment, points);
      const x = mid.x + offset.x;
      const y = mid.y + offset.y;
      this.drawPill(ctx, segment.label, x, y, {
        border: segment.leg === "prep" ? T.color.ink.secondary : routeColor,
        color: segment.leg === "prep" ? T.color.ink.primary : routeColor,
        font: monoFont(10.5, T.font.weight.semibold),
        align: "center",
      });
    }
  }

  private segmentOffset(segment: StorySegment, points: StoryPoint[]): StoryPoint {
    if (segment.leg === "prep") {
      return { x: 0, y: -30 };
    }
    const horizontal = points.length < 2 || Math.abs(points[points.length - 1].x - points[0].x) >= Math.abs(points[points.length - 1].y - points[0].y);
    if (segment.leg === "outbound") {
      return horizontal ? { x: 0, y: -15 } : { x: 26, y: 0 };
    }
    return horizontal ? { x: 0, y: 16 } : { x: -26, y: 0 };
  }

  private drawAeds(ctx: CanvasRenderingContext2D): void {
    const progress = this.animationProgress();
    const positions: Array<{ index: number; nodeId: string; x: number; y: number; alpha: number }> = [];
    const offFloor: Array<{ nodeId: string; floor: number }> = [];

    this.model.deployedAedIds.forEach((nodeId, index) => {
      if (this.drag && this.drag.mode === "aed" && this.drag.index === index) {
        const drag = this.drag;
        const snapNode = drag.candidateId ? this.model.nodeById.get(drag.candidateId) : undefined;
        const world = snapNode ? { x: snapNode.x, y: snapNode.y } : drag.world;
        const p = this.worldToScreen(world);
        const displayId = snapNode?.nodeId ?? nodeId;
        positions.push({ index, nodeId: displayId, x: p.x, y: p.y, alpha: 1 });
        this.drawAedMarker(ctx, p, 1, humanNodeLabel(this.model.preset, displayId), true);
        if (snapNode) {
          const sp = this.worldToScreen(snapNode);
          ctx.save();
          ctx.strokeStyle = T.color.accent.aed;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sp.x - 13, sp.y - 13, 26, 26);
          ctx.restore();
        }
        return;
      }

      if (this.animating) {
        const fromId = this.fromDeployed[index];
        const toId = this.toDeployed[index];
        const fromNode = fromId ? this.model.nodeById.get(fromId) : undefined;
        const toNode = toId ? this.model.nodeById.get(toId) : undefined;
        const fromOnFloor = fromNode && fromNode.z === this.model.floor;
        const toOnFloor = toNode && toNode.z === this.model.floor;
        if (fromOnFloor && toOnFloor && fromNode && toNode) {
          const world = {
            x: fromNode.x + (toNode.x - fromNode.x) * progress,
            y: fromNode.y + (toNode.y - fromNode.y) * progress,
          };
          const p = this.worldToScreen(world);
          positions.push({ index, nodeId: toNode.nodeId, x: p.x, y: p.y, alpha: 1 });
          this.drawAedMarker(ctx, p, 1, humanNodeLabel(this.model.preset, toNode.nodeId), false);
          return;
        }
        if (fromOnFloor && fromNode && !toOnFloor) {
          const p = this.worldToScreen(fromNode);
          const alpha = 1 - progress;
          if (alpha > 0.02) {
            this.drawAedMarker(ctx, p, alpha, humanNodeLabel(this.model.preset, fromNode.nodeId), false);
          }
          if (toNode) offFloor.push({ nodeId: toNode.nodeId, floor: toNode.z });
          return;
        }
        if (!fromOnFloor && toOnFloor && toNode) {
          const p = this.worldToScreen(toNode);
          if (progress > 0.02) {
            positions.push({ index, nodeId: toNode.nodeId, x: p.x, y: p.y, alpha: progress });
            this.drawAedMarker(ctx, p, progress, humanNodeLabel(this.model.preset, toNode.nodeId), false);
          }
          if (fromNode) offFloor.push({ nodeId: fromNode.nodeId, floor: fromNode.z });
          return;
        }
        if (toNode) {
          offFloor.push({ nodeId: toNode.nodeId, floor: toNode.z });
        }
        return;
      }

      const node = this.model.nodeById.get(nodeId);
      if (!node) return;
      if (node.z !== this.model.floor) {
        offFloor.push({ nodeId, floor: node.z });
        return;
      }
      const p = this.worldToScreen(node);
      positions.push({ index, nodeId, x: p.x, y: p.y, alpha: 1 });
      this.drawAedMarker(ctx, p, 1, humanNodeLabel(this.model.preset, nodeId), false);
    });

    // 其他楼层 AED 列表（左上角，caption 下方）
    if (offFloor.length > 0) {
      ctx.save();
      let y = 34;
      for (const item of offFloor) {
        ctx.fillStyle = T.color.accent.aed;
        ctx.fillRect(14, y - 4, 8, 8);
        ctx.strokeStyle = T.color.bg.surface;
        ctx.lineWidth = 1;
        ctx.strokeRect(14.5, y - 3.5, 7, 7);
        ctx.fillStyle = T.color.ink.secondary;
        ctx.font = monoFont(11, T.font.weight.medium);
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(
          `AED · ${humanNodeLabel(this.model.preset, item.nodeId)}（F${item.floor}）`,
          28,
          y + 0.5,
        );
        y += 17;
      }
      ctx.restore();
    }

    this.canvas.dataset.aedPositions = JSON.stringify(
      positions.map((item) => ({
        index: item.index,
        nodeId: item.nodeId,
        x: Number(item.x.toFixed(2)),
        y: Number(item.y.toFixed(2)),
      })),
    );
    const first = positions[0];
    this.canvas.dataset.aedX = first ? first.x.toFixed(2) : "";
    this.canvas.dataset.aedY = first ? first.y.toFixed(2) : "";
    this.canvas.dataset.offFloorAed = String(this.arrival.offFloorAed);
  }

  private drawAedMarker(
    ctx: CanvasRenderingContext2D,
    p: StoryPoint,
    alpha: number,
    label: string,
    dragging: boolean,
  ): void {
    const half = T.canvas.aedSymbolSize / 2;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = T.color.accent.aed;
    ctx.strokeStyle = T.color.bg.surface;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.rect(p.x - half, p.y - half, half * 2, half * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = T.color.bg.surface;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(p.x - 5, p.y);
    ctx.lineTo(p.x + 5, p.y);
    ctx.moveTo(p.x, p.y - 5);
    ctx.lineTo(p.x, p.y + 5);
    ctx.stroke();
    if (dragging) {
      ctx.strokeStyle = T.color.accent.aed;
      ctx.lineWidth = 1;
      ctx.globalAlpha = alpha * 0.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 17, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = alpha;
    this.drawPill(ctx, `AED · ${label}`, p.x, p.y - half - 14, {
      border: T.color.accent.aed,
      color: T.color.accent.aed,
      font: sansFont(11, T.font.weight.semibold),
      align: "center",
    });
    ctx.restore();
  }

  private drawVictim(ctx: CanvasRenderingContext2D): void {
    const p = this.worldToScreen(this.point);
    ctx.save();
    ctx.strokeStyle = T.color.accent.danger;

    // 心跳波纹（同心扩散圆，无发光无渐变）
    const rings = 3;
    for (let i = 0; i < rings; i += 1) {
      if (this.reducedMotion) {
        ctx.globalAlpha = 0.28 - i * 0.07;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 12 + i * 7, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const phase = (this.pulsePhase + i / rings) % 1;
        ctx.globalAlpha = 0.36 * (1 - phase);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11 + phase * 26, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 焦点外环
    ctx.globalAlpha = this.drag?.mode === "victim" ? 0.55 : 0.35;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, this.drag?.mode === "victim" ? 17 : 15, 0, Math.PI * 2);
    ctx.stroke();

    // 红点实体 + 纸白描边
    ctx.globalAlpha = 1;
    ctx.fillStyle = T.color.accent.danger;
    ctx.strokeStyle = T.color.bg.surface;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}
