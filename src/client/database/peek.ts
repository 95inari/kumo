import type { NavigateFunction } from "react-router";

/**
 * データベースの行を画面右のパネル（サイドピーク）で開く。
 * 開いている行は URL の ?peek=<行ID> に入れる（戻るボタンで閉じられ、URL を共有すれば同じ状態で開ける）。
 * 前後の行へ移れるよう、開いたビューの並び順を覚えておく。
 */
let order: string[] = [];

export function setPeekOrder(ids: string[]) {
  order = ids;
}

export function peekNeighbors(id: string): { prev: string | null; next: string | null; index: number; total: number } {
  const i = order.indexOf(id);
  if (i < 0) return { prev: null, next: null, index: -1, total: order.length };
  return { prev: order[i - 1] ?? null, next: order[i + 1] ?? null, index: i, total: order.length };
}

export function openPeek(navigate: NavigateFunction, rowId: string) {
  const sp = new URLSearchParams(window.location.search);
  // すでにパネルを開いているときは履歴を積まずに差し替える
  const replace = sp.has("peek");
  sp.set("peek", rowId);
  navigate({ search: `?${sp.toString()}` }, { replace });
}

export function closePeek(navigate: NavigateFunction) {
  const sp = new URLSearchParams(window.location.search);
  if (!sp.has("peek")) return;
  sp.delete("peek");
  const s = sp.toString();
  navigate({ search: s ? `?${s}` : "" });
}
