import type { BuildingCategory } from "./campusGraph";

/**
 * 长清校区建筑命名的确定性清洗：
 * - 清理 OSM 缺失 name 时生成的“建筑 N”占位名，改为“分区 + 用途”可读中文名；
 * - 为全校高辨识度地标补充短中文名并标记 isPrimaryLandmark；
 * - 极小无名配楼 / 车棚标记 isAuxiliary，移出前台展示池。
 */

export interface BuildingNamingInput {
  id: string;
  name: string;
  named: boolean;
  category: BuildingCategory;
  levels: number;
  areaM2: number;
  centroid: { x: number; y: number };
  buildingTag?: string;
}

export interface BuildingIdentity {
  name: string;
  shortName: string;
  zoneName: string;
  isPrimaryLandmark: boolean;
  isAuxiliary: boolean;
}

const PRIMARY_LANDMARKS: Record<string, string> = {
  图书馆: "图书馆",
  齐鲁工业大学图书馆: "齐鲁图书馆",
  国家重点实验室: "国重实验室",
  实验楼: "实验楼",
  行政楼: "行政楼",
  "3#教学楼": "3#教学楼",
  "2#教学楼": "2#教学楼",
  "1#教学楼": "1#教学楼",
  "1#公共教学楼": "1#公共教学楼",
  "2#公共教学楼": "2#公共教学楼",
  文渊楼C区: "文渊楼",
  "文澜楼A区(G区)": "文澜楼",
  艺体中心: "艺体中心",
  第一食堂: "第一食堂",
  工程训练中心: "工程训练中心",
  机电楼: "机电楼",
};

const CATEGORY_NOUN: Record<BuildingCategory, string> = {
  teaching: "教学楼",
  dormitory: "公寓",
  canteen: "食堂",
  sports: "体育馆",
  library: "图书馆",
  medical: "医疗站",
  other: "综合楼",
};

export function isPlaceholderBuildingName(name: string): boolean {
  return /^建筑\s*\d+$/.test(name.trim());
}

export function campusZoneOf(centroid: { x: number; y: number }): string {
  const ns = centroid.y > 420 ? "北" : centroid.y < -420 ? "南" : "";
  const ew = centroid.x > 480 ? "东" : centroid.x < -650 ? "西" : "中";
  if (!ns && ew === "中") return "中区";
  if (!ns) return `${ew}区`;
  if (ew === "中") return `${ns}区`;
  return `${ew}${ns}区`;
}

function letterSuffix(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

export function assignBuildingIdentities(inputs: readonly BuildingNamingInput[]): BuildingIdentity[] {
  const usedNames = new Set(inputs.filter((item) => item.named).map((item) => item.name));
  const prefixes = new Map<string, number>();
  const nextName = (prefix: string): string => {
    let cursor = prefixes.get(prefix) ?? 0;
    let candidate = `${prefix}${letterSuffix(cursor)}`;
    while (usedNames.has(candidate)) {
      cursor += 1;
      candidate = `${prefix}${letterSuffix(cursor)}`;
    }
    prefixes.set(prefix, cursor + 1);
    usedNames.add(candidate);
    return candidate;
  };
  const unnamedOrder = inputs
    .filter((item) => !item.named)
    .sort(
      (a, b) =>
        a.centroid.x - b.centroid.x ||
        a.centroid.y - b.centroid.y ||
        a.id.localeCompare(b.id),
    );
  const decided = new Map<string, BuildingIdentity>();
  for (const item of unnamedOrder) {
    const zone = campusZoneOf(item.centroid);
    let auxiliary = false;
    let prefix: string;
    if (item.category === "other") {
      if (item.areaM2 < 300) {
        auxiliary = true;
        prefix = `${zone}${item.areaM2 < 120 ? "车棚" : "配楼"}`;
      } else if (item.areaM2 < 1000) {
        auxiliary = true;
        prefix = `${zone}配楼`;
      } else if (item.buildingTag === "commercial") {
        prefix = `${zone}商业服务楼`;
      } else if (item.areaM2 >= 3000) {
        prefix = `${zone}综合楼`;
      } else {
        prefix = `${zone}综合配楼`;
      }
    } else if (item.category === "dormitory" && item.levels >= 3 && item.areaM2 >= 300) {
      prefix = `${zone}公寓`;
    } else if (
      item.category === "teaching" &&
      (item.areaM2 < 200 || item.levels < 3)
    ) {
      auxiliary = true;
      prefix = `${zone}教学配楼`;
    } else {
      prefix = `${zone}${CATEGORY_NOUN[item.category]}`;
    }
    const name = nextName(prefix);
    decided.set(item.id, {
      name,
      shortName: name,
      zoneName: zone,
      isPrimaryLandmark: false,
      isAuxiliary: auxiliary,
    });
  }
  return inputs.map((item) => {
    if (!item.named) {
      return decided.get(item.id)!;
    }
    const landmarkShort = PRIMARY_LANDMARKS[item.name];
    return {
      name: item.name,
      shortName: landmarkShort ?? item.name,
      zoneName: campusZoneOf(item.centroid),
      isPrimaryLandmark: Boolean(landmarkShort),
      isAuxiliary: false,
    };
  });
}
