import type { Point } from "./viewport";

export type DragSource =
  | { kind: "placed"; nodeId: string }
  | { kind: "new"; originNodeId: string | null };

export type DragPhase = "idle" | "armed" | "dragging";

export interface DragState {
  phase: DragPhase;
  source: DragSource | null;
  pointerId: number | null;
  startClient: Point | null;
  client: Point | null;
  overCanvas: boolean;
  snapTargetId: string | null;
  previewAedIds: string[];
}

export interface DragMoveInput {
  client: Point;
  overCanvas: boolean;
  snapTargetId: string | null;
  workingAeds: readonly string[];
  budgetK: number;
}

export type DragReleaseEvent =
  | { type: "none" }
  | { type: "click"; source: DragSource }
  | {
      type: "commit";
      source: DragSource;
      targetNodeId: string;
      previewAedIds: string[];
    }
  | { type: "cancel"; source: DragSource };

export function createDragState(): DragState {
  return {
    phase: "idle",
    source: null,
    pointerId: null,
    startClient: null,
    client: null,
    overCanvas: false,
    snapTargetId: null,
    previewAedIds: [],
  };
}

/**
 * 计算拖拽过程中的预览部署（始终不超过预算 K）。
 * - 拖动已放置 AED：换位；若目标已有 AED，则两者互换。
 * - 新拖入 AED：预算未满则追加；已满则替换最早部署的一台。
 */
export function computeDragPreview(
  workingAeds: readonly string[],
  source: DragSource,
  targetNodeId: string | null,
  budgetK: number,
): string[] {
  if (!targetNodeId) {
    return [...workingAeds];
  }

  if (source.kind === "placed") {
    if (!workingAeds.includes(source.nodeId)) {
      return [...workingAeds];
    }
    if (targetNodeId === source.nodeId) {
      return [...workingAeds];
    }
    if (workingAeds.includes(targetNodeId)) {
      return workingAeds.map((id) => {
        if (id === source.nodeId) {
          return targetNodeId;
        }
        if (id === targetNodeId) {
          return source.nodeId;
        }
        return id;
      });
    }
    return workingAeds.map((id) => (id === source.nodeId ? targetNodeId : id));
  }

  if (workingAeds.includes(targetNodeId)) {
    return [...workingAeds];
  }
  if (budgetK <= 0) {
    return [];
  }
  if (workingAeds.length < budgetK) {
    return [...workingAeds, targetNodeId];
  }
  // 满额 K=2：新位置替代最早部署的 0 号槽位（A1），其余槽位保持不变
  const next = [...workingAeds];
  next[0] = targetNodeId;
  return next;
}

export function armDrag(
  state: DragState,
  source: DragSource,
  pointerId: number,
  client: Point,
  workingAeds: readonly string[],
): DragState {
  if (state.phase !== "idle") {
    return state;
  }
  return {
    phase: "armed",
    source,
    pointerId,
    startClient: client,
    client,
    overCanvas: false,
    snapTargetId: null,
    previewAedIds: [...workingAeds],
  };
}

export function moveDrag(
  state: DragState,
  input: DragMoveInput,
  thresholdPx: number,
): DragState {
  if (state.phase === "idle" || !state.source || !state.startClient) {
    return state;
  }
  const movedDistance = Math.hypot(
    input.client.x - state.startClient.x,
    input.client.y - state.startClient.y,
  );
  const nextPhase: DragPhase =
    state.phase === "dragging" || movedDistance >= thresholdPx ? "dragging" : "armed";

  if (nextPhase === "armed") {
    return {
      ...state,
      phase: "armed",
      client: input.client,
    };
  }

  const snapTargetId = input.overCanvas ? input.snapTargetId : null;
  return {
    ...state,
    phase: "dragging",
    client: input.client,
    overCanvas: input.overCanvas,
    snapTargetId,
    previewAedIds: computeDragPreview(
      input.workingAeds,
      state.source,
      snapTargetId,
      input.budgetK,
    ),
  };
}

export function releaseDrag(
  state: DragState,
  input: DragMoveInput,
): { state: DragState; event: DragReleaseEvent } {
  if (state.phase === "idle" || !state.source) {
    return { state: createDragState(), event: { type: "none" } };
  }
  if (state.phase === "armed") {
    return {
      state: createDragState(),
      event: { type: "click", source: state.source },
    };
  }

  const snapTargetId = input.overCanvas ? input.snapTargetId : null;
  if (!snapTargetId) {
    return {
      state: createDragState(),
      event: { type: "cancel", source: state.source },
    };
  }

  return {
    state: createDragState(),
    event: {
      type: "commit",
      source: state.source,
      targetNodeId: snapTargetId,
      previewAedIds: computeDragPreview(
        input.workingAeds,
        state.source,
        snapTargetId,
        input.budgetK,
      ),
    },
  };
}

export function cancelDrag(state: DragState): { state: DragState; event: DragReleaseEvent } {
  if (state.phase === "idle" || !state.source) {
    return { state: createDragState(), event: { type: "none" } };
  }
  return {
    state: createDragState(),
    event: { type: "cancel", source: state.source },
  };
}
