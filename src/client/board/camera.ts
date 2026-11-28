import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/** 要素がちょうど収まるように表示を合わせる */
export function showElements(api: ExcalidrawImperativeAPI, elements: readonly ExcalidrawElement[], animate = true) {
  if (!elements.length) return;
  api.scrollToContent(elements as ExcalidrawElement[], { fitToContent: true, animate, duration: 300 });
}
