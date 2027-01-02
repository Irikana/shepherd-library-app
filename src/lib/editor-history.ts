// 编辑器撤销 / 撤销撤销（重做）历史状态机（纯函数模块，可单元测试）
// - 支持正文文本、脚注列表与块结构快照协同回退/重做
// - 连续打字按 900ms 突发窗口合并为单步历史；换行、粘贴、格式按钮、拆分/拖动/增删块均立即成步

export interface HistoryBlockSnap {
  id: string;
  type: string;
  content: string;
  title?: string;
  level?: number;
  width?: string;
  recordingSec?: number;
}

export interface EditorSnapshot {
  value: string;
  footnotes?: string[];
  blocks?: HistoryBlockSnap[];
}

export type HistoryEditKind = 'typing' | 'discrete';

export interface EditorHistoryState {
  past: EditorSnapshot[];
  present: EditorSnapshot;
  future: EditorSnapshot[];
  lastKind: HistoryEditKind | null;
  lastTargetKey: string | null;
  lastTimestamp: number;
}

const MAX_HISTORY = 80;
const DEFAULT_COALESCE_MS = 900;

export function cloneSnapshot(snap: EditorSnapshot): EditorSnapshot {
  return {
    value: snap.value,
    footnotes: snap.footnotes ? [...snap.footnotes] : undefined,
    blocks: snap.blocks ? snap.blocks.map((b) => ({ ...b })) : undefined,
  };
}

function sameStringList(a?: string[], b?: string[]): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameBlocks(a?: HistoryBlockSnap[], b?: HistoryBlockSnap[]): boolean {
  if (!a && !b) return true;
  if (!a || !b) return true; // 若仅某侧未采块快照，以 value/footnotes 判定为准
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ba = a[i];
    const bb = b[i];
    if (
      ba.type !== bb.type ||
      ba.content !== bb.content ||
      (ba.title ?? '') !== (bb.title ?? '') ||
      (ba.level ?? 0) !== (bb.level ?? 0) ||
      (ba.width ?? '') !== (bb.width ?? '')
    ) {
      return false;
    }
  }
  return true;
}

export function sameSnapshot(a: EditorSnapshot, b: EditorSnapshot): boolean {
  return (
    a.value === b.value &&
    sameStringList(a.footnotes, b.footnotes) &&
    sameBlocks(a.blocks, b.blocks)
  );
}

export function createHistoryState(initial: EditorSnapshot): EditorHistoryState {
  return {
    past: [],
    present: cloneSnapshot(initial),
    future: [],
    lastKind: null,
    lastTargetKey: null,
    lastTimestamp: 0,
  };
}

function countNewlines(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) n++;
  }
  return n;
}

export function recordHistory(
  state: EditorHistoryState,
  next: EditorSnapshot,
  opts: {
    kind: HistoryEditKind;
    targetKey?: string;
    now?: number;
    coalesceMs?: number;
  },
): EditorHistoryState {
  if (sameSnapshot(state.present, next)) return state;
  const now = opts.now ?? Date.now();
  const coalesceMs = opts.coalesceMs ?? DEFAULT_COALESCE_MS;
  const targetKey = opts.targetKey ?? null;
  const deltaLen = Math.abs(next.value.length - state.present.value.length);
  const touchedNewline = countNewlines(next.value) !== countNewlines(state.present.value);
  const footnotesChanged = !sameStringList(next.footnotes, state.present.footnotes);

  const canCoalesce =
    opts.kind === 'typing' &&
    state.lastKind === 'typing' &&
    state.lastTargetKey === targetKey &&
    now - state.lastTimestamp < coalesceMs &&
    deltaLen <= 4 &&
    !touchedNewline &&
    (!footnotesChanged || (targetKey !== null && targetKey.startsWith('fn:')));

  if (canCoalesce) {
    return {
      past: state.past,
      present: cloneSnapshot(next),
      future: [],
      lastKind: opts.kind,
      lastTargetKey: targetKey,
      lastTimestamp: now,
    };
  }

  const nextPast = [...state.past, cloneSnapshot(state.present)];
  if (nextPast.length > MAX_HISTORY) {
    nextPast.splice(0, nextPast.length - MAX_HISTORY);
  }
  return {
    past: nextPast,
    present: cloneSnapshot(next),
    future: [],
    lastKind: opts.kind,
    lastTargetKey: targetKey,
    lastTimestamp: now,
  };
}

export function undoHistory(state: EditorHistoryState): {
  state: EditorHistoryState;
  restored: EditorSnapshot | null;
} {
  if (!state.past.length) return { state, restored: null };
  const prev = state.past[state.past.length - 1];
  const nextPast = state.past.slice(0, -1);
  return {
    state: {
      past: nextPast,
      present: cloneSnapshot(prev),
      future: [...state.future, cloneSnapshot(state.present)],
      lastKind: null,
      lastTargetKey: null,
      lastTimestamp: 0,
    },
    restored: cloneSnapshot(prev),
  };
}

export function redoHistory(state: EditorHistoryState): {
  state: EditorHistoryState;
  restored: EditorSnapshot | null;
} {
  if (!state.future.length) return { state, restored: null };
  const next = state.future[state.future.length - 1];
  const nextFuture = state.future.slice(0, -1);
  return {
    state: {
      past: [...state.past, cloneSnapshot(state.present)],
      present: cloneSnapshot(next),
      future: nextFuture,
      lastKind: null,
      lastTargetKey: null,
      lastTimestamp: 0,
    },
    restored: cloneSnapshot(next),
  };
}

export function syncExternalSnapshot(
  state: EditorHistoryState,
  external: EditorSnapshot,
): EditorHistoryState {
  if (sameSnapshot(state.present, external)) return state;
  const nextPast = [...state.past, cloneSnapshot(state.present)];
  if (nextPast.length > MAX_HISTORY) {
    nextPast.splice(0, nextPast.length - MAX_HISTORY);
  }
  return {
    past: nextPast,
    present: cloneSnapshot(external),
    future: [],
    lastKind: null,
    lastTargetKey: null,
    lastTimestamp: 0,
  };
}
