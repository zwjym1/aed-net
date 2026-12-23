import type {
  AedConstraints,
  AedEdge,
  AedPreset,
  EdgeDirection,
  LockedEdgeConstraint,
  PhysicsPatch,
  WeightOverrides,
} from "../types/aed";

export interface ConstraintCompilerOptions {
  apiKey?: string;
  /** 同步或异步的 LLM 编译器注入；未提供时若有 endpoint 可走 OpenAI 兼容请求。 */
  llmCompiler?: (text: string) => AedConstraints | Promise<AedConstraints>;
  /** OpenAI 兼容 chat/completions 端点；仅在配置 apiKey 时尝试。 */
  endpoint?: string;
  model?: string;
  timeoutMs?: number;
  /** 可选预设上下文：用于把“东侧楼梯”等语义规则解析为真实边 ID。 */
  preset?: AedPreset;
}

const ZONE_ALIASES: Array<[RegExp, string]> = [
  [/教学楼|teaching[_ ]?building/i, "teaching_building"],
  [/操场|playground/i, "playground"],
  [/庭院|大门|门卫|courtyard/i, "courtyard"],
  [/综合体|commercial|门禁/i, "complex"],
  [/社区|小区|老旧社区/i, "community"],
  [/building[_ ]?([123])/i, "building_$1"],
  [/floor[_ ]?([0-4])/i, "floor_$1"],
];

const COUNT_TOKEN = "\\d+|[一二两三四五六七八九十]+";

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

/** 老年慢速模式：步行速度降至 1.0 m/s，楼梯上下行耗时同步按 1.5× 放大。 */
const SLOW_PHYSICS_PATCH: PhysicsPatch = {
  vFlatMps: 1.0,
  tStairUpSec: 24,
  tStairDownSec: 16,
};

const SLOW_MODE_RE = /(老人|老年|老龄|慢速|缓慢|行动不便|拄拐|轮椅|elderly|slow(?:ed)?)/i;

const WEIGHT_KEYWORD_RE =
  /(人多|人员密集|密集|重点|高危|高风险|优先|加权|拥挤|heavy|priority|high[- ]?risk)/i;

const STAIR_BLOCK_PATTERNS: RegExp[] = [
  /(?:封锁|封闭|关闭|禁用|停用|不可用|不可通行|不能通行|锁死|lock(?:ed)?|block(?:ed)?|unavailable)[^，,。；;\n]{0,18}(?:楼梯|stair)/i,
  /(?:楼梯|stair)[^，,。；;\n]{0,18}(?:封锁|封闭|关闭|禁用|停用|不可用|不可通行|不能通行|锁死|lock(?:ed)?|block(?:ed)?|unavailable)/i,
];

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function extractZones(text: string): string[] {
  const zones: string[] = [];
  for (const [pattern, zone] of ZONE_ALIASES) {
    const match = text.match(pattern);
    if (match) {
      zones.push(zone.replace("$1", match[1] ?? ""));
    }
  }
  return unique(zones);
}

function parseCountToken(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) {
    return null;
  }
  if (/^\d+$/.test(trimmed)) {
    const value = Number.parseInt(trimmed, 10);
    return Number.isFinite(value) ? value : null;
  }
  if (trimmed === "十") {
    return 10;
  }
  if (trimmed.includes("十")) {
    const [tensPart, onesPart] = trimmed.split("十");
    const tens = tensPart === "" ? 1 : CN_DIGITS[tensPart];
    const ones = onesPart === "" ? 0 : CN_DIGITS[onesPart];
    if (tens === undefined || ones === undefined) {
      return null;
    }
    return tens * 10 + ones;
  }
  if (trimmed.length === 1) {
    return CN_DIGITS[trimmed] ?? null;
  }
  return null;
}

function budgetPatterns(): RegExp[] {
  return [
    new RegExp(`(?:预算|budget)\\s*[:：=]?\\s*(${COUNT_TOKEN})\\s*(?:台|个|处|k|K)?`, "i"),
    new RegExp(`(?:最多|至多|不超过)\\s*(${COUNT_TOKEN})\\s*(?:台|个|处)`, "i"),
    new RegExp(
      `(?:放|布置|部署|配置|安装|设置|配|买|新增|投放)\\s*(${COUNT_TOKEN})\\s*(?:台|个|处)`,
      "i",
    ),
    /[kK]\s*[=＝:：]\s*(\d+)/,
    new RegExp(`(${COUNT_TOKEN})\\s*(?:台|个|处)`, "i"),
  ];
}

function extractBudgetK(text: string): number {
  for (const pattern of budgetPatterns()) {
    const match = text.match(pattern);
    if (!match) {
      continue;
    }
    const value = parseCountToken(match[1]);
    if (value !== null && Number.isFinite(value) && value >= 0) {
      return value;
    }
  }
  return 2;
}

export interface ConstraintIntentFlags {
  budget: boolean;
  stairBlock: boolean;
  weight: boolean;
  slow: boolean;
  priorityZone: boolean;
  allowedZone: boolean;
  excludedNodes: boolean;
  requiredNodes: boolean;
  targetCoverage: boolean;
  maxResponse: boolean;
}

/** 判断输入文本是否命中任一可执行约束意图，用于拒绝纯乱码输入。 */
export function detectConstraintIntents(text: string): ConstraintIntentFlags {
  return {
    budget: budgetPatterns().some((pattern) => pattern.test(text)),
    stairBlock: STAIR_BLOCK_PATTERNS.some((pattern) => pattern.test(text)),
    weight: Object.keys(extractWeightOverrides(text)).length > 0,
    slow: SLOW_MODE_RE.test(text),
    priorityZone: extractZonesFromClauses(text, /(?:优先|重点|prefer|priority)/i).length > 0,
    allowedZone: extractZonesFromClauses(
      text,
      /(?:只能|仅限|限制在|允许放置|allowed?|only)/i,
    ).length > 0,
    excludedNodes: extractNodeList(text, /(?:排除|不要|禁用|exclude)/i).length > 0,
    requiredNodes: extractNodeList(text, /(?:必须|保留|包含|require|must)/i).length > 0,
    targetCoverage: extractTargetCoveragePct(text) !== null,
    maxResponse: extractMaxResponseSec(text) !== null,
  };
}

export function hasRecognizedConstraintIntent(text: string): boolean {
  return Object.values(detectConstraintIntents(text)).some(Boolean);
}

function extractTargetCoveragePct(text: string): number | null {
  const patterns = [
    /(?:覆盖率|覆盖|coverage)[^\d]{0,12}(\d+(?:\.\d+)?)\s*%/i,
    /(\d+(?:\.\d+)?)\s*%\s*(?:的)?(?:覆盖率|覆盖|coverage)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const value = Number.parseFloat(match[1]);
      if (Number.isFinite(value)) {
        return value;
      }
    }
  }
  return null;
}

function extractMaxResponseSec(text: string): number | null {
  const match = text.match(
    /(?:响应时间|响应|黄金时间|response|golden)[^\d]{0,12}(\d+(?:\.\d+)?)\s*(?:秒|s|sec)?/i,
  );
  if (!match) {
    return null;
  }
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
}

function extractNodeList(text: string, keyword: RegExp): string[] {
  const ids: string[] = [];
  for (const clause of text.split(/[，,。；;\n]/)) {
    const match = clause.match(keyword);
    if (!match) {
      continue;
    }
    const segment = clause.slice((match.index ?? 0) + match[0].length);
    ids.push(...(segment.match(/[A-Za-z]+_[A-Za-z0-9_]+/g) ?? []));
  }
  return unique(ids);
}

function extractZonesFromClauses(text: string, keyword: RegExp): string[] {
  const zones: string[] = [];
  for (const clause of text.split(/[，,。；;\n]/)) {
    if (keyword.test(clause)) {
      zones.push(...extractZones(clause));
    }
  }
  return unique(zones);
}

function zoneForToken(token: string): string | null {
  for (const [pattern, zone] of ZONE_ALIASES) {
    const match = token.match(pattern);
    if (match) {
      return zone.replace("$1", match[1] ?? "");
    }
  }
  return null;
}

function extractWeightOverrides(text: string): WeightOverrides {
  const overrides: WeightOverrides = {};
  for (const clause of text.split(/[，,。；;\n]/)) {
    if (!WEIGHT_KEYWORD_RE.test(clause)) {
      continue;
    }
    for (const [pattern, zone] of ZONE_ALIASES) {
      const match = clause.match(pattern);
      if (!match) {
        continue;
      }
      const resolved = zone.replace("$1", match[1] ?? "");
      overrides[resolved] = Math.max(overrides[resolved] ?? 1, 2);
    }
  }

  const explicit =
    /(操场|教学楼|庭院|综合体|社区|小区|building[_ ]?[123]|floor[_ ]?[0-4])[^，,。；;\n]{0,12}(?:权重|加权|系数|倍率)\s*[×xX*]?\s*(\d+(?:\.\d+)?)\s*倍?/i;
  const explicitMatch = text.match(explicit);
  if (explicitMatch) {
    const zone = zoneForToken(explicitMatch[1]);
    const value = Number.parseFloat(explicitMatch[2]);
    if (zone && Number.isFinite(value) && value > 0) {
      overrides[zone] = value;
    }
  }

  return overrides;
}

function detectDirection(text: string): EdgeDirection | null {
  if (/东侧|东边|东面|东楼梯|东段|east/i.test(text)) {
    return "east";
  }
  if (/西侧|西边|西面|西楼梯|西段|west/i.test(text)) {
    return "west";
  }
  if (/北侧|北边|北面|北楼梯|北段|north/i.test(text)) {
    return "north";
  }
  if (/南侧|南边|南面|南楼梯|南段|south/i.test(text)) {
    return "south";
  }
  return null;
}

function resolveStairEdges(preset: AedPreset, direction: EdgeDirection | null): AedEdge[] {
  const nodeById = new Map(preset.nodes.map((node) => [node.nodeId, node]));
  const stairEdges = preset.edges.filter(
    (edge) => edge.kind === "stair_up" || edge.kind === "stair_down",
  );
  if (direction === null) {
    return stairEdges;
  }
  const useX = direction === "east" || direction === "west";
  const coords: number[] = [];
  for (const edge of stairEdges) {
    const src = nodeById.get(edge.src);
    if (src) {
      coords.push(useX ? src.x : src.y);
    }
  }
  if (coords.length === 0) {
    return [];
  }
  const extreme =
    direction === "east" || direction === "south"
      ? Math.max(...coords)
      : Math.min(...coords);
  return stairEdges.filter((edge) => {
    const src = nodeById.get(edge.src);
    if (!src) {
      return false;
    }
    const coord = useX ? src.x : src.y;
    return Math.abs(coord - extreme) < 1e-6;
  });
}

function extractLockedEdges(text: string, preset?: AedPreset): LockedEdgeConstraint[] {
  const rules: LockedEdgeConstraint[] = [];
  const seen = new Set<string>();
  const pushRule = (rule: LockedEdgeConstraint): void => {
    if (seen.has(rule.edgeId)) {
      return;
    }
    seen.add(rule.edgeId);
    rules.push(rule);
  };

  for (const clause of text.split(/[，,。；;\n]/)) {
    const trimmed = clause.trim();
    if (!trimmed || !STAIR_BLOCK_PATTERNS.some((pattern) => pattern.test(trimmed))) {
      continue;
    }
    const direction = detectDirection(trimmed) ?? detectDirection(text);
    if (preset) {
      const matched = resolveStairEdges(preset, direction);
      if (matched.length > 0) {
        for (const edge of matched) {
          pushRule({
            edgeId: `${edge.src}->${edge.dst}:${edge.kind}`,
            src: edge.src,
            dst: edge.dst,
            kind: edge.kind,
            direction,
            reason: trimmed,
          });
        }
        continue;
      }
    }
    pushRule({
      edgeId: direction ? `stair:${direction}` : "stair:all",
      src: null,
      dst: null,
      kind: "stair",
      direction,
      reason: trimmed,
    });
  }

  return rules;
}

export function compileConstraintsLocal(
  text: string,
  options: Pick<ConstraintCompilerOptions, "preset"> = {},
): AedConstraints {
  const weightOverrides = extractWeightOverrides(text);
  const priorityZones = unique([
    ...extractZonesFromClauses(text, /(?:优先|重点|prefer|priority)/i),
    ...Object.keys(weightOverrides),
  ]);
  const allowedZones = extractZonesFromClauses(
    text,
    /(?:只能|仅限|限制在|允许放置|allowed?|only)/i,
  );
  const physicsPatch: PhysicsPatch = SLOW_MODE_RE.test(text)
    ? { ...SLOW_PHYSICS_PATCH }
    : {};

  return {
    budgetK: extractBudgetK(text),
    lockedEdges: extractLockedEdges(text, options.preset),
    weightOverrides,
    physicsPatch,
    fallbackUsed: true,
    targetCoveragePct: extractTargetCoveragePct(text),
    maxResponseSec: extractMaxResponseSec(text),
    priorityZones,
    allowedZones,
    excludedNodeIds: extractNodeList(text, /(?:排除|不要|禁用|exclude)/i),
    requiredNodeIds: extractNodeList(text, /(?:必须|保留|包含|require|must)/i),
    rawText: text,
    compiler: "regex_fallback",
  };
}

function normalizeCompiled(
  text: string,
  compiled: Partial<AedConstraints> | null | undefined,
  options: ConstraintCompilerOptions,
): AedConstraints {
  const local = compileConstraintsLocal(text, { preset: options.preset });
  if (!compiled || typeof compiled !== "object") {
    return local;
  }

  const budgetK =
    typeof compiled.budgetK === "number" &&
    Number.isFinite(compiled.budgetK) &&
    compiled.budgetK >= 0
      ? Math.floor(compiled.budgetK)
      : local.budgetK;

  return {
    budgetK,
    lockedEdges: Array.isArray(compiled.lockedEdges)
      ? compiled.lockedEdges
      : local.lockedEdges,
    weightOverrides: isRecord(compiled.weightOverrides)
      ? (compiled.weightOverrides as WeightOverrides)
      : local.weightOverrides,
    physicsPatch: isRecord(compiled.physicsPatch)
      ? (compiled.physicsPatch as PhysicsPatch)
      : local.physicsPatch,
    fallbackUsed: false,
    targetCoveragePct:
      typeof compiled.targetCoveragePct === "number" || compiled.targetCoveragePct === null
        ? (compiled.targetCoveragePct ?? null)
        : local.targetCoveragePct,
    maxResponseSec:
      typeof compiled.maxResponseSec === "number" || compiled.maxResponseSec === null
        ? (compiled.maxResponseSec ?? null)
        : local.maxResponseSec,
    priorityZones: Array.isArray(compiled.priorityZones)
      ? compiled.priorityZones.filter((zone): zone is string => typeof zone === "string")
      : local.priorityZones,
    allowedZones: Array.isArray(compiled.allowedZones)
      ? compiled.allowedZones.filter((zone): zone is string => typeof zone === "string")
      : local.allowedZones,
    excludedNodeIds: Array.isArray(compiled.excludedNodeIds)
      ? compiled.excludedNodeIds.filter((id): id is string => typeof id === "string")
      : local.excludedNodeIds,
    requiredNodeIds: Array.isArray(compiled.requiredNodeIds)
      ? compiled.requiredNodeIds.filter((id): id is string => typeof id === "string")
      : local.requiredNodeIds,
    rawText: text,
    compiler: "llm",
  };
}

async function requestLlmConstraints(
  text: string,
  options: ConstraintCompilerOptions,
): Promise<Partial<AedConstraints>> {
  if (typeof fetch !== "function") {
    throw new Error("fetch is unavailable in this environment");
  }
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timeout = setTimeout(() => controller?.abort(), options.timeoutMs ?? 8000);
  try {
    const response = await fetch(options.endpoint as string, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey ?? ""}`,
      },
      body: JSON.stringify({
        model: options.model ?? "gpt-4o-mini",
        temperature: 0,
        messages: [
          {
            role: "system",
            content:
              "You compile Chinese natural-language AED deployment constraints into strict JSON with keys budgetK, lockedEdges, weightOverrides, physicsPatch, fallbackUsed. Reply with JSON only.",
          },
          { role: "user", content: text },
        ],
      }),
      signal: controller?.signal ?? undefined,
    });
    if (!response.ok) {
      throw new Error(`LLM request failed: ${response.status}`);
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") {
      throw new Error("LLM response missing content");
    }
    const cleaned = content
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "");
    const parsed: unknown = JSON.parse(cleaned);
    if (!isRecord(parsed)) {
      throw new Error("LLM response is not a JSON object");
    }
    return parsed as Partial<AedConstraints>;
  } finally {
    clearTimeout(timeout);
  }
}

/** 同步编译：有 apiKey + 同步 llmCompiler 时走 LLM，否则/失败时走零 Key 正则降级。 */
export function compileConstraints(
  text: string,
  options: ConstraintCompilerOptions = {},
): AedConstraints {
  if (options.apiKey && options.llmCompiler) {
    try {
      const compiled = options.llmCompiler(text);
      if (isPromiseLike(compiled)) {
        return compileConstraintsLocal(text, { preset: options.preset });
      }
      return normalizeCompiled(text, compiled, options);
    } catch {
      return compileConstraintsLocal(text, { preset: options.preset });
    }
  }
  return compileConstraintsLocal(text, { preset: options.preset });
}

/** 异步编译：支持异步 llmCompiler 或 OpenAI 兼容请求，失败统一回落本地正则。 */
export async function compileConstraintsAsync(
  text: string,
  options: ConstraintCompilerOptions = {},
): Promise<AedConstraints> {
  if (!options.apiKey) {
    return compileConstraintsLocal(text, { preset: options.preset });
  }
  try {
    if (options.llmCompiler) {
      const compiled = await options.llmCompiler(text);
      return normalizeCompiled(text, compiled, options);
    }
    if (options.endpoint) {
      const compiled = await requestLlmConstraints(text, options);
      return normalizeCompiled(text, compiled, options);
    }
  } catch {
    return compileConstraintsLocal(text, { preset: options.preset });
  }
  return compileConstraintsLocal(text, { preset: options.preset });
}
