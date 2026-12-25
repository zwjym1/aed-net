export interface TourRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface TourDeps {
  container: HTMLElement;
  onOpen?: () => void;
  onClose?: () => void;
}

type TourStep = 1 | 2 | 3;

export const ONBOARDING_STORAGE_KEY = "aed-net.onboarding-guide.v1";

const STEPS: ReadonlyArray<{ text: string; next: string; anchor: string }> = [
  {
    text: "先看四分钟取机覆盖人数，切换时段查盲区。点一栋楼，核对模拟路线与往返秒数。",
    next: "下一步",
    anchor: "main",
  },
  {
    text: "第 2 步定方案：0 元挪宿管站，或按目标反推分批升级与采购。",
    next: "下一步",
    anchor: 'nav button[data-do="s2"]',
  },
  {
    text: "第 3 步导出用：下载建议单和取机卡规划稿，现场核验后再张贴。",
    next: "开始",
    anchor: 'nav button[data-do="s3"]',
  },
];

const AVOID_SELECTORS = ["header", "main", "#coverage-hud", "#time", "aside"];

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

const overlaps = (a: TourRect, b: TourRect, gap = 8) =>
  a.left < b.left + b.width + gap &&
  a.left + a.width + gap > b.left &&
  a.top < b.top + b.height + gap &&
  a.top + a.height + gap > b.top;

export class OnboardingTour {
  private layer: HTMLElement | null = null;
  private hole: HTMLElement | null = null;
  private card: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private step: TourStep = 1;
  private raf = 0;
  private placedKey = "";

  constructor(private readonly deps: TourDeps) {}

  static hasSeen(): boolean {
    try {
      return localStorage.getItem(ONBOARDING_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  }

  private static markSeen(): void {
    try {
      localStorage.setItem(ONBOARDING_STORAGE_KEY, "1");
    } catch {
      // 隐私模式下不可写，不阻塞引导
    }
  }

  get isOpen(): boolean {
    return this.layer !== null;
  }

  get currentStep(): TourStep {
    return this.step;
  }

  open(): void {
    if (this.layer) this.teardown(false);
    this.step = 1;
    this.placedKey = "";
    this.deps.onOpen?.();
    this.build();
    this.applyStep();
    window.addEventListener("resize", this.position);
    window.addEventListener("keydown", this.onKeyDown);
    this.loop();
  }

  next(): void {
    if (!this.layer) return;
    if (this.step < 3) {
      this.step = (this.step + 1) as TourStep;
      this.applyStep();
    } else {
      this.close();
    }
  }

  prev(): void {
    if (!this.layer || this.step <= 1) return;
    this.step = (this.step - 1) as TourStep;
    this.applyStep();
  }

  close(): void {
    if (!this.layer) return;
    this.teardown(true);
  }

  private teardown(restore: boolean): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener("resize", this.position);
    window.removeEventListener("keydown", this.onKeyDown);
    this.layer?.remove();
    this.layer = null;
    this.hole = null;
    this.card = null;
    this.textEl = null;
    this.nextBtn = null;
    this.prevBtn = null;
    this.placedKey = "";
    if (restore) {
      OnboardingTour.markSeen();
      this.deps.onClose?.();
    }
  }

  private build(): void {
    const layer = document.createElement("div");
    layer.className = "tour-layer";
    layer.innerHTML = `
      <div class="tour-hole" aria-hidden="true"></div>
      <section class="tour-card" role="dialog" aria-modal="true" aria-label="AED-Net 三步上手引导" data-step="1">
        <div class="tour-head">
          <span class="tour-step-label"></span>
          <button type="button" class="tour-skip">跳过</button>
        </div>
        <p class="tour-text"></p>
        <footer>
          <button type="button" class="tour-prev">上一步</button>
          <button type="button" class="tour-next">下一步</button>
        </footer>
      </section>`;
    this.deps.container.appendChild(layer);
    this.layer = layer;
    this.hole = layer.querySelector<HTMLElement>(".tour-hole")!;
    this.card = layer.querySelector<HTMLElement>(".tour-card")!;
    this.textEl = layer.querySelector<HTMLElement>(".tour-text")!;
    this.nextBtn = layer.querySelector<HTMLButtonElement>(".tour-next")!;
    this.prevBtn = layer.querySelector<HTMLButtonElement>(".tour-prev")!;
    layer.querySelector<HTMLButtonElement>(".tour-skip")!.addEventListener("click", () => this.close());
    this.prevBtn.addEventListener("click", () => this.prev());
    this.nextBtn.addEventListener("click", () => this.next());
  }

  private applyStep(): void {
    if (!this.card || !this.textEl || !this.nextBtn || !this.prevBtn || !this.hole) return;
    const copy = STEPS[this.step - 1];
    const label = this.card.querySelector<HTMLElement>(".tour-step-label");
    if (label) label.textContent = `第 ${this.step} / 3 步`;
    this.textEl.textContent = copy.text;
    this.nextBtn.textContent = copy.next;
    this.prevBtn.disabled = this.step === 1;
    this.card.dataset.step = String(this.step);
    this.hole.dataset.step = String(this.step);
    this.placedKey = "";
    this.position();
  }

  private loop = (): void => {
    if (!this.layer) return;
    this.position();
    this.raf = requestAnimationFrame(this.loop);
  };

  private rectOf(el: Element | null): TourRect | null {
    if (!(el instanceof HTMLElement)) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  private targetRect(): TourRect | null {
    const selector = STEPS[this.step - 1].anchor;
    return this.rectOf(document.querySelector(selector));
  }

  private position = (): void => {
    if (!this.layer || !this.hole || !this.card) return;
    const target = this.targetRect();
    if (!target) {
      this.hole.style.visibility = "hidden";
      return;
    }
    const pad = 8;
    const hole: TourRect = {
      left: Math.max(0, target.left - pad),
      top: Math.max(0, target.top - pad),
      width:
        Math.min(window.innerWidth, target.left + target.width + pad) -
        Math.max(0, target.left - pad),
      height:
        Math.min(window.innerHeight, target.top + target.height + pad) -
        Math.max(0, target.top - pad),
    };
    this.hole.style.visibility = "visible";
    this.hole.style.left = `${Math.round(hole.left)}px`;
    this.hole.style.top = `${Math.round(hole.top)}px`;
    this.hole.style.width = `${Math.round(hole.width)}px`;
    this.hole.style.height = `${Math.round(hole.height)}px`;

    const cardBox = this.card.getBoundingClientRect();
    const cw = cardBox.width;
    const ch = cardBox.height;
    if (cw <= 0 || ch <= 0) return;
    const placementKey = `${this.step}:${window.innerWidth}x${window.innerHeight}`;
    if (this.placedKey === placementKey) return;

    const margin = 12;
    const header = this.rectOf(document.querySelector("header"));
    const avoid = AVOID_SELECTORS.map((selector) => this.rectOf(document.querySelector(selector))).filter(
      (rect): rect is TourRect => rect !== null,
    );
    const candidates: Array<{ left: number; top: number }> = [];
    if (this.step === 1) {
      candidates.push(
        { left: hole.left + hole.width + 14, top: hole.top },
        { left: hole.left, top: hole.top + hole.height + 14 },
        { left: hole.left, top: hole.top - ch - 14 },
      );
    } else {
      const belowTop = Math.max(hole.top + hole.height + 14, (header?.top ?? 0) + (header?.height ?? 0) + 14);
      const mainRect = this.rectOf(document.querySelector("main"));
      const belowLeft = mainRect ? mainRect.left + mainRect.width + 14 : margin;
      candidates.push(
        { left: hole.left + (hole.width - cw) / 2, top: belowTop },
        { left: belowLeft, top: belowTop },
        { left: hole.left + hole.width + 14, top: hole.top },
        { left: hole.left - cw - 14, top: hole.top },
        { left: hole.left, top: hole.top - ch - 14 },
      );
    }
    let placed: { left: number; top: number; box: TourRect } | null = null;
    for (const candidate of candidates) {
      const left = clamp(candidate.left, margin, window.innerWidth - cw - margin);
      const top = clamp(candidate.top, margin, window.innerHeight - ch - margin);
      const box: TourRect = { left, top, width: cw, height: ch };
      if (!avoid.some((rect) => overlaps(box, rect))) {
        placed = { left, top, box };
        break;
      }
    }
    if (!placed) {
      const candidate = candidates[0];
      const left = clamp(candidate.left, margin, window.innerWidth - cw - margin);
      const top = clamp(candidate.top, margin, window.innerHeight - ch - margin);
      placed = { left, top, box: { left, top, width: cw, height: ch } };
    }
    this.card.style.left = `${Math.round(placed.left)}px`;
    this.card.style.top = `${Math.round(placed.top)}px`;
    this.placedKey = placementKey;
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      this.close();
    }
  };
}
