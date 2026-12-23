import type { AedEdge, AedNode, AedPreset, PhysicsConfig } from "../types/aed";

/** 导入内容上限（字符数 / 文件字节数），防止超大文件拖垮求解器。 */
export const MAX_SCENE_IMPORT_CHARS = 1_000_000;

export type SceneImportResult =
  | { ok: true; preset: AedPreset; physics: PhysicsConfig }
  | { ok: false; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function show(value: unknown): string {
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value === "string") {
    return `"${value}"`;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

const PHYSICS_KEYS: ReadonlyArray<keyof PhysicsConfig> = [
  "vFlatMps",
  "tStairUpSec",
  "tStairDownSec",
  "tPrepSec",
  "tGoldenSec",
  "rPlanar2dM",
  "mcTrials",
  "mcSeed",
];

function validatePhysics(
  raw: unknown,
  basePhysics: PhysicsConfig,
  errors: string[],
): PhysicsConfig {
  const physics: PhysicsConfig = { ...basePhysics };
  if (raw === undefined) {
    return physics;
  }
  if (!isRecord(raw)) {
    errors.push(`physicsConfig 必须是对象（收到 ${show(raw)}）`);
    return physics;
  }

  for (const key of Object.keys(raw)) {
    if (!PHYSICS_KEYS.includes(key as keyof PhysicsConfig)) {
      errors.push(`physicsConfig.${key} 不是可识别的物理参数`);
    }
  }

  const checkNumber = (
    key: keyof PhysicsConfig,
    rule: (value: number) => boolean,
    expectation: string,
  ): void => {
    const value = raw[key];
    if (value === undefined) {
      return;
    }
    if (!isFiniteNumber(value) || !rule(value)) {
      errors.push(`physicsConfig.${key} ${expectation}（收到 ${show(value)}）`);
      return;
    }
    physics[key] = value;
  };

  checkNumber("vFlatMps", (value) => value > 0, "必须为正数");
  checkNumber("tStairUpSec", (value) => value > 0, "必须为正数");
  checkNumber("tStairDownSec", (value) => value > 0, "必须为正数");
  checkNumber("tPrepSec", (value) => value >= 0, "必须为非负数");
  checkNumber("tGoldenSec", (value) => value > 0, "必须为正数");
  checkNumber("rPlanar2dM", (value) => value > 0, "必须为正数");
  checkNumber("mcTrials", (value) => Number.isInteger(value) && value >= 1, "必须是 ≥ 1 的整数");
  checkNumber("mcSeed", (value) => Number.isInteger(value), "必须是整数");

  return physics;
}

export function validateSceneText(
  text: string,
  basePhysics: PhysicsConfig,
): SceneImportResult {
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, errors: ["导入内容为空 · 请选择 JSON 文件或粘贴 JSON 文本"] };
  }
  if (text.length > MAX_SCENE_IMPORT_CHARS) {
    return {
      ok: false,
      errors: [
        `导入内容过大：${text.length} 字符，超过上限 ${MAX_SCENE_IMPORT_CHARS} 字符`,
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, errors: [`JSON 解析失败：${message}`] };
  }

  return validateSceneObject(parsed, basePhysics);
}

export function validateSceneObject(
  raw: unknown,
  basePhysics: PhysicsConfig,
): SceneImportResult {
  if (!isRecord(raw)) {
    return { ok: false, errors: [`根节点必须是 JSON 对象（收到 ${show(raw)}）`] };
  }

  const errors: string[] = [];

  let presetId = "custom_scene";
  if (raw.presetId !== undefined) {
    if (typeof raw.presetId !== "string" || raw.presetId.trim().length === 0) {
      errors.push(`presetId 必须是非空字符串（收到 ${show(raw.presetId)}）`);
    } else {
      presetId = raw.presetId.trim();
    }
  }

  let name = "自定义场景";
  if (raw.name !== undefined) {
    if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
      errors.push(`name 必须是非空字符串（收到 ${show(raw.name)}）`);
    } else {
      name = raw.name.trim();
    }
  }

  // ---- nodes ----
  const nodes: AedNode[] = [];
  const rawNodeIds = new Set<string>();
  const validNodeById = new Map<string, AedNode>();
  const firstIndexById = new Map<string, number>();
  let nodesStructurallyValid = false;

  if (raw.nodes === undefined) {
    errors.push(`缺少字段 "nodes"（应为非空数组）`);
  } else if (!Array.isArray(raw.nodes)) {
    errors.push(`nodes 必须是数组（收到 ${show(raw.nodes)}）`);
  } else if (raw.nodes.length === 0) {
    errors.push(`nodes 不能为空（至少需要 1 个节点）`);
  } else {
    let allNodesOk = true;
    raw.nodes.forEach((item, index) => {
      const pos = `nodes[${index}]（第 ${index + 1} 个节点）`;
      if (!isRecord(item)) {
        errors.push(`${pos} 必须是对象（收到 ${show(item)}）`);
        allNodesOk = false;
        return;
      }
      let ok = true;

      const nodeId = item.nodeId;
      if (typeof nodeId !== "string" || nodeId.trim().length === 0) {
        errors.push(`${pos}.nodeId 必须是非空字符串（收到 ${show(nodeId)}）`);
        ok = false;
      } else if (rawNodeIds.has(nodeId)) {
        errors.push(
          `节点 ID 重复：${nodeId}（第 ${(firstIndexById.get(nodeId) ?? index) + 1} 个与第 ${index + 1} 个节点）`,
        );
        ok = false;
      } else {
        rawNodeIds.add(nodeId);
        firstIndexById.set(nodeId, index);
      }

      const x = item.x;
      if (!isFiniteNumber(x)) {
        errors.push(`${pos}.x 必须是有限数值（收到 ${show(x)}）`);
        ok = false;
      }
      const y = item.y;
      if (!isFiniteNumber(y)) {
        errors.push(`${pos}.y 必须是有限数值（收到 ${show(y)}）`);
        ok = false;
      }
      const z = item.z;
      if (!isFiniteNumber(z) || !Number.isInteger(z)) {
        errors.push(`${pos}.z 必须是整数（收到 ${show(z)}）`);
        ok = false;
      }
      const weight = item.weight;
      if (!isFiniteNumber(weight) || weight <= 0) {
        errors.push(`${pos}.weight 必须为正数（收到 ${show(weight)}）`);
        ok = false;
      }
      const zone = item.zone;
      if (typeof zone !== "string" || zone.trim().length === 0) {
        errors.push(`${pos}.zone 必须是非空字符串（收到 ${show(zone)}）`);
        ok = false;
      }
      const canPlace = item.canPlace;
      if (typeof canPlace !== "boolean") {
        errors.push(`${pos}.canPlace 必须是布尔值（收到 ${show(canPlace)}）`);
        ok = false;
      }

      if (ok) {
        const node: AedNode = {
          nodeId: nodeId as string,
          x: x as number,
          y: y as number,
          z: z as number,
          weight: weight as number,
          zone: zone as string,
          canPlace: canPlace as boolean,
        };
        nodes.push(node);
        validNodeById.set(node.nodeId, node);
      } else {
        allNodesOk = false;
      }
    });
    nodesStructurallyValid = allNodesOk;
  }

  // ---- edges ----
  const edges: AedEdge[] = [];
  let edgesStructurallyValid = false;
  if (raw.edges === undefined) {
    errors.push(`缺少字段 "edges"（应为数组，可为空）`);
  } else if (!Array.isArray(raw.edges)) {
    errors.push(`edges 必须是数组（收到 ${show(raw.edges)}）`);
  } else {
    let allEdgesOk = true;
    raw.edges.forEach((item, index) => {
      const pos = `第 ${index + 1} 条边（edges[${index}]）`;
      if (!isRecord(item)) {
        errors.push(`${pos} 必须是对象（收到 ${show(item)}）`);
        allEdgesOk = false;
        return;
      }
      let ok = true;

      for (const key of ["src", "dst"] as const) {
        const value = item[key];
        if (typeof value !== "string" || value.trim().length === 0) {
          errors.push(`${pos} 的 ${key} 必须是非空字符串（收到 ${show(value)}）`);
          ok = false;
        } else if (!rawNodeIds.has(value)) {
          errors.push(`${pos} 引用了不存在的节点 ${value}（${key}）`);
          ok = false;
        }
      }

      const costSec = item.costSec;
      if (!isFiniteNumber(costSec) || costSec <= 0) {
        errors.push(`${pos} 的 costSec 必须为正数（收到 ${show(costSec)}）`);
        ok = false;
      }
      const kind = item.kind;
      if (typeof kind !== "string" || kind.trim().length === 0) {
        errors.push(`${pos} 的 kind 必须是非空字符串（收到 ${show(kind)}）`);
        ok = false;
      }

      if (ok) {
        edges.push({
          src: item.src as string,
          dst: item.dst as string,
          costSec: costSec as number,
          kind: kind as string,
        });
      } else {
        allEdgesOk = false;
      }
    });
    edgesStructurallyValid = allEdgesOk;
  }

  // ---- candidateNodeIds ----
  const candidateNodeIds: string[] = [];
  let candidatesStructurallyValid = false;
  if (raw.candidateNodeIds === undefined) {
    errors.push(`缺少字段 "candidateNodeIds"（应为非空数组）`);
  } else if (!Array.isArray(raw.candidateNodeIds)) {
    errors.push(`candidateNodeIds 必须是数组（收到 ${show(raw.candidateNodeIds)}）`);
  } else if (raw.candidateNodeIds.length === 0) {
    errors.push(`candidateNodeIds 不能为空（至少需要 1 个候选点）`);
  } else {
    let allCandidatesOk = true;
    const seen = new Set<string>();
    raw.candidateNodeIds.forEach((value, index) => {
      const pos = `candidateNodeIds[${index}]`;
      if (typeof value !== "string" || value.trim().length === 0) {
        errors.push(`${pos} 必须是非空字符串（收到 ${show(value)}）`);
        allCandidatesOk = false;
        return;
      }
      if (seen.has(value)) {
        errors.push(`${pos} 重复：${value}`);
        allCandidatesOk = false;
        return;
      }
      seen.add(value);
      if (!rawNodeIds.has(value)) {
        errors.push(`${pos} 引用了不存在的节点 ${value}`);
        allCandidatesOk = false;
        return;
      }
      const node = validNodeById.get(value);
      if (node && !node.canPlace) {
        errors.push(`${pos} 的节点 ${value} 不是可放置节点（canPlace=false）`);
        allCandidatesOk = false;
        return;
      }
      candidateNodeIds.push(value);
    });
    candidatesStructurallyValid = allCandidatesOk && candidateNodeIds.length > 0;
  }

  // ---- budgetK ----
  const budgetRaw = raw.budgetK;
  if (budgetRaw === undefined) {
    errors.push(`缺少字段 "budgetK"（应为 ≥ 1 的整数）`);
  } else if (
    typeof budgetRaw !== "number" ||
    !Number.isInteger(budgetRaw) ||
    budgetRaw < 1
  ) {
    errors.push(`budgetK 必须是 ≥ 1 的整数（收到 ${show(budgetRaw)}）`);
  } else if (
    Array.isArray(raw.candidateNodeIds) &&
    raw.candidateNodeIds.length > 0 &&
    budgetRaw > raw.candidateNodeIds.length
  ) {
    errors.push(
      `budgetK 不能超过候选点数量（K=${budgetRaw} > 候选点 ${raw.candidateNodeIds.length} 个）`,
    );
  }

  // ---- baselineAeds ----
  const baselineAeds: string[] = [];
  if (raw.baselineAeds === undefined) {
    errors.push(`缺少字段 "baselineAeds"（应为字符串数组）`);
  } else if (!Array.isArray(raw.baselineAeds)) {
    errors.push(`baselineAeds 必须是数组（收到 ${show(raw.baselineAeds)}）`);
  } else {
    const seenBaseline = new Set<string>();
    raw.baselineAeds.forEach((value, index) => {
      const pos = `baselineAeds[${index}]`;
      if (typeof value !== "string" || value.trim().length === 0) {
        errors.push(`${pos} 必须是非空字符串（收到 ${show(value)}）`);
        return;
      }
      if (seenBaseline.has(value)) {
        errors.push(`${pos} 重复：${value}`);
        return;
      }
      seenBaseline.add(value);
      if (!rawNodeIds.has(value)) {
        errors.push(`${pos} 引用了不存在的节点 ${value}`);
        return;
      }
      baselineAeds.push(value);
    });
  }

  // ---- physicsConfig（可选覆盖） ----
  const physics = validatePhysics(raw.physicsConfig, basePhysics, errors);

  // ---- 连通性（所有节点与候选点必须互相可达） ----
  if (nodesStructurallyValid && edgesStructurallyValid && candidatesStructurallyValid) {
    const adjacency = new Map<string, string[]>();
    const reverseAdjacency = new Map<string, string[]>();
    for (const node of nodes) {
      adjacency.set(node.nodeId, []);
      reverseAdjacency.set(node.nodeId, []);
    }
    for (const edge of edges) {
      adjacency.get(edge.src)?.push(edge.dst);
      reverseAdjacency.get(edge.dst)?.push(edge.src);
    }

    const undirected = new Map<string, string[]>();
    for (const node of nodes) {
      undirected.set(node.nodeId, []);
    }
    for (const edge of edges) {
      undirected.get(edge.src)?.push(edge.dst);
      undirected.get(edge.dst)?.push(edge.src);
    }

    const startId = candidateNodeIds[0] ?? nodes[0].nodeId;
    const visited = new Set<string>([startId]);
    const queue: string[] = [startId];
    while (queue.length > 0) {
      const current = queue.shift() as string;
      for (const next of undirected.get(current) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    const unreachable = nodes
      .map((node) => node.nodeId)
      .filter((nodeId) => !visited.has(nodeId));
    if (unreachable.length > 0) {
      const listed = unreachable.slice(0, 5).join("、");
      const suffix = unreachable.length > 5 ? ` 等 ${unreachable.length} 个节点` : "";
      errors.push(`图不连通：节点 ${listed}${suffix} 不可达（与候选点不在同一连通分量）`);
    } else {
      // 有向往返可达性：节点既要能被候选点到达，也要能到达候选点
      const reachableFromCandidates = new Set<string>(candidateNodeIds);
      const forwardQueue = [...candidateNodeIds];
      while (forwardQueue.length > 0) {
        const current = forwardQueue.shift() as string;
        for (const next of adjacency.get(current) ?? []) {
          if (!reachableFromCandidates.has(next)) {
            reachableFromCandidates.add(next);
            forwardQueue.push(next);
          }
        }
      }
      const canReachCandidates = new Set<string>(candidateNodeIds);
      const backwardQueue = [...candidateNodeIds];
      while (backwardQueue.length > 0) {
        const current = backwardQueue.shift() as string;
        for (const next of reverseAdjacency.get(current) ?? []) {
          if (!canReachCandidates.has(next)) {
            canReachCandidates.add(next);
            backwardQueue.push(next);
          }
        }
      }
      const noRoundtrip = nodes
        .map((node) => node.nodeId)
        .filter(
          (nodeId) => !reachableFromCandidates.has(nodeId) || !canReachCandidates.has(nodeId),
        );
      if (noRoundtrip.length > 0) {
        const listed = noRoundtrip.slice(0, 5).join("、");
        const suffix = noRoundtrip.length > 5 ? ` 等 ${noRoundtrip.length} 个节点` : "";
        errors.push(`图不连通：节点 ${listed}${suffix} 无法与候选点形成往返路径（有向边不可逆）`);
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const preset: AedPreset = {
    presetId,
    name,
    budgetK: raw.budgetK as number,
    baselineAeds,
    nodes,
    edges,
    candidateNodeIds,
  };

  return { ok: true, preset, physics };
}
