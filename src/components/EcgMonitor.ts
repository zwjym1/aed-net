import { sound } from "../utils/sound";
import "./ecg.css";

const GREEN = "#10B981";
const ORANGE = "#F97316";
const RED = "#EF4444";

function pulse(phase: number): number {
  const t = phase - Math.floor(phase + 0.5);
  const peak = (center: number, width: number) => Math.exp(-(((t - center) / width) ** 2));
  return 0.15 * peak(-0.2, 0.046) - 0.21 * peak(-0.043, 0.018)
    + peak(0, 0.021) - 0.39 * peak(0.051, 0.025) + 0.29 * peak(0.25, 0.082);
}

export class EcgMonitor {
  private readonly root = document.createElement("div");
  private readonly label: HTMLElement;
  private readonly clock: HTMLElement;
  private readonly status: HTMLElement;
  private readonly optimize: HTMLButtonElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private limit = 240;
  private beat = 0;
  private flat = false;
  private replay = false;
  private completed = false;

  constructor(host: HTMLElement, onOptimize: () => void, onClose: () => void) {
    this.root.className = "ecg-monitor";
    this.root.inert = true;
    this.root.innerHTML = `
      <section class="ecg-card" aria-label="心电监护">
        <div class="ecg-readout"><span class="ecg-label"></span><strong class="ecg-clock"></strong></div>
        <canvas class="ecg-wave" aria-hidden="true"></canvas>
        <div class="ecg-result">
          <span class="ecg-status" role="status"></span>
          <button type="button" class="ecg-optimize" hidden>一键最优布点，重演救活</button>
        </div>
        <button type="button" class="ecg-close" aria-label="关闭心电监护">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3L13 13M13 3L3 13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </button>
      </section>`;
    this.label = this.root.querySelector(".ecg-label")!;
    this.clock = this.root.querySelector(".ecg-clock")!;
    this.status = this.root.querySelector(".ecg-status")!;
    this.optimize = this.root.querySelector(".ecg-optimize")!;
    this.canvas = this.root.querySelector("canvas")!;
    this.ctx = this.canvas.getContext("2d")!;
    this.optimize.onclick = () => onOptimize();
    this.root.querySelector<HTMLButtonElement>(".ecg-close")!.onclick = () => {
      this.hide();
      onClose();
    };
    host.append(this.root);
  }

  show(label: string, limit: number, replay: boolean): void {
    sound.stop();
    this.limit = limit;
    this.replay = replay;
    this.completed = this.flat = false;
    this.beat = 0;
    this.label.textContent = this.label.title = label;
    this.root.inert = false;
    this.root.classList.add("ecg-open");
    this.update(0, replay ? '重新救援' : '救援开始', false, false);
    this.clock.title = `黄金窗口 ${limit}s`;
  }

  update(seconds: number, stage: string, done: boolean, canOptimize: boolean): void {
    if (this.root.inert) return;
    const unreachable = !Number.isFinite(seconds);
    const late = unreachable || seconds > this.limit;
    const success = done && !late;
    const warning = this.limit * 0.75;
    const urgent = !success && seconds > warning;
    const color = late ? RED : urgent ? ORANGE : GREEN;
    // 用同一模拟时间相位驱动 R 峰和提示音，临界段连续加速。
    const phase = late ? 0 : (Math.min(seconds, warning) + 1.6 * Math.max(0, seconds - warning)) / 20;
    const beat = Math.floor(phase);
    if (late && !this.flat) sound.flatline();
    else if (success && !this.completed && this.replay) sound.revive();
    else if (!late && beat > this.beat) sound.beat();
    this.flat = late;
    this.beat = beat;
    this.completed = done;

    const time = unreachable ? '不可达' : done ? `${+seconds.toFixed(1)}s` : `${String(Math.floor(seconds)).padStart(3,'0')}s`;
    const message = unreachable ? '无法到达' : late ? `超时 ${+(seconds-this.limit).toFixed(1)}s` : success ? (this.replay ? '重演 · 黄金四分钟抢救成功' : '黄金四分钟内抢救成功') : `${stage} / ${this.limit}s`;
    if (this.clock.textContent !== time) this.clock.textContent = time;
    if (this.status.textContent !== message) this.status.textContent = message;
    this.optimize.hidden = !(late && canOptimize);
    this.root.style.setProperty("--ecg-color", color);
    this.draw(phase, color, urgent ? 58 : 86);
  }

  private draw(phase: number, color: string, period: number): void {
    const { canvas, ctx } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const w = Math.round(width * ratio);
    const h = Math.round(height * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const trail = ctx.createLinearGradient(0, 0, width, 0);
    trail.addColorStop(0, color + "25");
    trail.addColorStop(0.65, color + "CA");
    trail.addColorStop(1, color);
    ctx.strokeStyle = trail;
    ctx.lineWidth = 2;
    ctx.lineJoin = "round";
    const head = width - 7;
    let y = 0;
    ctx.shadowColor = color;
    for (const delay of [0.07, 0.035, 0]) {
      ctx.beginPath();
      ctx.globalAlpha = delay ? 0.28 - delay * 3 : 1;
      ctx.shadowBlur = delay ? 0 : 5 * ratio;
      for (let x = 0; x <= head; x += 0.5) {
        const value = this.flat ? 0 : pulse(phase - delay - (head - x) / period);
        y = height * (0.61 - value * 0.46);
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(head, y, 3.2, 0, 2 * Math.PI);
    ctx.fillStyle = ctx.shadowColor = color;
    ctx.shadowBlur = 7 * ratio;
    ctx.fill();
    ctx.shadowBlur = 0;
  }

  hide(): void {
    this.root.inert = true;
    this.root.classList.remove("ecg-open");
    sound.stop();
  }

  dispose(): void {
    this.hide();
    this.root.remove();
  }
}
