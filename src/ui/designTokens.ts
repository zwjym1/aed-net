/**
 * AED-Net Session 2 · 单一视觉 token 源（定稿版，严格对齐 docs/ui-spec.md 第 3 节）。
 *
 * 颜色、间距、线宽、圆角、字体、动效、布局与画布度量全部集中于此；
 * 样式与渲染只引用语义 token，不散落魔法数字。
 */
export const designTokens = {
  color: {
    bg: {
      canvas: "#F7F7F4",
      surface: "#FFFFFF",
      surfaceSubtle: "#F1F3F5",
      selected: "#EDF3F8",
      overlay: "#FFFFFFE6",
      /** 状态矩阵：卡片禁用态底色 */
      disabled: "#F3F4F6",
    },
    ink: {
      primary: "#181C20",
      secondary: "#4B5563",
      muted: "#6B7280",
      disabled: "#9CA3AF",
      inverse: "#FFFFFF",
    },
    border: {
      hairline: "#E2E5E9",
      default: "#C7CDD4",
      strong: "#181C20",
      /** 状态矩阵：卡片（AED 卡 / 候选点行）静止边框 */
      card: "#D1D5DB",
      /** 状态矩阵：卡片悬停边框 */
      cardHover: "#64748B",
      /** 状态矩阵：卡片禁用态边框 */
      disabled: "#E5E7EB",
    },
    accent: {
      aed: "#0B4F8A",
      aedHover: "#083A66",
      optimal: "#0D6E5B",
      danger: "#B91C1C",
    },
    grid: {
      minor: "#E7E9ED",
      major: "#CFD5DC",
    },
    ghost: {
      floor: "#94A3B8",
      /** 状态矩阵：非当前楼层边 #CBD2D9 */
      edge: "#CBD2D9",
    },
    /** 状态矩阵：候选点静止外框 */
    reticle: "#475569",
    /** 状态矩阵：楼梯标注 */
    stair: {
      arrow: "#334155",
      arrowDegraded: "#475569",
      plateSelected: "#E8F0F7",
    },
  },

  /** 4 档离散覆盖色阶（仅展示口径，不改变内核算法与 240s 判定）。 */
  coverageScale: [
    { tier: 1, id: "tier1", label: "充裕", rangeLabel: "≤120s", desc: "充裕覆盖（往返 ≤ 120s）", color: "#0D6E5B", ratio: 0.5 },
    { tier: 2, id: "tier2", label: "稳定", rangeLabel: "121–180s", desc: "稳定覆盖（121s – 180s）", color: "#3B7A62", ratio: 0.75 },
    { tier: 3, id: "tier3", label: "临界", rangeLabel: "181–240s", desc: "临界覆盖（181s – 240s）", color: "#A15C07", ratio: 1 },
    { tier: 4, id: "tier4", label: "失效", rangeLabel: ">240s", desc: "超时失效（> 240s 或不可达）", color: "#B91C1C", ratio: Number.POSITIVE_INFINITY },
  ] as const,

  spacing: {
    xxs: 2,
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
  },

  stroke: {
    hairline: 1,
    base: 1.5,
    strong: 2,
    accentBar: 3,
  },

  radius: {
    none: 0,
    xs: 2,
    full: 9999,
  },

  font: {
    family: {
      sans: "'IBM Plex Sans', 'PingFang SC', 'Microsoft YaHei', sans-serif",
      mono: "'JetBrains Mono', 'IBM Plex Mono', ui-monospace, monospace",
    },
    size: {
      xs: 11,
      sm: 12,
      base: 13,
      md: 15,
      lg: 22,
      xl: 32,
      xlCompact: 26,
    },
    weight: {
      regular: 400,
      medium: 500,
      semibold: 600,
      bold: 700,
    },
    lineHeight: {
      tight: 1.15,
      base: 1.4,
    },
    feature: {
      num: "'tnum' 1, 'zero' 1",
    },
  },

  motion: {
    duration: {
      instant: 80,
      fast: 150,
      base: 240,
    },
    ease: {
      standard: "cubic-bezier(0.2, 0.0, 0.0, 1.0)",
      linear: "cubic-bezier(0.0, 0.0, 1.0, 1.0)",
    },
  },

  layout: {
    topbarHeight: { 1920: 52, 1440: 48 },
    leftWidth: { 1920: 280, 1440: 236 },
    rightWidth: { 1920: 340, 1440: 296 },
    canvasMinWidth: 640,
    compactBreakpoint: 1280,
    compactRightWidth: 272,
    drawerWidth: 260,
    hudHideScreenBreakpoint: 1024,
  },

  component: {
    aedCardHeight: 68,
    candidateRowHeight: 32,
    floorTabSize: 34,
    presetTabHeight: 32,
    coordHudHeight: 28,
    coordHudPadding: "6px 10px",
    metricBarHeight: 6,
  },

  canvas: {
    gridMinorPx: 20,
    gridMajorStep: 5,
    nodeRadiusSmall: 4,
    nodeRadiusMid: 5.5,
    nodeRadiusLarge: 7,
    candidateReticleSize: 16,
    aedSymbolSize: 20,
    snapRadiusPx: 28,
    stairArrowLen: 8,
    stairOffsetPx: 5,
    zoomMin: 0.5,
    zoomMax: 3.0,
    dprMax: 2,
    dprDragDegraded: 1,
    // 交互辅助常量（不改变视觉规范）
    fitPaddingPx: 48,
    hitRadiusPx: 11,
    dragThresholdPx: 4,
    wheelZoomStep: 1.12,
    scaleBarTargetPx: 110,
  },
} as const;

export type DesignTokens = typeof designTokens;

function kebab(value: string): string {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

/** 把 token 展平为 CSS 自定义属性，供 styles.css 引用。 */
export function tokenCssVariables(tokens: DesignTokens = designTokens): Record<string, string> {
  const vars: Record<string, string> = {};

  vars["--bg-canvas"] = tokens.color.bg.canvas;
  vars["--bg-surface"] = tokens.color.bg.surface;
  vars["--bg-surface-subtle"] = tokens.color.bg.surfaceSubtle;
  vars["--bg-selected"] = tokens.color.bg.selected;
  vars["--bg-overlay"] = tokens.color.bg.overlay;
  vars["--bg-disabled"] = tokens.color.bg.disabled;

  vars["--ink-primary"] = tokens.color.ink.primary;
  vars["--ink-secondary"] = tokens.color.ink.secondary;
  vars["--ink-muted"] = tokens.color.ink.muted;
  vars["--ink-disabled"] = tokens.color.ink.disabled;
  vars["--ink-inverse"] = tokens.color.ink.inverse;

  vars["--border-hairline"] = tokens.color.border.hairline;
  vars["--border-default"] = tokens.color.border.default;
  vars["--border-strong"] = tokens.color.border.strong;
  vars["--border-card"] = tokens.color.border.card;
  vars["--border-card-hover"] = tokens.color.border.cardHover;
  vars["--border-disabled"] = tokens.color.border.disabled;

  vars["--accent-aed"] = tokens.color.accent.aed;
  vars["--accent-aed-hover"] = tokens.color.accent.aedHover;
  vars["--accent-optimal"] = tokens.color.accent.optimal;
  vars["--accent-danger"] = tokens.color.accent.danger;

  vars["--grid-minor"] = tokens.color.grid.minor;
  vars["--grid-major"] = tokens.color.grid.major;
  vars["--ghost-floor"] = tokens.color.ghost.floor;
  vars["--ghost-edge"] = tokens.color.ghost.edge;
  vars["--reticle"] = tokens.color.reticle;
  vars["--stair-arrow"] = tokens.color.stair.arrow;
  vars["--stair-arrow-degraded"] = tokens.color.stair.arrowDegraded;
  vars["--stair-plate-selected"] = tokens.color.stair.plateSelected;

  tokens.coverageScale.forEach((band) => {
    vars[`--coverage-${band.id}`] = band.color;
  });

  for (const [key, value] of Object.entries(tokens.spacing)) {
    vars[`--space-${key}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.stroke)) {
    vars[`--stroke-${kebab(key)}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.radius)) {
    vars[`--radius-${key}`] = `${value}px`;
  }

  vars["--font-sans"] = tokens.font.family.sans;
  vars["--font-mono"] = tokens.font.family.mono;
  for (const [key, value] of Object.entries(tokens.font.size)) {
    vars[`--fs-${kebab(key)}`] = `${value}px`;
  }
  for (const [key, value] of Object.entries(tokens.font.weight)) {
    vars[`--fw-${key}`] = String(value);
  }
  vars["--lh-tight"] = String(tokens.font.lineHeight.tight);
  vars["--lh-base"] = String(tokens.font.lineHeight.base);
  vars["--font-feature-num"] = tokens.font.feature.num;

  for (const [key, value] of Object.entries(tokens.motion.duration)) {
    vars[`--dur-${key}`] = `${value}ms`;
  }
  vars["--ease-standard"] = tokens.motion.ease.standard;
  vars["--ease-linear"] = tokens.motion.ease.linear;

  // 默认按 1440×900 基准，1920 与紧凑断点在 CSS media query 中覆写
  vars["--topbar-h"] = `${tokens.layout.topbarHeight[1440]}px`;
  vars["--left-w"] = `${tokens.layout.leftWidth[1440]}px`;
  vars["--right-w"] = `${tokens.layout.rightWidth[1440]}px`;
  vars["--canvas-min-w"] = `${tokens.layout.canvasMinWidth}px`;
  vars["--compact-right-w"] = `${tokens.layout.compactRightWidth}px`;
  vars["--drawer-w"] = `${tokens.layout.drawerWidth}px`;

  for (const [key, value] of Object.entries(tokens.component)) {
    vars[`--comp-${kebab(key)}`] = typeof value === "number" ? `${value}px` : value;
  }

  return vars;
}

export function applyDesignTokens(
  root: HTMLElement,
  tokens: DesignTokens = designTokens,
): void {
  const vars = tokenCssVariables(tokens);
  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }
}
