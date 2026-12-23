import { bytesToBase64, encodeRgbaToPng } from "./pngEncoder";

interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface Transform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

interface ContextState {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  lineDash: number[];
  transform: Transform;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Circle {
  cx: number;
  cy: number;
  r: number;
}

const FONT_5X7: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  ",": ["00000", "00000", "00000", "00000", "01100", "00100", "01000"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
  "/": ["00001", "00001", "00010", "00100", "01000", "10000", "10000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  ">": ["10000", "01000", "00100", "00010", "00100", "01000", "10000"],
  "<": ["00001", "00010", "00100", "01000", "00100", "00010", "00001"],
  "_": ["00000", "00000", "00000", "00000", "00000", "00000", "11111"],
  "|": ["00100", "00100", "00100", "00100", "00100", "00100", "00100"],
  "^": ["00100", "01110", "10101", "00100", "00100", "00100", "00100"],
  v: ["00100", "00100", "00100", "00100", "10101", "01110", "00100"],
};

const CHAR_ALIASES: Record<string, string> = {
  "·": ".",
  "≤": "<",
  "≥": ">",
  "↑": "^",
  "↓": "v",
  "—": "-",
  "–": "-",
  "×": "X",
};

function parseColor(input: string): Color {
  const value = (input ?? "").trim();
  if (value.startsWith("#")) {
    const clean = value.slice(1);
    if (clean.length === 3) {
      const r = Number.parseInt(clean[0] + clean[0], 16);
      const g = Number.parseInt(clean[1] + clean[1], 16);
      const b = Number.parseInt(clean[2] + clean[2], 16);
      return { r, g, b, a: 1 };
    }
    if (clean.length >= 6) {
      const r = Number.parseInt(clean.slice(0, 2), 16);
      const g = Number.parseInt(clean.slice(2, 4), 16);
      const b = Number.parseInt(clean.slice(4, 6), 16);
      const a = clean.length >= 8 ? Number.parseInt(clean.slice(6, 8), 16) / 255 : 1;
      return { r, g, b, a };
    }
  }
  const rgbaMatch = value.match(/rgba?\(([^)]+)\)/i);
  if (rgbaMatch) {
    const parts = rgbaMatch[1].split(",").map((part) => Number.parseFloat(part.trim()));
    return {
      r: Math.max(0, Math.min(255, Math.round(parts[0] ?? 0))),
      g: Math.max(0, Math.min(255, Math.round(parts[1] ?? 0))),
      b: Math.max(0, Math.min(255, Math.round(parts[2] ?? 0))),
      a: parts.length >= 4 && Number.isFinite(parts[3]) ? Math.max(0, Math.min(1, parts[3])) : 1,
    };
  }
  return { r: 0, g: 0, b: 0, a: 1 };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

class SoftwareContext {
  fillStyle = "#000000";
  strokeStyle = "#000000";
  lineWidth = 1;
  globalAlpha = 1;
  font = "10px sans-serif";
  textAlign = "left";
  textBaseline = "alphabetic";
  lineCap = "butt";
  lineJoin = "miter";

  private readonly width: number;
  private readonly height: number;
  private readonly pixels: Uint8ClampedArray;
  private lineDash: number[] = [];
  private transform: Transform = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  private stack: ContextState[] = [];
  private segments: Segment[] = [];
  private circles: Circle[] = [];
  private currentX = 0;
  private currentY = 0;
  private hasCurrent = false;
  private subpathX = 0;
  private subpathY = 0;

  constructor(width: number, height: number, pixels: Uint8ClampedArray) {
    this.width = width;
    this.height = height;
    this.pixels = pixels;
  }

  save(): void {
    this.stack.push({
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
      lineDash: [...this.lineDash],
      transform: { ...this.transform },
    });
  }

  restore(): void {
    const state = this.stack.pop();
    if (!state) {
      return;
    }
    this.fillStyle = state.fillStyle;
    this.strokeStyle = state.strokeStyle;
    this.lineWidth = state.lineWidth;
    this.globalAlpha = state.globalAlpha;
    this.font = state.font;
    this.textAlign = state.textAlign;
    this.textBaseline = state.textBaseline;
    this.lineDash = state.lineDash;
    this.transform = state.transform;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.transform = { a, b, c, d, e, f };
  }

  translate(tx: number, ty: number): void {
    this.transform = { ...this.transform, e: this.transform.e + tx, f: this.transform.f + ty };
  }

  scale(sx: number, sy: number): void {
    this.transform = {
      ...this.transform,
      a: this.transform.a * sx,
      d: this.transform.d * sy,
    };
  }

  setLineDash(segments: number[]): void {
    this.lineDash = [...segments];
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    const a = this.transformPoint(x, y);
    const b = this.transformPoint(x + w, y + h);
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x)));
    const x1 = Math.min(this.width, Math.ceil(Math.max(a.x, b.x)));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y)));
    const y1 = Math.min(this.height, Math.ceil(Math.max(a.y, b.y)));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const index = (py * this.width + px) * 4;
        this.pixels[index] = 0;
        this.pixels[index + 1] = 0;
        this.pixels[index + 2] = 0;
        this.pixels[index + 3] = 0;
      }
    }
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const p1 = this.transformPoint(x, y);
    const p2 = this.transformPoint(x + w, y + h);
    this.fillRectPixels(
      Math.min(p1.x, p2.x),
      Math.min(p1.y, p2.y),
      Math.abs(p2.x - p1.x),
      Math.abs(p2.y - p1.y),
      parseColor(this.fillStyle),
      this.globalAlpha,
    );
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    const color = parseColor(this.strokeStyle);
    const width = Math.max(1, this.lineWidth * this.scaleFactor());
    const alpha = this.globalAlpha;
    const p1 = this.transformPoint(x, y);
    const p2 = this.transformPoint(x + w, y);
    const p3 = this.transformPoint(x + w, y + h);
    const p4 = this.transformPoint(x, y + h);
    this.drawLine(p1.x, p1.y, p2.x, p2.y, width, color, alpha, this.lineDash);
    this.drawLine(p2.x, p2.y, p3.x, p3.y, width, color, alpha, this.lineDash);
    this.drawLine(p3.x, p3.y, p4.x, p4.y, width, color, alpha, this.lineDash);
    this.drawLine(p4.x, p4.y, p1.x, p1.y, width, color, alpha, this.lineDash);
  }

  beginPath(): void {
    this.segments = [];
    this.circles = [];
    this.hasCurrent = false;
  }

  moveTo(x: number, y: number): void {
    const point = this.transformPoint(x, y);
    this.currentX = point.x;
    this.currentY = point.y;
    this.subpathX = point.x;
    this.subpathY = point.y;
    this.hasCurrent = true;
  }

  lineTo(x: number, y: number): void {
    const point = this.transformPoint(x, y);
    if (this.hasCurrent) {
      this.segments.push({
        x1: this.currentX,
        y1: this.currentY,
        x2: point.x,
        y2: point.y,
      });
    }
    this.currentX = point.x;
    this.currentY = point.y;
    this.hasCurrent = true;
  }

  closePath(): void {
    if (this.hasCurrent) {
      this.segments.push({
        x1: this.currentX,
        y1: this.currentY,
        x2: this.subpathX,
        y2: this.subpathY,
      });
      this.currentX = this.subpathX;
      this.currentY = this.subpathY;
    }
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.moveTo(x, y);
    this.lineTo(x + w, y);
    this.lineTo(x + w, y + h);
    this.lineTo(x, y + h);
    this.closePath();
  }

  arc(cx: number, cy: number, r: number, _start: number, _end: number): void {
    const center = this.transformPoint(cx, cy);
    this.circles.push({ cx: center.x, cy: center.y, r: Math.max(0, r * this.scaleFactor()) });
  }

  stroke(): void {
    const color = parseColor(this.strokeStyle);
    const width = Math.max(1, this.lineWidth * this.scaleFactor());
    const alpha = this.globalAlpha;
    for (const segment of this.segments) {
      this.drawLine(
        segment.x1,
        segment.y1,
        segment.x2,
        segment.y2,
        width,
        color,
        alpha,
        this.lineDash,
      );
    }
    for (const circle of this.circles) {
      this.drawCircleOutline(circle, width, color, alpha);
    }
  }

  fill(): void {
    const color = parseColor(this.fillStyle);
    const alpha = this.globalAlpha;
    for (const circle of this.circles) {
      this.fillCircle(circle, color, alpha);
    }
  }

  fillText(text: string, x: number, y: number): void {
    const point = this.transformPoint(x, y);
    const fontSize = this.parseFontSize() * this.scaleFactor();
    const cell = Math.max(1, fontSize / 7);
    const color = parseColor(this.fillStyle);
    const alpha = this.globalAlpha;

    const chars = Array.from(text);
    let totalWidth = 0;
    for (const char of chars) {
      totalWidth += this.charAdvance(char, cell);
    }

    let cursorX = point.x;
    if (this.textAlign === "center") {
      cursorX -= totalWidth / 2;
    } else if (this.textAlign === "right" || this.textAlign === "end") {
      cursorX -= totalWidth;
    }

    let top = point.y;
    if (this.textBaseline === "middle") {
      top = point.y - (7 * cell) / 2;
    } else if (this.textBaseline === "top" || this.textBaseline === "hanging") {
      top = point.y;
    } else if (this.textBaseline === "bottom" || this.textBaseline === "ideographic") {
      top = point.y - 7 * cell;
    } else {
      top = point.y - 7 * cell;
    }

    for (const char of chars) {
      const glyph = this.glyphFor(char);
      if (glyph) {
        for (let row = 0; row < glyph.length; row += 1) {
          const line = glyph[row];
          for (let col = 0; col < line.length; col += 1) {
            if (line[col] === "1") {
              this.fillRectPixels(
                cursorX + col * cell,
                top + row * cell,
                cell + 0.5,
                cell + 0.5,
                color,
                alpha,
              );
            }
          }
        }
      } else if (char !== " ") {
        // 非 ASCII 字符在软件兜底中绘制浅色占位块
        this.fillRectPixels(
          cursorX + cell,
          top + cell,
          4 * cell,
          5 * cell,
          color,
          alpha * 0.35,
        );
      }
      cursorX += this.charAdvance(char, cell);
    }
  }

  measureText(text: string): TextMetrics {
    const fontSize = this.parseFontSize() * this.scaleFactor();
    const cell = Math.max(1, fontSize / 7);
    let width = 0;
    for (const char of Array.from(text)) {
      width += this.charAdvance(char, cell);
    }
    return {
      width,
      actualBoundingBoxAscent: fontSize * 0.8,
      actualBoundingBoxDescent: fontSize * 0.2,
    } as TextMetrics;
  }

  private parseFontSize(): number {
    const match = this.font.match(/(\d+(?:\.\d+)?)px/);
    const size = match ? Number.parseFloat(match[1]) : 10;
    return Number.isFinite(size) && size > 0 ? size : 10;
  }

  private glyphFor(char: string): string[] | null {
    if (FONT_5X7[char]) {
      return FONT_5X7[char];
    }
    const alias = CHAR_ALIASES[char];
    if (alias && FONT_5X7[alias]) {
      return FONT_5X7[alias];
    }
    const upper = char.toUpperCase();
    if (FONT_5X7[upper]) {
      return FONT_5X7[upper];
    }
    return null;
  }

  private charAdvance(char: string, cell: number): number {
    if (char === " ") {
      return 4 * cell;
    }
    const code = char.codePointAt(0) ?? 0;
    return code > 127 ? 7 * cell : 6 * cell;
  }

  private scaleFactor(): number {
    const determinant = this.transform.a * this.transform.d - this.transform.b * this.transform.c;
    const scale = Math.sqrt(Math.abs(determinant));
    return Number.isFinite(scale) && scale > 0 ? scale : 1;
  }

  private transformPoint(x: number, y: number): { x: number; y: number } {
    const { a, b, c, d, e, f } = this.transform;
    return {
      x: a * x + c * y + e,
      y: b * x + d * y + f,
    };
  }

  private fillRectPixels(
    x: number,
    y: number,
    width: number,
    height: number,
    color: Color,
    alphaMul: number,
  ): void {
    const x0 = Math.max(0, Math.floor(x));
    const x1 = Math.min(this.width, Math.ceil(x + width));
    const y0 = Math.max(0, Math.floor(y));
    const y1 = Math.min(this.height, Math.ceil(y + height));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.blendPixel(px, py, color, alphaMul);
      }
    }
  }

  private blendPixel(px: number, py: number, color: Color, alphaMul: number): void {
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) {
      return;
    }
    const sa = clamp(color.a * alphaMul, 0, 1);
    if (sa <= 0) {
      return;
    }
    const pixels = this.pixels;
    const index = (py * this.width + px) * 4;
    if (sa >= 0.999) {
      pixels[index] = color.r;
      pixels[index + 1] = color.g;
      pixels[index + 2] = color.b;
      pixels[index + 3] = Math.round(color.a * 255);
      return;
    }
    const da = pixels[index + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) {
      pixels[index] = 0;
      pixels[index + 1] = 0;
      pixels[index + 2] = 0;
      pixels[index + 3] = 0;
      return;
    }
    pixels[index] = Math.round((color.r * sa + pixels[index] * da * (1 - sa)) / outA);
    pixels[index + 1] = Math.round((color.g * sa + pixels[index + 1] * da * (1 - sa)) / outA);
    pixels[index + 2] = Math.round((color.b * sa + pixels[index + 2] * da * (1 - sa)) / outA);
    pixels[index + 3] = Math.round(outA * 255);
  }

  private drawLine(
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width: number,
    color: Color,
    alpha: number,
    dash: number[],
  ): void {
    const half = Math.max(0.5, width / 2);
    const minX = Math.max(0, Math.floor(Math.min(x1, x2) - half - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(Math.max(x1, x2) + half + 1));
    const minY = Math.max(0, Math.floor(Math.min(y1, y2) - half - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(Math.max(y1, y2) + half + 1));
    if (minX > maxX || minY > maxY) {
      return;
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSq = dx * dx + dy * dy;
    const length = Math.sqrt(lengthSq);
    const dashed = dash.length >= 2 && dash[0] + dash[1] > 0 && length > 0;
    const period = dashed ? dash[0] + dash[1] : 0;

    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const sampleX = px + 0.5;
        const sampleY = py + 0.5;
        let t = lengthSq > 0 ? ((sampleX - x1) * dx + (sampleY - y1) * dy) / lengthSq : 0;
        t = clamp(t, 0, 1);
        const closestX = x1 + dx * t;
        const closestY = y1 + dy * t;
        const dist = Math.hypot(sampleX - closestX, sampleY - closestY);
        if (dist > half) {
          continue;
        }
        if (dashed && t * length % period > dash[0]) {
          continue;
        }
        this.blendPixel(px, py, color, alpha);
      }
    }
  }

  private fillCircle(circle: Circle, color: Color, alpha: number): void {
    const minX = Math.max(0, Math.floor(circle.cx - circle.r - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(circle.cx + circle.r + 1));
    const minY = Math.max(0, Math.floor(circle.cy - circle.r - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(circle.cy + circle.r + 1));
    const rSq = circle.r * circle.r;
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const dx = px + 0.5 - circle.cx;
        const dy = py + 0.5 - circle.cy;
        if (dx * dx + dy * dy <= rSq) {
          this.blendPixel(px, py, color, alpha);
        }
      }
    }
  }

  private drawCircleOutline(circle: Circle, width: number, color: Color, alpha: number): void {
    const half = Math.max(0.5, width / 2);
    const outer = circle.r + half;
    const inner = Math.max(0, circle.r - half);
    const minX = Math.max(0, Math.floor(circle.cx - outer - 1));
    const maxX = Math.min(this.width - 1, Math.ceil(circle.cx + outer + 1));
    const minY = Math.max(0, Math.floor(circle.cy - outer - 1));
    const maxY = Math.min(this.height - 1, Math.ceil(circle.cy + outer + 1));
    const outerSq = outer * outer;
    const innerSq = inner * inner;
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const dx = px + 0.5 - circle.cx;
        const dy = py + 0.5 - circle.cy;
        const distSq = dx * dx + dy * dy;
        if (distSq <= outerSq && distSq >= innerSq) {
          this.blendPixel(px, py, color, alpha);
        }
      }
    }
  }
}

export interface SoftwareCanvas {
  width: number;
  height: number;
  getContext(contextId: "2d"): CanvasRenderingContext2D;
  toPngBytes(): Uint8Array;
  toDataURL(type?: string): string;
}

export function createSoftwareCanvas(width: number, height: number): SoftwareCanvas {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const pixels = new Uint8ClampedArray(safeWidth * safeHeight * 4);
  const context = new SoftwareContext(safeWidth, safeHeight, pixels);

  return {
    width: safeWidth,
    height: safeHeight,
    getContext(contextId: "2d"): CanvasRenderingContext2D {
      if (contextId !== "2d") {
        throw new Error(`Unsupported context: ${contextId}`);
      }
      return context as unknown as CanvasRenderingContext2D;
    },
    toPngBytes(): Uint8Array {
      return encodeRgbaToPng(safeWidth, safeHeight, pixels);
    },
    toDataURL(type: string = "image/png"): string {
      return `data:${type};base64,${bytesToBase64(this.toPngBytes())}`;
    },
  };
}
