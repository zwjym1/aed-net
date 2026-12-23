import { buildStressSeries, type StressBin } from "../analysis/stressPipeline";
import type { AedConstraints } from "../types/aed";
import type { PresetRuntime } from "../ui/coverageEngine";
import "./xray.css";

interface RouteTimes {
  label: string;
  out: number;
  up: number;
  down: number;
  prep: number;
  back: number;
  total: number;
}

function seconds(value: number): string {
  return Number.isFinite(value) ? `${value.toFixed(1)} s` : "不可达";
}

function timing(samples: number[]): [string, string] {
  if (!samples.length) return ["—", "—"];
  samples.sort((a, b) => a - b);
  const mean = samples.reduce((sum, time) => sum + time, 0) / samples.length;
  const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
  return [Number.isFinite(mean) ? seconds(mean) : "∞", seconds(p95)];
}

function drawChart(canvas: HTMLCanvasElement, bins: StressBin[]): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth || 288;
  const h = canvas.clientHeight || 132;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  ctx.scale(ratio, ratio);
  const left = 34;
  const bottom = h - 22;
  const plotHeight = bottom - 10;
  const step = (w - left) / bins.length;
  ctx.font = "10px ui-monospace, monospace";
  ctx.textBaseline = "middle";
  ctx.textAlign = "right";
  ctx.fillStyle = "#63736f";
  ctx.strokeStyle = "#dce6e3";
  for (const pct of [0, 50, 100]) {
    const y = bottom - plotHeight * pct / 100;
    ctx.fillText(`${pct}%`, left - 6, y);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.textAlign = "center";
  for (const bin of bins) {
    const x = left + (bin.index + 0.5) * step;
    ctx.fillStyle = "#63736f";
    ctx.fillText(String(bin.index + 1), x, bottom + 14);
    [bin.baselineCoveragePct, bin.optimizedCoveragePct].forEach((pct, i) => {
      const height = plotHeight * pct / 100;
      ctx.fillStyle = i === 0 ? "#9eacb5" : "#10b981";
      ctx.beginPath();
      ctx.roundRect(x + (i === 0 ? -0.36 : 0.04) * step, bottom - height,
        step * 0.32, height, [2, 2, 0, 0]);
      ctx.fill();
    });
  }
}

export class XRayDrawer {
  private bins: StressBin[] = [];
  private readonly canvas: HTMLCanvasElement;

  constructor(private readonly host: HTMLElement, onClose: () => void) {
    host.classList.add("xr-drawer");
    host.setAttribute("aria-label", "计算透视");
    host.innerHTML = `
      <header class="xr-head">
        <strong>计算透视 <small>X-RAY</small></strong>
        <button type="button" aria-label="关闭计算透视">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3l10 10M3 13L13 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
          </svg>
        </button>
      </header>
      <label class="xr-import">导入本校 .geojson<input type="file" id="geo-import" accept=".geojson,application/geo+json"></label>
      <section class="xr-section">
        <div class="xr-row"><strong>分组覆盖率</strong><span class="xr-trials"></span></div>
        <canvas class="xr-chart" role="img"></canvas>
        <table class="xr-table">
          <thead><tr><th>方案</th><th>覆盖率</th><th>均值</th><th>P95</th></tr></thead>
          <tbody>
            <tr><th scope="row">原始行政布点</th><td></td><td></td><td></td></tr>
            <tr><th scope="row">MCLP 最优</th><td></td><td></td><td></td></tr>
          </tbody>
        </table>
        <div class="xr-note"></div>
        <div class="xr-check" hidden>Deterministic Kernel Verified</div>
      </section>
      <section class="xr-section">
        <div class="xr-row"><strong>往返耗时</strong><span>Dijkstra</span></div>
        <div class="xr-location"></div>
        <div class="xr-times" hidden>
          <span class="xr-bar" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
          <div>去程 · 水平<b></b></div><div>上楼<b></b></div><div>下楼<b></b></div>
          <div>设备准备<b></b></div><div>返程 · 水平<b></b></div><div>总耗时<b></b></div>
        </div>
      </section>
      <section class="xr-section">
        <div class="xr-row"><strong>Greedy + 2-opt</strong><b class="xr-solve"></b></div>
        <details><summary>当前约束 · JSON</summary><pre class="xr-json"></pre></details>
      </section>
      <a class="xr-classic" href="#classic">打开原版蓝图工具</a>`;
    this.canvas = host.querySelector("canvas")!;
    host.querySelector("button")!.addEventListener("click", onClose);
    this.route(null);
    this.setOpen(false);
  }

  setOpen(open: boolean): void {
    this.host.inert = !open;
    this.host.classList.toggle("xr-open", open);
    if (open && this.bins.length) drawChart(this.canvas, this.bins);
  }

  refresh(runtime: PresetRuntime, constraints: AedConstraints | null, solveMs: number): void {
    const { preset, optimal, matrix, physics, monteCarlo } = runtime;
    const { bins, records, summary } = buildStressSeries(
      preset, preset.baselineAeds, optimal.selectedNodeIds, matrix, physics,
    );
    this.bins = bins;
    const verified = records.length > 0 && records.length === monteCarlo.trials &&
      summary.seed === monteCarlo.seed &&
      summary.baselineCoveredTrials === monteCarlo.baselineCoveredTrials &&
      summary.optimizedCoveredTrials === monteCarlo.optimizedCoveredTrials;
    this.host.querySelector<HTMLElement>(".xr-check")!.hidden = !verified;
    this.host.querySelector(".xr-trials")!.textContent = `蒙特卡洛 · ${records.length} 次`;
    this.host.querySelector(".xr-note")!.textContent =
      `${bins.length} 组 · ${physics.tGoldenSec} s 内覆盖 · 均值与 P95 为往返耗时`;
    const values = [
      `${summary.baselineCoverageRatePct.toFixed(1)}%`,
      ...timing(records.map(record => record.baselineResponseSec)),
      `${summary.optimizedCoverageRatePct.toFixed(1)}%`,
      ...timing(records.map(record => record.optimizedResponseSec)),
    ];
    this.host.querySelectorAll("td").forEach((cell, i) => cell.textContent = values[i]);
    this.canvas.setAttribute("aria-label", "各组原始行政布点与 MCLP 最优覆盖率：" + bins.map(bin =>
      `第 ${bin.index + 1} 组 ${bin.baselineCoveragePct.toFixed(1)}% 与 ${bin.optimizedCoveragePct.toFixed(1)}%`,
    ).join("；"));
    if (!this.host.inert) drawChart(this.canvas, bins);
    this.host.querySelector(".xr-solve")!.textContent = `${solveMs.toFixed(2)} ms`;
    this.host.querySelector(".xr-json")!.textContent = JSON.stringify(constraints, null, 2);
  }

  route(data: RouteTimes | null): void {
    this.host.querySelector(".xr-location")!.textContent = data?.label ?? "选择节点查看分段耗时";
    const times = this.host.querySelector<HTMLElement>(".xr-times")!;
    times.hidden = !data;
    if (!data) return;
    const values = [data.out, data.up, data.down, data.prep, data.back, data.total];
    times.querySelectorAll("i").forEach((segment, i) => {
      segment.style.flexGrow = Number.isFinite(values[i]) ? String(values[i]) : "0";
    });
    times.querySelectorAll("b").forEach((cell, i) => cell.textContent = seconds(values[i]));
  }
}
