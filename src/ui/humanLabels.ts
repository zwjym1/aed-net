import type { AedNode, AedPreset } from "../types/aed";
import type { StoryPoint } from "./storyModel";

export interface PresetDisplay {
  title: string;
  subtitle: string;
}

const PRESET_COPY: Record<string, PresetDisplay> = {
  preset_1: { title: "围墙校园", subtitle: "教学楼+围墙操场" },
  preset_2: { title: "无电梯老小区", subtitle: "无电梯老旧社区" },
  preset_3: { title: "晚间锁门综合体", subtitle: "晚间门禁综合体" },
};

export function presetDisplay(preset: AedPreset): PresetDisplay {
  return PRESET_COPY[preset.presetId] ?? { title: preset.name, subtitle: preset.presetId };
}

function xSegmentLabel(x: number): string {
  if (x <= 0.5) return "西端";
  if (x >= 119.5) return "东端";
  if (x < 40) return "西段";
  if (x < 65) return "西中";
  if (x < 85) return "中部";
  if (x < 110) return "东中";
  return "东段";
}

/**
 * 把内部节点 ID 翻译成人能一眼看懂的位置描述。
 * 只用于展示层；未识别的自定义场景退回原始 nodeId。
 */
export function humanNodeLabel(preset: AedPreset, nodeId: string): string {
  const node: AedNode | undefined = preset.nodes.find((item) => item.nodeId === nodeId);
  if (!node) {
    return nodeId;
  }
  const zone = node.zone;

  if (/teaching/i.test(zone)) {
    if (node.x <= 0.5) return `教学楼 ${node.z} 层西侧楼梯口`;
    if (node.x >= 149.5) return `教学楼 ${node.z} 层楼梯口`;
    const pos =
      node.x < 40 ? "西段" : node.x < 65 ? "西中" : node.x < 85 ? "中部" : node.x < 110 ? "东中" : "东段";
    return `教学楼 ${node.z} 层${pos}`;
  }

  if (/playground/i.test(zone)) {
    if (Math.abs(node.x - 60) <= 1 && Math.abs(node.y - 55) <= 1) {
      return "操场入口";
    }
    if (node.y <= 60) return "操场北侧";
    if (node.y <= 105) return "操场中部";
    return "操场南侧";
  }

  if (/courtyard/i.test(zone)) {
    return "小区大门";
  }

  const buildingMatch = zone.match(/building[_-]?(\d+)/i);
  if (buildingMatch) {
    const pos = node.y < -1 ? "南侧" : node.y > 1 ? "北侧" : "中部";
    return `${buildingMatch[1]} 号楼 ${node.z} 层${pos}`;
  }

  if (/^floor[_-]?\d+/i.test(zone) || /complex/i.test(zone)) {
    return `综合体 ${node.z} 层${xSegmentLabel(node.x)}`;
  }

  return nodeId;
}

/** 首屏展示用的百分比：整数去掉小数（100%），其余保留两位（51.53%）。 */
export function formatStoryPct(value: number): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  const rounded = Math.round(value * 100) / 100;
  if (Number.isInteger(rounded)) {
    return `${rounded}%`;
  }
  return `${rounded.toFixed(2)}%`;
}

/** 每个内置场景在首屏展示的楼层：综合体展示 2 层（基线全红，重排后成片转青）。 */
export function storyFloorForPreset(preset: AedPreset): number {
  const floors = [...new Set(preset.nodes.map((node) => node.z))].sort((a, b) => a - b);
  if (preset.presetId === "preset_3" && floors.includes(2)) {
    return 2;
  }
  return floors.includes(1) ? 1 : floors[0] ?? 1;
}

/** 首屏默认红点位置：预设 1 保持 4 分 12 秒（教学楼东出口通道）。 */
export function storyDefaultPointForPreset(preset: AedPreset): StoryPoint {
  if (preset.presetId === "preset_1") {
    return { x: 150, y: 11.71 };
  }
  if (preset.presetId === "preset_2") {
    return { x: 90, y: 0 };
  }
  if (preset.presetId === "preset_3") {
    return { x: 0, y: 0 };
  }
  const first = preset.nodes.find((node) => node.z === storyFloorForPreset(preset)) ?? preset.nodes[0];
  return first ? { x: first.x, y: first.y } : { x: 0, y: 0 };
}
