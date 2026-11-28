import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** オーバーレイ（パレット・＋ハンドル・ラベル候補）が使う表示状態 */
export interface BoardSnap {
  scrollX: number;
  scrollY: number;
  zoom: number;
  width: number;
  height: number;
  selected: ExcalidrawElement[];
  /** 文字入力中・描画中・ドラッグ中など（＋ハンドル等を隠す） */
  busy: boolean;
}

export function takeSnap(api: ExcalidrawImperativeAPI): BoardSnap {
  const s = api.getAppState();
  const ids = s.selectedElementIds;
  return {
    scrollX: s.scrollX,
    scrollY: s.scrollY,
    zoom: s.zoom.value,
    width: s.width,
    height: s.height,
    selected: api.getSceneElements().filter((e) => ids[e.id]),
    busy: !!s.editingTextElement || !!s.newElement || s.cursorButton === "down" || s.activeTool.type !== "selection" || !!s.editingLinearElement,
  };
}

/** シーン座標 → ボードの左上からの座標 */
export const toView = (snap: BoardSnap, x: number, y: number) => ({ left: (x + snap.scrollX) * snap.zoom, top: (y + snap.scrollY) * snap.zoom });

/** 画面上の座標 → シーン座標（rect はボードの領域） */
export const toScene = (snap: BoardSnap, rect: DOMRect, clientX: number, clientY: number) => ({
  x: (clientX - rect.left) / snap.zoom - snap.scrollX,
  y: (clientY - rect.top) / snap.zoom - snap.scrollY,
});

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
