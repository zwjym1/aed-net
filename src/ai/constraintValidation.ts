import type { AedConstraints, AedPreset } from "../types/aed";
import { hasRecognizedConstraintIntent } from "./constraintCompiler";

export const MAX_CONSTRAINT_INPUT_CHARS = 200;
export const MIN_BUDGET_K = 1;

export type ConstraintRequestKind = "clear" | "applied" | "rejected";
export type ConstraintTone = "idle" | "live" | "ok" | "error";

export interface ConstraintDraftValidation {
  ok: boolean;
  text: string;
  message: string;
}

export interface ConstraintRequestResult {
  kind: ConstraintRequestKind;
  constraints: AedConstraints | null;
  message: string;
  tone: ConstraintTone;
  inputInvalid: boolean;
  budgetAdjusted: boolean;
  requestedBudgetK: number | null;
  effectiveBudgetK: number | null;
}

/** 提交前的文本级校验：长度、空输入与乱码意图识别。 */
export function validateConstraintDraft(rawText: string): ConstraintDraftValidation {
  const text = rawText.trim();
  if (text.length === 0) {
    return { ok: true, text, message: "" };
  }
  if (text.length > MAX_CONSTRAINT_INPUT_CHARS) {
    return {
      ok: false,
      text,
      message: `输入过长（${text.length} 字，上限 ${MAX_CONSTRAINT_INPUT_CHARS} 字）· 已忽略`,
    };
  }
  if (!hasRecognizedConstraintIntent(text)) {
    return {
      ok: false,
      text,
      message: "未识别到约束规则 · 已保持当前场景",
    };
  }
  return { ok: true, text, message: "" };
}

/** 编译结果校验：拒绝非法 K，超过候选点数的 K 截断到候选上限并明确回报。 */
export function finalizeCompiledConstraints(
  text: string,
  compiled: AedConstraints,
  preset: AedPreset,
): ConstraintRequestResult {
  const candidateCount = preset.candidateNodeIds.length;
  if (!Number.isFinite(compiled.budgetK) || compiled.budgetK < MIN_BUDGET_K) {
    return {
      kind: "rejected",
      constraints: null,
      message: `K 必须 ≥ ${MIN_BUDGET_K}（收到 K=${compiled.budgetK}）· 已保持当前场景`,
      tone: "error",
      inputInvalid: true,
      budgetAdjusted: false,
      requestedBudgetK: compiled.budgetK,
      effectiveBudgetK: null,
    };
  }

  const requestedK = Math.floor(compiled.budgetK);
  const budgetAdjusted = requestedK > candidateCount;
  const effectiveK = budgetAdjusted ? candidateCount : requestedK;
  const constraints: AedConstraints =
    effectiveK === compiled.budgetK ? compiled : { ...compiled, budgetK: effectiveK };

  const fallback = constraints.fallbackUsed || constraints.compiler === "regex_fallback";
  const parts: string[] = [];
  if (budgetAdjusted) {
    parts.push(`K ${requestedK}→${effectiveK}（候选上限）`);
  } else {
    parts.push(`K=${effectiveK}`);
  }
  if (constraints.lockedEdges.length > 0) {
    parts.push(`封锁${constraints.lockedEdges.length}边`);
  }
  const weightedZones = Object.keys(constraints.weightOverrides).length;
  if (weightedZones > 0) {
    parts.push(`加权${weightedZones}区`);
  }
  if (Object.keys(constraints.physicsPatch).length > 0) {
    parts.push("慢速");
  }

  return {
    kind: "applied",
    constraints,
    message: `${fallback ? "本地正则降级" : "LLM 编译"}·${parts.join("·")}`,
    tone: fallback ? "live" : "ok",
    inputInvalid: false,
    budgetAdjusted,
    requestedBudgetK: requestedK,
    effectiveBudgetK: effectiveK,
  };
}
