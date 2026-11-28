import { useEffect, useState, type RefObject } from "react";
import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { addConnectedNode, isNode, type Direction } from "../nodes/actions";
import { NodePalette } from "./NodePalette";
import { QuickConnect } from "./QuickConnect";
import { ArrowLabelChips } from "./ArrowLabelChips";
import { takeSnap, type BoardSnap } from "./context";

/**
 * Excalidraw の上に重ねるボード UI（ノードパレット・＋ハンドル・矢印ラベル候補）。
 * 閲覧のみ（readOnly / 公開リンク / 閲覧権限）では出さない。
 */
export function BoardOverlay({ api, embedded, containerRef }: { api: ExcalidrawImperativeAPI; embedded: boolean; containerRef: RefObject<HTMLDivElement | null> }) {
  const [snap, setSnap] = useState<BoardSnap>(() => takeSnap(api));
  useEffect(() => {
    let raf = 0;
    const unsubscribe = api.onChange(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setSnap(takeSnap(api));
      });
    });
    return () => {
      unsubscribe();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [api]);
  useConnectShortcuts(api, containerRef);
  return (
    <div className="kumo-overlay">
      <QuickConnect api={api} snap={snap} />
      <ArrowLabelChips api={api} snap={snap} />
      <NodePalette api={api} snap={snap} embedded={embedded} />
    </div>
  );
}

const ARROW_DIR: Record<string, Direction> = { ArrowRight: "right", ArrowLeft: "left", ArrowUp: "up", ArrowDown: "down" };

function shortcutDirection(e: KeyboardEvent, editing: boolean): Direction | null {
  if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) return e.shiftKey ? "down" : "right";
  if (!editing && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && ARROW_DIR[e.key]) return ARROW_DIR[e.key];
  return null;
}

/**
 * キャンバスを操作しているときのキー入力か（何もフォーカスしていない状態も含む）。
 * 色の入力欄・メニュー・パレットのボタンなどにフォーカスがあるときの Tab は、ふつうのフォーカス移動に使う
 */
function fromCanvas(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || target === document.body) return true;
  return target.classList.contains("excalidraw-container") || target instanceof HTMLCanvasElement;
}

/**
 * ノード選択中:          Tab → 右 / Shift+Tab → 下 / Alt+矢印 → その方向 に接続ノードを追加
 * ノードのラベル入力中:  Tab / Shift+Tab で入力を確定して次のノードへ
 * 最後にクリックしたボードだけが反応する（ドキュメントに複数のボードを埋め込んでも混ざらない）
 */
function useConnectShortcuts(api: ExcalidrawImperativeAPI, containerRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let active = false;
    const onPointerDown = (e: PointerEvent) => {
      active = !!containerRef.current?.contains(e.target as Node);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const focused = !!containerRef.current?.contains(document.activeElement);
      if (!(active || focused) || e.isComposing || e.keyCode === 229) return;
      const s = api.getAppState();
      const editing = s.editingTextElement as ExcalidrawTextElement | null;
      const dir = shortcutDirection(e, !!editing);
      if (!dir) return;
      const els = api.getSceneElements();
      let src: ExcalidrawElement | undefined;
      if (editing) {
        src = editing.containerId ? els.find((x) => x.id === editing.containerId) : undefined;
      } else {
        if (!fromCanvas(e.target) || s.newElement || s.activeTool.type !== "selection") return;
        const sel = els.filter((x) => s.selectedElementIds[x.id]);
        src = sel.length === 1 ? sel[0] : undefined;
      }
      if (!src || !isNode(src)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      const id = src.id;
      if (editing) {
        // 入力欄を外すと Excalidraw が文字を確定する。確定後の要素でつなぐ
        (document.activeElement as HTMLElement | null)?.blur?.();
        setTimeout(() => {
          const fresh = api.getSceneElements().find((x) => x.id === id);
          if (fresh) addConnectedNode(api, fresh, dir);
        }, 30);
      } else addConnectedNode(api, src, dir);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [api, containerRef]);
}
